const test = require('node:test');
const assert = require('node:assert/strict');

process.env.DMS_DB_PATH = ':memory:';

const { initDB } = require('../src/database');
const { PrintingService } = require('../src/services/printingService');

const createService = () => {
    const db = initDB();
    return { db, service: new PrintingService(db) };
};

const bindDevice = (service, deviceKey, receiptName = 'Local Receipt', paperWidth = 80) => service.upsertDeviceBinding({
    deviceKey,
    workstationName: `Station ${deviceKey}`,
    branchId: 1,
    receiptPrinterName: receiptName,
    receiptPaperWidth: paperWidth
});

const enqueueReceipt = (service, deviceKey, orderNo = 'LIFE-1') => service.enqueueJob({
    type: 'RECEIPT',
    workstationKey: deviceKey,
    branchId: 1,
    payload: { order_number: orderNo, total: '10', currency_code: 'LBP' }
});

test('concurrent claims for the same job produce exactly one winner', () => {
    const { db, service } = createService();
    try {
        bindDevice(service, 'LIFE-A');
        bindDevice(service, 'LIFE-B');
        const queued = enqueueReceipt(service, 'LIFE-A');

        // Same-device double claim: second attempt must fail.
        service.lockLocalJob({ jobId: queued.id, deviceKey: 'LIFE-A' });
        assert.throws(
            () => service.lockLocalJob({ jobId: queued.id, deviceKey: 'LIFE-A' }),
            /غير محجوزة|غير متاحة/
        );
        // Cross-device claim on a job bound to LIFE-A must also fail.
        assert.throws(
            () => service.lockLocalJob({ jobId: queued.id, deviceKey: 'LIFE-B' }),
            /غير متاحة/
        );
        service.completeLocalJob({ jobId: queued.id, deviceKey: 'LIFE-A' });
        assert.equal(service.getJobStatus(queued.id).status, 'SUCCESS');
    } finally {
        db.close();
    }
});

test('crash before Windows spool leaves a safe retryable LOCKED job', () => {
    const { db, service } = createService();
    try {
        bindDevice(service, 'LIFE-CRASH-1');
        const queued = enqueueReceipt(service, 'LIFE-CRASH-1');
        service.lockLocalJob({ jobId: queued.id, deviceKey: 'LIFE-CRASH-1' });
        // Printer died before the spooler accepted anything.
        service.failLocalJob({ jobId: queued.id, deviceKey: 'LIFE-CRASH-1', errorMessage: 'Printer offline' });

        const row = service.getJobStatus(queued.id);
        assert.equal(row.status, 'PENDING');
        assert.equal(row.attempts, 1);
        assert.equal(row.spooler_accepted_at, null);
        const history = service.listJobAttempts(queued.id);
        assert.equal(history.length, 1);
        assert.equal(history[0].outcome, 'failed');
        assert.match(history[0].error_message, /offline/);
    } finally {
        db.close();
    }
});

test('crash after spooler accept leaves PRINTING: never auto-recovered, completable', () => {
    const { db, service } = createService();
    try {
        bindDevice(service, 'LIFE-CRASH-2');
        const queued = enqueueReceipt(service, 'LIFE-CRASH-2');
        service.lockLocalJob({ jobId: queued.id, deviceKey: 'LIFE-CRASH-2' });
        service.markPrintSubmitted({ jobId: queued.id, deviceKey: 'LIFE-CRASH-2' });

        let row = service.getJobStatus(queued.id);
        assert.equal(row.status, 'PRINTING');
        assert.ok(row.spooler_accepted_at);

        // Fast lease recovery must NOT touch PRINTING jobs (no blind reprint).
        assert.equal(service.recoverStaleLocks(0).recovered, 0);
        row = service.getJobStatus(queued.id);
        assert.equal(row.status, 'PRINTING');

        // Desktop reconnects and confirms: completion from PRINTING works.
        service.completeLocalJob({ jobId: queued.id, deviceKey: 'LIFE-CRASH-2' });
        assert.equal(service.getJobStatus(queued.id).status, 'SUCCESS');
        assert.equal(service.listJobAttempts(queued.id).filter(a => a.outcome === 'success').length, 1);
    } finally {
        db.close();
    }
});

test('restart recovery is idempotent and keeps old jobs in the database', () => {
    const { db, service } = createService();
    try {
        bindDevice(service, 'LIFE-RESTART');
        const queued = enqueueReceipt(service, 'LIFE-RESTART');
        service.lockLocalJob({ jobId: queued.id, deviceKey: 'LIFE-RESTART' });
        db.prepare("UPDATE print_jobs SET locked_at = datetime('now', '-30 minutes') WHERE id = ?").run(queued.id);

        const first = service.recoverStaleLocks(5);
        assert.equal(first.recovered, 1);
        const second = service.recoverStaleLocks(5);
        assert.equal(second.recovered, 0);

        const row = service.getJobStatus(queued.id);
        assert.equal(row.status, 'PENDING');
        assert.equal(row.attempts, 1);
        // The job is still claimable exactly once after restart.
        service.lockLocalJob({ jobId: queued.id, deviceKey: 'LIFE-RESTART' });
        service.completeLocalJob({ jobId: queued.id, deviceKey: 'LIFE-RESTART' });
        assert.equal(service.getJobStatus(queued.id).status, 'SUCCESS');
        assert.equal(db.prepare('SELECT COUNT(*) AS c FROM print_jobs').get().c, 1);
    } finally {
        db.close();
    }
});

