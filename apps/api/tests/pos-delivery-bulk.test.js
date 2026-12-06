const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');

process.env.DMS_DB_PATH = ':memory:';

const { initDB } = require('../src/database');
const { POSService } = require('../src/services/pos.service');
const { InventoryService } = require('../src/services/inventoryService');

const createDb = () => {
    const db = initDB();
    const admin = db.prepare('SELECT id FROM users WHERE username = ?').get('admin');
    return { db, admin };
};

const deliveryDetails = () => ({
    deliveryPersonName: 'مندوب اختبار',
    deliveryPhone: '0999000000',
    deliveryAddress: 'دمشق - عنوان اختبار'
});

/** 12 pending delivery orders worth 850,000 in total: eleven of 70,000 and one of 80,000. */
const seedTwelvePendingOrders = (db, posService, admin) => {
    const productId = Number(db.prepare(`
        INSERT INTO products (name, sku, type, price, cost, stock_quantity, min_stock_level)
        VALUES ('وجبة تحصيل جماعي', 'BULK-COLLECT-1', 'FINISHED_GOOD', 10000, 4000, 0, 0)
    `).run().lastInsertRowid);
    new InventoryService(db).stockIn({
        branchId: 1, productId, quantity: 200, unitCost: 4000, type: 'OPENING_BALANCE', referenceId: 'BULK-OPENING'
    });
    const session = posService.openSession({ userId: admin.id, branchId: 1, openingCash: 0 });
    const orders = [];
    for (let index = 0; index < 12; index += 1) {
        const quantity = index === 11 ? 8 : 7;
        const created = posService.createOrder({
            sessionId: session.id,
            orderType: 'DELIVERY',
            paymentMode: 'PAY_LATER',
            ...deliveryDetails(),
            printNow: false,
            items: [{ productId, quantity }]
        }, admin.id);
        orders.push({ id: created.orderId, amount: quantity * 10000 });
    }
    return { productId, session, orders };
};

const bulkPayload = (session, orders, overrides = {}) => ({
    orderIds: orders.map(order => order.id),
    expectedTotals: orders.map(order => ({ orderId: order.id, amount: order.amount, currencyCode: overrides.currencyCode || 'SYP' })),
    sessionId: session.id,
    paymentMethod: 'CASH',
    clientOperationUuid: randomUUID(),
    ...overrides.body
});

const stockOf = (db, productId) => db.prepare(
    'SELECT quantity_on_hand AS quantity FROM inventory_stock WHERE branch_id = 1 AND product_id = ?'
).get(productId).quantity;

const collectionPayments = (db, sessionId) => db.prepare(`
    SELECT COUNT(*) AS count, COALESCE(SUM(amount), 0) AS total
    FROM payments WHERE session_id = ? AND type = 'DELIVERY_COLLECTION' AND status = 'COMPLETED'
`).get(sessionId);

const currencyOf = (db, orderId) => db.prepare('SELECT currency_code FROM orders WHERE id = ?').get(orderId).currency_code || 'SYP';

test('pending summary reports the order count and the amount still owed per currency', () => {
    const { db, admin } = createDb();
    const posService = new POSService(db);
    const { orders } = seedTwelvePendingOrders(db, posService, admin);

    const list = posService.listPendingDeliveryOrders({ branchId: 1 });

    assert.equal(list.items.length, 12);
    assert.equal(list.total, 12, 'legacy field keeps the order count');
    assert.equal(list.summary.orderCount, 12);
    assert.equal(list.summary.totalOutstanding, 850000);
    assert.equal(list.summary.totalsByCurrency.length, 1);
    assert.equal(list.summary.totalsByCurrency[0].orderCount, 12);
    assert.equal(list.summary.totalsByCurrency[0].totalOutstanding, 850000);
    const first = list.items.find(item => item.id === orders[0].id);
    assert.equal(first.total, 70000, 'legacy field keeps the original order value');
    assert.equal(first.outstanding_amount, 70000);
    db.close();
});

