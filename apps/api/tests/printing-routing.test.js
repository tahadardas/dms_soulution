const test = require('node:test');
const assert = require('node:assert/strict');

process.env.DMS_DB_PATH = ':memory:';

const { initDB } = require('../src/database');
const { PrintingService } = require('../src/services/printingService');

const createService = () => {
    const db = initDB();
    return { db, service: new PrintingService(db) };
};

const activePrinters = (db, deviceKey, target) => db.prepare(`
    SELECT * FROM printers
    WHERE device_id = ? AND target = ? AND is_active = 1
`).all(deviceKey, target);

test('device binding upsert is stable: re-save and branch move never duplicate printers', () => {
    const { db, service } = createService();
    try {
        const first = service.upsertDeviceBinding({
            deviceKey: 'STABLE-DEV',
            workstationName: 'كاشير',
            branchId: 1,
            receiptPrinterName: 'POS Receipt',
            receiptPaperWidth: 80
        });
        const second = service.upsertDeviceBinding({
            deviceKey: 'STABLE-DEV',
            workstationName: 'كاشير',
            branchId: 1,
            receiptPrinterName: 'POS Receipt',
            receiptPaperWidth: 80
        });
        assert.equal(first.receipt.id, second.receipt.id);
        assert.equal(activePrinters(db, 'STABLE-DEV', 'CASHIER').length, 1);

        // Rename + change width + move branch: same record, no duplicate.
        const moved = service.upsertDeviceBinding({
            deviceKey: 'STABLE-DEV',
            workstationName: 'كاشير',
            branchId: 1,
            receiptPrinterName: 'POS Receipt Renamed',
            receiptPaperWidth: 58
        });
        assert.equal(moved.receipt.id, first.receipt.id);
        assert.equal(activePrinters(db, 'STABLE-DEV', 'CASHIER').length, 1);
        assert.equal(activePrinters(db, 'STABLE-DEV', 'CASHIER')[0].paper_width, 58);

        // Detach: all rows for device+target go inactive, routes disabled, jobs untouched.
        service.upsertDeviceBinding({
            deviceKey: 'STABLE-DEV',
            workstationName: 'كاشير',
            branchId: 1,
            receiptPrinterName: null,
            kitchenPrinterName: null
        });
        assert.equal(activePrinters(db, 'STABLE-DEV', 'CASHIER').length, 0);
        assert.equal(db.prepare("SELECT COUNT(*) AS c FROM printer_routes WHERE scope_type='WORKSTATION' AND scope_value='STABLE-DEV' AND is_active=1").get().c, 0);
    } finally {
        db.close();
    }
});

test('RECEIPT from a cashier station prefers its WORKSTATION route over branch fallback', () => {
    const { db, service } = createService();
    try {
        const binding = service.upsertDeviceBinding({
            deviceKey: 'CASH-A',
            workstationName: 'كاشير أ',
            branchId: 1,
            receiptPrinterName: 'Cashier A Printer',
            receiptPaperWidth: 80
        });
        const networkPrinter = service.createPrinter({
            name: 'Branch Network Receipt',
            type: 'NETWORK',
            target: 'CASHIER',
            ip_address: '127.0.0.20',
            port: 9100,
            branch_id: 1,
            is_active: true
        });
        service.createRoute({
            scope_type: 'DEFAULT',
            job_type: 'RECEIPT',
            branch_id: 1,
            printer_id: networkPrinter.id,
            is_active: true
        });

        const queued = service.enqueueJob({
            type: 'RECEIPT',
            workstationKey: 'CASH-A',
            branchId: 1,
            payload: { order_number: 'WS-PREFER-1', total: '10' }
        });
        const job = db.prepare('SELECT printer_id, device_id, paper_width, route_id, branch_id FROM print_jobs WHERE id = ?').get(queued.id);
        assert.equal(job.printer_id, binding.receipt.id);
        assert.notEqual(job.printer_id, networkPrinter.id);
        assert.equal(job.device_id, 'CASH-A');
        assert.equal(job.paper_width, 80);
        assert.ok(job.route_id);
        assert.equal(job.branch_id, 1);
    } finally {
        db.close();
    }
});

