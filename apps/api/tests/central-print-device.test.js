const test = require('node:test');
const assert = require('node:assert/strict');

process.env.DMS_DB_PATH = ':memory:';

const { initDB } = require('../src/database');
const { PrintingService } = require('../src/services/printingService');

const setCentral = (db, key) => {
    const row = db.prepare("SELECT value FROM settings WHERE key = 'printing'").get();
    const value = row ? JSON.parse(row.value) : {};
    value.centralPrintDeviceKey = key;
    db.prepare("INSERT INTO settings (key, value) VALUES ('printing', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
        .run(JSON.stringify(value));
};

test('central print device: USB/WINDOWS jobs go to the main device, not the printer owner/submitter', () => {
    const db = initDB();
    try {
        const service = new PrintingService(db);
        const binding = service.upsertDeviceBinding({
            deviceKey: 'CLIENT-A', workstationName: 'Client A', branchId: 1,
            receiptPrinterName: 'Client A Receipt', receiptPaperWidth: 80
        });
        const direct = () => service.enqueueDirectJob({
            type: 'RECEIPT', payload: { order_number: '1' }, printerId: binding.receipt.id
        });
        const routed = () => service.enqueueJob({
            type: 'RECEIPT', payload: { order_number: '1' }, workstationKey: 'CLIENT-A', branchId: 1
        });

        // Default behaviour unchanged: the owning client prints.
        assert.equal(direct().deviceId, 'CLIENT-A');
        assert.equal(routed().deviceId, 'CLIENT-A');

        setCentral(db, 'MAIN-PC');
        const job = direct();
        assert.equal(job.deviceId, 'MAIN-PC');
        assert.equal(routed().deviceId, 'MAIN-PC');
        assert.ok(service.listPendingLocalJobs('MAIN-PC', 50).some(item => item.id === job.id));
        assert.ok(!service.listPendingLocalJobs('CLIENT-A', 50).some(item => item.id === job.id));

        setCentral(db, '');
        assert.equal(direct().deviceId, 'CLIENT-A');
    } finally {
        db.close();
    }
});

test('printing settings keep centralPrintDeviceKey after save and reload (schema must not drop it)', () => {
    const { SettingsService } = require('../src/services/settingsService');
    const db = initDB();
    try {
        const admin = db.prepare('SELECT id FROM users WHERE username = ?').get('admin');
        const settings = new SettingsService(db);
        const current = settings.getSettings('printing');
        settings.updateSettings('printing', { ...current, centralPrintDeviceKey: 'MAIN-PC', handoverPrinterIds: [] }, admin.id);
        assert.equal(settings.getSettings('printing').centralPrintDeviceKey, 'MAIN-PC');
        settings.updateSettings('printing', { ...settings.getSettings('printing'), centralPrintDeviceKey: '' }, admin.id);
        assert.equal(settings.getSettings('printing').centralPrintDeviceKey, '');
    } finally {
        db.close();
    }
});

test('workstation list exposes registered devices for the central print picker', () => {
    const db = initDB();
    try {
        const service = new PrintingService(db);
        service.registerWorkstation({ deviceKey: 'SRV-1', name: 'Server PC', branchId: 1 });
        const items = service.listWorkstations();
        const server = items.find(item => item.device_key === 'SRV-1');
        assert.ok(server);
        assert.equal(server.is_online, 1);
    } finally {
        db.close();
    }
});
