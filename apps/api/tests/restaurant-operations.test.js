const test = require('node:test');
const assert = require('node:assert/strict');

process.env.DMS_DB_PATH = ':memory:';

const { initDB } = require('../src/database');
const { POSService } = require('../src/services/pos.service');
const { InventoryService } = require('../src/services/inventoryService');
const { WasteService } = require('../src/services/waste.service');
const { DiscountService } = require('../src/services/discount.service');
const { TableService } = require('../src/services/table.service');

const createDb = () => {
    const db = initDB();
    const admin = db.prepare('SELECT id FROM users WHERE username = ?').get('admin');
    return { db, admin };
};

const seedProduct = (db, sku = 'SKU-OPS') => {
    const id = db.prepare(`
        INSERT INTO products (name, sku, type, price, cost, stock_quantity, min_stock_level)
        VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(`Ops Product ${sku}`, sku, 'FINISHED_GOOD', 20, 8, 20, 2).lastInsertRowid;
    const inventoryService = new InventoryService(db);
    inventoryService.stockIn({
        branchId: 1,
        productId: Number(id),
        quantity: 20,
        unitCost: 8,
        type: 'OPENING_BALANCE',
        referenceId: `OPS-OPENING-${sku}`
    });
    return Number(id);
};

test('split bill preserves financial totals, table linkage, stock and existing KDS work', () => {
    const { db, admin } = createDb();
    const posService = new POSService(db);
    const tableService = new TableService(db);
    const productId = seedProduct(db, 'SPLIT');
    const session = posService.openSession({ userId: admin.id, branchId: 1, openingCash: 0 });
    const area = tableService.createArea({ name: 'صالة التقسيم' });
    const table = tableService.createTable({ areaId: area.id, tableNumber: 'SPLIT-T1', seats: 4 });
    const tableSession = tableService.openTable(table.id, admin.id);
    const order = posService.createOrder({
        sessionId: session.id,
        orderType: 'DINE_IN',
        paymentMode: 'PAY_LATER',
        paymentMethod: 'CASH',
        tableId: table.id,
        discountAmount: 10,
        discountType: 'PERCENTAGE',
        serviceCharge: 3,
        tipsAmount: 1,
        items: [{ productId, quantity: 2 }]
    }, admin.id);
    const line = db.prepare('SELECT id FROM order_lines WHERE order_id = ?').get(order.orderId);
    const beforeMovements = db.prepare("SELECT COUNT(*) as count FROM inventory_movements WHERE reference_id = ? AND quantity < 0").get(order.orderId).count;
    const beforeTickets = db.prepare('SELECT COUNT(*) as count FROM kitchen_tickets').get().count;
    const beforeTotal = db.prepare('SELECT total_amount FROM orders WHERE id = ?').get(order.orderId).total_amount;

    const split = posService.splitOrder({
        orderId: order.orderId,
        lines: [{ orderLineId: line.id, quantity: 1 }],
        reason: 'اختبار تقسيم'
    }, admin.id);

    assert.ok(split.orderId);
    const afterMovements = db.prepare("SELECT COUNT(*) as count FROM inventory_movements WHERE reference_id = ? AND quantity < 0").get(order.orderId).count;
    assert.equal(afterMovements, beforeMovements);
    assert.equal(db.prepare('SELECT COUNT(*) as count FROM order_lines WHERE order_id = ?').get(split.orderId).count, 1);
    assert.equal(db.prepare('SELECT COUNT(*) as count FROM kitchen_tickets').get().count, beforeTickets);
    assert.equal(db.prepare('SELECT COUNT(*) as count FROM kitchen_tickets WHERE order_id = ?').get(split.orderId).count, 0);

    const source = db.prepare('SELECT total_amount, discount_amount, service_charge, tips_amount FROM orders WHERE id = ?').get(order.orderId);
    const created = db.prepare('SELECT total_amount, discount_amount, service_charge, tips_amount FROM orders WHERE id = ?').get(split.orderId);
    assert.equal(source.total_amount + created.total_amount, beforeTotal);
    assert.equal(source.discount_amount + created.discount_amount, 4);
    assert.equal(source.service_charge + created.service_charge, 3);
    assert.equal(source.tips_amount + created.tips_amount, 1);
    assert.equal(split.original.total + split.created.total, beforeTotal);

    const board = tableService.getBoard();
    const boardTable = [...board.areas.flatMap(item => item.tables), ...board.unassignedTables]
        .find(item => item.id === table.id);
    assert.equal(boardTable.session.bills.length, 2);
    assert.equal(boardTable.session.total_amount, beforeTotal);

    // A child bill remains collectible through the root table session.
    posService.settleTableCheck({ orderId: split.orderId, paymentMethod: 'CASH', sessionId: session.id }, admin.id);
    assert.equal(db.prepare('SELECT status FROM restaurant_tables WHERE id = ?').get(table.id).status, 'OCCUPIED');
    assert.throws(() => tableService.closeSession(tableSession.id, admin.id), /غير مدفوع/);
    posService.settleTableCheck({ orderId: order.orderId, paymentMethod: 'CASH', sessionId: session.id }, admin.id);
    tableService.closeSession(tableSession.id, admin.id);
    assert.equal(db.prepare('SELECT status FROM restaurant_tables WHERE id = ?').get(table.id).status, 'FREE');

    db.close();
});

test('merge open table bills preserves totals and stock while reassigning—not duplicating—KDS tickets', () => {
    const { db, admin } = createDb();
    const posService = new POSService(db);
    const tableService = new TableService(db);
    const productA = seedProduct(db, 'MERGE-A');
    const productB = seedProduct(db, 'MERGE-B');
    const session = posService.openSession({ userId: admin.id, branchId: 1, openingCash: 0 });
    const area = tableService.createArea({ name: 'صالة الدمج' });
    const tableA = tableService.createTable({ areaId: area.id, tableNumber: 'MERGE-T1', seats: 4 });
    const tableB = tableService.createTable({ areaId: area.id, tableNumber: 'MERGE-T2', seats: 4 });
    tableService.openTable(tableA.id, admin.id);
    tableService.openTable(tableB.id, admin.id);
    const orderA = posService.createOrder({
        sessionId: session.id, orderType: 'DINE_IN', paymentMode: 'PAY_LATER', paymentMethod: 'CASH',
        tableId: tableA.id, discountAmount: 10, discountType: 'PERCENTAGE', serviceCharge: 2,
        items: [{ productId: productA, quantity: 2 }]
    }, admin.id);
    const orderB = posService.createOrder({
        sessionId: session.id, orderType: 'DINE_IN', paymentMode: 'PAY_LATER', paymentMethod: 'CASH',
        tableId: tableB.id, discountAmount: 5, discountType: 'FIXED', tipsAmount: 4,
        items: [{ productId: productB, quantity: 1 }]
    }, admin.id);
    const originalA = db.prepare('SELECT total_amount FROM orders WHERE id = ?').get(orderA.orderId).total_amount;
    const originalB = db.prepare('SELECT total_amount FROM orders WHERE id = ?').get(orderB.orderId).total_amount;
    const movementCount = db.prepare("SELECT COUNT(*) as count FROM inventory_movements WHERE quantity < 0").get().count;
    const ticketIds = db.prepare('SELECT id FROM kitchen_tickets ORDER BY id').all().map(row => row.id);

    const merged = posService.mergeOrders({
        targetOrderId: orderA.orderId,
        sourceOrderIds: [orderB.orderId],
        reason: 'جمع الطاولتين'
    }, admin.id);

    assert.equal(merged.totals.total, originalA + originalB);
    assert.equal(db.prepare('SELECT total_amount FROM orders WHERE id = ?').get(orderA.orderId).total_amount, originalA + originalB);
    const historicalSource = db.prepare('SELECT status, payment_status, total_amount, merged_into_order_id FROM orders WHERE id = ?').get(orderB.orderId);
    assert.deepEqual(historicalSource, {
        status: 'VOID', payment_status: 'VOID', total_amount: originalB, merged_into_order_id: orderA.orderId
    });
    assert.equal(db.prepare('SELECT COUNT(*) as count FROM order_lines WHERE order_id = ?').get(orderA.orderId).count, 2);
    assert.equal(db.prepare("SELECT COUNT(*) as count FROM inventory_movements WHERE quantity < 0").get().count, movementCount);
    assert.deepEqual(db.prepare('SELECT id FROM kitchen_tickets ORDER BY id').all().map(row => row.id), ticketIds);
    assert.equal(db.prepare('SELECT COUNT(*) as count FROM kitchen_tickets WHERE order_id = ?').get(orderA.orderId).count, 2);
    assert.equal(db.prepare('SELECT COUNT(*) as count FROM kitchen_tickets WHERE order_id = ?').get(orderB.orderId).count, 0);
    assert.equal(db.prepare('SELECT status FROM restaurant_tables WHERE id = ?').get(tableA.id).status, 'OCCUPIED');
    assert.equal(db.prepare('SELECT status FROM restaurant_tables WHERE id = ?').get(tableB.id).status, 'FREE');

    db.close();
});

test('waste event deducts stock without creating POS sale', () => {
    const { db, admin } = createDb();
    const productId = seedProduct(db, 'WASTE');
    const wasteService = new WasteService(db);
    const before = db.prepare('SELECT quantity_on_hand FROM inventory_stock WHERE product_id = ?').get(productId).quantity_on_hand;

    const result = wasteService.createWaste({
        productId,
        quantity: 3,
        reason: 'تالف أثناء التحضير',
        reasonCode: 'KITCHEN_WASTE'
    }, admin.id);

    const after = db.prepare('SELECT quantity_on_hand FROM inventory_stock WHERE product_id = ?').get(productId).quantity_on_hand;
    assert.equal(after, before - 3);
    assert.ok(result.id);
    assert.equal(db.prepare('SELECT COUNT(*) as count FROM orders').get().count, 0);

    db.close();
});

test('coupon validation rejects expired coupon and usage limit', () => {
    const { db, admin } = createDb();
    const service = new DiscountService(db);
    const expiredRule = service.createRule({
        name: 'Expired',
        type: 'FIXED',
        value: 5,
        endsAt: '2000-01-01T00:00:00.000Z'
    });
    service.createCoupon({ code: 'OLD5', discountRuleId: expiredRule.id });
    assert.throws(() => service.validateCouponForOrder('OLD5', 50), /منتهية|منتهي/);

    const rule = service.createRule({ name: 'Once', type: 'FIXED', value: 5 });
    const coupon = service.createCoupon({ code: 'ONCE5', discountRuleId: rule.id, usageLimit: 1 });
    db.prepare(`
        INSERT INTO pos_sessions (id, user_id, branch_id, start_time, opening_cash, status)
        VALUES ('COUPON-SESSION', ?, 1, datetime('now'), 0, 'OPEN')
    `).run(admin.id);
    db.prepare(`
        INSERT INTO orders (id, session_id, branch_id, order_number, status, total_amount, payment_status)
        VALUES ('ORDER-TEST', 'COUPON-SESSION', 1, 'C-1', 'COMPLETED', 10, 'PAID')
    `).run();
    service.redeemCoupon(coupon.id, 'ORDER-TEST', null, admin.id);
    assert.throws(() => service.validateCouponForOrder('ONCE5', 50), /حد استخدام/);

    db.close();
});