test('two cashier stations never receive each other jobs and cannot lock them', () => {
    const { db, service } = createService();
    try {
        service.upsertDeviceBinding({
            deviceKey: 'CASH-A', workstationName: 'أ', branchId: 1,
            receiptPrinterName: 'Printer A', receiptPaperWidth: 80
        });
        service.upsertDeviceBinding({
            deviceKey: 'CASH-B', workstationName: 'ب', branchId: 1,
            receiptPrinterName: 'Printer B', receiptPaperWidth: 58
        });
        const queued = service.enqueueJob({
            type: 'RECEIPT', workstationKey: 'CASH-A', branchId: 1,
            payload: { order_number: 'ISOLATION-1' }
        });

        assert.deepEqual(service.listPendingLocalJobs('CASH-A').map(j => j.id), [queued.id]);
        assert.equal(service.listPendingLocalJobs('CASH-A')[0].paper_width, 80);
        assert.equal(service.listPendingLocalJobs('CASH-B').length, 0);
        assert.throws(() => service.lockLocalJob({ jobId: queued.id, deviceKey: 'CASH-B' }), /غير متاحة/);
        service.lockLocalJob({ jobId: queued.id, deviceKey: 'CASH-A' });
        service.completeLocalJob({ jobId: queued.id, deviceKey: 'CASH-A' });
        assert.equal(service.getJobStatus(queued.id).status, 'SUCCESS');
    } finally {
        db.close();
    }
});

test('KOT prefers CATEGORY/STATION kitchen routes and never hijacks the receipt printer', () => {
    const { db, service } = createService();
    try {
        const binding = service.upsertDeviceBinding({
            deviceKey: 'KOT-DEV', workstationName: 'كاشير المطبخ', branchId: 1,
            receiptPrinterName: 'Revenue Printer', receiptPaperWidth: 80,
            kitchenPrinterName: 'Kitchen Printer', kitchenPaperWidth: 80
        });
        // Misconfigured KOT DEFAULT route pointing at the CASHIER printer: must be skipped.
        service.createRoute({
            scope_type: 'DEFAULT', job_type: 'KOT', branch_id: 1,
            printer_id: binding.receipt.id, is_active: true
        });
        const grillCategory = Number(db.prepare("INSERT INTO categories (name, is_active) VALUES ('قسم المشويات', 1)").run().lastInsertRowid);
        const grillPrinter = service.createPrinter({
            name: 'Grill Kitchen', type: 'NETWORK', target: 'KITCHEN',
            ip_address: '127.0.0.30', port: 9100, branch_id: 1, is_active: true
        });
        service.createRoute({
            scope_type: 'CATEGORY', scope_value: String(grillCategory),
            job_type: 'KOT', branch_id: 1, printer_id: grillPrinter.id, is_active: true
        });

        const kot = service.enqueueJob({
            type: 'KOT', workstationKey: 'KOT-DEV', branchId: 1,
            categoryIds: [grillCategory], payload: { order_number: 'KOT-1' }
        });
        const job = db.prepare('SELECT printer_id, route_id FROM print_jobs WHERE id = ?').get(kot.id);
        assert.equal(job.printer_id, grillPrinter.id);
        assert.notEqual(job.printer_id, binding.receipt.id);
    } finally {
        db.close();
    }
});

test('single station with only a receipt printer rejects KOT instead of silent fallback', () => {
    const { db, service } = createService();
    try {
        service.upsertDeviceBinding({
            deviceKey: 'SOLO-DEV', workstationName: 'منفرد', branchId: 1,
            receiptPrinterName: 'Solo Receipt', receiptPaperWidth: 80
        });
        assert.throws(() => service.enqueueJob({
            type: 'KOT', workstationKey: 'SOLO-DEV', branchId: 1,
            payload: { order_number: 'KOT-SOLO' }
        }), /لا توجد طابعة مهيأة/);
    } finally {
        db.close();
    }
});

test('queued jobs freeze printer/device/width: rebinding never moves or duplicates them', () => {
    const { db, service } = createService();
    try {
        const binding = service.upsertDeviceBinding({
            deviceKey: 'FREEZE-A', workstationName: 'أ', branchId: 1,
            receiptPrinterName: 'Freeze Printer', receiptPaperWidth: 80
        });
        const queued = service.enqueueJob({
            type: 'RECEIPT', workstationKey: 'FREEZE-A', branchId: 1,
            payload: { order_number: 'FREEZE-1' }
        });
        const before = db.prepare('SELECT printer_id, device_id, paper_width, route_id, branch_id FROM print_jobs WHERE id = ?').get(queued.id);
        assert.equal(before.printer_id, binding.receipt.id);
        assert.equal(before.device_id, 'FREEZE-A');
        assert.equal(before.paper_width, 80);

        // Rebind same station to a new name and 58mm: same printer record, jobs untouched.
        const rebound = service.upsertDeviceBinding({
            deviceKey: 'FREEZE-A', workstationName: 'أ', branchId: 1,
            receiptPrinterName: 'Freeze Printer New', receiptPaperWidth: 58
        });
        assert.equal(rebound.receipt.id, binding.receipt.id);
        const after = db.prepare('SELECT printer_id, device_id, paper_width, route_id, branch_id FROM print_jobs WHERE id = ?').get(queued.id);
        assert.deepEqual(after, before);
        assert.deepEqual(service.listPendingLocalJobs('FREEZE-A').map(j => j.id), [queued.id]);
        // A printer record now says 58mm, but the frozen job still carries 80mm.
        assert.equal(service.listPendingLocalJobs('FREEZE-A')[0].paper_width, 80);

        service.upsertDeviceBinding({
            deviceKey: 'FREEZE-B', workstationName: 'ب', branchId: 1,
            receiptPrinterName: 'Other Printer', receiptPaperWidth: 80
        });
        assert.equal(service.listPendingLocalJobs('FREEZE-B').length, 0);
    } finally {
        db.close();
    }
});

