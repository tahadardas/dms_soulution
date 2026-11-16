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
