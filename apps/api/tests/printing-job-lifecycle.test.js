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

test('1.4.24 RC-06: recovers FAILED/partial order_print_intents once, skips already-dispatched & UNKNOWN_OUTCOME targets, and cancels voided intents', () => {
    const { POSService } = require('../src/services/pos.service');
    const { db, service } = createService();
    try {
        const pos = new POSService(db);
        const admin = db.prepare("SELECT id FROM users WHERE username = 'admin'").get();
        const catId = Number(db.prepare("INSERT INTO categories (name) VALUES ('RC06 Cat')").run().lastInsertRowid);
        const itemId = Number(db.prepare(`
            INSERT INTO products (name, sku, price, cost, type, category_id, is_active)
            VALUES ('RC06 Tea', 'RC06-T', 10, 0, 'SERVICE', ?, 1)
        `).run(catId).lastInsertRowid);

        // Configure only RECEIPT printer first so KOT fails at commit time
        service.upsertDeviceBinding({
            deviceKey: 'RC06-ST',
            workstationName: 'Station RC06',
            branchId: 1,
            receiptPrinterName: 'RC06 Receipt',
            receiptPaperWidth: 80
        });

        const session = pos.openSession({ userId: admin.id, branchId: 1, openingCash: 0, stationId: 'RC06-ST' });
        const order1 = pos.createOrder({
            sessionId: session.id,
            items: [{ productId: itemId, quantity: 1 }],
            receiptIntent: 'PRINT',
            kitchenIntent: 'PRINT'
        }, admin.id);

        const intentAfterCreate = db.prepare('SELECT id, status, dispatched_targets_json, attempts FROM order_print_intents WHERE order_id = ?').get(order1.orderId);
        assert.equal(intentAfterCreate.status, 'FAILED');
        assert.deepEqual(JSON.parse(intentAfterCreate.dispatched_targets_json), ['RECEIPT']);
        assert.equal(intentAfterCreate.attempts, 1);
        assert.equal(db.prepare("SELECT COUNT(*) AS c FROM print_jobs WHERE type = 'RECEIPT'").get().c, 1);

        // Make KOT printer available and allow immediate retry (clear backoff timestamp)
        service.upsertDeviceBinding({
            deviceKey: 'RC06-ST',
            workstationName: 'Station RC06',
            branchId: 1,
            receiptPrinterName: 'RC06 Receipt',
            receiptPaperWidth: 80,
            kitchenPrinterName: 'RC06 Kitchen',
            kitchenPaperWidth: 80
        });
        db.prepare('UPDATE order_print_intents SET next_attempt_at = NULL WHERE id = ?').run(intentAfterCreate.id);

        const rec = pos.processPendingOrderPrintIntents(20);
        assert.equal(rec.dispatched, 1);
        assert.equal(db.prepare("SELECT COUNT(*) AS c FROM print_jobs WHERE type = 'RECEIPT'").get().c, 1, 'Already dispatched RECEIPT must not duplicate');
        assert.equal(db.prepare("SELECT COUNT(*) AS c FROM print_jobs WHERE type = 'KOT'").get().c, 1);
        const intentAfterRecover = db.prepare('SELECT status, dispatched_targets_json FROM order_print_intents WHERE id = ?').get(intentAfterCreate.id);
        assert.equal(intentAfterRecover.status, 'DISPATCHED');
        assert.deepEqual(JSON.parse(intentAfterRecover.dispatched_targets_json).sort(), ['KOT', 'RECEIPT']);

        // Second pass skips DISPATCHED and preserves UNKNOWN_OUTCOME jobs without duplicating
        const existingKot = db.prepare("SELECT id, dedup_key FROM print_jobs WHERE type = 'KOT'").get();
        db.prepare("UPDATE print_jobs SET status = 'UNKNOWN_OUTCOME' WHERE id = ?").run(existingKot.id);
        const dedupedRes = service.enqueueDirectJob({
            printerId: db.prepare("SELECT printer_id FROM print_jobs WHERE id = ?").get(existingKot.id).printer_id,
            type: 'KOT',
            payload: { order_number: order1.orderNumber },
            dedupKey: existingKot.dedup_key
        });
        assert.equal(dedupedRes.id, existingKot.id);
        assert.equal(dedupedRes.deduplicated, true);

        // Voided order pending intent is marked CANCELLED without enqueuing new print jobs
        const order2 = pos.createOrder({
            sessionId: session.id,
            items: [{ productId: itemId, quantity: 1 }],
            receiptIntent: 'PRINT',
            kitchenIntent: 'NONE'
        }, admin.id);
        const countBeforeVoidIntent = db.prepare('SELECT COUNT(*) AS c FROM print_jobs').get().c;
        db.prepare("UPDATE orders SET status = 'VOID' WHERE id = ?").run(order2.orderId);
        db.prepare(`
            UPDATE order_print_intents
            SET status = 'PENDING', dispatched_targets_json = NULL, next_attempt_at = NULL
            WHERE order_id = ?
        `).run(order2.orderId);
        const voidRec = pos.processPendingOrderPrintIntents(20);
        assert.equal(voidRec.skipped, 1);
        assert.equal(db.prepare('SELECT COUNT(*) AS c FROM print_jobs').get().c, countBeforeVoidIntent);
        assert.equal(db.prepare('SELECT status FROM order_print_intents WHERE order_id = ?').get(order2.orderId).status, 'CANCELLED');
    } finally {
        db.close();
    }
});

test('PrintingService validates network printer targets and safely strips/decodes HTML without double-unescaping', async () => {
    const { db, service } = createService();
    try {
        await assert.rejects(() => service.testConnection({ type: 'NETWORK', ip_address: '169.254.169.254', port: 9100 }), /غير مسموح/);
        await assert.rejects(() => service.testConnection({ type: 'NETWORK', ip_address: 'http://192.168.1.5', port: 9100 }), /غير صالح/);
        await assert.rejects(() => service.testConnection({ type: 'NETWORK', ip_address: '192.168.1.50', port: 70000 }), /رقم منفذ الطابعة غير صالح/);
        await assert.rejects(() => service.testUnsavedPrinter({ type: 'NETWORK', ip_address: '0.0.0.0', port: 9100, testType: 'mechanic' }), /غير مسموح/);

        const stripped = service.stripHtmlForNetwork('<div>Hello &amp;lt;b&amp;gt;World&amp;lt;/b&amp;gt;<scr<script>ipt>alert(1)</script></div>');
        assert.equal(stripped.includes('<script>'), false);
        assert.equal(stripped.includes('&lt;b&gt;World&lt;/b&gt;'), true);
    } finally {
        db.close();
    }
});
