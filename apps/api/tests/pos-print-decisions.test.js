const test = require('node:test');
const assert = require('node:assert/strict');

process.env.DMS_DB_PATH = ':memory:';

const { initDB } = require('../src/database');
const { POSService } = require('../src/services/pos.service');
const { InventoryService } = require('../src/services/inventoryService');
const { PrintingService } = require('../src/services/printingService');
const { SettingsService } = require('../src/services/settingsService');

const setupPrinters = (service, { receipt = true, kitchen = true } = {}) => {
    if (receipt) {
        const printer = service.createPrinter({
            name: 'Decision Receipt',
            type: 'NETWORK',
            target: 'CASHIER',
            ip_address: '127.0.0.40',
            port: 9100,
            branch_id: 1,
            is_active: true
        });
        service.createRoute({
            scope_type: 'DEFAULT', job_type: 'RECEIPT', branch_id: 1,
            printer_id: printer.id, is_active: true
        });
    }
    if (kitchen) {
        const printer = service.createPrinter({
            name: 'Decision Kitchen',
            type: 'NETWORK',
            target: 'KITCHEN',
            ip_address: '127.0.0.41',
            port: 9100,
            branch_id: 1,
            is_active: true
        });
        service.createRoute({
            scope_type: 'DEFAULT', job_type: 'KOT', branch_id: 1,
            printer_id: printer.id, is_active: true
        });
    }
};

const setupSale = (receiptMode, kitchenMode, printers = { receipt: true, kitchen: true }) => {
    const db = initDB();
    const admin = db.prepare("SELECT id FROM users WHERE username = 'admin'").get();
    const settings = new SettingsService(db);
    const current = settings.getSettings('printing') || {};
    settings.updateSettings('printing', {
        ...current, receiptAfterSale: receiptMode, kitchenPrintMode: kitchenMode
    }, admin.id);
    const printing = new PrintingService(db);
    setupPrinters(printing, printers);
    const inventory = new InventoryService(db);
    const productId = Number(db.prepare(`
        INSERT INTO products (name, sku, type, price, cost, stock_quantity, min_stock_level)
        VALUES ('Decision Meal', 'PRINT-DECISION-1', 'FINISHED_GOOD', 10, 3, 0, 0)
    `).run().lastInsertRowid);
    inventory.stockIn({ branchId: 1, productId, quantity: 10, unitCost: 3, referenceId: 'OPEN-DECISION' });
    const pos = new POSService(db);
    const session = pos.openSession({ userId: admin.id, branchId: 1, openingCash: 0 });
    return { db, admin, pos, session, productId };
};

const sell = (ctx, intents = {}) => ctx.pos.createOrder({
    sessionId: ctx.session.id,
    items: [{ productId: ctx.productId, quantity: 1 }],
    paymentMethod: 'CASH',
    ...intents
}, ctx.admin.id);

const jobTypes = (result) => (result.printJobs || []).map(job => job.type).sort();
const assertKdsIndependent = (ctx, orderId) => {
    const order = ctx.db.prepare('SELECT id FROM orders WHERE id = ?').get(orderId);
    assert.ok(order, 'sale must stay committed regardless of print outcome');
    const tickets = ctx.db.prepare('SELECT COUNT(*) AS c FROM kitchen_tickets WHERE order_id = ?').get(orderId);
    assert.ok(tickets.c >= 1, 'digital KDS ticket must exist even when paper printing is off/failed');
};

for (const [receiptMode, kitchenMode, expected] of [
    ['NONE', 'NONE', []],
    ['NONE', 'AUTO', ['KOT']],
    ['ASK', 'NONE', []],
    ['ASK', 'AUTO', ['KOT']],
    ['AUTO', 'NONE', ['RECEIPT']],
    ['AUTO', 'AUTO', ['KOT', 'RECEIPT']]
]) {
    test(`print matrix RECEIPT=${receiptMode} x KITCHEN=${kitchenMode} with DEFAULT intents`, () => {
        const ctx = setupSale(receiptMode, kitchenMode);
        try {
            const result = sell(ctx, { receiptIntent: 'DEFAULT', kitchenIntent: 'DEFAULT' });
            assert.deepEqual(jobTypes(result), expected);
            assert.deepEqual(result.printErrors || [], []);
            assertKdsIndependent(ctx, result.orderId);
            if (expected.includes('KOT')) {
                const kotJobs = (result.printJobs || []).filter(job => job.type === 'KOT');
                assert.equal(kotJobs.length, 1, 'single uncategorized product must yield exactly one KOT job');
            }
            if (!expected.includes('KOT') && kitchenMode === 'NONE') {
                const stray = ctx.db.prepare("SELECT COUNT(*) AS c FROM print_jobs WHERE type = 'KOT'").get().c;
                assert.equal(stray, 0, 'no unsolicited KOT job may appear');
            }
        } finally {
            ctx.db.close();
        }
    });
}

test('legacy printNow/printTypes contract still works when intents are absent', () => {
    const ctx = setupSale('ASK', 'NONE');
    try {
        const both = sell(ctx, { printNow: true, printTypes: ['RECEIPT', 'KOT'] });
        assert.deepEqual(jobTypes(both), ['KOT', 'RECEIPT']);
        const none = sell(ctx, { printNow: false });
        assert.deepEqual(jobTypes(none), []);
        const policy = sell(ctx, { printNow: true });
        assert.deepEqual(jobTypes(policy), [], 'printNow without types defers to policy (ASK/NONE = no jobs)');
        assertKdsIndependent(ctx, both.orderId);
    } finally {
        ctx.db.close();
    }
});

test('explicit PRINT intents override a NONE/NONE policy', () => {
    const ctx = setupSale('NONE', 'NONE');
    try {
        const result = sell(ctx, { receiptIntent: 'PRINT', kitchenIntent: 'PRINT' });
        assert.deepEqual(jobTypes(result), ['KOT', 'RECEIPT']);
        assertKdsIndependent(ctx, result.orderId);
    } finally {
        ctx.db.close();
    }
});

test('explicit NONE intents suppress an AUTO/AUTO policy per type', () => {
    const ctx = setupSale('AUTO', 'AUTO');
    try {
        const noReceipt = sell(ctx, { receiptIntent: 'NONE', kitchenIntent: 'DEFAULT' });
        assert.deepEqual(jobTypes(noReceipt), ['KOT']);
        const noKitchen = sell(ctx, { receiptIntent: 'DEFAULT', kitchenIntent: 'NONE' });
        assert.deepEqual(jobTypes(noKitchen), ['RECEIPT']);
    } finally {
        ctx.db.close();
    }
});

test('failed receipt enqueue keeps the sale and the KOT job with a per-type error', () => {
    const ctx = setupSale('AUTO', 'AUTO', { receipt: false, kitchen: true });
    try {
        const result = sell(ctx, { receiptIntent: 'DEFAULT', kitchenIntent: 'DEFAULT' });
        assert.deepEqual(jobTypes(result), ['KOT']);
        assert.equal((result.printErrors || []).length, 1);
        assert.equal(result.printErrors[0].type, 'RECEIPT');
        assert.ok(result.printErrors[0].message);
        assertKdsIndependent(ctx, result.orderId);
    } finally {
        ctx.db.close();
    }
});
