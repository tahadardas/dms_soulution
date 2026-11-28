const test = require('node:test');
const assert = require('node:assert/strict');
process.env.DMS_DB_PATH = ':memory:';
const { initDB } = require('../src/database');
const { POSService } = require('../src/services/pos.service');
const { classifyOpenSessionError } = require('../src/routes/pos.routes');

test('cashier without an assigned branch opens a session in the only branch', () => {
    const db = initDB();
    try {
        const pos = new POSService(db);
        const cashierId = Number(db.prepare(`
            INSERT INTO users (username, password_hash, role_id, branch_id) VALUES (?, ?, ?, NULL)
        `).run('cashier-no-branch', 'x', 'cashier').lastInsertRowid);
        const session = pos.openSession({ userId: cashierId, branchId: null, openingCash: 50, stationId: 'ST-1' });
        assert.equal(session.status, 'OPEN');
        assert.equal(db.prepare('SELECT branch_id FROM pos_sessions WHERE id = ?').get(session.id).branch_id, 1);

        // A second branch makes "no branch" ambiguous again.
        db.prepare("INSERT INTO branches (name) VALUES ('Second')").run();
        const other = Number(db.prepare(`
            INSERT INTO users (username, password_hash, role_id, branch_id) VALUES (?, ?, ?, NULL)
        `).run('cashier-no-branch-2', 'x', 'cashier').lastInsertRowid);
        assert.throws(() => pos.openSession({ userId: other, branchId: null, openingCash: 0, stationId: 'ST-2' }), /يجب تحديد فرع/);
    } finally {
        db.close();
    }
});

test('open-session failures map to specific codes', () => {
    assert.equal(classifyOpenSessionError('توجد جلسة مفتوحة بالفعل لنقطة البيع / المحطة الحالية.'), 'SESSION_ALREADY_OPEN');
    assert.equal(classifyOpenSessionError('لا يمكن فتح جلسة جديدة. توجد جلسة مفتوحة بالفعل لهذا المستخدم.'), 'SESSION_ALREADY_OPEN');
    assert.equal(classifyOpenSessionError('يجب تحديد فرع لجلسة نقطة البيع.'), 'USER_BRANCH_REQUIRED');
    assert.equal(classifyOpenSessionError('لا يمكن فتح جلسة نقطة بيع في فرع آخر.'), 'USER_BRANCH_MISMATCH');
    assert.equal(classifyOpenSessionError('المستخدم غير موجود أو غير نشط.'), 'USER_INACTIVE');
    assert.equal(classifyOpenSessionError('مبلغ الافتتاح يجب أن يكون أكبر من أو يساوي الصفر.'), 'OPENING_CASH_INVALID');
});

test('opening a session is idempotent for retries on the same workstation', () => {
    const db = initDB();
    try {
        const pos = new POSService(db);
        const admin = db.prepare("SELECT id FROM users WHERE username = 'admin'").get();
        const first = pos.openSession({ userId: admin.id, branchId: 1, openingCash: 100, stationId: 'POS-OLD' });
        const retry = pos.openSession({ userId: admin.id, branchId: 1, openingCash: 100, stationId: 'POS-OLD' });

        assert.equal(retry.id, first.id);
        assert.equal(retry.resumed, true);
        assert.equal(db.prepare("SELECT COUNT(*) AS count FROM pos_sessions WHERE user_id = ? AND status = 'OPEN'").get(admin.id).count, 1);

        const status = pos.getStationStatus(admin.id, 'POS-OLD');
        assert.equal(status.state, 'OWN_SESSION');
        assert.equal(status.session.id, first.id);
    } finally {
        db.close();
    }
});

test('the same user can keep independent open sessions on different workstations', () => {
    const db = initDB();
    try {
        const pos = new POSService(db);
        const admin = db.prepare("SELECT id FROM users WHERE username = 'admin'").get();
        const first = pos.openSession({ userId: admin.id, branchId: 1, openingCash: 10, stationId: 'POS-A' });
        const second = pos.openSession({ userId: admin.id, branchId: 1, openingCash: 20, stationId: 'POS-B' });

        assert.notEqual(second.id, first.id);
        assert.equal(
            db.prepare("SELECT COUNT(*) AS count FROM pos_sessions WHERE user_id = ? AND status = 'OPEN'").get(admin.id).count,
            2
        );
        assert.equal(pos.getActiveSession(admin.id, 'POS-A', true).id, first.id);
        assert.equal(pos.getActiveSession(admin.id, 'POS-B', true).id, second.id);
    } finally {
        db.close();
    }
});

test('one workstation supports separate concurrent sessions for different users', () => {
    const db = initDB();
    try {
        const pos = new POSService(db);
        const admin = db.prepare("SELECT id FROM users WHERE username = 'admin'").get();
        const cashierId = Number(db.prepare(`
            INSERT INTO users (username, password_hash, role_id, branch_id)
            VALUES ('cashier-station-owner', 'x', 'cashier', 1)
        `).run().lastInsertRowid);
        const cashierSession = pos.openSession({ userId: cashierId, branchId: 1, openingCash: 0, stationId: 'POS-SHARED' });
        const adminSession = pos.openSession({ userId: admin.id, branchId: 1, openingCash: 25, stationId: 'POS-SHARED' });

        assert.notEqual(adminSession.id, cashierSession.id);
        assert.equal(
            db.prepare("SELECT COUNT(*) AS count FROM pos_sessions WHERE station_id = 'POS-SHARED' AND status = 'OPEN'").get().count,
            2
        );
        assert.equal(pos.getStationStatus(admin.id, 'POS-SHARED').session.id, adminSession.id);
        assert.equal(pos.getStationStatus(cashierId, 'POS-SHARED').session.id, cashierSession.id);
    } finally {
        db.close();
    }
});
