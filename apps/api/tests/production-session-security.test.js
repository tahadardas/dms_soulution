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
