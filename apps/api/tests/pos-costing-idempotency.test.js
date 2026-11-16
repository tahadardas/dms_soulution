const test = require('node:test');
const assert = require('node:assert/strict');

process.env.DMS_DB_PATH = ':memory:';
process.env.NODE_ENV = 'test';

const { initDB } = require('../src/database');
const { POSService } = require('../src/services/pos.service');
const { InventoryService } = require('../src/services/inventoryService');
const { SettingsService } = require('../src/services/settingsService');
const { ReportingService } = require('../src/services/reportingService');

function setup() {
    const db = initDB();
    const admin = db.prepare("SELECT id FROM users WHERE username = 'admin'").get();
    const pos = new POSService(db);
    const inventory = new InventoryService(db);
    const session = pos.openSession({ userId: admin.id, branchId: 1, openingCash: 0 });
    return { db, admin, pos, inventory, session };
}

function productWithStock(db, inventory, sku, price = 100, cost = 40, quantity = 10) {
    const id = Number(db.prepare(`
        INSERT INTO products (name, sku, type, price, cost, stock_quantity, min_stock_level)
        VALUES (?, ?, 'FINISHED_GOOD', ?, ?, 0, 0)
    `).run(`منتج ${sku}`, sku, price, cost).lastInsertRowid);
    inventory.stockIn({ branchId: 1, productId: id, quantity, unitCost: cost, type: 'OPENING_BALANCE', referenceId: `OPEN-${sku}` });
    return id;
}

function setAutoDeduct(db, userId, enabled, allowNegativeStock = false) {
    new SettingsService(db).updateSettings('inventory', {
        valuationMethod: 'WAC',
        defaultUnit: 'Unit',
        lowStockThresholdGlobal: 10,
        autoDeductStockOnSale: enabled,
        allowNegativeStock,
        quantityPrecision: 2,
        unitConversionPolicy: 'STRICT'
    }, userId);
}

function journalAccountAmount(db, orderId, accountCode) {
    const row = db.prepare(`
        SELECT COALESCE(SUM(jl.debit), 0) AS debit, COALESCE(SUM(jl.credit), 0) AS credit
        FROM journal_lines jl
        JOIN journal_entries je ON je.id = jl.entry_id
        JOIN accounts a ON a.id = jl.account_id
        WHERE je.source_id = ? AND a.code = ?
    `).get(orderId, accountCode);
    return { debit: Number(row.debit), credit: Number(row.credit) };
}

test('auto-deduct ON posts one stock movement and matching COGS/inventory journal lines', () => {
    const { db, admin, pos, inventory, session } = setup();
    try {
        setAutoDeduct(db, admin.id, true);
        const productId = productWithStock(db, inventory, 'COST-ON');
        const order = pos.createOrder({
            sessionId: session.id,
            receiptIntent: 'NONE',
            kitchenIntent: 'NONE',
            items: [{ productId, quantity: 2 }]
        }, admin.id);

        assert.equal(db.prepare("SELECT COUNT(*) AS count FROM inventory_movements WHERE reference_id = ? AND type IN ('SALE', 'RECIPE_CONSUMPTION')").get(order.orderId).count, 1);
        assert.equal(db.prepare('SELECT quantity_on_hand FROM inventory_stock WHERE branch_id = 1 AND product_id = ?').get(productId).quantity_on_hand, 8);
        assert.deepEqual(journalAccountAmount(db, order.orderId, '5100'), { debit: 80, credit: 0 });
        assert.deepEqual(journalAccountAmount(db, order.orderId, '1200'), { debit: 0, credit: 80 });
        assert.equal(db.prepare('SELECT cost_recognition_status FROM order_lines WHERE order_id = ?').get(order.orderId).cost_recognition_status, 'POSTED');
    } finally {
        db.close();
    }
});

