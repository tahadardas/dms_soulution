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
        () => pos.addItemsToCheck(openCheck.orderId, [{ productId: inactiveProdId, quantity: 1 }], 101, { sessionId: session.id }),
        (err) => err && err.code === 'PRODUCT_INACTIVE'
    );
});

test('1.4.21 Phase 21.1: lost-response lookup, scope mismatch, branch manager approval, concurrent void race, return void guard, and non-owner SALE block', async () => {
    const db = openTestDb();
    const { prodId } = seedUsersAndProducts(db);
    const passHash = AuthService.hashPassword('StrongPass!123');
    db.prepare(`
        INSERT OR IGNORE INTO users (id, username, password_hash, role_id, branch_id, is_active, token_version)
        VALUES (201, 'mgr_b1', ?, 'supervisor', 1, 1, 0),
               (202, 'mgr_b2', ?, 'supervisor', 2, 1, 0)
    `).run(passHash, passHash);
    const stockedProdId = Number(db.prepare(`
        INSERT INTO products (name, sku, price, cost, type, is_active)
        VALUES ('Burger Combo', 'BGR-211', 100, 40, 'PRODUCT', 1)
    `).run().lastInsertRowid);
    db.prepare(`
        INSERT INTO inventory_stock (product_id, branch_id, quantity_on_hand)
        VALUES (?, 1, 10)
    `).run(stockedProdId);

    const pos = new POSService(db);
    const s1 = pos.openSession({ userId: 101, branchId: 1, openingCash: 100, stationId: 'SEC-P21-1' });
    const s1Other = pos.openSession({ userId: 101, branchId: 1, openingCash: 100, stationId: 'SEC-P21-1B' });
    const s2 = pos.openSession({ userId: 102, branchId: 1, openingCash: 100, stationId: 'SEC-P21-2' });

    // 1) Lost response retry + operation status lookup requires matching operationType and actor scope
    const opUuid = randomUUID();
    const created = await pos.submitOrder({
        sessionId: s1.id,
        clientOrderUuid: opUuid,
        items: [{ productId: stockedProdId, quantity: 2 }],
        orderType: 'TAKEAWAY',
        paymentMode: 'PAY_NOW',
        paymentMethod: 'CASH'
    }, 101);
    assert.equal(pos.getOperationStatusForActor(opUuid, 101, 'POS_ORDER').status, 'COMMITTED');
    assert.equal(pos.getOperationStatusForActor(opUuid, 101, 'POS_VOID').status, 'NOT_FOUND');

    const retried = await pos.submitOrder({
        sessionId: s1.id,
        clientOrderUuid: opUuid,
        items: [{ productId: stockedProdId, quantity: 2 }],
        orderType: 'TAKEAWAY',
        paymentMode: 'PAY_NOW',
        paymentMethod: 'CASH'
    }, 101);
    assert.equal(retried.orderId, created.orderId);
    assert.equal(retried.idempotent, true);

    // 2) Reject idempotency UUID reuse across another session/scope or actor
    assert.throws(() => pos.createOrder({
        sessionId: s1Other.id,
        clientOrderUuid: opUuid,
        items: [{ productId: stockedProdId, quantity: 2 }],
        orderType: 'TAKEAWAY',
        paymentMode: 'PAY_NOW',
        paymentMethod: 'CASH'
    }, 101), (err) => err && err.code === 'IDEMPOTENCY_SCOPE_MISMATCH');
    assert.throws(() => pos.createOrder({
        sessionId: s2.id,
        clientOrderUuid: opUuid,
        items: [{ productId: stockedProdId, quantity: 2 }],
        orderType: 'TAKEAWAY',
        paymentMode: 'PAY_NOW',
        paymentMethod: 'CASH'
    }, 102), (err) => err && err.code === 'FORBIDDEN');

    // 3) Block non-owner SALE even for admin on sibling open session
    const adminRow = db.prepare("SELECT id FROM users WHERE role_id = 'admin' LIMIT 1").get();
    assert.throws(() => pos.createOrder({
        sessionId: s1.id,
        items: [{ productId: prodId, quantity: 1 }],
        orderType: 'TAKEAWAY',
        paymentMode: 'PAY_NOW',
        paymentMethod: 'CASH'
    }, adminRow.id), (err) => err && err.code === 'SESSION_OWNERSHIP_REQUIRED');

    // 4) Reject cross-branch manager approval on voidOrder
    await assert.rejects(() => pos.voidOrder({
        orderId: created.orderId,
        reason: 'wrong branch manager',
        managerUsername: 'mgr_b2',
        managerPassword: 'StrongPass!123'
    }, 101), (err) => err && err.code === 'BRANCH_ACCESS_DENIED');

    // 5) Concurrent voidOrder race: exactly one succeeds and stock is restored exactly once (from 8 back to 10)
    const voidResults = await Promise.allSettled([
        pos.voidOrder({
            orderId: created.orderId,
            reason: 'concurrent void A',
            managerUsername: 'mgr_b1',
            managerPassword: 'StrongPass!123'
        }, 101),
        pos.voidOrder({
            orderId: created.orderId,
            reason: 'concurrent void B',
            managerUsername: 'mgr_b1',
            managerPassword: 'StrongPass!123'
        }, 101)
    ]);
    assert.equal(voidResults.filter(r => r.status === 'fulfilled').length, 1);
    assert.equal(voidResults.filter(r => r.status === 'rejected').length, 1);
    const stockAfterVoid = Number(db.prepare('SELECT quantity_on_hand FROM inventory_stock WHERE product_id = ? AND branch_id = 1').get(stockedProdId).quantity_on_hand);
    assert.equal(stockAfterVoid, 10);

    // 6) Reject voidOrder when return already exists on order, and block replay into a closed session
    const orderForReturn = await pos.submitOrder({
        sessionId: s1.id,
        clientOperationUuid: randomUUID(),
        items: [{ productId: prodId, quantity: 1 }],
        orderType: 'TAKEAWAY',
        paymentMode: 'PAY_NOW',
        paymentMethod: 'CASH'
    }, 101);
    const orderLine = db.prepare('SELECT id FROM order_lines WHERE order_id = ?').get(orderForReturn.orderId);
    await pos.createReturn({
        orderId: orderForReturn.orderId,
        reason: 'customer returned item',
        sessionId: s1.id,
        items: [{ orderLineId: orderLine.id, quantity: 1 }]
    }, 101);
    await assert.rejects(() => pos.voidOrder({
        orderId: orderForReturn.orderId,
        reason: 'try void after return',
        managerUsername: 'mgr_b1',
        managerPassword: 'StrongPass!123'
    }, 101), (err) => err && err.code === 'ORDER_HAS_EXISTING_RETURNS');

    await pos.closeSession({ sessionId: s1.id, userId: 101, closingCash: 100 });
    assert.throws(() => pos.createOrder({
        sessionId: s1.id,
        items: [{ productId: prodId, quantity: 1 }],
        orderType: 'TAKEAWAY',
        paymentMode: 'PAY_NOW',
        paymentMethod: 'CASH'
    }, 101), (err) => err && (err.code === 'SESSION_CLOSED' || err.code === 'SESSION_NOT_OPEN'));
});

