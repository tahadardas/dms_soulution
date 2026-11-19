const test = require('node:test');
const assert = require('node:assert/strict');

process.env.DMS_DB_PATH = ':memory:';

const { initDB } = require('../src/database');
const { POSService } = require('../src/services/pos.service');

test('administrator closes any session, even a large cash difference or their own, without a second manager', async () => {
    const db = initDB();
    try {
        const admin = db.prepare('SELECT id FROM users WHERE username = ?').get('admin');
        const pos = new POSService(db);
        const cashierId = Number(db.prepare(`
            INSERT INTO users (username, password_hash, role_id, branch_id)
            VALUES (?, ?, ?, ?)
        `).run('cashier-admin-close', 'not-used', 'cashier', 1).lastInsertRowid);

        // Someone else's shift, large shortage, no manager credentials supplied.
        const others = pos.openSession({ userId: cashierId, branchId: 1, openingCash: 100 });
        const closed = await pos.closeSession({ sessionId: others.id, closingCash: 40, reason: 'Large shortage', userId: admin.id });
        assert.equal(closed.approvedBy, admin.id);
        assert.equal(db.prepare('SELECT status FROM pos_sessions WHERE id = ?').get(others.id).status, 'CLOSED');

        // The admin's own shift.
        const own = pos.openSession({ userId: admin.id, branchId: 1, openingCash: 100 });
        const ownClosed = await pos.closeSession({ sessionId: own.id, closingCash: 10, reason: 'Count', userId: admin.id });
        assert.equal(ownClosed.approvedBy, admin.id);

        // A non-admin still needs a manager.
        const third = pos.openSession({ userId: cashierId, branchId: 1, openingCash: 100 });
        await assert.rejects(
            () => pos.closeSession({ sessionId: third.id, closingCash: 40, reason: 'Large shortage', userId: cashierId }),
            /يتطلب موافقة مدير/
        );

        const attackerId = Number(db.prepare(`
            INSERT INTO users (username, password_hash, role_id, branch_id)
            VALUES (?, ?, ?, ?)
        `).run('cashier-session-scope', 'not-used', 'cashier', 1).lastInsertRowid);
        pos.openSession({ userId: cashierId, branchId: 1, openingCash: 0, stationId: 'OWNER-STATION' });
        assert.equal(pos.getActiveSession(attackerId, 'OWNER-STATION', true), null);

        await assert.rejects(
            () => pos.closeSession({ sessionId: third.id, closingCash: 100, userId: attackerId }),
            { code: 'SESSION_OWNERSHIP_REQUIRED', statusCode: 403 }
        );
        assert.throws(
            () => pos.getSessionStats(third.id, attackerId),
            { code: 'SESSION_OWNERSHIP_REQUIRED', statusCode: 403 }
        );
        await assert.rejects(
            () => pos.cashIn({ sessionId: third.id, amount: 10, reason: 'unauthorized' }, attackerId),
            { code: 'SESSION_OWNERSHIP_REQUIRED', statusCode: 403 }
        );
        assert.deepEqual(pos.listAllOpenSessions(attackerId), []);

        const concurrent = pos.openSession({ userId: admin.id, branchId: 1, openingCash: 25, stationId: 'CONCURRENT-CLOSE' });
        const attempts = await Promise.allSettled([
            pos.closeSession({ sessionId: concurrent.id, closingCash: 25, userId: admin.id }),
            pos.closeSession({ sessionId: concurrent.id, closingCash: 25, userId: admin.id })
        ]);
        assert.equal(attempts.filter(result => result.status === 'fulfilled').length, 1);
        assert.equal(attempts.filter(result => result.status === 'rejected').length, 1);
        assert.equal(db.prepare('SELECT status FROM pos_sessions WHERE id = ?').get(concurrent.id).status, 'CLOSED');
    } finally {
        db.close();
    }
});