test('bulk collection settles 12 orders atomically with one payment and one balanced entry each', () => {
    const { db, admin } = createDb();
    const posService = new POSService(db);
    const { productId, session, orders } = seedTwelvePendingOrders(db, posService, admin);
    const stockBefore = stockOf(db, productId);
    const body = bulkPayload(session, orders, { currencyCode: currencyOf(db, orders[0].id) });

    const result = posService.collectDeliveryOrdersBulk(body, admin.id);

    assert.equal(result.success, true);
    assert.equal(result.collectedCount, 12);
    assert.equal(result.totalCollected, 850000);
    const payments = collectionPayments(db, session.id);
    assert.equal(payments.count, 12);
    assert.equal(payments.total, 850000);
    assert.equal(db.prepare(`
        SELECT COALESCE(SUM(amount), 0) AS total FROM payments
        WHERE session_id = ? AND type = 'DELIVERY_COLLECTION' AND method = 'CASH'
    `).get(session.id).total, 850000, 'cash grows by exactly the collected amount');
    for (const order of orders) {
        const row = db.prepare('SELECT status, payment_status FROM orders WHERE id = ?').get(order.id);
        assert.deepEqual(row, { status: 'COMPLETED', payment_status: 'PAID' });
        const entries = db.prepare(`
            SELECT je.id, SUM(jl.debit) AS debit, SUM(jl.credit) AS credit
            FROM journal_entries je JOIN journal_lines jl ON jl.entry_id = je.id
            WHERE je.source_id = ? AND je.source_type = 'POS_DELIVERY_COLLECTION'
            GROUP BY je.id
        `).all(order.id);
        assert.equal(entries.length, 1, 'each order keeps its own journal entry');
        assert.ok(Math.abs(entries[0].debit - entries[0].credit) < 0.001, 'entry balances');
    }
    assert.equal(stockOf(db, productId), stockBefore - (11 * 7 + 8), 'stock is deducted exactly once per order');
    assert.equal(posService.listPendingDeliveryOrders({ branchId: 1 }).items.length, 0);
    db.close();
});

test('repeating a bulk collection with the same operation id returns the original result without collecting again', () => {
    const { db, admin } = createDb();
    const posService = new POSService(db);
    const { productId, session, orders } = seedTwelvePendingOrders(db, posService, admin);
    const body = bulkPayload(session, orders, { currencyCode: currencyOf(db, orders[0].id) });

    const first = posService.collectDeliveryOrdersBulk(body, admin.id);
    const stockAfterFirst = stockOf(db, productId);
    const replay = posService.collectDeliveryOrdersBulk({ ...body }, admin.id);

    assert.equal(replay.idempotent, true);
    assert.equal(replay.batchId, first.batchId);
    assert.equal(collectionPayments(db, session.id).count, 12);
    assert.equal(stockOf(db, productId), stockAfterFirst);
    assert.equal(db.prepare(
        "SELECT COUNT(*) AS count FROM journal_entries WHERE source_type = 'POS_DELIVERY_COLLECTION'"
    ).get().count, 12);
    db.close();
});

test('the stored outcome stays readable by operation id for lookup after a lost response', () => {
    const { db, admin } = createDb();
    const posService = new POSService(db);
    const { session, orders } = seedTwelvePendingOrders(db, posService, admin);
    const body = bulkPayload(session, orders, { currencyCode: currencyOf(db, orders[0].id) });
    posService.collectDeliveryOrdersBulk(body, admin.id);

    const { OperationIdempotencyService } = require('../src/services/operationIdempotencyService');
    const found = new OperationIdempotencyService(db).findByKeyForActor(
        'POS_DELIVERY_BULK_COLLECTION',
        body.clientOperationUuid,
        { userId: admin.id, branchId: 1, isAdmin: false }
    );
    assert.equal(found.status, 'COMMITTED');
    assert.equal(found.result.collectedCount, 12);
    db.close();
});

test('an order that changed since it was listed stops the whole batch and collects nothing', () => {
    const { db, admin } = createDb();
    const posService = new POSService(db);
    const { productId, session, orders } = seedTwelvePendingOrders(db, posService, admin);
    const stockBefore = stockOf(db, productId);
    const body = bulkPayload(session, orders, { currencyCode: currencyOf(db, orders[0].id) });
    db.prepare("UPDATE orders SET status = 'VOID' WHERE id = ?").run(orders[4].id);

    assert.throws(
        () => posService.collectDeliveryOrdersBulk(body, admin.id),
        error => error.code === 'BULK_COLLECTION_STALE' && error.statusCode === 409
    );

    assert.equal(collectionPayments(db, session.id).count, 0);
    assert.equal(stockOf(db, productId), stockBefore);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM operation_idempotency WHERE operation_scope = ?')
        .get('POS_DELIVERY_BULK_COLLECTION').count, 0, 'a rejected batch leaves no committed operation behind');
    db.close();
});

test('a changed amount is detected against the database, not trusted from the client', () => {
    const { db, admin } = createDb();
    const posService = new POSService(db);
    const { session, orders } = seedTwelvePendingOrders(db, posService, admin);
    const body = bulkPayload(session, orders, { currencyCode: currencyOf(db, orders[0].id) });
    body.expectedTotals[2].amount += 1000;

    assert.throws(
        () => posService.collectDeliveryOrdersBulk(body, admin.id),
        error => error.code === 'BULK_COLLECTION_STALE'
    );
    assert.equal(collectionPayments(db, session.id).count, 0);
    db.close();
});

