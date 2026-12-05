const test = require('node:test');
const assert = require('node:assert/strict');

process.env.DMS_DB_PATH = ':memory:';

const { initDB } = require('../src/database');
const { POSService } = require('../src/services/pos.service');
const { KDSService } = require('../src/services/kds.service');
const { InventoryService } = require('../src/services/inventoryService');

const addUser = (db, username, branchId) => Number(db.prepare(`
    INSERT INTO users (username, password_hash, role_id, branch_id, is_active)
    VALUES (?, 'test-only', 'cashier', ?, 1)
`).run(username, branchId).lastInsertRowid);

const addProduct = (db, suffix, requiresKitchen = false, stationId = null) => Number(db.prepare(`
    INSERT INTO products (
        name, sku, type, price, cost, stock_quantity, min_stock_level,
        requires_kitchen, kitchen_station_id, is_active
    ) VALUES (?, ?, 'FINISHED_GOOD', 100, 40, 0, 0, ?, ?, 1)
`).run(`وجبة شبكة ${suffix}`, `LAN-${suffix}`, requiresKitchen ? 1 : 0, stationId).lastInsertRowid);

const setNegativeStock = (db, enabled) => {
    const row = db.prepare("SELECT value FROM settings WHERE key = 'inventory'").get();
    const value = JSON.parse(row.value);
    value.autoDeductStockOnSale = true;
    value.allowNegativeStock = enabled;
    db.prepare("UPDATE settings SET value = ?, version = version + 1 WHERE key = 'inventory'")
        .run(JSON.stringify(value));
};

const createPaidOrder = (pos, sessionId, userId, productId, clientOrderUuid) => pos.createOrder({
    sessionId,
    orderType: 'TAKEAWAY',
    paymentMethod: 'CASH',
    clientOrderUuid,
    items: [{ productId, quantity: 1, note: 'بدون ثوم + صوص' }]
}, userId);

test('central database serializes competing sales and rolls back the rejected order when negative stock is disabled', () => {
    const db = initDB();
    try {
        const pos = new POSService(db);
        const inventory = new InventoryService(db);
        const userA = addUser(db, 'lan-stock-a', 1);
        const userB = addUser(db, 'lan-stock-b', 1);
        const productId = addProduct(db, 'NO-NEGATIVE');
        inventory.stockIn({ branchId: 1, productId, quantity: 1, unitCost: 40, type: 'OPENING_BALANCE' });
        setNegativeStock(db, false);
        const sessionA = pos.openSession({ userId: userA, branchId: 1, openingCash: 0 });
        const sessionB = pos.openSession({ userId: userB, branchId: 1, openingCash: 0 });

        const accepted = createPaidOrder(pos, sessionA.id, userA, productId, '80e293fc-2c63-43c1-8209-c1bc7f2ee34a');
        assert.throws(
            () => createPaidOrder(pos, sessionB.id, userB, productId, 'dc1f7752-ff38-4934-8678-99523542666e'),
            /(?:Insufficient stock|الرصيد غير كاف)/
        );

        assert.ok(accepted.orderId);
        assert.equal(inventory.getStockLevel({ branchId: 1, productId }).quantityOnHand, 0);
        assert.equal(db.prepare('SELECT COUNT(*) AS count FROM orders').get().count, 1);
        assert.equal(db.prepare("SELECT COUNT(*) AS count FROM inventory_movements WHERE product_id = ? AND type = 'SALE'").get(productId).count, 1);
        assert.equal(db.prepare('PRAGMA integrity_check').pluck().get(), 'ok');
    } finally {
        db.close();
    }
});