test('auto-deduct OFF defers costing, leaves stock untouched, and return does not invent stock or COGS', async () => {
    const { db, admin, pos, inventory, session } = setup();
    try {
        setAutoDeduct(db, admin.id, false);
        const productId = productWithStock(db, inventory, 'COST-OFF');
        const order = pos.createOrder({
            sessionId: session.id,
            receiptIntent: 'NONE',
            kitchenIntent: 'NONE',
            items: [{ productId, quantity: 2 }]
        }, admin.id);

        assert.equal(db.prepare('SELECT COUNT(*) AS count FROM inventory_movements WHERE reference_id = ?').get(order.orderId).count, 0);
        assert.equal(db.prepare('SELECT quantity_on_hand FROM inventory_stock WHERE branch_id = 1 AND product_id = ?').get(productId).quantity_on_hand, 10);
        assert.deepEqual(journalAccountAmount(db, order.orderId, '5100'), { debit: 0, credit: 0 });
        assert.deepEqual(journalAccountAmount(db, order.orderId, '1200'), { debit: 0, credit: 0 });
        assert.equal(db.prepare('SELECT cost_recognition_status FROM order_lines WHERE order_id = ?').get(order.orderId).cost_recognition_status, 'DEFERRED');
        const margins = new ReportingService(db).getMarginReport({ startDate: '2000-01-01', endDate: '2100-01-01', branchId: 1 });
        assert.equal(margins.costReady, false);
        assert.equal(margins.incompleteCostItems, 1);

        const line = db.prepare('SELECT id FROM order_lines WHERE order_id = ?').get(order.orderId);
        const returned = await pos.createReturn({ orderId: order.orderId, sessionId: session.id, reason: 'اختبار مرتجع مؤجل', items: [{ orderLineId: line.id, quantity: 1 }] }, admin.id);
        assert.equal(returned.totalRefund, 100);
        assert.equal(db.prepare('SELECT quantity_on_hand FROM inventory_stock WHERE branch_id = 1 AND product_id = ?').get(productId).quantity_on_hand, 10);
        assert.equal(db.prepare('SELECT COUNT(*) AS count FROM inventory_movements WHERE reference_id = ?').get(returned.returnId).count, 0);
        assert.deepEqual(journalAccountAmount(db, returned.returnId, '5100'), { debit: 0, credit: 0 });
        assert.deepEqual(journalAccountAmount(db, returned.returnId, '1200'), { debit: 0, credit: 0 });
    } finally {
        db.close();
    }
});

test('duplicate client UUID returns the stored discounted DTO without repeating side effects', () => {
    const { db, admin, pos, inventory, session } = setup();
    try {
        const productId = productWithStock(db, inventory, 'IDEMPOTENT', 1000, 300, 50);
        const payload = {
            sessionId: session.id,
            clientOrderUuid: '948a56d0-1bc8-48c6-a6b2-b4e27bcdbefd',
            clientSubmittedAt: '2026-09-24T12:00:00.000Z',
            paymentMethod: 'CASH',
            discountType: 'FIXED',
            discountAmount: 250,
            serviceCharge: 75,
            tipsAmount: 25,
            notes: ['ملاحظة الطلب'],
            receiptIntent: 'NONE',
            kitchenIntent: 'NONE',
            items: [{ productId, quantity: 2, note: 'بدون ثوم + صوص' }]
        };
        const first = pos.createOrder(payload, admin.id);
        const counts = {
            movements: db.prepare('SELECT COUNT(*) AS count FROM inventory_movements WHERE reference_id = ?').get(first.orderId).count,
            journals: db.prepare('SELECT COUNT(*) AS count FROM journal_entries WHERE source_id = ?').get(first.orderId).count,
            payments: db.prepare('SELECT COUNT(*) AS count FROM payments WHERE order_id = ?').get(first.orderId).count,
            tickets: db.prepare('SELECT COUNT(*) AS count FROM kitchen_tickets WHERE order_id = ?').get(first.orderId).count,
            printJobs: db.prepare("SELECT COUNT(*) AS count FROM print_jobs WHERE json_extract(payload, '$.order_id') = ?").get(first.orderId).count
        };
        const retry = pos.createOrder(payload, admin.id);
        const { idempotent: firstFlag, ...firstDto } = first;
        const { idempotent: retryFlag, ...retryDto } = retry;
        assert.equal(firstFlag, false);
        assert.equal(retryFlag, true);
        assert.deepEqual(retryDto, firstDto);
        assert.equal(firstDto.subtotalAmount, 2000);
        assert.equal(firstDto.discountAmount, 250);
        assert.equal(firstDto.serviceCharge, 75);
        assert.equal(firstDto.tipsAmount, 25);
        assert.equal(firstDto.totalAmount, 1850);
        assert.equal(firstDto.paymentStatus, 'PAID');
        assert.equal(firstDto.items[0].note, 'بدون ثوم + صوص');
        assert.deepEqual(firstDto.notes, ['ملاحظة الطلب']);
        assert.deepEqual({
            movements: db.prepare('SELECT COUNT(*) AS count FROM inventory_movements WHERE reference_id = ?').get(first.orderId).count,
            journals: db.prepare('SELECT COUNT(*) AS count FROM journal_entries WHERE source_id = ?').get(first.orderId).count,
            payments: db.prepare('SELECT COUNT(*) AS count FROM payments WHERE order_id = ?').get(first.orderId).count,
            tickets: db.prepare('SELECT COUNT(*) AS count FROM kitchen_tickets WHERE order_id = ?').get(first.orderId).count,
            printJobs: db.prepare("SELECT COUNT(*) AS count FROM print_jobs WHERE json_extract(payload, '$.order_id') = ?").get(first.orderId).count
        }, counts);
    } finally {
        db.close();
    }
});