test('a failure part-way through rolls the entire batch back', () => {
    const { db, admin } = createDb();
    const posService = new POSService(db);
    const { productId, session, orders } = seedTwelvePendingOrders(db, posService, admin);
    const stockBefore = stockOf(db, productId);
    const body = bulkPayload(session, orders, { currencyCode: currencyOf(db, orders[0].id) });
    const original = posService.applyDeliveryCollection.bind(posService);
    let calls = 0;
    posService.applyDeliveryCollection = (...args) => {
        calls += 1;
        if (calls === 7) throw new Error('injected failure on the seventh order');
        return original(...args);
    };

    assert.throws(() => posService.collectDeliveryOrdersBulk(body, admin.id), /injected failure/);

    assert.equal(calls, 7);
    assert.equal(collectionPayments(db, session.id).count, 0);
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM orders WHERE payment_status = 'PAID'").get().count, 0);
    assert.equal(db.prepare(
        "SELECT COUNT(*) AS count FROM journal_entries WHERE source_type = 'POS_DELIVERY_COLLECTION'"
    ).get().count, 0);
    assert.equal(stockOf(db, productId), stockBefore);
    posService.applyDeliveryCollection = original;
    assert.equal(posService.collectDeliveryOrdersBulk(body, admin.id).collectedCount, 12, 'the same operation can then be retried');
    db.close();
});

test('duplicate ids, missing totals and oversized batches are rejected before any work', () => {
    const { db, admin } = createDb();
    const posService = new POSService(db);
    const { session, orders } = seedTwelvePendingOrders(db, posService, admin);
    const currency = currencyOf(db, orders[0].id);

    const duplicated = bulkPayload(session, orders.slice(0, 2), { currencyCode: currency });
    duplicated.orderIds = [orders[0].id, orders[0].id];
    assert.throws(() => posService.collectDeliveryOrdersBulk(duplicated, admin.id), error => error.code === 'VALIDATION_ERROR');

    const missingTotal = bulkPayload(session, orders.slice(0, 3), { currencyCode: currency });
    missingTotal.expectedTotals.pop();
    assert.throws(() => posService.collectDeliveryOrdersBulk(missingTotal, admin.id), error => error.code === 'VALIDATION_ERROR');

    const oversized = bulkPayload(session, orders, { currencyCode: currency });
    oversized.orderIds = Array.from({ length: 101 }, (_, index) => `order-${index}`);
    assert.throws(() => posService.collectDeliveryOrdersBulk(oversized, admin.id), error => error.code === 'VALIDATION_ERROR');

    const unsupported = bulkPayload(session, orders.slice(0, 1), { currencyCode: currency, body: { paymentMethod: 'CRYPTO' } });
    assert.throws(() => posService.collectDeliveryOrdersBulk(unsupported, admin.id), error => error.code === 'VALIDATION_ERROR');
    assert.equal(collectionPayments(db, session.id).count, 0);
    db.close();
});

test('a cashier of another branch cannot collect this branch orders', () => {
    const { db, admin } = createDb();
    const posService = new POSService(db);
    const { session, orders } = seedTwelvePendingOrders(db, posService, admin);
    const otherBranchId = Number(db.prepare("INSERT INTO branches (name) VALUES ('فرع آخر')").run().lastInsertRowid);
    const outsiderId = Number(db.prepare(`
        INSERT INTO users (username, password_hash, role_id, branch_id)
        VALUES ('bulk-outsider', 'not-used-in-service-test', 'cashier', ?)
    `).run(otherBranchId).lastInsertRowid);
    const otherSession = posService.openSession({ userId: outsiderId, branchId: otherBranchId, openingCash: 0 });
    const body = bulkPayload(otherSession, orders, { currencyCode: currencyOf(db, orders[0].id) });

    assert.throws(
        () => posService.collectDeliveryOrdersBulk(body, outsiderId),
        error => ['BRANCH_ACCESS_DENIED', 'FORBIDDEN', 'ORDER_NOT_FOUND'].includes(error.code)
    );
    assert.equal(collectionPayments(db, otherSession.id).count, 0);
    assert.equal(collectionPayments(db, session.id).count, 0);
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM orders WHERE payment_status = 'PAID'").get().count, 0);
    db.close();
});

test('an order already collected individually cannot be collected again by a batch', async () => {
    const { db, admin } = createDb();
    const posService = new POSService(db);
    const { session, orders } = seedTwelvePendingOrders(db, posService, admin);
    await posService.collectDeliveryOrder(orders[0].id, { amount: orders[0].amount, paymentMethod: 'CASH', sessionId: session.id }, admin.id);
    const body = bulkPayload(session, orders, { currencyCode: currencyOf(db, orders[0].id) });

    assert.throws(() => posService.collectDeliveryOrdersBulk(body, admin.id), error => error.code === 'BULK_COLLECTION_STALE');
    assert.equal(collectionPayments(db, session.id).count, 1, 'only the original individual collection exists');
    db.close();
});
