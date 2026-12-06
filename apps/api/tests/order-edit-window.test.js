const test = require('node:test');
const assert = require('node:assert/strict');

process.env.DMS_DB_PATH = ':memory:';

const { initDB } = require('../src/database');
const { POSService } = require('../src/services/pos.service');
const { InventoryService } = require('../src/services/inventoryService');

const setup = () => {
    const db = initDB();
    const admin = db.prepare("SELECT id FROM users WHERE username = 'admin'").get();
    const categoryId = Number(db.prepare("INSERT INTO categories (name, is_active) VALUES ('شاورما', 1)").run().lastInsertRowid);
    const product = (name, sku, price) => Number(db.prepare(`
        INSERT INTO products (name, sku, type, price, cost, stock_quantity, min_stock_level, category_id)
        VALUES (?, ?, 'FINISHED_GOOD', ?, 0, 0, 0, ?)
    `).run(name, sku, price, categoryId).lastInsertRowid);
    const small = product('شاورما عادي', 'EDIT-S', 200);
    const large = product('شاورما كبير', 'EDIT-L', 250);
    const inventory = new InventoryService(db);
    inventory.stockIn({ branchId: 1, productId: small, quantity: 20, unitCost: 0 });
    inventory.stockIn({ branchId: 1, productId: large, quantity: 20, unitCost: 0 });
    const pos = new POSService(db);
    const session = pos.openSession({ userId: admin.id, branchId: 1, openingCash: 0, stationId: 'EDIT-TEST' });
    return { db, admin, pos, inventory, session, small, large };
};

test('an order can be corrected within 20 minutes: old order voided, stock and totals follow the new items', () => {
    const { db, admin, pos, inventory, session, small, large } = setup();
    try {
        const created = pos.createOrder({
            sessionId: session.id, orderType: 'TAKEAWAY', printNow: false,
            items: [{ productId: small, quantity: 3 }]
        }, admin.id);
        assert.equal(created.totalAmount, 600);
        assert.equal(inventory.getStockLevel({ branchId: 1, productId: small }).quantityOnHand, 17);

        const detail = pos.getOrder(created.orderId);
        assert.equal(detail.edit.editable, true);
        assert.equal(detail.edit.windowMinutes, 20);
        assert.ok(detail.edit.remainingSeconds > 19 * 60);

        const edited = pos.editOrder(created.orderId, { items: [{ productId: large, quantity: 3 }], printNow: false }, admin.id);
        assert.equal(edited.replacedOrderId, created.orderId);
        assert.equal(Number(edited.totalAmount), 750);

        const old = db.prepare('SELECT status, payment_status FROM orders WHERE id = ?').get(created.orderId);
        assert.equal(old.status, 'VOID');
        assert.equal(inventory.getStockLevel({ branchId: 1, productId: small }).quantityOnHand, 20);
        assert.equal(inventory.getStockLevel({ branchId: 1, productId: large }).quantityOnHand, 17);
        const fresh = db.prepare('SELECT status, payment_status, total_amount FROM orders WHERE id = ?').get(edited.orderId);
        assert.equal(fresh.status === 'VOID', false);
        assert.equal(fresh.payment_status, 'PAID');
        assert.equal(fresh.total_amount, 750);
        assert.equal(pos.getOrder(created.orderId).edit.editable, false);
    } finally {
        db.close();
    }
});

test('after 20 minutes nobody can edit the order', () => {
    const { db, admin, pos, session, small, large } = setup();
    try {
        const created = pos.createOrder({
            sessionId: session.id, orderType: 'TAKEAWAY', printNow: false,
            items: [{ productId: small, quantity: 1 }]
        }, admin.id);
        db.prepare("UPDATE orders SET created_at = datetime('now', '-21 minutes') WHERE id = ?").run(created.orderId);

        const state = pos.getOrder(created.orderId).edit;
        assert.equal(state.editable, false);
        assert.equal(state.remainingSeconds, 0);
        assert.throws(
            () => pos.editOrder(created.orderId, { items: [{ productId: large, quantity: 1 }], printNow: false }, admin.id),
            /انتهت مهلة تعديل الطلب/
        );
        assert.notEqual(db.prepare('SELECT status FROM orders WHERE id = ?').get(created.orderId).status, 'VOID');
    } finally {
        db.close();
    }
});

test('a failed edit leaves the original order untouched', () => {
    const { db, admin, pos, inventory, session, small } = setup();
    try {
        const created = pos.createOrder({
            sessionId: session.id, orderType: 'TAKEAWAY', printNow: false,
            items: [{ productId: small, quantity: 2 }]
        }, admin.id);
        assert.throws(() => pos.editOrder(created.orderId, { items: [{ productId: 999999, quantity: 1 }], printNow: false }, admin.id));
        assert.notEqual(db.prepare('SELECT status FROM orders WHERE id = ?').get(created.orderId).status, 'VOID');
        assert.equal(inventory.getStockLevel({ branchId: 1, productId: small }).quantityOnHand, 18);
    } finally {
        db.close();
    }
});

test('editing a pending delivery keeps it unpaid, keeps a manual courier commission, and returns a typed result', () => {
    const { db, admin, pos, session, small, large } = setup();
    try {
        const created = pos.createOrder({
            sessionId: session.id, orderType: 'DELIVERY', paymentMode: 'PAY_LATER', printNow: false,
            deliveryPersonName: 'سائق', deliveryPhone: '0999', deliveryAddress: 'شارع 1', deliveryNotes: 'الطابق 2',
            deliveryCommissionType: 'MANUAL', deliveryCommissionAmount: 35,
            items: [{ productId: small, quantity: 2 }]
        }, admin.id);
        const before = db.prepare('SELECT status, payment_status, delivery_status FROM orders WHERE id = ?').get(created.orderId);
        assert.deepEqual({ ...before }, { status: 'PENDING_DELIVERY', payment_status: 'UNPAID', delivery_status: 'OUT_FOR_DELIVERY' });

        const edited = pos.editOrder(created.orderId, { items: [{ productId: large, quantity: 2 }], printNow: false }, admin.id);
        assert.equal(edited.originalOrderId, created.orderId);
        assert.equal(edited.replacementOrderId, edited.orderId);
        assert.equal(edited.replacementOrderNumber, edited.orderNumber);
        assert.equal(edited.orderStatus, 'PENDING_DELIVERY');
        assert.equal(edited.paymentStatus, 'UNPAID');
        assert.equal(edited.deliveryStatus, 'OUT_FOR_DELIVERY');
        assert.equal(Number(edited.totalAmount), 500);

        const fresh = db.prepare(`SELECT delivery_phone, delivery_address, delivery_notes, delivery_commission_amount
                                  FROM orders WHERE id = ?`).get(edited.orderId);
        assert.equal(fresh.delivery_phone, '0999');
        assert.equal(fresh.delivery_address, 'شارع 1');
        assert.equal(fresh.delivery_notes, 'الطابق 2');
        assert.equal(Number(fresh.delivery_commission_amount), 35);
        const payments = db.prepare("SELECT COUNT(*) AS n FROM payments WHERE order_id = ? AND status = 'COMPLETED'").get(edited.orderId);
        assert.equal(payments.n, 0);
        const pending = pos.listPendingDeliveryOrders(session.id);
        const ids = (pending.items || pending).map(o => o.id);
        assert.ok(ids.includes(edited.orderId));
        assert.ok(!ids.includes(created.orderId));
    } finally {
        db.close();
    }
});