test('twenty offline UUID retries and a deferred delivery remain exactly-once', () => {
    const { db, admin, pos, session } = setup();
    try {
        const productId = Number(db.prepare(`
            INSERT INTO products (name, sku, type, price, cost, stock_quantity)
            VALUES ('خدمة أوفلاين', 'OFFLINE-20', 'SERVICE', 10, 0, 0)
        `).run().lastInsertRowid);
        for (let index = 0; index < 20; index += 1) {
            const clientOrderUuid = `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`;
            const payload = { sessionId: session.id, clientOrderUuid, receiptIntent: 'NONE', kitchenIntent: 'NONE', items: [{ productId, quantity: 1 }] };
            const [first, duplicate] = [pos.createOrder(payload, admin.id), pos.createOrder(payload, admin.id)];
            assert.equal(duplicate.orderId, first.orderId);
            assert.equal(duplicate.totalAmount, first.totalAmount);
        }
        assert.equal(db.prepare("SELECT COUNT(*) AS count FROM orders WHERE client_order_uuid LIKE '00000000-0000-4000-8000-%'").get().count, 20);
        assert.equal(db.prepare("SELECT COUNT(*) AS count FROM payments p JOIN orders o ON o.id = p.order_id WHERE o.client_order_uuid LIKE '00000000-0000-4000-8000-%'").get().count, 20);

        const deliveryPayload = {
            sessionId: session.id,
            clientOrderUuid: 'f68a2056-4b70-4b1c-a66f-6d0384a8f7a7',
            orderType: 'DELIVERY',
            paymentMode: 'PAY_LATER',
            deliveryPersonName: 'سائق',
            deliveryPhone: '0999000000',
            deliveryAddress: 'دمشق',
            receiptIntent: 'NONE',
            kitchenIntent: 'NONE',
            items: [{ productId, quantity: 1 }]
        };
        const delivery = pos.createOrder(deliveryPayload, admin.id);
        const deliveryRetry = pos.createOrder(deliveryPayload, admin.id);
        assert.equal(delivery.paymentStatus, 'UNPAID');
        assert.equal(deliveryRetry.paymentStatus, 'UNPAID');
        assert.equal(deliveryRetry.paymentMethod, delivery.paymentMethod);
        assert.equal(deliveryRetry.subtotalAmount, delivery.subtotalAmount);
        assert.equal(db.prepare('SELECT COUNT(*) AS count FROM payments WHERE order_id = ?').get(delivery.orderId).count, 0);
    } finally {
        db.close();
    }
});
