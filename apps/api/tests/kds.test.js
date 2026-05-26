const test = require('node:test');
const assert = require('node:assert/strict');

process.env.DMS_DB_PATH = ':memory:';

const { initDB } = require('../src/database');
const { POSService } = require('../src/services/pos.service');
const { KDSService } = require('../src/services/kds.service');
const { InventoryService } = require('../src/services/inventoryService');

const createDb = () => {
    const db = initDB();
    const admin = db.prepare('SELECT id FROM users WHERE username = ?').get('admin');
    return { db, admin };
};

const seedProductStock = (db, productId, quantity, unitCost) => {
    const inventoryService = new InventoryService(db);
    inventoryService.stockIn({
        branchId: 1,
        productId: Number(productId),
        quantity,
        unitCost,
        type: 'OPENING_BALANCE',
        referenceId: `KDS-TEST-OPENING-${productId}`
    });
};

test('POS order creates kitchen ticket and ticket status can be updated', () => {
    const { db, admin } = createDb();
    const posService = new POSService(db);
    const kdsService = new KDSService(db);
    const station = kdsService.createStation({ name: 'المطبخ الساخن', code: 'HOT' });

    const productId = db.prepare(`
        INSERT INTO products (
            name, sku, type, price, cost, stock_quantity, min_stock_level, requires_kitchen, kitchen_station_id
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)
    `).run('KDS Meal', 'SKU-KDS-MEAL', 'FINISHED_GOOD', 25, 10, 10, 2, station.id).lastInsertRowid;
    seedProductStock(db, productId, 10, 10);

    const session = posService.openSession({
        userId: admin.id,
        branchId: 1,
        openingCash: 0
    });

    const order = posService.createOrder({
        sessionId: session.id,
        orderType: 'TAKEAWAY',
        items: [{ productId: Number(productId), quantity: 2, note: 'بدون ملح' }]
    }, admin.id);

    const tickets = kdsService.listTickets({}).items;
    assert.equal(tickets.length, 1);
    assert.equal(tickets[0].order_id, order.orderId);
    assert.equal(tickets[0].station_id, station.id);
    assert.equal(tickets[0].lines.length, 1);
    assert.equal(tickets[0].lines[0].note, 'بدون ملح');

    const preparing = kdsService.updateTicketStatus(tickets[0].id, 'PREPARING');
    assert.equal(preparing.status, 'PREPARING');
    assert.ok(preparing.started_at);

    const ready = kdsService.updateTicketStatus(tickets[0].id, 'READY');
    assert.equal(ready.status, 'READY');
    assert.ok(ready.ready_at);

    db.close();
});

test('voiding an unfinished order cancels open kitchen tickets', async () => {
    const { db, admin } = createDb();
    const posService = new POSService(db);
    const kdsService = new KDSService(db);

    const productId = db.prepare(`
        INSERT INTO products (name, sku, type, price, cost, stock_quantity, min_stock_level, requires_kitchen)
        VALUES (?, ?, ?, ?, ?, ?, ?, 1)
    `).run('Delivery KDS Meal', 'SKU-KDS-DELIVERY', 'FINISHED_GOOD', 18, 7, 10, 2).lastInsertRowid;
    seedProductStock(db, productId, 10, 7);

    const session = posService.openSession({
        userId: admin.id,
        branchId: 1,
        openingCash: 0
    });

    const order = posService.createOrder({
        sessionId: session.id,
        orderType: 'DELIVERY',
        paymentMode: 'PAY_LATER',
        deliveryPersonName: 'مندوب اختبار',
        deliveryPhone: '0999000000',
        deliveryAddress: 'دمشق',
        items: [{ productId: Number(productId), quantity: 1 }]
    }, admin.id);

    const before = kdsService.listTickets({}).items;
    assert.equal(before.length, 1);
    assert.equal(before[0].status, 'PENDING');

    await posService.voidOrder({ orderId: order.orderId, reason: 'اختبار إلغاء قبل التحضير' }, admin.id);

    const cancelled = kdsService.getTicket(before[0].id);
    assert.equal(cancelled.status, 'CANCELLED');
    assert.equal(cancelled.lines[0].status, 'CANCELLED');

    db.close();
});
