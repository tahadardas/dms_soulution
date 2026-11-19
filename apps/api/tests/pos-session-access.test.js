const test = require('node:test');
const assert = require('node:assert/strict');
const Fastify = require('fastify');
const jwt = require('jsonwebtoken');

process.env.DMS_DB_PATH = ':memory:';
process.env.NODE_ENV = 'test';

const { getDB, resetDB } = require('../src/database');
const { POSService } = require('../src/services/pos.service');
const { posRoutes } = require('../src/routes/pos.routes');
const { registerErrorHandling } = require('../src/errors/errorContract');
const { getJwtSecret } = require('../src/config/security');

const tokenFor = (user) => jwt.sign({
    userId: user.id,
    username: user.username,
    role: user.role_id,
    branchId: user.branch_id,
    mustChangePassword: false,
    tokenVersion: Number(user.token_version || 0)
}, getJwtSecret(), { expiresIn: '5m' });

test('POS session API enforces ownership, branch scope, and explicit all-session permission', async () => {
    resetDB();
    const db = getDB();
    const pos = new POSService(db);
    const insertUser = db.prepare(`
        INSERT INTO users (username, password_hash, role_id, branch_id, is_active, must_change_password, token_version)
        VALUES (?, 'unused', ?, ?, 1, 0, 0)
    `);
    const cashierAId = Number(insertUser.run('scope-cashier-a', 'cashier', 1).lastInsertRowid);
    const cashierBId = Number(insertUser.run('scope-cashier-b', 'cashier', 1).lastInsertRowid);
    const supervisorId = Number(insertUser.run('scope-supervisor', 'supervisor', 1).lastInsertRowid);
    const branch2 = Number(db.prepare("INSERT INTO branches (name) VALUES ('Branch 2')").run().lastInsertRowid);
    const cashierOtherBranchId = Number(insertUser.run('scope-cashier-branch-2', 'cashier', branch2).lastInsertRowid);

    const sessionA = pos.openSession({ userId: cashierAId, branchId: 1, openingCash: 10, stationId: 'SCOPE-A' });
    const sessionB = pos.openSession({ userId: cashierBId, branchId: 1, openingCash: 20, stationId: 'SCOPE-B' });
    pos.openSession({ userId: cashierOtherBranchId, branchId: branch2, openingCash: 30, stationId: 'SCOPE-C' });

    const cashierA = db.prepare('SELECT * FROM users WHERE id = ?').get(cashierAId);
    const supervisor = db.prepare('SELECT * FROM users WHERE id = ?').get(supervisorId);
    const cashierHeaders = { authorization: `Bearer ${tokenFor(cashierA)}` };
    const supervisorHeaders = { authorization: `Bearer ${tokenFor(supervisor)}` };
    const app = Fastify({ logger: false });
    registerErrorHandling(app);
    await app.register(posRoutes);
    try {
        const ownStats = await app.inject({ method: 'GET', url: `/pos/sessions/${sessionA.id}/stats`, headers: cashierHeaders });
        assert.equal(ownStats.statusCode, 200, ownStats.body);

        const ownStation = await app.inject({ method: 'GET', url: '/pos/sessions/station-status?stationId=SCOPE-A', headers: cashierHeaders });
        assert.equal(ownStation.json().state, 'OWN_SESSION');
        const occupiedStation = await app.inject({ method: 'GET', url: '/pos/sessions/station-status?stationId=SCOPE-B', headers: cashierHeaders });
        assert.equal(occupiedStation.json().state, 'OCCUPIED_BY_OTHER');
        assert.equal(occupiedStation.json().occupiedBy.userName, 'scope-cashier-b');
        assert.equal(occupiedStation.json().sessionId, null);

        const crossBranchStation = await app.inject({ method: 'GET', url: '/pos/sessions/station-status?stationId=SCOPE-C', headers: supervisorHeaders });
        assert.equal(crossBranchStation.json().state, 'OCCUPIED_BY_OTHER');
        assert.equal(crossBranchStation.json().occupiedBy, null);
        assert.equal(crossBranchStation.json().sessionId, null);

        const otherStats = await app.inject({ method: 'GET', url: `/pos/sessions/${sessionB.id}/stats`, headers: cashierHeaders });
        assert.equal(otherStats.statusCode, 403);
        assert.equal(otherStats.json().code, 'SESSION_OWNERSHIP_REQUIRED');

        const otherClose = await app.inject({
            method: 'POST',
            url: '/pos/sessions/close',
            headers: cashierHeaders,
            payload: { sessionId: sessionB.id, closingCash: 20 }
        });
        assert.equal(otherClose.statusCode, 403);
        assert.equal(otherClose.json().code, 'SESSION_OWNERSHIP_REQUIRED');

        const cashierList = await app.inject({ method: 'GET', url: '/pos/sessions/all', headers: cashierHeaders });
        assert.equal(cashierList.statusCode, 403);

        const supervisorList = await app.inject({ method: 'GET', url: '/pos/sessions/all', headers: supervisorHeaders });
        assert.equal(supervisorList.statusCode, 200, supervisorList.body);
        assert.deepEqual(
            supervisorList.json().map(session => session.id).sort(),
            [sessionA.id, sessionB.id].sort()
        );
        assert.ok(supervisorList.json().every(session => Number(session.branch_id) === 1));
    } finally {
        await app.close();
        db.close();
        resetDB();
    }
});
