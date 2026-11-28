const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');

process.env.DMS_DB_PATH = ':memory:';

const { initDB, getDB } = require('../src/database');
const { resetDatabaseInstance } = require('../src/db/connection');
const { POSService } = require('../src/services/pos.service');
const { AuthService } = require('../src/services/auth');
const { AuditService } = require('../src/services/audit');
const { PolicyService } = require('../src/services/policy.service');
const { AccessScopeService } = require('../src/services/accessScopeService');

function openTestDb() {
    resetDatabaseInstance();
    return getDB();
}

function seedUsersAndProducts(db) {
    db.prepare("INSERT OR IGNORE INTO branches (id, name) VALUES (2, 'Second Branch')").run();
    const passHash = AuthService.hashPassword('StrongPass!123');
    db.prepare(`
        INSERT OR IGNORE INTO users (id, username, password_hash, role_id, branch_id, is_active, token_version)
        VALUES (101, 'cashier1', ?, 'cashier', 1, 1, 0),
               (102, 'cashier2', ?, 'cashier', 1, 1, 0),
               (103, 'cashier_b2', ?, 'cashier', 2, 1, 0)
    `).run(passHash, passHash, passHash);

    const catRow = db.prepare("SELECT id FROM categories LIMIT 1").get();
    const catId = catRow ? catRow.id : Number(db.prepare("INSERT INTO categories (name) VALUES ('General')").run().lastInsertRowid);
    const prodId = Number(db.prepare(`
        INSERT INTO products (name, sku, price, cost, type, category_id, is_active)
        VALUES ('Shawarma Plate', 'SHW-101', 150, 50, 'SERVICE', ?, 1)
    `).run(catId).lastInsertRowid);
    return { prodId };
}

test('station lock blocks second user and branch isolation blocks cross-branch access', () => {
    const db = openTestDb();
    seedUsersAndProducts(db);
    const pos = new POSService(db);
    const scope = new AccessScopeService(db);

    const s1 = pos.openSession({ userId: 101, branchId: 1, openingCash: 500, stationId: 'COUNTER-1' });
    assert.equal(s1.status, 'OPEN');

    assert.throws(() => pos.openSession({ userId: 102, branchId: 1, openingCash: 100, stationId: 'COUNTER-1' }), (err) => {
        return err && err.code === 'SESSION_OCCUPIED_BY_OTHER_USER';
    });

    assert.throws(() => scope.assertBranchAccess(101, 2), (err) => err && err.code === 'BRANCH_ACCESS_DENIED');
    assert.equal(pos.getActiveSession(102, 'COUNTER-1', true), null);
});

test('POS order idempotency replays exact order and rejects conflicting payload reuse', () => {
    const db = openTestDb();
    const { prodId } = seedUsersAndProducts(db);
    const pos = new POSService(db);
    const session = pos.openSession({ userId: 101, branchId: 1, openingCash: 200, stationId: 'IDEMP-ST' });

    const customerId = Number(db.prepare(`
        INSERT INTO customers (name, phone, address) VALUES ('Omar', '0991112223', 'Damascus')
    `).run().lastInsertRowid);

    const opUuid = randomUUID();
    const first = pos.createOrder({
        sessionId: session.id,
        items: [{ productId: prodId, quantity: 2 }],
        orderType: 'DINE_IN',
        tableNumber: 'T-1',
        paymentMode: 'PAY_NOW',
        paymentMethod: 'CASH',
        customerId,
        clientOrderUuid: opUuid
    }, 101);

    assert.equal(first.totalAmount, 300);
    const orderRow = db.prepare('SELECT delivery_phone, customer_phone_snapshot FROM orders WHERE id = ?').get(first.orderId);
    assert.equal(orderRow.customer_phone_snapshot, '0991112223');
    assert.equal(orderRow.delivery_phone, null);

    const replay = pos.createOrder({
        sessionId: session.id,
        items: [{ productId: prodId, quantity: 2 }],
        orderType: 'DINE_IN',
        tableNumber: 'T-1',
        paymentMode: 'PAY_NOW',
        paymentMethod: 'CASH',
        customerId,
        clientOrderUuid: opUuid
    }, 101);
    assert.equal(replay.idempotent, true);
    assert.equal(replay.orderId, first.orderId);

    assert.throws(() => pos.createOrder({
        sessionId: session.id,
        items: [{ productId: prodId, quantity: 5 }],
        orderType: 'DINE_IN',
        tableNumber: 'T-1',
        paymentMode: 'PAY_NOW',
        paymentMethod: 'CASH',
        customerId,
        clientOrderUuid: opUuid
    }, 101), (err) => err && err.code === 'IDEMPOTENCY_CONFLICT');
});

