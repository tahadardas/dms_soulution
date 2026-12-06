const test = require('node:test');
const assert = require('node:assert/strict');

process.env.DMS_DB_PATH = ':memory:';
process.env.NODE_ENV = 'test';

const { initDB } = require('../src/database');
const { POSService } = require('../src/services/pos.service');
const { InventoryService } = require('../src/services/inventoryService');

test('POS persists the selected customer and immutable order contact snapshots', () => {
    const db = initDB();
    try {
        const admin = db.prepare("SELECT id FROM users WHERE username = 'admin'").get();
        const customerId = Number(db.prepare(`
            INSERT INTO customers (name, phone, email, address, currency_code, opening_balance)
            VALUES (?, ?, ?, ?, 'SYP', 0)
        `).run('طه الأحمد', '0991111111', 'taha@example.test', 'دمشق - المزة').lastInsertRowid);
        const productId = Number(db.prepare(`
            INSERT INTO products (name, sku, type, price, cost, stock_quantity, min_stock_level, is_active)
            VALUES ('وجبة اختبار', 'CUSTOMER-SNAPSHOT-1', 'FINISHED_GOOD', 1000, 400, 100, 0, 1)
        `).run().lastInsertRowid);
        new InventoryService(db).stockIn({
            branchId: 1,
            productId,
            quantity: 100,
            unitCost: 400,
            referenceId: 'CUSTOMER-SNAPSHOT-OPENING'
        });
        const pos = new POSService(db);
        const session = pos.openSession({ userId: admin.id, branchId: 1, openingCash: 0, stationId: 'CUSTOMER-SNAPSHOT' });

        const result = pos.createOrder({
            sessionId: session.id,
            items: [{ productId, quantity: 1 }],
            orderType: 'TAKEAWAY',
            paymentMode: 'PAY_NOW',
            paymentMethod: 'CASH',
            customerId,
            customerName: 'طه الأحمد',
            customerPhone: '0999999999'
        }, admin.id);

        const stored = db.prepare(`
            SELECT customer_id, customer_name_snapshot, customer_phone_snapshot
            FROM orders WHERE id = ?
        `).get(result.orderId);
        assert.equal(stored.customer_id, customerId);
        assert.equal(stored.customer_name_snapshot, 'طه الأحمد');
        assert.equal(stored.customer_phone_snapshot, '0999999999');
        assert.equal(db.prepare('SELECT phone FROM customers WHERE id = ?').get(customerId).phone, '0991111111');

        db.prepare("UPDATE customers SET name = 'اسم معدل', phone = '0988888888' WHERE id = ?").run(customerId);
        const unchanged = db.prepare(`
            SELECT customer_name_snapshot, customer_phone_snapshot FROM orders WHERE id = ?
        `).get(result.orderId);
        assert.deepEqual(unchanged, {
            customer_name_snapshot: 'طه الأحمد',
            customer_phone_snapshot: '0999999999'
        });
    } finally {
        db.close();
    }
});

test('POS separates customer deliveryPhone from deliveryCourierPhone across storage, pending list, and WhatsApp', () => {
    const { WhatsAppManualService } = require('../src/services/whatsappManualService');
    const db = initDB();
    try {
        const admin = db.prepare("SELECT id FROM users WHERE username = 'admin'").get();
        db.prepare(`
            INSERT INTO settings (key, value, version)
            VALUES ('pos', ?, 1)
            ON CONFLICT(key) DO UPDATE SET value = excluded.value
        `).run(JSON.stringify({ whatsappManualEnabled: true, whatsappDefaultCountryCode: '963' }));
        const courierId = Number(db.prepare(`
            INSERT INTO delivery_couriers (name, phone, is_active, commission_enabled, commission_type, commission_value)
            VALUES ('أحمد السائق', '0944112233', 1, 0, 'NONE', 0)
        `).run().lastInsertRowid);
        const productId = Number(db.prepare(`
            INSERT INTO products (name, sku, type, price, cost, stock_quantity, min_stock_level, is_active)
            VALUES ('طلب توصيل', 'COURIER-SEP-1', 'SERVICE', 500, 100, 0, 0, 1)
        `).run().lastInsertRowid);

        const pos = new POSService(db);
        const session = pos.openSession({ userId: admin.id, branchId: 1, openingCash: 0, stationId: 'COURIER-SEP' });
        const order = pos.createOrder({
            sessionId: session.id,
            items: [{ productId, quantity: 1 }],
            orderType: 'DELIVERY',
            paymentMode: 'PAY_LATER',
            paymentMethod: 'CASH',
            customerName: 'سارة العميلة',
            customerPhone: '0991234567',
            deliveryPhone: '0991234567',
            deliveryAddress: 'دمشق - المالكي',
            deliveryCourierId: courierId,
            deliveryPersonName: 'أحمد السائق',
            deliveryCourierPhone: '0944112233'
        }, admin.id);

        const row = db.prepare(`
            SELECT customer_phone_snapshot, delivery_phone, delivery_courier_phone
            FROM orders WHERE id = ?
        `).get(order.orderId);
        assert.equal(row.customer_phone_snapshot, '0991234567');
        assert.equal(row.delivery_phone, '0991234567');
        assert.equal(row.delivery_courier_phone, '0944112233');

        const pending = pos.listPendingDeliveryOrders({ branchId: 1 });
        const listed = pending.items.find(i => i.id === order.orderId);
        assert.ok(listed);
        assert.equal(listed.delivery_phone, '0991234567');
        assert.equal(listed.delivery_courier_phone, '0944112233');

        const wa = new WhatsAppManualService(db).getManualLink(order.orderId, {
            userId: admin.id,
            roleId: 'admin',
            branchId: 1
        });
        assert.equal(wa.phone, '963991234567');
        assert.ok(!wa.phone.includes('944112233'));
    } finally {
        db.close();
    }
});
