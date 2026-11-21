const test = require('node:test');
const assert = require('node:assert/strict');
const Fastify = require('fastify');
const jwt = require('jsonwebtoken');

process.env.DMS_DB_PATH = ':memory:';
process.env.NODE_ENV = 'test';

const { initDB, getDB, resetDB } = require('../src/database');
const { WhatsAppManualService, normalizeWhatsAppPhone } = require('../src/services/whatsappManualService');
const { notificationRoutes } = require('../src/routes/notification.routes');
const { registerErrorHandling } = require('../src/errors/errorContract');
const { getJwtSecret } = require('../src/config/security');

test('manual WhatsApp confirmation is opt-in, branch-scoped, Arabic-safe, and never claims delivery', () => {
    const db = initDB();
    try {
        const admin = db.prepare("SELECT id FROM users WHERE username = 'admin'").get();
        const branchTwo = Number(db.prepare("INSERT INTO branches (name) VALUES ('فرع ثانٍ')").run().lastInsertRowid);
        const cashierId = Number(db.prepare(`
            INSERT INTO users (username, password_hash, role_id, branch_id)
            VALUES ('whatsapp-cashier', 'unused-test-hash', 'cashier', 1)
        `).run().lastInsertRowid);
        db.prepare(`
            INSERT INTO pos_sessions (id, user_id, branch_id, start_time, opening_cash, status, station_id)
            VALUES ('WA-SESSION', ?, 1, datetime('now'), 0, 'OPEN', 'WA-STATION')
        `).run(cashierId);
        db.prepare(`
            INSERT INTO orders (
                id, session_id, branch_id, order_number, status, total_amount,
                payment_method, order_type, payment_status,
                customer_name_snapshot, customer_phone_snapshot
            ) VALUES (
                'WA-ORDER', 'WA-SESSION', 1, 'BR1-20261121-000001', 'COMPLETED', 50000,
                'CASH', 'TAKEAWAY', 'PAID', 'طه العلي', '٠٩٩٩-١٢٣-٤٥٦'
            )
        `).run();

        const service = new WhatsAppManualService(db);
        assert.throws(
            () => service.getManualLink('WA-ORDER', { userId: cashierId, roleId: 'cashier', branchId: 1 }),
            error => error.code === 'WHATSAPP_DISABLED' && error.statusCode === 409
        );
        assert.equal(db.prepare("SELECT COUNT(*) AS count FROM orders WHERE id = 'WA-ORDER'").get().count, 1);

        const posRow = db.prepare("SELECT value FROM settings WHERE key = 'pos'").get();
        const pos = JSON.parse(posRow.value);
        pos.whatsappManualEnabled = true;
        pos.whatsappDefaultCountryCode = '963';
        pos.whatsappConfirmationTemplate = 'مرحباً {{customer_name}} - {{business_name}} - {{order_number}}';
        db.prepare("UPDATE settings SET value = ? WHERE key = 'pos'").run(JSON.stringify(pos));

        const result = service.getManualLink('WA-ORDER', { userId: cashierId, roleId: 'cashier', branchId: 1 });
        assert.equal(result.phone, '963999123456');
        assert.equal(result.deliveryState, 'NOT_SENT');
        assert.match(result.url, /^https:\/\/wa\.me\/963999123456\?text=/);
        assert.match(decodeURIComponent(result.url), /طه العلي/);
        assert.match(decodeURIComponent(result.url), /BR1-20261121-000001/);

        assert.throws(
            () => service.getManualLink('WA-ORDER', { userId: admin.id + 999, roleId: 'cashier', branchId: branchTwo }),
            error => error.code === 'ORDER_BRANCH_FORBIDDEN' && error.statusCode === 403
        );
        assert.equal(normalizeWhatsAppPhone('00963 999 123 456', '963'), '963999123456');
    } finally {
        db.close();
    }
});

test('manual WhatsApp endpoint requires authentication and returns the server-built link', async () => {
    resetDB();
    const db = getDB();
    const app = Fastify();
    registerErrorHandling(app);
    await app.register(notificationRoutes);
    try {
        const admin = db.prepare("SELECT id, role_id, branch_id, token_version FROM users WHERE username = 'admin'").get();
        db.prepare('UPDATE users SET must_change_password = 0 WHERE id = ?').run(admin.id);
        const sessionId = 'WA-ROUTE-SESSION';
        db.prepare(`
            INSERT INTO pos_sessions (id, user_id, branch_id, start_time, opening_cash, status, station_id)
            VALUES (?, ?, 1, datetime('now'), 0, 'OPEN', 'WA-ROUTE-STATION')
        `).run(sessionId, admin.id);
        db.prepare(`
            INSERT INTO orders (
                id, session_id, branch_id, order_number, status, total_amount,
                payment_method, order_type, payment_status, customer_phone_snapshot
            ) VALUES ('WA-ROUTE-ORDER', ?, 1, 'WA-2', 'COMPLETED', 1, 'CASH', 'TAKEAWAY', 'PAID', '0999123456')
        `).run(sessionId);
        const posRow = db.prepare("SELECT value FROM settings WHERE key = 'pos'").get();
        const pos = JSON.parse(posRow.value);
        pos.whatsappManualEnabled = true;
        db.prepare("UPDATE settings SET value = ? WHERE key = 'pos'").run(JSON.stringify(pos));

        const unauthorized = await app.inject({ method: 'GET', url: '/notifications/whatsapp/manual-link/WA-ROUTE-ORDER' });
        assert.equal(unauthorized.statusCode, 401);

        const token = jwt.sign({
            userId: admin.id,
            username: 'admin',
            role: admin.role_id,
            branchId: admin.branch_id,
            tokenVersion: Number(admin.token_version || 0)
        }, getJwtSecret());
        const response = await app.inject({
            method: 'GET',
            url: '/notifications/whatsapp/manual-link/WA-ROUTE-ORDER',
            headers: { authorization: `Bearer ${token}` }
        });
        assert.equal(response.statusCode, 200, response.body);
        assert.equal(response.json().deliveryState, 'NOT_SENT');
        assert.match(response.json().url, /^https:\/\/wa\.me\//);
    } finally {
        await app.close();
        resetDB();
    }
});
