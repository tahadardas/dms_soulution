const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');

process.env.DMS_DB_PATH = ':memory:';

const { initDB } = require('../src/database');
const { POSService } = require('../src/services/pos.service');
const { InventoryService } = require('../src/services/inventoryService');

const setup = () => {
    const db = initDB();
    const admin = db.prepare("SELECT id FROM users WHERE username = 'admin'").get();
    const categoryId = Number(db.prepare("INSERT INTO categories (name, is_active) VALUES ('عام', 1)").run().lastInsertRowid);
    const product = (name, sku, price) => Number(db.prepare(`
        INSERT INTO products (name, sku, type, price, cost, stock_quantity, min_stock_level, category_id)
        VALUES (?, ?, 'FINISHED_GOOD', ?, 0, 0, 0, ?)
    `).run(name, sku, price, categoryId).lastInsertRowid);
    const a = product('صنف أ', 'EI-A', 100);
    const b = product('صنف ب', 'EI-B', 40);
    const inventory = new InventoryService(db);
    inventory.stockIn({ branchId: 1, productId: a, quantity: 100, unitCost: 0 });
    inventory.stockIn({ branchId: 1, productId: b, quantity: 100, unitCost: 0 });
    const pos = new POSService(db);
    const session = pos.openSession({ userId: admin.id, branchId: 1, openingCash: 0, stationId: 'EI-TEST' });
    return { db, admin, pos, session, a, b };
};
const lineOf = (db, orderId) => db.prepare('SELECT id, product_id, quantity, unit_price FROM order_lines WHERE order_id = ? ORDER BY id').all(orderId);
const rejectedWith = (fn, reason) => {
    assert.throws(fn, (err) => err?.details?.reason === reason || new RegExp(reason).test(String(err?.message)),
        `expected rejection with reason ${reason}`);
};
const closed = (fn) => { const ctx = setup(); try { return fn(ctx); } finally { ctx.db.close(); } };

test('editing keeps the historical price of an existing line; a new line uses the current price', () => closed(({ db, admin, pos, session, a, b }) => {
    const created = pos.createOrder({ sessionId: session.id, orderType: 'TAKEAWAY', printNow: false, items: [{ productId: a, quantity: 2 }] }, admin.id);
    const original = lineOf(db, created.orderId)[0];
    db.prepare('UPDATE products SET price = 150 WHERE id = ?').run(a);
    const edited = pos.editOrder(created.orderId, {
        printNow: false,
        items: [
            { productId: a, quantity: 3, originalLineId: original.id },
            { productId: b, quantity: 1, originalLineId: null }
        ]
    }, admin.id);
    const lines = lineOf(db, edited.orderId);
    assert.equal(lines.find(l => l.product_id === a).unit_price, 100);
    assert.equal(lines.find(l => l.product_id === b).unit_price, 40);
    assert.equal(edited.totalAmount, 340);
    // A brand-new sale still uses the new catalogue price.
    const fresh = pos.createOrder({ sessionId: session.id, orderType: 'TAKEAWAY', printNow: false, items: [{ productId: a, quantity: 1 }] }, admin.id);
    assert.equal(fresh.totalAmount, 150);
}));

test('legacy clients without line ids still keep the original price', () => closed(({ db, admin, pos, session, a }) => {
    const created = pos.createOrder({ sessionId: session.id, orderType: 'TAKEAWAY', printNow: false, items: [{ productId: a, quantity: 1 }] }, admin.id);
    db.prepare('UPDATE products SET price = 999 WHERE id = ?').run(a);
    const edited = pos.editOrder(created.orderId, { printNow: false, items: [{ productId: a, quantity: 2 }] }, admin.id);
    assert.equal(edited.totalAmount, 200);
}));

