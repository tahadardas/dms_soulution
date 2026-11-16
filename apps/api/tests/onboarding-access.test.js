const test = require('node:test');
const assert = require('node:assert/strict');
const Fastify = require('fastify');
const jwt = require('jsonwebtoken');

process.env.DMS_DB_PATH = ':memory:';
process.env.NODE_ENV = 'test';

const { getDB, resetDB } = require('../src/database');
const { onboardingRoutes } = require('../src/routes/onboarding.routes');
const { getJwtSecret } = require('../src/config/security');

test('onboarding edit mode rejects a non-manager user before exposing restaurant settings', async () => {
    resetDB();
    const db = getDB();
    const app = Fastify({ logger: false });
    try {
        const cashierId = Number(db.prepare(`
            INSERT INTO users (username, password_hash, role_id, branch_id, is_active, must_change_password, token_version)
            VALUES ('wizard-cashier', 'unused', 'cashier', 1, 1, 0, 0)
        `).run().lastInsertRowid);
        await app.register(onboardingRoutes);
        const token = jwt.sign({
            userId: cashierId,
            username: 'wizard-cashier',
            role: 'cashier',
            branchId: 1,
            mustChangePassword: false,
            tokenVersion: 0
        }, getJwtSecret(), { expiresIn: '5m' });
        const response = await app.inject({
            method: 'GET',
            url: '/onboarding/edit-status',
            headers: { authorization: `Bearer ${token}` }
        });
        assert.equal(response.statusCode, 403);
        assert.match(response.json().message, /Missing permission/);
    } finally {
        await app.close();
        db.close();
        resetDB();
    }
});