test('central database accepts both competing sales exactly once when negative stock is enabled', () => {
    const db = initDB();
    try {
        const pos = new POSService(db);
        const inventory = new InventoryService(db);
        const userA = addUser(db, 'lan-negative-a', 1);
        const userB = addUser(db, 'lan-negative-b', 1);
        const productId = addProduct(db, 'NEGATIVE');
        inventory.stockIn({ branchId: 1, productId, quantity: 1, unitCost: 40, type: 'OPENING_BALANCE' });
        setNegativeStock(db, true);
        const sessionA = pos.openSession({ userId: userA, branchId: 1, openingCash: 0 });
        const sessionB = pos.openSession({ userId: userB, branchId: 1, openingCash: 0 });

        const orderA = createPaidOrder(pos, sessionA.id, userA, productId, 'cba30a8f-ac9a-4cc7-8e74-cb77fc33d068');
        const orderB = createPaidOrder(pos, sessionB.id, userB, productId, 'ffedeb34-5069-41b7-8b50-c14ef742bdc5');

        assert.notEqual(orderA.orderNumber, orderB.orderNumber);
        assert.equal(inventory.getStockLevel({ branchId: 1, productId }).quantityOnHand, -1);
        assert.equal(db.prepare('SELECT COUNT(*) AS count FROM orders').get().count, 2);
        assert.equal(db.prepare("SELECT COUNT(*) AS count FROM inventory_movements WHERE product_id = ? AND type = 'SALE'").get(productId).count, 2);
        const journals = db.prepare(`
            SELECT je.id, ROUND(SUM(jl.debit), 6) AS debit, ROUND(SUM(jl.credit), 6) AS credit
            FROM journal_entries je
            JOIN journal_lines jl ON jl.entry_id = je.id
            WHERE je.source_type = 'POS_SALES'
            GROUP BY je.id
        `).all();
        assert.equal(journals.length, 2);
        assert.ok(journals.every(row => row.debit === row.credit));
    } finally {
        db.close();
    }
});

test('orders, stock, KDS updates and sessions stay isolated by branch', () => {
    const db = initDB();
    try {
        const branch2 = Number(db.prepare("INSERT INTO branches (name) VALUES ('فرع ثانٍ')").run().lastInsertRowid);
        const userA = addUser(db, 'lan-branch-a', 1);
        const userB = addUser(db, 'lan-branch-b', branch2);
        const pos = new POSService(db);
        const inventory = new InventoryService(db);
        const kds = new KDSService(db);
        const station = kds.createStation({ name: 'مطبخ الشبكة', code: 'LAN-KDS' });
        const productId = addProduct(db, 'BRANCH', true, station.id);
        inventory.stockIn({ branchId: 1, productId, quantity: 5, unitCost: 40, type: 'OPENING_BALANCE' });
        inventory.stockIn({ branchId: branch2, productId, quantity: 5, unitCost: 40, type: 'OPENING_BALANCE' });

        assert.throws(
            () => pos.openSession({ userId: userA, branchId: branch2, openingCash: 0 }),
            (err) => err && err.code === 'BRANCH_ACCESS_DENIED'
        );
        const sessionA = pos.openSession({ userId: userA, branchId: 1, openingCash: 0 });
        const sessionB = pos.openSession({ userId: userB, branchId: branch2, openingCash: 0 });
        const orderA = createPaidOrder(pos, sessionA.id, userA, productId, 'f68615b0-2ccb-482a-aa70-278d61f11545');
        const orderB = createPaidOrder(pos, sessionB.id, userB, productId, '4f6974d0-e6a0-47ac-b753-4dd42c73be5c');

        assert.deepEqual(pos.listOrders(undefined, 1, 20, undefined, 1).items.map(row => row.id), [orderA.orderId]);
        assert.deepEqual(pos.listOrders(undefined, 1, 20, undefined, branch2).items.map(row => row.id), [orderB.orderId]);
        assert.equal(inventory.getStockLevel({ branchId: 1, productId }).quantityOnHand, 4);
        assert.equal(inventory.getStockLevel({ branchId: branch2, productId }).quantityOnHand, 4);

        const ticketsA = kds.listTickets({ branchId: 1 }).items;
        const ticketsB = kds.listTickets({ branchId: branch2 }).items;
        assert.equal(ticketsA.length, 1);
        assert.equal(ticketsB.length, 1);
        assert.notEqual(ticketsA[0].id, ticketsB[0].id);
        assert.throws(() => kds.updateTicketStatus(ticketsB[0].id, 'READY', 1), /غير موجودة/);

        const lineA = db.prepare('SELECT id FROM order_lines WHERE order_id = ?').get(orderA.orderId);
        assert.throws(() => pos.updateLineNote(orderA.orderId, lineA.id, 'اختراق فرع', userB), (err) => err && err.code === 'BRANCH_ACCESS_DENIED');
        assert.throws(
            () => createPaidOrder(pos, sessionA.id, userB, productId, '1e008fea-67e7-4947-a8ed-ea00e43ab6f5'),
            (err) => err && err.code === 'BRANCH_ACCESS_DENIED'
        );
    } finally {
        db.close();
    }
});