test('an original line id from another order is rejected and nothing changes', () => closed(({ db, admin, pos, session, a }) => {
    const first = pos.createOrder({ sessionId: session.id, orderType: 'TAKEAWAY', printNow: false, items: [{ productId: a, quantity: 1 }] }, admin.id);
    const second = pos.createOrder({ sessionId: session.id, orderType: 'TAKEAWAY', printNow: false, items: [{ productId: a, quantity: 1 }] }, admin.id);
    const foreign = lineOf(db, second.orderId)[0];
    assert.throws(() => pos.editOrder(first.orderId, { printNow: false, items: [{ productId: a, quantity: 1, originalLineId: foreign.id }] }, admin.id), /original_line_not_in_order|VALIDATION/i);
    assert.notEqual(db.prepare('SELECT status FROM orders WHERE id = ?').get(first.orderId).status, 'VOID');
}));

test('a fixed discount is kept, a percentage discount is re-applied to the new total', () => closed(({ db, admin, pos, session, a }) => {
    const fixed = pos.createOrder({ sessionId: session.id, orderType: 'TAKEAWAY', printNow: false, discountAmount: 20, discountType: 'FIXED', items: [{ productId: a, quantity: 2 }] }, admin.id);
    assert.equal(fixed.totalAmount, 180);
    assert.equal(pos.getOrder(fixed.orderId).edit.editable, true);
    const fixedEdit = pos.editOrder(fixed.orderId, { printNow: false, items: [{ productId: a, quantity: 3 }] }, admin.id);
    assert.equal(fixedEdit.totalAmount, 280);
    assert.equal(db.prepare('SELECT discount_amount FROM orders WHERE id = ?').get(fixedEdit.orderId).discount_amount, 20);

    const pct = pos.createOrder({ sessionId: session.id, orderType: 'TAKEAWAY', printNow: false, discountAmount: 10, discountType: 'PERCENTAGE', items: [{ productId: a, quantity: 2 }] }, admin.id);
    assert.equal(pct.totalAmount, 180);
    const pctEdit = pos.editOrder(pct.orderId, { printNow: false, items: [{ productId: a, quantity: 4 }] }, admin.id);
    assert.equal(pctEdit.totalAmount, 360);
    assert.equal(db.prepare('SELECT discount_amount FROM orders WHERE id = ?').get(pctEdit.orderId).discount_amount, 40);
}));

test('a legacy percentage discount without its stored rate is not guessed', () => closed(({ db, admin, pos, session, a }) => {
    const pct = pos.createOrder({ sessionId: session.id, orderType: 'TAKEAWAY', printNow: false, discountAmount: 10, discountType: 'PERCENTAGE', items: [{ productId: a, quantity: 2 }] }, admin.id);
    db.prepare('UPDATE orders SET discount_input_value = NULL WHERE id = ?').run(pct.orderId);
    const state = pos.getOrder(pct.orderId).edit;
    assert.equal(state.editable, false);
    assert.match(state.reason, /نسبة|نسبي/);
    assert.throws(() => pos.editOrder(pct.orderId, { printNow: false, items: [{ productId: a, quantity: 3 }] }, admin.id));
    assert.notEqual(db.prepare('SELECT status FROM orders WHERE id = ?').get(pct.orderId).status, 'VOID');
}));

