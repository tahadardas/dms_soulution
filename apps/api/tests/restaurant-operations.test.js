const test = require('node:test');
const assert = require('node:assert/strict');

process.env.DMS_DB_PATH = ':memory:';

const { initDB } = require('../src/database');
const { POSService } = require('../src/services/pos.service');
const { InventoryService } = require('../src/services/inventoryService');
const { WasteService } = require('../src/services/waste.service');
const { DiscountService } = require('../src/services/discount.service');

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

test('split bill does not create duplicate inventory deduction', () => {
    const { db, admin } = createDb();
    const posService = new POSService(db);
    const productId = seedProduct(db, 'SPLIT');
    const session = posService.openSession({ userId: admin.id, branchId: 1, openingCash: 0 });
    const order = posService.createOrder({
        sessionId: session.id,
        orderType: 'TAKEAWAY',
        items: [{ productId, quantity: 2 }]
    }, admin.id);
    db.prepare("UPDATE orders SET payment_status = 'UNPAID' WHERE id = ?").run(order.orderId);
    const line = db.prepare('SELECT id FROM order_lines WHERE order_id = ?').get(order.orderId);
    const beforeMovements = db.prepare("SELECT COUNT(*) as count FROM inventory_movements WHERE reference_id = ? AND quantity < 0").get(order.orderId).count;

    const split = posService.splitOrder({
        orderId: order.orderId,
        lines: [{ orderLineId: line.id, quantity: 1 }],
        reason: 'اختبار تقسيم'
    }, admin.id);

    assert.ok(split.orderId);
    const afterMovements = db.prepare("SELECT COUNT(*) as count FROM inventory_movements WHERE reference_id = ? AND quantity < 0").get(order.orderId).count;
    assert.equal(afterMovements, beforeMovements);
    assert.equal(db.prepare('SELECT COUNT(*) as count FROM order_lines WHERE order_id = ?').get(split.orderId).count, 1);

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