test('auth sessions isolate device logout and detect refresh token reuse without killing sibling devices', async () => {
    const db = openTestDb();
    seedUsersAndProducts(db);

    const loginA = await AuthService.login('cashier1', 'StrongPass!123', { ipAddress: '10.0.0.10', userAgent: 'POS-1' });
    const loginB = await AuthService.login('cashier1', 'StrongPass!123', { ipAddress: '10.0.0.11', userAgent: 'POS-2' });
    assert.notEqual(loginA.sessionId, loginB.sessionId);

    AuthService.logoutSession(loginA.user.id, loginA.sessionId);
    await assert.rejects(() => AuthService.refreshToken(loginA.refreshToken), /Invalid refresh token/);

    const rotatedB = await AuthService.refreshToken(loginB.refreshToken);
    assert.ok(rotatedB.accessToken);
    assert.notEqual(rotatedB.refreshToken, loginB.refreshToken);

    await assert.rejects(() => AuthService.refreshToken(loginB.refreshToken), /Invalid refresh token/);
    await assert.rejects(() => AuthService.refreshToken(rotatedB.refreshToken), /Invalid refresh token/);
});

test('audit logger redacts sensitive secrets before writing to audit_logs', () => {
    const db = openTestDb();
    const adminUser = db.prepare('SELECT id FROM users ORDER BY id ASC LIMIT 1').get();
    AuditService.log({
        userId: adminUser.id,
        action: 'SECURITY.TEST',
        outcome: 'ATTEMPT',
        details: {
            username: 'admin',
            password: 'PlainTextPassword',
            managerPassword: 'ManagerSecret',
            nested: {
                recoveryCode: 'dms-rec-secret',
                accessToken: 'jwt-value',
                safeField: 'visible'
            }
        }
    });

    const latest = db.prepare("SELECT details FROM audit_logs WHERE action = 'SECURITY.TEST' ORDER BY id DESC LIMIT 1").get();
    assert.ok(latest);
    const parsed = JSON.parse(latest.details);
    assert.equal(parsed.username, 'admin');
    assert.equal(parsed.password, '[REDACTED]');
    assert.equal(parsed.managerPassword, '[REDACTED]');
    assert.equal(parsed.nested.recoveryCode, '[REDACTED]');
    assert.equal(parsed.nested.accessToken, '[REDACTED]');
    assert.equal(parsed.nested.safeField, 'visible');

    const policy = new PolicyService(db);
    policy.writeAuditLog({
        userId: adminUser.id,
        action: 'POLICY.REDACT',
        entityType: 'ORDER',
        entityId: 'ord-1',
        newValue: { managerPassword: 'secret-value', total: 100 }
    });
    const policyRow = db.prepare("SELECT new_value FROM audit_logs WHERE action = 'POLICY.REDACT' ORDER BY id DESC LIMIT 1").get();
    const policyParsed = JSON.parse(policyRow.new_value);
    assert.equal(policyParsed.managerPassword, '[REDACTED]');
    assert.equal(policyParsed.total, 100);
});

test('closeSession rejects SESSION_STATE_CHANGED when cash balance shifts during manager approval', async () => {
    const db = openTestDb();
    const { prodId } = seedUsersAndProducts(db);
    const pos = new POSService(db);

    db.prepare(`
        INSERT INTO settings (key, value, version)
        VALUES ('pos', ?, 1)
        ON CONFLICT(key) DO UPDATE SET value = excluded.value
    `).run(JSON.stringify({
        cashDifferenceRequiresManager: true,
        managerRequiredCashDifferenceAmount: 50,
        requireReasonForCashDifference: false
    }));

    const session = pos.openSession({ userId: 101, branchId: 1, openingCash: 200, stationId: 'RACE-CLOSE-ST' });

    // Wrap validateCloseSession to simulate a concurrent cash order arriving while waiting for manager approval.
    const origValidate = pos.policyService.validateCloseSession.bind(pos.policyService);
    pos.policyService.validateCloseSession = async (input) => {
        const res = await origValidate(input);
        pos.createOrder({
            sessionId: session.id,
            items: [{ productId: prodId, quantity: 1 }],
            orderType: 'TAKEAWAY',
            paymentMode: 'PAY_NOW',
            paymentMethod: 'CASH'
        }, 101);
        return res;
    };

    await assert.rejects(
        () => pos.closeSession({ sessionId: session.id, closingCash: 200, userId: 101 }),
        (err) => err && err.code === 'SESSION_STATE_CHANGED'
    );

    const stillOpen = db.prepare('SELECT status FROM pos_sessions WHERE id = ?').get(session.id);
    assert.equal(stillOpen.status, 'OPEN');
});