test('editing a coupon order moves the redemption instead of redeeming twice', () => closed(({ db, admin, pos, session, a }) => {
    const ruleId = Number(db.prepare("INSERT INTO discount_rules (name, type, value, min_order_amount) VALUES ('r', 'FIXED', 15, 0)").run().lastInsertRowid);
    const couponId = Number(db.prepare("INSERT INTO coupons (code, discount_rule_id, usage_limit) VALUES ('ONCE', ?, 1)").run(ruleId).lastInsertRowid);
    db.exec(`UPDATE orders SET id = id WHERE 0`);
    // Build an order the way a coupon sale leaves it.
    const created = pos.createOrder({ sessionId: session.id, orderType: 'TAKEAWAY', printNow: false, items: [{ productId: a, quantity: 2 }] }, admin.id);
    db.prepare('UPDATE orders SET discount_amount = 15, discount_type = ?, total_amount = 185, coupon_id = ?, coupon_code = ?, discount_rule_id = ? WHERE id = ?')
        .run('FIXED', couponId, 'ONCE', ruleId, created.orderId);
    db.prepare('UPDATE coupons SET used_count = 1 WHERE id = ?').run(couponId);
    db.prepare('INSERT INTO coupon_redemptions (coupon_id, order_id, used_by) VALUES (?, ?, ?)').run(couponId, created.orderId, admin.id);

    const edited = pos.editOrder(created.orderId, { printNow: false, items: [{ productId: a, quantity: 3 }] }, admin.id);
    assert.equal(db.prepare('SELECT used_count FROM coupons WHERE id = ?').get(couponId).used_count, 1);
    const redemptions = db.prepare('SELECT order_id FROM coupon_redemptions WHERE coupon_id = ?').all(couponId);
    assert.equal(redemptions.length, 1);
    assert.equal(redemptions[0].order_id, edited.orderId);
    assert.equal(db.prepare('SELECT coupon_code FROM orders WHERE id = ?').get(edited.orderId).coupon_code, 'ONCE');
    assert.equal(edited.totalAmount, 285);
}));

const courier = (db, type, value) => Number(db.prepare(`
    INSERT INTO delivery_couriers (name, phone, is_active, commission_enabled, commission_type, commission_value)
    VALUES ('سائق', '0911', 1, 1, ?, ?)
`).run(type, value).lastInsertRowid);

test('courier commission: fixed stays fixed, percentage is recomputed, zero stays zero', () => closed(({ db, admin, pos, session, a }) => {
    const fixedCourier = courier(db, 'FIXED_PER_ORDER', 7);
    const fixed = pos.createOrder({ sessionId: session.id, orderType: 'DELIVERY', paymentMode: 'PAY_LATER', printNow: false, deliveryCourierId: fixedCourier, deliveryCommissionType: 'FIXED_PER_ORDER', deliveryPhone: '1', deliveryAddress: 'x', items: [{ productId: a, quantity: 1 }] }, admin.id);
    assert.equal(db.prepare('SELECT delivery_commission_amount FROM orders WHERE id = ?').get(fixed.orderId).delivery_commission_amount, 7);
    db.prepare('UPDATE delivery_couriers SET commission_value = 99 WHERE id = ?').run(fixedCourier);
    const fixedEdit = pos.editOrder(fixed.orderId, { printNow: false, items: [{ productId: a, quantity: 2 }] }, admin.id);
    assert.equal(db.prepare('SELECT delivery_commission_amount FROM orders WHERE id = ?').get(fixedEdit.orderId).delivery_commission_amount, 7);

    const pctCourier = courier(db, 'PERCENT_OF_ORDER', 10);
    const pct = pos.createOrder({ sessionId: session.id, orderType: 'DELIVERY', paymentMode: 'PAY_LATER', printNow: false, deliveryCourierId: pctCourier, deliveryCommissionType: 'PERCENT_OF_ORDER', deliveryPhone: '1', deliveryAddress: 'x', items: [{ productId: a, quantity: 1 }] }, admin.id);
    assert.equal(db.prepare('SELECT delivery_commission_amount FROM orders WHERE id = ?').get(pct.orderId).delivery_commission_amount, 10);
    db.prepare('UPDATE delivery_couriers SET commission_value = 50 WHERE id = ?').run(pctCourier);
    const pctEdit = pos.editOrder(pct.orderId, { printNow: false, items: [{ productId: a, quantity: 3 }] }, admin.id);
    assert.equal(db.prepare('SELECT delivery_commission_amount FROM orders WHERE id = ?').get(pctEdit.orderId).delivery_commission_amount, 30);

    const zero = pos.createOrder({ sessionId: session.id, orderType: 'DELIVERY', paymentMode: 'PAY_LATER', printNow: false, deliveryCourierId: pctCourier, deliveryCommissionType: 'MANUAL', deliveryCommissionAmount: 0, deliveryPhone: '1', deliveryAddress: 'x', items: [{ productId: a, quantity: 1 }] }, admin.id);
    const zeroEdit = pos.editOrder(zero.orderId, { printNow: false, items: [{ productId: a, quantity: 2 }] }, admin.id);
    assert.equal(db.prepare('SELECT delivery_commission_amount FROM orders WHERE id = ?').get(zeroEdit.orderId).delivery_commission_amount, 0);
}));

