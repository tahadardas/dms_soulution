const test = require('node:test');
const assert = require('node:assert/strict');
const Fastify = require('fastify');
const jwt = require('jsonwebtoken');

process.env.DMS_DB_PATH = ':memory:';
process.env.NODE_ENV = 'test';

const { getDB, resetDB } = require('../src/database');
const { settingsRoutes } = require('../src/routes/settings.routes');
const { PermissionService } = require('../src/services/permissionService');
const { registerErrorHandling } = require('../src/errors/errorContract');
const { getJwtSecret } = require('../src/config/security');
const { PERMISSIONS } = require('../src/config/permissions');

test('printer manager can update printing only and cannot mutate accounting, inventory, or POS settings', async () => {
    resetDB();
    const db = getDB();
    const userId = Number(db.prepare(`
        INSERT INTO users (username, password_hash, role_id, branch_id, is_active, must_change_password, token_version)
        VALUES ('printer-manager-scope', 'unused', 'cashier', 1, 1, 0, 0)
    `).run().lastInsertRowid);
    new PermissionService(db).replaceWithExactPermissions(userId, 'cashier', [PERMISSIONS.SET_MANAGE_PRINTERS]);
    const user = db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
    const token = jwt.sign({
        userId,
        username: user.username,
        role: user.role_id,
        branchId: user.branch_id,
        mustChangePassword: false,
        tokenVersion: Number(user.token_version || 0)
    }, getJwtSecret(), { expiresIn: '5m' });
    const headers = { authorization: `Bearer ${token}` };
    const app = Fastify({ logger: false });
    registerErrorHandling(app);
    await app.register(settingsRoutes);
    try {
        const visible = await app.inject({ method: 'GET', url: '/settings', headers });
        assert.equal(visible.statusCode, 200, visible.body);
        assert.deepEqual(Object.keys(visible.json()).sort(), ['accounting', 'business', 'navigation', 'printing', 'theme']);

        const currentPrinting = (await app.inject({ method: 'GET', url: '/settings/printing', headers })).json();
        const updatePrinting = await app.inject({
            method: 'PUT',
            url: '/settings/printing',
            headers,
            payload: currentPrinting
        });
        assert.equal(updatePrinting.statusCode, 200, updatePrinting.body);

        for (const category of ['accounting', 'inventory', 'pos']) {
            const before = db.prepare('SELECT value, version FROM settings WHERE key = ?').get(category);
            const denied = await app.inject({
                method: 'PUT',
                url: `/settings/${category}`,
                headers,
                payload: {}
            });
            assert.equal(denied.statusCode, 403, `${category}: ${denied.body}`);
            assert.equal(denied.json().code, 'SETTINGS_CATEGORY_FORBIDDEN');
            assert.deepEqual(db.prepare('SELECT value, version FROM settings WHERE key = ?').get(category), before);
        }

        const printingHistory = await app.inject({ method: 'GET', url: '/settings/printing/history', headers });
        assert.equal(printingHistory.statusCode, 200, printingHistory.body);
        const accountingHistory = await app.inject({ method: 'GET', url: '/settings/accounting/history', headers });
        assert.equal(accountingHistory.statusCode, 403);
    } finally {
        await app.close();
        db.close();
        resetDB();
    }
});