test('full-path test proves routed job with correct printer/device/paperWidth and stages', async () => {
    const { db, service } = createService();
    try {
        const binding = service.upsertDeviceBinding({
            deviceKey: 'FULLPATH-DEV', workstationName: 'مسار كامل', branchId: 1,
            receiptPrinterName: 'Fullpath Receipt', receiptPaperWidth: 58
        });
        const result = await service.createRoutedTestPrint({
            type: 'RECEIPT', workstationKey: 'FULLPATH-DEV', branchId: 1, paperWidth: 58
        });
        assert.ok(result.jobId);
        assert.ok(Array.isArray(result.stages));
        assert.deepEqual(result.stages.map(s => s.stage), ['api', 'route', 'job', 'desktop', 'windows']);
        assert.ok(result.stages.every(s => s.status === 'ok' || s.status === 'pending'));
        assert.equal(result.trace.printer.id, binding.receipt.id);
        assert.equal(result.trace.printer.paper_width, 58);
        assert.equal(result.trace.job.device_id, 'FULLPATH-DEV');
        assert.equal(result.trace.job.paper_width, 58);
        assert.equal(result.trace.desktop.matchesDevice, true);
        assert.equal(result.trace.desktop.pendingVisible, true);

        const trace = service.getJobRouteTrace(result.jobId, 'OTHER-DEV');
        assert.equal(trace.desktop.matchesDevice, false);
        assert.equal(trace.desktop.pendingVisible, false);

        // Width mismatch fails with stages explaining the reason.
        let mismatch = null;
        try {
            await service.createRoutedTestPrint({
                type: 'RECEIPT', workstationKey: 'FULLPATH-DEV', branchId: 1, paperWidth: 80
            });
        } catch (error) {
            mismatch = error;
        }
        assert.ok(mismatch, 'expected width mismatch to throw');
        assert.match(String(mismatch.message), /لا يطابق عرض الطابعة/);
        assert.ok(Array.isArray(mismatch.stages));
        assert.equal(mismatch.stages[mismatch.stages.length - 1].stage, 'material');
        // The mismatch must not have queued a job.
        assert.equal(db.prepare("SELECT COUNT(*) AS c FROM print_jobs WHERE device_id = 'FULLPATH-DEV'").get().c, 1);
    } finally {
        db.close();
    }
});

test('full-path test targets any registered printer and any department route (multi-printer)', async () => {
    const { db, service } = createService();
    try {
        const shawarmaCategory = Number(db.prepare("INSERT INTO categories (name, is_active) VALUES ('قسم الشاورما', 1)").run().lastInsertRowid);
        const broastedCategory = Number(db.prepare("INSERT INTO categories (name, is_active) VALUES ('قسم البروستد', 1)").run().lastInsertRowid);
        const mk = (name, ip, target) => service.createPrinter({
            name, type: 'NETWORK', target, ip_address: ip, port: 9100, branch_id: 1, is_active: true
        });
        const shawarma = mk('طابعة الشاورما', '127.0.0.51', 'KITCHEN');
        const broasted = mk('طابعة البروستد', '127.0.0.52', 'LABEL'); // not kitchen/bar on purpose
        service.createRoute({ scope_type: 'CATEGORY', scope_value: String(shawarmaCategory), job_type: 'KOT', branch_id: 1, printer_id: shawarma.id, is_active: true });
        service.createRoute({ scope_type: 'CATEGORY', scope_value: String(broastedCategory), job_type: 'KOT', branch_id: 1, printer_id: broasted.id, is_active: true });

        // Department routing accepts any printer target.
        const shawarmaTest = await service.createRoutedTestPrint({ type: 'KOT', categoryId: shawarmaCategory, branchId: 1 });
        const broastedTest = await service.createRoutedTestPrint({ type: 'KOT', categoryId: broastedCategory, branchId: 1 });
        const printerOf = (jobId) => db.prepare('SELECT printer_id FROM print_jobs WHERE id = ?').get(jobId).printer_id;
        assert.equal(printerOf(shawarmaTest.jobId), shawarma.id);
        assert.equal(printerOf(broastedTest.jobId), broasted.id);

        // Direct printer test: each printer is reachable independently of the default route.
        const direct = await service.createRoutedTestPrint({ type: 'KOT', printerId: broasted.id, branchId: 1 });
        assert.equal(printerOf(direct.jobId), broasted.id);
        assert.ok(direct.stages.some(stage => stage.stage === 'route' && stage.status === 'ok'));

        await assert.rejects(() => service.createRoutedTestPrint({ type: 'KOT', printerId: 999999 }), /غير موجودة/);
    } finally {
        db.close();
    }
});