test('a percentage commission whose rate was never stored needs an explicit amount', () => closed(({ db, admin, pos, session, a }) => {
    const pctCourier = courier(db, 'PERCENT_OF_ORDER', 10);
    const created = pos.createOrder({ sessionId: session.id, orderType: 'DELIVERY', paymentMode: 'PAY_LATER', printNow: false, deliveryCourierId: pctCourier, deliveryCommissionType: 'PERCENT_OF_ORDER', deliveryPhone: '1', deliveryAddress: 'x', items: [{ productId: a, quantity: 1 }] }, admin.id);
    db.prepare('UPDATE orders SET delivery_commission_value = NULL WHERE id = ?').run(created.orderId);
    rejectedWith(() => pos.editOrder(created.orderId, { printNow: false, items: [{ productId: a, quantity: 2 }] }, admin.id), 'commission_policy_unknown');
    assert.notEqual(db.prepare('SELECT status FROM orders WHERE id = ?').get(created.orderId).status, 'VOID');
    const edited = pos.editOrder(created.orderId, { printNow: false, deliveryCommissionAmount: 12, items: [{ productId: a, quantity: 2 }] }, admin.id);
    assert.equal(db.prepare('SELECT delivery_commission_amount FROM orders WHERE id = ?').get(edited.orderId).delivery_commission_amount, 12);
}));

test('repeating an edit with the same operation id returns the first replacement and creates nothing new', () => closed(({ db, admin, pos, session, a }) => {
    const created = pos.createOrder({ sessionId: session.id, orderType: 'TAKEAWAY', printNow: false, items: [{ productId: a, quantity: 1 }] }, admin.id);
    const clientOperationUuid = randomUUID();
    const input = { printNow: false, clientOperationUuid, items: [{ productId: a, quantity: 2 }] };
    const first = pos.editOrder(created.orderId, input, admin.id);
    const again = pos.editOrder(created.orderId, input, admin.id);
    assert.equal(again.replacementOrderId, first.replacementOrderId);
    assert.equal(again.idempotent, true);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM orders WHERE status <> 'VOID'").get().n, 1);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM order_notes WHERE content LIKE 'طلب معدَّل%'").get().n, 1);
    // The same id with a different payload is refused.
    assert.throws(() => pos.editOrder(created.orderId, { ...input, items: [{ productId: a, quantity: 5 }] }, admin.id));
}));

test('an edit based on a stale view of the order is refused', () => closed(({ db, admin, pos, session, a }) => {
    const created = pos.createOrder({ sessionId: session.id, orderType: 'TAKEAWAY', printNow: false, items: [{ productId: a, quantity: 1 }] }, admin.id);
    rejectedWith(() => pos.editOrder(created.orderId, { printNow: false, expectedTotalAmount: 999, items: [{ productId: a, quantity: 2 }] }, admin.id), 'order_changed_since_opened');
    assert.notEqual(db.prepare('SELECT status FROM orders WHERE id = ?').get(created.orderId).status, 'VOID');
}));

