const test = require('node:test');
const assert = require('node:assert/strict');

process.env.DMS_DB_PATH = ':memory:';

const { initDB } = require('../src/database');
const { TableService } = require('../src/services/table.service');
const { POSService } = require('../src/services/pos.service');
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
        referenceId: `TABLE-TEST-OPENING-${productId}`
    });
};

test('table open prevents opening the same table twice', () => {
    const { db, admin } = createDb();
    const service = new TableService(db);
    const table = service.createTable({ tableNumber: 'T1', displayName: 'الطاولة 1', seats: 4 });

    const session = service.openTable(table.id, admin.id);

    assert.equal(session.status, 'OPEN');
    assert.throws(() => service.openTable(table.id, admin.id), /جلسة مفتوحة/);
    assert.equal(db.prepare('SELECT status FROM restaurant_tables WHERE id = ?').get(table.id).status, 'OCCUPIED');

    db.close();
});

test('table transfer updates table status and writes event', () => {
    const { db, admin } = createDb();
    const service = new TableService(db);
    const first = service.createTable({ tableNumber: 'T2', seats: 4 });
    const second = service.createTable({ tableNumber: 'T3', seats: 2 });
    const session = service.openTable(first.id, admin.id);

    const transferred = service.transferSession(session.id, second.id, admin.id, 'نقل الضيف إلى طاولة أخرى');

    assert.equal(transferred.table_id, second.id);
    assert.equal(db.prepare('SELECT status FROM restaurant_tables WHERE id = ?').get(first.id).status, 'FREE');
    assert.equal(db.prepare('SELECT status FROM restaurant_tables WHERE id = ?').get(second.id).status, 'OCCUPIED');
    const event = db.prepare("SELECT event_type, old_table_id, new_table_id FROM table_session_events WHERE event_type = 'TRANSFER'").get();
    assert.equal(event.old_table_id, first.id);
    assert.equal(event.new_table_id, second.id);

    db.close();
});

test('dine-in POS order attaches to managed restaurant table', () => {
    const { db, admin } = createDb();
    const tableService = new TableService(db);
    const posService = new POSService(db);
    tableService.createTable({ tableNumber: 'T4', displayName: 'طاولة العائلة', seats: 6 });

    const productId = db.prepare(
        'INSERT INTO products (name, sku, type, price, cost, stock_quantity, min_stock_level) VALUES (?, ?, ?, ?, ?, ?, ?)'
    ).run('Table Meal', 'SKU-TABLE-MEAL', 'FINISHED_GOOD', 20, 8, 10, 2).lastInsertRowid;
    seedProductStock(db, productId, 10, 8);

    const session = posService.openSession({
        userId: admin.id,
        branchId: 1,
        openingCash: 0
    });

    const order = posService.createOrder({
        sessionId: session.id,
        orderType: 'DINE_IN',
        tableNumber: 'T4',
        items: [{ productId: Number(productId), quantity: 1 }]
    }, admin.id);

    const table = db.prepare("SELECT id, status FROM restaurant_tables WHERE table_number = 'T4'").get();
    assert.equal(table.status, 'OCCUPIED');
    const tableSession = db.prepare('SELECT order_id, status FROM table_sessions WHERE table_id = ?').get(table.id);
    assert.equal(tableSession.order_id, order.orderId);
    assert.equal(tableSession.status, 'OPEN');

    db.close();
});