test('stale lock recovery stops at the retry cap instead of looping forever', () => {
    const { db, service } = createService();
    try {
        bindDevice(service, 'LIFE-CAP');
        const queued = enqueueReceipt(service, 'LIFE-CAP');
        service.lockLocalJob({ jobId: queued.id, deviceKey: 'LIFE-CAP' });
        db.prepare(`
            UPDATE print_jobs
            SET attempts = 2, locked_at = datetime('now', '-30 minutes')
            WHERE id = ?
        `).run(queued.id);

        const first = service.recoverStaleLocks(5);
        assert.equal(first.recovered, 1);
        const row = service.getJobStatus(queued.id);
        assert.equal(row.status, 'FAILED');
        assert.equal(row.attempts, 3);
        assert.match(row.error_message, /الحد الأقصى/);
        assert.ok(row.processed_at);

        const second = service.recoverStaleLocks(5);
        assert.equal(second.recovered, 0);
        assert.equal(service.getJobStatus(queued.id).status, 'FAILED');
    } finally {
        db.close();
    }
});

test('network jobs stuck at the retry cap are failed by queue processing', async () => {
    const { db, service } = createService();
    try {
        const printer = service.createPrinter({
            name: 'Network Queue Printer', type: 'NETWORK', target: 'KITCHEN',
            ip_address: '127.0.0.9', port: 9100, branch_id: 1, is_active: true, paper_width: 80
        });
        service.createRoute({
            scope_type: 'DEFAULT', scope_value: null, job_type: 'RECEIPT',
            branch_id: 1, printer_id: printer.id, is_active: true
        });
        const queued = service.enqueueJob({
            type: 'RECEIPT', branchId: 1,
            payload: { order_number: 'STUCK-1', total: '10', currency_code: 'LBP' }
        });
        db.prepare('UPDATE print_jobs SET attempts = 3 WHERE id = ?').run(queued.id);

        const result = await service.processQueue(5);
        assert.equal(result.failed, 1);
        assert.equal(result.processed, 0);
        const row = service.getJobStatus(queued.id);
        assert.equal(row.status, 'FAILED');
        assert.match(row.error_message, /الحد الأقصى/);
    } finally {
        db.close();
    }
});

test('printer offline exhausts retries, then manual retry restarts with history intact', () => {
    const { db, service } = createService();
    try {
        bindDevice(service, 'LIFE-OFFLINE');
        const queued = enqueueReceipt(service, 'LIFE-OFFLINE');

        for (let attempt = 0; attempt < 3; attempt += 1) {
            service.lockLocalJob({ jobId: queued.id, deviceKey: 'LIFE-OFFLINE' });
            service.failLocalJob({ jobId: queued.id, deviceKey: 'LIFE-OFFLINE', errorMessage: 'Paper out' });
        }
        let row = service.getJobStatus(queued.id);
        assert.equal(row.status, 'FAILED');
        assert.equal(row.attempts, 3);
        assert.match(row.error_message, /Paper out/);

        // Manual retry works even after maxRetries and preserves diagnostics.
        service.retryJob(queued.id);
        row = service.getJobStatus(queued.id);
        assert.equal(row.status, 'PENDING');
        assert.equal(row.attempts, 0);
        assert.equal(row.locked_by, null);
        const history = service.listJobAttempts(queued.id);
        assert.ok(history.filter(a => a.outcome === 'failed').length >= 3);
        assert.equal(history[history.length - 1].outcome, 'retry');

        // Retrying a completed job is rejected.
        service.lockLocalJob({ jobId: queued.id, deviceKey: 'LIFE-OFFLINE' });
        service.completeLocalJob({ jobId: queued.id, deviceKey: 'LIFE-OFFLINE' });
        assert.throws(() => service.retryJob(queued.id), /مكتملة/);
    } finally {
        db.close();
    }
});

test('twenty sequential KOT jobs keep FIFO order and old rows are retained', () => {
    const { db, service } = createService();
    try {
        service.upsertDeviceBinding({
            deviceKey: 'LIFE-FIFO',
            workstationName: 'Station LIFE-FIFO',
            branchId: 1,
            kitchenPrinterName: 'FIFO Kitchen',
            kitchenPaperWidth: 80
        });
        const ids = [];
        for (let index = 0; index < 20; index += 1) {
            const queued = service.enqueueJob({
                type: 'KOT',
                workstationKey: 'LIFE-FIFO',
                branchId: 1,
                payload: { order_number: `FIFO-${index}`, kitchen_items: `صنف ${index}` }
            });
            ids.push(queued.id);
        }
        const pending = service.listPendingLocalJobs('LIFE-FIFO', 50).map(job => job.id);
        assert.deepEqual(pending, ids);

        for (const id of ids) {
            service.lockLocalJob({ jobId: id, deviceKey: 'LIFE-FIFO' });
            service.markPrintSubmitted({ jobId: id, deviceKey: 'LIFE-FIFO' });
            service.completeLocalJob({ jobId: id, deviceKey: 'LIFE-FIFO' });
        }
        assert.equal(db.prepare("SELECT COUNT(*) AS c FROM print_jobs WHERE status = 'SUCCESS'").get().c, 20);
        assert.equal(db.prepare('SELECT COUNT(*) AS c FROM print_jobs').get().c, 20);
    } finally {
        db.close();
    }
});

test('lock requires the owning device: mismatched deviceKey never claims', () => {
    const { db, service } = createService();
    try {
        bindDevice(service, 'LIFE-OWNER');
        const queued = enqueueReceipt(service, 'LIFE-OWNER');
        assert.throws(
            () => service.lockLocalJob({ jobId: queued.id, deviceKey: 'LIFE-INTRUDER' }),
            /غير متاحة/
        );
        assert.throws(
            () => service.markPrintSubmitted({ jobId: queued.id, deviceKey: 'LIFE-INTRUDER' }),
            /غير محجوزة/
        );
        assert.equal(service.getJobStatus(queued.id).status, 'PENDING');
    } finally {
        db.close();
    }
});