test('cashOut idempotency replays for owner, blocks different user, and rejects conflicting payload reuse', async () => {
    const db = openTestDb();
    const { prodId } = seedUsersAndProducts(db);
    const pos = new POSService(db);
    const s1 = pos.openSession({ userId: 101, branchId: 1, openingCash: 1000, stationId: 'CASH-IDEMP-1' });
    const opUuid = randomUUID();

    const first = await pos.cashOut({
        sessionId: s1.id,
        amount: 75,
        reason: 'Courier fuel',
        clientOperationUuid: opUuid
    }, 101);
    const replay = await pos.cashOut({
        sessionId: s1.id,
        amount: 75,
        reason: 'Courier fuel',
        clientOperationUuid: opUuid
    }, 101);

    assert.equal(replay.idempotent, true);
    assert.equal(replay.id, first.id);
    assert.equal(db.prepare('SELECT COUNT(*) AS cnt FROM cash_movements WHERE session_id = ?').get(s1.id).cnt, 1);

    await assert.rejects(
        () => pos.cashOut({ sessionId: s1.id, amount: 120, reason: 'Courier fuel', clientOperationUuid: opUuid }, 101),
        (err) => err && err.code === 'IDEMPOTENCY_CONFLICT'
    );

    const s2 = pos.openSession({ userId: 102, branchId: 1, openingCash: 500, stationId: 'CASH-IDEMP-2' });
    await assert.rejects(
        () => pos.cashOut({ sessionId: s2.id, amount: 75, reason: 'Courier fuel', clientOperationUuid: opUuid }, 102),
        (err) => err && err.code === 'FORBIDDEN'
    );

    const orderUuid = randomUUID();
    pos.createOrder({
        sessionId: s1.id,
        items: [{ productId: prodId, quantity: 1 }],
        orderType: 'TAKEAWAY',
        paymentMode: 'PAY_NOW',
        paymentMethod: 'CASH',
        clientOrderUuid: orderUuid
    }, 101);

    assert.throws(() => pos.createOrder({
        sessionId: s2.id,
        items: [{ productId: prodId, quantity: 1 }],
        orderType: 'TAKEAWAY',
        paymentMode: 'PAY_NOW',
        paymentMethod: 'CASH',
        clientOrderUuid: orderUuid
    }, 102), (err) => err && err.code === 'FORBIDDEN');
});

test('settleTableCheck rejects cross-branch settlement even by admin', () => {
    const db = openTestDb();
    const { prodId } = seedUsersAndProducts(db);
    const admin = db.prepare("SELECT id FROM users WHERE username = 'admin'").get();
    const pos = new POSService(db);

    const sessionB1 = pos.openSession({ userId: admin.id, branchId: 1, openingCash: 0, stationId: 'SETTLE-B1' });
    const sessionB2 = pos.openSession({ userId: admin.id, branchId: 2, openingCash: 0, stationId: 'SETTLE-B2' });

    const { TableService } = require('../src/services/table.service');
    const tableSvc = new TableService(db);
    const area = tableSvc.createArea({ name: 'Hall' });
    const tableId = tableSvc.createTable({ areaId: area.id, tableNumber: 'T-CROSS', seats: 4 }).id;

    const openCheck = pos.createOrder({
        sessionId: sessionB1.id,
        items: [{ productId: prodId, quantity: 1 }],
        orderType: 'DINE_IN',
        paymentMode: 'PAY_LATER',
        paymentMethod: 'CASH',
        tableId,
        tableNumber: 'T-CROSS'
    }, admin.id);

    assert.throws(() => pos.settleTableCheck({
        orderId: openCheck.orderId,
        paymentMethod: 'CASH',
        sessionId: sessionB2.id
    }, admin.id), (err) => err && err.code === 'BRANCH_ACCESS_DENIED');
});