test('1.4.22: financial routes enforce epoch headers, submitOrder coupon retry preserves hash, and missing legacy payload_hash is never blind-replayed', async () => {
    const Fastify = require('fastify');
    const { posRoutes } = require('../src/routes/pos.routes');
    const { DiscountService } = require('../src/services/discount.service');
    const { OperationIdempotencyService } = require('../src/services/operationIdempotencyService');
    const {
        assertFinancialRequestIdentity,
        DATABASE_EPOCH_HEADER,
        INSTALLATION_ID_HEADER,
        getOrCreateDatabaseEpoch
    } = require('../src/db/databaseEpoch');

    const db = openTestDb();
    const { prodId } = seedUsersAndProducts(db);
    const pos = new POSService(db);
    const discounts = new DiscountService(db);
    const passHash = AuthService.hashPassword('StrongPass!123');
    db.prepare(`
        INSERT OR IGNORE INTO users (id, username, password_hash, role_id, branch_id, is_active, token_version)
        VALUES (201, 'mgr_epoch', ?, 'supervisor', 1, 1, 0)
    `).run(passHash);

    const sOpen = pos.openSession({ userId: 101, branchId: 1, openingCash: 100, stationId: 'EPOCH-ST' });

    // 1) Coupon submitOrder retry succeeds with identical originalRequest even though discount was applied internally
    const rule = discounts.createRule({
        name: 'Promo 10',
        type: 'FIXED',
        value: 10,
        isActive: true
    });
    const coupon = discounts.createCoupon({
        code: 'SAVE10',
        discountRuleId: rule.id,
        usageLimit: 1,
        isActive: true
    });
    assert.ok(coupon.id);

    const couponUuid = randomUUID();
    const couponReq = {
        sessionId: sOpen.id,
        clientOrderUuid: couponUuid,
        couponCode: 'SAVE10',
        discountAmount: 0,
        discountType: 'PERCENTAGE',
        items: [{ productId: prodId, quantity: 1 }],
        orderType: 'TAKEAWAY',
        paymentMode: 'PAY_NOW',
        paymentMethod: 'CASH'
    };
    const submittedFirst = await pos.submitOrder(couponReq, 101);
    assert.equal(submittedFirst.totalAmount, 140);
    // Retry even after coupon usage count hit max_uses=1 AND without coupon error or false IDEMPOTENCY_CONFLICT
    const submittedRetry = await pos.submitOrder(couponReq, 101);
    assert.equal(submittedRetry.orderId, submittedFirst.orderId);
    assert.equal(submittedRetry.idempotent, true);

    // 2) Legacy order with missing payload_hash refuses blind write replay but keeps read-only lookup open
    const legacyUuid = randomUUID();
    const legacyOrder = pos.createOrder({
        sessionId: sOpen.id,
        clientOrderUuid: legacyUuid,
        items: [{ productId: prodId, quantity: 1 }],
        orderType: 'TAKEAWAY',
        paymentMode: 'PAY_NOW',
        paymentMethod: 'CASH'
    }, 101);
    db.prepare('UPDATE orders SET payload_hash = NULL WHERE id = ?').run(legacyOrder.orderId);
    assert.throws(() => pos.createOrder({
        sessionId: sOpen.id,
        clientOrderUuid: legacyUuid,
        items: [{ productId: prodId, quantity: 1 }],
        orderType: 'TAKEAWAY',
        paymentMode: 'PAY_NOW',
        paymentMethod: 'CASH'
    }, 101), (err) => err && err.code === 'IDEMPOTENCY_OWNERSHIP_REVIEW_REQUIRED');
    const opLookup = pos.getOperationStatusForActor(legacyUuid, 101, 'POS_ORDER');
    assert.equal(opLookup.found, true);
    assert.equal(opLookup.status, 'COMMITTED');

    // 3) PolicyService assertApprovalStillValid rejects actor mismatch and null branch/amount bypass
    const policy = new PolicyService(db);
    const { token: mgrToken } = await policy.requireManagerApproval(
        'mgr_epoch', 'StrongPass!123', 'VOID_ORDER', 'ORDER', legacyOrder.orderId, 101, 'Test', undefined,
        { targetBranchId: 1, amount: 150 }
    );
    assert.throws(() => policy.assertApprovalStillValid(mgrToken, {
        action: 'VOID_ORDER',
        entityType: 'ORDER',
        entityId: legacyOrder.orderId,
        targetBranchId: 1,
        amount: 150,
        requestedBy: 102
    }), (err) => err && err.code === 'FORBIDDEN');
    assert.throws(() => policy.assertApprovalStillValid({ ...mgrToken, amount: null }, {
        action: 'VOID_ORDER',
        entityType: 'ORDER',
        entityId: legacyOrder.orderId,
        targetBranchId: 1,
        amount: 150,
        requestedBy: 101
    }), (err) => err && err.code === 'SESSION_STATE_CHANGED');

    // 4) OperationIdempotencyService enforces legacy missing-scope review & full sessionId+stationId matching
    const idemp = new OperationIdempotencyService(db);
    const legacyIdempKey = randomUUID();
    db.prepare(`
        INSERT INTO operation_idempotency (
            operation_scope, idempotency_key, user_id, branch_id, session_id, station_id,
            payload_hash, payload_hash_version, resource_type, resource_id, response_json, status
        ) VALUES ('POS_CASH_IN', ?, 101, 1, NULL, NULL, 'h1', 1, 'CASH_MOVEMENT', 'cm-1', '{"ok":true}', 'COMMITTED')
    `).run(legacyIdempKey);
    assert.throws(() => idemp.lookup({
        operationType: 'POS_CASH_IN',
        userId: 101,
        branchId: 1,
        sessionId: sOpen.id,
        stationId: 'EPOCH-ST'
    }, legacyIdempKey, 'h1'), (err) => err && err.code === 'IDEMPOTENCY_OWNERSHIP_REVIEW_REQUIRED');

    const fullScopeKey = randomUUID();
    idemp.save({
        operationType: 'POS_CASH_IN',
        userId: 101,
        branchId: 1,
        sessionId: sOpen.id,
        stationId: 'EPOCH-ST'
    }, fullScopeKey, 'h2', 'CASH_MOVEMENT', 'cm-2', { ok: true }, 2);
    assert.throws(() => idemp.lookup({
        operationType: 'POS_CASH_IN',
        userId: 101,
        branchId: 1,
        sessionId: sOpen.id
    }, fullScopeKey, 'h2'), (err) => err && err.code === 'IDEMPOTENCY_SCOPE_MISMATCH');

    const rejectedKey = randomUUID();
    db.prepare(`
        INSERT INTO operation_idempotency (
            operation_scope, idempotency_key, user_id, branch_id, session_id, station_id,
            payload_hash, payload_hash_version, resource_type, resource_id, status, error_code
        ) VALUES ('POS_CASH_IN', ?, 101, 1, ?, 'EPOCH-ST', 'h3', 2, 'CASH_MOVEMENT', 'cm-3', 'REJECTED', 'VALIDATION_ERROR')
    `).run(rejectedKey, sOpen.id);
    assert.throws(() => idemp.lookup({
        operationType: 'POS_CASH_IN',
        userId: 101,
        branchId: 1,
        sessionId: sOpen.id,
        stationId: 'EPOCH-ST'
    }, rejectedKey, 'h3'), (err) => err && err.code === 'OPERATION_PREVIOUSLY_REJECTED');

    const pendingKey = randomUUID();
    db.prepare(`
        INSERT INTO operation_idempotency (
            operation_scope, idempotency_key, user_id, branch_id, session_id, station_id,
            payload_hash, payload_hash_version, resource_type, resource_id, status
        ) VALUES ('POS_CASH_IN', ?, 101, 1, ?, 'EPOCH-ST', 'h4', 2, 'CASH_MOVEMENT', 'cm-4', 'PENDING')
    `).run(pendingKey, sOpen.id);
    assert.throws(() => idemp.lookup({
        operationType: 'POS_CASH_IN',
        userId: 101,
        branchId: 1,
        sessionId: sOpen.id,
        stationId: 'EPOCH-ST'
    }, pendingKey, 'h4'), (err) => err && err.code === 'OPERATION_IN_PROGRESS');

    // 5) HTTP Fastify route enforces X-DMS-Database-Epoch and X-DMS-Installation-Id on POST /pos/orders
    const app = Fastify({ logger: false });
    app.decorate('db', db);
    app.addHook('onRequest', async (request, reply) => {
        if (request.method === 'POST' && request.url.startsWith('/pos/orders')) {
            try {
                assertFinancialRequestIdentity(request.headers, db);
            } catch (err) {
                return reply.status(err.statusCode || 409).send({ code: err.code, error: err.message });
            }
        }
    });
    await app.register(posRoutes);
    const login = await AuthService.login('cashier1', 'StrongPass!123');
    const authHeaders = { authorization: `Bearer ${login.accessToken}` };
    const instRow = db.prepare('SELECT installation_id FROM server_identity WHERE singleton_id = 1').get();
    const epoch = getOrCreateDatabaseEpoch();

    const missingEpochRes = await app.inject({
        method: 'POST',
        url: '/pos/orders',
        headers: authHeaders,
        payload: { sessionId: sOpen.id, items: [{ productId: prodId, quantity: 1 }] }
    });
    assert.equal(missingEpochRes.statusCode, 409);
    assert.equal(missingEpochRes.json().code, 'DATABASE_EPOCH_UNVERIFIED');

    const wrongEpochRes = await app.inject({
        method: 'POST',
        url: '/pos/orders',
        headers: {
            ...authHeaders,
            [DATABASE_EPOCH_HEADER]: 'stale-epoch-xyz',
            [INSTALLATION_ID_HEADER]: instRow.installation_id
        },
        payload: { sessionId: sOpen.id, items: [{ productId: prodId, quantity: 1 }] }
    });
    assert.equal(wrongEpochRes.statusCode, 409);
    assert.equal(wrongEpochRes.json().code, 'DATABASE_EPOCH_MISMATCH');

    const okRes = await app.inject({
        method: 'POST',
        url: '/pos/orders',
        headers: {
            ...authHeaders,
            [DATABASE_EPOCH_HEADER]: epoch,
            [INSTALLATION_ID_HEADER]: instRow.installation_id
        },
        payload: {
            sessionId: sOpen.id,
            clientOrderUuid: randomUUID(),
            items: [{ productId: prodId, quantity: 1 }],
            orderType: 'TAKEAWAY',
            paymentMode: 'PAY_NOW',
            paymentMethod: 'CASH'
        }
    });
    assert.equal(okRes.statusCode, 200);
    await app.close();
});