test('department route reaches a local printer owned by another station (POS send order)', () => {
    const { db, service } = createService();
    try {
        const cat = Number(db.prepare("INSERT INTO categories (name, is_active) VALUES ('قسم البروستد', 1)").run().lastInsertRowid);
        const otherStationPrinter = service.createPrinter({
            name: 'Broasted USB', type: 'USB', target: 'KITCHEN', windows_printer_name: 'BROASTED-80',
            device_id: 'STATION-B', branch_id: 1, is_active: true
        });
        service.createRoute({ scope_type: 'CATEGORY', scope_value: String(cat), job_type: 'KOT', branch_id: 1, printer_id: otherStationPrinter.id, is_active: true });

        // Order sent from STATION-A (POS session station) still reaches STATION-B's printer.
        const destination = service.resolveDestination({ type: 'KOT', branchId: 1, station: 'KITCHEN', categoryIds: [cat], workstationKey: 'STATION-A' });
        assert.equal(destination.printerId, otherStationPrinter.id);
        const job = service.enqueueDirectJob({ printerId: destination.printerId, type: 'KOT', payload: { order_number: 'X-1', kitchen_items: 'بروستد × 1' } });
        assert.equal(job.deviceId, 'STATION-B');
        assert.deepEqual(service.listPendingLocalJobs('STATION-B').map(item => item.id), [job.id]);
        assert.equal(service.listPendingLocalJobs('STATION-A').length, 0);

        const queued = service.enqueueJob({ type: 'KOT', workstationKey: 'STATION-A', branchId: 1, categoryIds: [cat], payload: { order_number: 'X-2' } });
        assert.equal(db.prepare('SELECT device_id FROM print_jobs WHERE id = ?').get(queued.id).device_id, 'STATION-B');
    } finally {
        db.close();
    }
});

test('saving the device binding never disables or renames the other printers of the station', () => {
    const { db, service } = createService();
    try {
        const binding = service.upsertDeviceBinding({
            deviceKey: 'MULTI-DEV', workstationName: 'كاشير', branchId: 1,
            receiptPrinterName: 'Cashier 58', receiptPaperWidth: 58,
            kitchenPrinterName: 'Kitchen Main', kitchenPaperWidth: 58
        });
        const shawarma = service.createPrinter({
            name: 'طابعة الشاورما', type: 'WINDOWS', target: 'KITCHEN',
            windows_printer_name: 'SHAWARMA-PRN', device_id: 'MULTI-DEV', branch_id: 1, paper_width: 58, is_active: true
        });
        const broasted = service.createPrinter({
            name: 'طابعة البروستد', type: 'WINDOWS', target: 'KITCHEN',
            windows_printer_name: 'BROASTED-PRN', device_id: 'MULTI-DEV', branch_id: 1, paper_width: 58, is_active: true
        });

        // Re-save (width change 58 -> 80 -> 58) and clear/restore the kitchen binding.
        for (const width of [80, 58]) {
            service.upsertDeviceBinding({
                deviceKey: 'MULTI-DEV', workstationName: 'كاشير', branchId: 1,
                receiptPrinterName: 'Cashier 58', receiptPaperWidth: width,
                kitchenPrinterName: 'Kitchen Main', kitchenPaperWidth: width
            });
        }
        service.upsertDeviceBinding({
            deviceKey: 'MULTI-DEV', workstationName: 'كاشير', branchId: 1,
            receiptPrinterName: 'Cashier 58', receiptPaperWidth: 58
        });

        const row = (id) => db.prepare('SELECT name, windows_printer_name, is_active, paper_width FROM printers WHERE id = ?').get(id);
        assert.equal(row(shawarma.id).is_active, 1);
        assert.equal(row(broasted.id).is_active, 1);
        assert.equal(row(shawarma.id).windows_printer_name, 'SHAWARMA-PRN');
        assert.equal(row(broasted.id).windows_printer_name, 'BROASTED-PRN');
        // Only the binding's own kitchen printer was disabled when its name was cleared.
        assert.equal(row(binding.kitchen.id).is_active, 0);
        assert.equal(row(binding.receipt.id).is_active, 1);
    } finally {
        db.close();
    }
});