test('a prepaid delivery is paid but still out for delivery; handover changes only fulfilment', () => closed(({ db, admin, pos, session, a }) => {
    const created = pos.createOrder({ sessionId: session.id, orderType: 'DELIVERY', paymentMode: 'PAY_NOW', paymentMethod: 'CASH', printNow: false, deliveryPersonName: 'سائق', deliveryPhone: '1', deliveryAddress: 'x', items: [{ productId: a, quantity: 1 }] }, admin.id);
    const row = db.prepare('SELECT status, payment_status, delivery_status FROM orders WHERE id = ?').get(created.orderId);
    assert.deepEqual({ ...row }, { status: 'COMPLETED', payment_status: 'PAID', delivery_status: 'OUT_FOR_DELIVERY' });
    assert.equal((pos.listPendingDeliveryOrders({ sessionId: session.id }).items || []).length, 0);
    assert.deepEqual(pos.listAwaitingDeliveryOrders({ sessionId: session.id }).items.map(o => o.id), [created.orderId]);

    const counts = () => ({
        payments: db.prepare('SELECT COUNT(*) AS n FROM payments WHERE order_id = ?').get(created.orderId).n,
        journals: db.prepare('SELECT COUNT(*) AS n FROM journal_entries').get().n,
        stock: db.prepare('SELECT COUNT(*) AS n FROM inventory_movements').get().n
    });
    const before = counts();
    const done = pos.confirmDeliveryHandover(created.orderId, admin.id);
    assert.equal(done.alreadyDelivered, false);
    assert.equal(pos.confirmDeliveryHandover(created.orderId, admin.id).alreadyDelivered, true);
    assert.deepEqual(counts(), before);
    assert.equal(db.prepare('SELECT delivery_status FROM orders WHERE id = ?').get(created.orderId).delivery_status, 'DELIVERED');
    assert.equal(pos.listAwaitingDeliveryOrders({ sessionId: session.id }).items.length, 0);
}));

test('an unpaid delivery cannot be handed over as prepaid, and credit conflicts with a deferred delivery', () => closed(({ admin, pos, session, a, db }) => {
    const pending = pos.createOrder({ sessionId: session.id, orderType: 'DELIVERY', paymentMode: 'PAY_LATER', printNow: false, deliveryPersonName: 'سائق', deliveryPhone: '1', deliveryAddress: 'x', items: [{ productId: a, quantity: 1 }] }, admin.id);
    rejectedWith(() => pos.confirmDeliveryHandover(pending.orderId, admin.id), 'handover_requires_paid_delivery');
    const customerId = Number(db.prepare("INSERT INTO customers (name, phone) VALUES ('ز', '1')").run().lastInsertRowid);
    rejectedWith(() => pos.createOrder({ sessionId: session.id, orderType: 'DELIVERY', paymentMode: 'PAY_LATER', paymentMethod: 'CREDIT', customerId, printNow: false, deliveryPersonName: 'سائق', deliveryPhone: '1', deliveryAddress: 'x', items: [{ productId: a, quantity: 1 }] }, admin.id), 'credit_conflicts_with_deferred_order');
}));

test('migration 0080 adds the snapshot columns to an existing orders table, keeps its rows and is repeatable', () => {
    const Database = require('better-sqlite3');
    const { migration } = require('../src/db/migrations/0080_order_edit_snapshots');
    const db = new Database(':memory:');
    try {
        db.exec("CREATE TABLE orders (id TEXT PRIMARY KEY, total_amount REAL); INSERT INTO orders VALUES ('o1', 12.5);");
        migration.up(db);
        migration.up(db);
        const cols = db.prepare('PRAGMA table_info(orders)').all().map(c => c.name);
        assert.ok(cols.includes('discount_input_value'));
        assert.ok(cols.includes('delivery_commission_value'));
        const row = db.prepare('SELECT * FROM orders WHERE id = ?').get('o1');
        assert.equal(row.total_amount, 12.5);
        assert.equal(row.discount_input_value, null);
        assert.equal(row.delivery_commission_value, null);
    } finally {
        db.close();
    }
});