test('1.4.23 EPOCH: financial mutation guard covers accounting entries and order split/edit/transfer routes', async () => {
    const Fastify = require('fastify');
    const { registerErrorHandling } = require('../src/errors/errorContract');
    const { DATABASE_EPOCH_HEADER, INSTALLATION_ID_HEADER, getOrCreateDatabaseEpoch, isProtectedFinancialMutationRoute } = require('../src/db/databaseEpoch');
    const { accountingRoutes } = require('../src/routes/accounting.routes');

    assert.equal(isProtectedFinancialMutationRoute('POST', '/accounting/entries'), true);
    assert.equal(isProtectedFinancialMutationRoute('POST', '/pos/orders/ord-1/split'), true);
    assert.equal(isProtectedFinancialMutationRoute('POST', '/pos/orders/ord-1/edit'), true);
    assert.equal(isProtectedFinancialMutationRoute('POST', '/inventory/waste'), true);
    assert.equal(isProtectedFinancialMutationRoute('POST', '/sales-invoices'), true);
    assert.equal(isProtectedFinancialMutationRoute('POST', '/auth/login'), false);

    const db = openTestDb();
    seedUsersAndProducts(db);
    const admin = db.prepare("SELECT * FROM users WHERE username = 'admin'").get();
    db.prepare('UPDATE users SET must_change_password = 0 WHERE id = ?').run(admin.id);
    const token = AuthService.generateTokens(admin).accessToken;
    const cash = db.prepare("SELECT id FROM accounts WHERE code = '1010'").get();
    const sales = db.prepare("SELECT id FROM accounts WHERE code = '4100'").get();
    const inst = db.prepare('SELECT installation_id FROM server_identity WHERE singleton_id = 1').get();
    const epoch = getOrCreateDatabaseEpoch();

    const app = Fastify({ logger: false });
    app.decorate('db', db);
    registerErrorHandling(app);
    const { assertFinancialRequestIdentity } = require('../src/db/databaseEpoch');
    app.addHook('onRequest', async (request, reply) => {
        if (isProtectedFinancialMutationRoute(request.method, request.url)) {
            try {
                assertFinancialRequestIdentity(request.headers, db);
            } catch (err) {
                return reply.status(err.statusCode || 409).send({ code: err.code, error: err.message });
            }
        }
    });
    await app.register(accountingRoutes);

    const missingEpoch = await app.inject({
        method: 'POST',
        url: '/accounting/entries',
        headers: { authorization: `Bearer ${token}` },
        payload: {
            date: '2026-06-01',
            description: 'Missing epoch test',
            lines: [{ account_id: cash.id, debit: 50, credit: 0 }, { account_id: sales.id, debit: 0, credit: 50 }]
        }
    });
    assert.equal(missingEpoch.statusCode, 409);
    assert.equal(missingEpoch.json().code, 'DATABASE_EPOCH_UNVERIFIED');

    const withEpoch = await app.inject({
        method: 'POST',
        url: '/accounting/entries',
        headers: {
            authorization: `Bearer ${token}`,
            [DATABASE_EPOCH_HEADER]: epoch,
            [INSTALLATION_ID_HEADER]: inst.installation_id
        },
        payload: {
            date: '2026-06-01',
            description: 'With epoch test',
            lines: [{ account_id: cash.id, debit: 50, credit: 0 }, { account_id: sales.id, debit: 0, credit: 50 }]
        }
    });
    assert.equal(withEpoch.statusCode, 200);
    await app.close();
});