test('createReturn rejects when cash refund session closes while waiting for manager approval', async () => {
    const db = openTestDb();
    const { prodId } = seedUsersAndProducts(db);
    const pos = new POSService(db);

    db.prepare(`
        INSERT INTO settings (key, value, version)
        VALUES ('pos', ?, 1)
        ON CONFLICT(key) DO UPDATE SET value = excluded.value
    `).run(JSON.stringify({ managerRequiredReturnAmount: 50, requireReasonForReturn: true }));

    const session = pos.openSession({ userId: 101, branchId: 1, openingCash: 500, stationId: 'RET-CLOSE-ST' });
    const sale = pos.createOrder({
        sessionId: session.id,
        items: [{ productId: prodId, quantity: 1 }],
        orderType: 'TAKEAWAY',
        paymentMode: 'PAY_NOW',
        paymentMethod: 'CASH'
    }, 101);
    const lineId = db.prepare('SELECT id FROM order_lines WHERE order_id = ?').get(sale.orderId).id;

    const origValidateReturn = pos.policyService.validateReturn.bind(pos.policyService);
    pos.policyService.validateReturn = async (input) => {
        const res = await origValidateReturn(input);
        db.prepare("UPDATE pos_sessions SET status = 'CLOSED', end_time = datetime('now') WHERE id = ?").run(session.id);
        return res;
    };

    await assert.rejects(
        () => pos.createReturn({
            orderId: sale.orderId,
            reason: 'Damaged plate',
            sessionId: session.id,
            items: [{ orderLineId: lineId, quantity: 1 }],
            managerUsername: 'admin',
            managerPassword: 'admin123'
        }, 101),
        (err) => err && err.code === 'SESSION_CLOSED'
    );
    assert.equal(db.prepare('SELECT COUNT(*) AS cnt FROM returns WHERE original_order_id = ?').get(sale.orderId).cnt, 0);
});

test('legacy JWT without sid is rejected on 0075-migrated database and inactive product sales are blocked', async () => {
    const jwt = require('jsonwebtoken');
    const { getJwtSecret, getRefreshSecret } = require('../src/config/security');
    const { authenticate } = require('../src/middleware/auth');

    const db = openTestDb();
    const { prodId } = seedUsersAndProducts(db);
    const userRow = db.prepare('SELECT id, username, role_id, token_version FROM users WHERE id = 101').get();

    const legacyAccess = jwt.sign({
        userId: userRow.id,
        username: userRow.username,
        role: userRow.role_id,
        tokenVersion: Number(userRow.token_version || 0)
    }, getJwtSecret(), { expiresIn: '15m' });

    let capturedCode = 200;
    const fakeReply = {
        code(status) {
            capturedCode = status;
            return this;
        },
        send(payload) {
            return { status: capturedCode, payload };
        }
    };
    await authenticate({ headers: { authorization: `Bearer ${legacyAccess}` }, url: '/api/pos/sessions/active' }, fakeReply);
    assert.equal(capturedCode, 401);

    const legacyRefresh = jwt.sign({
        userId: userRow.id,
        username: userRow.username,
        role: userRow.role_id,
        tokenVersion: Number(userRow.token_version || 0)
    }, getRefreshSecret(), { expiresIn: '7d' });
    await assert.rejects(() => AuthService.refreshToken(legacyRefresh), /Invalid refresh token/);

    // Block inactive products in createOrder and addItemsToCheck
    const inactiveProdId = Number(db.prepare(`
        INSERT INTO products (name, sku, price, cost, type, is_active)
        VALUES ('Discontinued Dish', 'DISC-001', 200, 50, 'SERVICE', 0)
    `).run().lastInsertRowid);

    const pos = new POSService(db);
    const session = pos.openSession({ userId: 101, branchId: 1, openingCash: 0, stationId: 'INACTIVE-PROD-ST' });

    assert.throws(() => pos.createOrder({
        sessionId: session.id,
        items: [{ productId: inactiveProdId, quantity: 1 }],
        orderType: 'TAKEAWAY',
        paymentMode: 'PAY_NOW',
        paymentMethod: 'CASH'
    }, 101), (err) => err && err.code === 'PRODUCT_INACTIVE');

    const { TableService } = require('../src/services/table.service');
    const tableSvc = new TableService(db);
    const area = tableSvc.createArea({ name: 'Main Hall' });
    const tableId = tableSvc.createTable({ areaId: area.id, tableNumber: 'T-INACT', seats: 4 }).id;
    const openCheck = pos.createOrder({
        sessionId: session.id,
        items: [{ productId: prodId, quantity: 1 }],
        orderType: 'DINE_IN',
        paymentMode: 'PAY_LATER',
        paymentMethod: 'CASH',
        tableId,
        tableNumber: 'T-INACT'
    }, 101);

    assert.throws(
        () => pos.addItemsToCheck(openCheck.orderId, [{ productId: inactiveProdId, quantity: 1 }], 101),
        (err) => err && err.code === 'PRODUCT_INACTIVE'
    );
});
