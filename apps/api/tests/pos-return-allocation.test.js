const test = require('node:test');
const assert = require('node:assert/strict');

process.env.DMS_DB_PATH = ':memory:';

const { initDB } = require('../src/database');
const { POSService } = require('../src/services/pos.service');
const { InventoryService } = require('../src/services/inventoryService');
const { InvoiceService } = require('../src/services/invoiceService');
const { DiscountService } = require('../src/services/discount.service');

const createDb = () => {
    const db = initDB();
    const admin = db.prepare("SELECT id FROM users WHERE username = 'admin'").get();
    return { db, admin };
};

const seedProductStock = (db, productId, quantity, unitCost) => {
    new InventoryService(db).stockIn({
        branchId: 1,
        productId: Number(productId),
        quantity,
        unitCost,
        type: 'OPENING_BALANCE',
        referenceId: `TEST-OPENING-${productId}-${Date.now()}-${Math.random()}`
    });
};

const makeProduct = (db, name, sku, price, cost = 1) => Number(db.prepare(
    'INSERT INTO products (name, sku, type, price, cost, stock_quantity, min_stock_level) VALUES (?, ?, ?, ?, ?, ?, ?)'
).run(name, sku, 'FINISHED_GOOD', price, cost, 0, 0).lastInsertRowid);

const openSession = (posService, admin) => posService.openSession({
    userId: admin.id, branchId: 1, openingCash: 0
});

const sumRefunds = (db, orderId) => Number(db.prepare(
    "SELECT COALESCE(SUM(amount), 0) as total FROM payments WHERE order_id = ? AND type = 'REFUND' AND status = 'REFUNDED'"
).get(orderId).total || 0);

const journalTotals = (db, sourceId, sourceType) => db.prepare(`
    SELECT SUM(jl.debit) as debit, SUM(jl.credit) as credit
    FROM journal_lines jl
    JOIN journal_entries je ON je.id = jl.entry_id
    WHERE je.source_id = ? AND je.source_type = ?
`).get(sourceId, sourceType);

const orderLinesOf = (db, orderId) => db.prepare(
    'SELECT id, product_id, quantity, unit_price FROM order_lines WHERE order_id = ? ORDER BY id'
).all(orderId);

const assertInvariant = (db, posService, orderId) => {
    const balance = posService.getRefundableBalance(orderId);
    const refunded = sumRefunds(db, orderId);
    assert.ok(Math.abs(balance.refundedTotal - refunded) < 0.000001, 'refunded total must match recorded refunds');
    assert.ok(
        Math.abs((balance.balanceTotal + balance.refundedTotal) - balance.netTotal) < 0.000001,
        'remaining + refunded must equal the original eligible net'
    );
    assert.ok(balance.balanceTotal >= -0.000001, 'balance must never go negative');
    return balance;
};

test('fixed order discount splits evenly: 50+50-10 returns 45 for one line', async () => {
    const { db, admin } = createDb();
    const posService = new POSService(db);
    const a = makeProduct(db, 'Meal A', 'ALLOC-A', 50000);
    const b = makeProduct(db, 'Meal B', 'ALLOC-B', 50000);
    seedProductStock(db, a, 10, 1);
    seedProductStock(db, b, 10, 1);
    const session = openSession(posService, admin);
    const order = posService.createOrder({
        sessionId: session.id,
        items: [{ productId: a, quantity: 1 }, { productId: b, quantity: 1 }],
        discountAmount: 10000,
        discountType: 'FIXED',
        paymentMethod: 'CASH'
    }, admin.id);
    assert.equal(order.totalAmount, 90000);

    const [lineA] = orderLinesOf(db, order.orderId);
    const result = await posService.createReturn({
        orderId: order.orderId, reason: 'one line back', sessionId: session.id,
        items: [{ orderLineId: lineA.id, quantity: 1 }]
    }, admin.id);
    assert.equal(result.totalRefund, 45000);
    const stored = db.prepare('SELECT total_price FROM return_lines WHERE return_id = ?').get(result.returnId);
    assert.equal(stored.total_price, 45000);
    assert.equal(sumRefunds(db, order.orderId), 45000);
    const totals = journalTotals(db, result.returnId, 'POS_RETURNS');
    assert.equal(totals.debit, totals.credit);
    assertInvariant(db, posService, order.orderId);
    db.close();
});

test('full return of both lines never exceeds the eligible paid amount', async () => {
    const { db, admin } = createDb();
    const posService = new POSService(db);
    const a = makeProduct(db, 'Meal A', 'FULL-A', 50000);
    const b = makeProduct(db, 'Meal B', 'FULL-B', 50000);
    seedProductStock(db, a, 10, 1);
    seedProductStock(db, b, 10, 1);
    const session = openSession(posService, admin);
    const order = posService.createOrder({
        sessionId: session.id,
        items: [{ productId: a, quantity: 1 }, { productId: b, quantity: 1 }],
        discountAmount: 10000,
        discountType: 'FIXED',
        paymentMethod: 'CASH'
    }, admin.id);
    const lines = orderLinesOf(db, order.orderId);
    const result = await posService.createReturn({
        orderId: order.orderId, reason: 'full return', sessionId: session.id,
        items: lines.map(line => ({ orderLineId: line.id, quantity: 1 }))
    }, admin.id);
    assert.equal(result.totalRefund, 90000);
    assert.ok(result.totalRefund <= 90000);
    assert.equal(db.prepare('SELECT status FROM orders WHERE id = ?').get(order.orderId).status, 'RETURNED');
    const balance = assertInvariant(db, posService, order.orderId);
    assert.equal(balance.balanceTotal, 0);
    db.close();
});

test('percentage discount allocates pro-rata per line', async () => {
    const { db, admin } = createDb();
    const posService = new POSService(db);
    const a = makeProduct(db, 'Meal A', 'PCT-A', 50000);
    const b = makeProduct(db, 'Meal B', 'PCT-B', 50000);
    seedProductStock(db, a, 10, 1);
    seedProductStock(db, b, 10, 1);
    const session = openSession(posService, admin);
    const order = posService.createOrder({
        sessionId: session.id,
        items: [{ productId: a, quantity: 1 }, { productId: b, quantity: 1 }],
        discountAmount: 10,
        discountType: 'PERCENTAGE',
        paymentMethod: 'CASH'
    }, admin.id);
    assert.equal(order.totalAmount, 90000);
    const [lineA] = orderLinesOf(db, order.orderId);
    const result = await posService.createReturn({
        orderId: order.orderId, reason: 'pct', sessionId: session.id,
        items: [{ orderLineId: lineA.id, quantity: 1 }]
    }, admin.id);
    assert.equal(result.totalRefund, 45000);
    assertInvariant(db, posService, order.orderId);
    db.close();
});

test('fixed coupon via submitOrder spreads over lines, not at gross', async () => {
    const { db, admin } = createDb();
    const posService = new POSService(db);
    const discountService = new DiscountService(db);
    const a = makeProduct(db, 'Meal A', 'CPN-A', 50000);
    const b = makeProduct(db, 'Meal B', 'CPN-B', 50000);
    seedProductStock(db, a, 10, 1);
    seedProductStock(db, b, 10, 1);
    const rule = discountService.createRule({ name: 'coupon rule', type: 'FIXED', value: 10000 });
    discountService.createCoupon({ code: 'SAVE10K', discountRuleId: Number(rule.id) });
    const session = openSession(posService, admin);
    const order = await posService.submitOrder({
        sessionId: session.id,
        orderType: 'TAKEAWAY',
        paymentMethod: 'CASH',
        couponCode: 'SAVE10K',
        printNow: false,
        items: [{ productId: a, quantity: 1 }, { productId: b, quantity: 1 }]
    }, admin.id);
    assert.equal(order.totalAmount, 90000);
    const [lineA] = orderLinesOf(db, order.orderId);
    const result = await posService.createReturn({
        orderId: order.orderId, reason: 'coupon line', sessionId: session.id,
        items: [{ orderLineId: lineA.id, quantity: 1 }]
    }, admin.id);
    assert.equal(result.totalRefund, 45000);
    assertInvariant(db, posService, order.orderId);
    db.close();
});

test('paid addons are part of the line gross and share the discount', async () => {
    const { db, admin } = createDb();
    const posService = new POSService(db);
    const { POSAddonService } = require('../src/services/posAddon.service');
    const addonService = new POSAddonService(db);
    const meal = makeProduct(db, 'Meal', 'ADDON-M', 40000);
    seedProductStock(db, meal, 10, 1);
    const other = makeProduct(db, 'Other', 'ADDON-O', 50000);
    seedProductStock(db, other, 10, 1);
    const addon = addonService.create({ name: 'Cheese', price: 10000, isActive: true, productIds: [meal] }, admin.id);
    const session = openSession(posService, admin);
    const order = posService.createOrder({
        sessionId: session.id,
        items: [
            { productId: meal, quantity: 1, addons: [{ addonId: addon.id, quantity: 1 }] },
            { productId: other, quantity: 1 }
        ],
        discountAmount: 10000,
        discountType: 'FIXED',
        paymentMethod: 'CASH'
    }, admin.id);
    assert.equal(order.totalAmount, 90000);
    const [lineMeal] = orderLinesOf(db, order.orderId);
    assert.equal(lineMeal.unit_price, 50000);
    const result = await posService.createReturn({
        orderId: order.orderId, reason: 'addon line', sessionId: session.id,
        items: [{ orderLineId: lineMeal.id, quantity: 1 }]
    }, admin.id);
    assert.equal(result.totalRefund, 45000);
    assertInvariant(db, posService, order.orderId);
    db.close();
});

test('quantity 3 returned one by one never exceeds the line net', async () => {
    const { db, admin } = createDb();
    const posService = new POSService(db);
    const meal = makeProduct(db, 'Bulk Meal', 'BULK-3', 30000);
    seedProductStock(db, meal, 10, 1);
    const session = openSession(posService, admin);
    const order = posService.createOrder({
        sessionId: session.id,
        items: [{ productId: meal, quantity: 3 }],
        discountAmount: 15000,
        discountType: 'FIXED',
        paymentMethod: 'CASH'
    }, admin.id);
    assert.equal(order.totalAmount, 75000);
    const [line] = orderLinesOf(db, order.orderId);
    const refunds = [];
    for (let i = 0; i < 3; i += 1) {
        const result = await posService.createReturn({
            orderId: order.orderId, reason: `part ${i + 1}`, sessionId: session.id,
            items: [{ orderLineId: line.id, quantity: 1 }]
        }, admin.id);
        refunds.push(result.totalRefund);
    }
    assert.deepEqual(refunds, [25000, 25000, 25000]);
    assert.equal(sumRefunds(db, order.orderId), 75000);
    await assert.rejects(
        () => posService.createReturn({
            orderId: order.orderId, reason: 'over', sessionId: session.id,
            items: [{ orderLineId: line.id, quantity: 1 }]
        }, admin.id),
        /Invalid return quantity/
    );
    assertInvariant(db, posService, order.orderId);
    db.close();
});

test('service charge is charged at sale but never refunded', async () => {
    const { db, admin } = createDb();
    db.prepare("INSERT OR IGNORE INTO accounts (code, name, type) VALUES ('4300', 'Service Charge', 'REVENUE')").run();
    const posService = new POSService(db);
    const a = makeProduct(db, 'Meal A', 'SVC-A', 50000);
    const b = makeProduct(db, 'Meal B', 'SVC-B', 50000);
    seedProductStock(db, a, 10, 1);
    seedProductStock(db, b, 10, 1);
    const session = openSession(posService, admin);
    const order = posService.createOrder({
        sessionId: session.id,
        items: [{ productId: a, quantity: 1 }, { productId: b, quantity: 1 }],
        discountAmount: 10000,
        discountType: 'FIXED',
        serviceCharge: 5000,
        paymentMethod: 'CASH'
    }, admin.id);
    assert.equal(order.totalAmount, 95000);
    const lines = orderLinesOf(db, order.orderId);
    const result = await posService.createReturn({
        orderId: order.orderId, reason: 'full with fee', sessionId: session.id,
        items: lines.map(line => ({ orderLineId: line.id, quantity: 1 }))
    }, admin.id);
    assert.equal(result.totalRefund, 90000);
    assertInvariant(db, posService, order.orderId);
    db.close();
});

test('SYP whole units: large amounts allocate exact integers with deterministic remainder', async () => {
    const { db, admin } = createDb();
    db.prepare("UPDATE currencies SET decimal_places = 0 WHERE code = 'SYP'").run();
    const posService = new POSService(db);
    const a = makeProduct(db, 'Big A', 'BIG-A', 1000001);
    const b = makeProduct(db, 'Big B', 'BIG-B', 1000001);
    seedProductStock(db, a, 10, 1);
    seedProductStock(db, b, 10, 1);
    const session = openSession(posService, admin);
    const order = posService.createOrder({
        sessionId: session.id,
        items: [{ productId: a, quantity: 1 }, { productId: b, quantity: 1 }],
        discountAmount: 333333,
        discountType: 'FIXED',
        paymentMethod: 'CASH'
    }, admin.id);
    assert.equal(order.totalAmount, 1666669);
    const [lineA, lineB] = orderLinesOf(db, order.orderId);
    const first = await posService.createReturn({
        orderId: order.orderId, reason: 'big 1', sessionId: session.id,
        items: [{ orderLineId: lineA.id, quantity: 1 }]
    }, admin.id);
    assert.equal(first.totalRefund, 833334);
    assert.ok(Number.isInteger(first.totalRefund));
    const second = await posService.createReturn({
        orderId: order.orderId, reason: 'big 2', sessionId: session.id,
        items: [{ orderLineId: lineB.id, quantity: 1 }]
    }, admin.id);
    assert.equal(second.totalRefund, 833335);
    assert.equal(sumRefunds(db, order.orderId), 1666669);
    const balance = assertInvariant(db, posService, order.orderId);
    assert.equal(balance.balanceTotal, 0);
    db.close();
});

test('card tender refunds to the bank and mixed tender splits by original payments', async () => {
    const { db, admin } = createDb();
    const posService = new POSService(db);
    const a = makeProduct(db, 'Meal A', 'CARD-A', 50000);
    const b = makeProduct(db, 'Meal B', 'CARD-B', 50000);
    seedProductStock(db, a, 10, 1);
    seedProductStock(db, b, 10, 1);
    const session = openSession(posService, admin);

    const cardOrder = posService.createOrder({
        sessionId: session.id,
        items: [{ productId: a, quantity: 1 }],
        paymentMethod: 'CARD'
    }, admin.id);
    const [cardLine] = orderLinesOf(db, cardOrder.orderId);
    const cardResult = await posService.createReturn({
        orderId: cardOrder.orderId, reason: 'card back', sessionId: session.id,
        items: [{ orderLineId: cardLine.id, quantity: 1 }]
    }, admin.id);
    assert.equal(cardResult.totalRefund, 50000);
    assert.deepEqual(cardResult.refundMethods.map(m => m.method), ['CARD']);
    const bankId = db.prepare("SELECT id FROM accounts WHERE code = '1020'").get()?.id
        ?? db.prepare("SELECT id FROM accounts WHERE type = 'BANK' ORDER BY id LIMIT 1").get()?.id;
    if (bankId) {
        const bankCredit = db.prepare(`
            SELECT SUM(jl.credit) as credit FROM journal_lines jl
            JOIN journal_entries je ON je.id = jl.entry_id
            WHERE je.source_id = ? AND je.source_type = 'POS_RETURNS' AND jl.account_id = ?
        `).get(cardResult.returnId, bankId).credit;
        assert.equal(Number(bankCredit || 0), 50000);
    }
    const cardTotals = journalTotals(db, cardResult.returnId, 'POS_RETURNS');
    assert.equal(cardTotals.debit, cardTotals.credit);

    // Split tender recorded at POS: 50000 cash + 40000 card on a 90000 order.
    const mixed = posService.createOrder({
        sessionId: session.id,
        items: [{ productId: a, quantity: 1 }, { productId: b, quantity: 1 }],
        discountAmount: 10000,
        discountType: 'FIXED',
        paymentMethod: 'CASH'
    }, admin.id);
    const payRow = db.prepare("SELECT id FROM payments WHERE order_id = ? AND type = 'PAYMENT'").get(mixed.orderId);
    db.prepare('UPDATE payments SET amount = ?, base_total_amount = ? WHERE id = ?').run(50000, 50000, payRow.id);
    const { randomUUID } = require('crypto');
    db.prepare(`INSERT INTO payments (id, order_id, session_id, type, method, amount, status, created_by, currency_code, exchange_rate, base_currency_code, base_total_amount, total_before_discount)
        VALUES (?, ?, ?, 'PAYMENT', 'CARD', 40000, 'COMPLETED', ?, 'SYP', 1, 'SYP', 40000, 40000)`)
        .run(randomUUID(), mixed.orderId, session.id, admin.id);
    const mixedLines = orderLinesOf(db, mixed.orderId);
    const mixedResult = await posService.createReturn({
        orderId: mixed.orderId, reason: 'mixed back', sessionId: session.id,
        items: mixedLines.map(line => ({ orderLineId: line.id, quantity: 1 }))
    }, admin.id);
    assert.equal(mixedResult.totalRefund, 90000);
    assert.deepEqual(
        mixedResult.refundMethods.map(m => `${m.method}:${m.amount}`).sort(),
        ['CARD:40000', 'CASH:50000']
    );
    const mixedTotals = journalTotals(db, mixedResult.returnId, 'POS_RETURNS');
    assert.equal(mixedTotals.debit, mixedTotals.credit);
    assertInvariant(db, posService, mixed.orderId);
    db.close();
});

test('credit order return reduces the customer receivable, never cash', async () => {
    const { db, admin } = createDb();
    const posService = new POSService(db);
    const { InvoiceService } = require('../src/services/invoiceService');
    const customer = new InvoiceService(db).createCustomer({ name: 'Credit Refund', phone: '0999000099' });
    const meal = makeProduct(db, 'Credit Meal', 'CRD-M', 60000);
    seedProductStock(db, meal, 10, 1);
    const session = openSession(posService, admin);
    const order = posService.createOrder({
        sessionId: session.id,
        customerId: customer.id,
        items: [{ productId: meal, quantity: 1 }],
        paymentMethod: 'CREDIT'
    }, admin.id);
    const [line] = orderLinesOf(db, order.orderId);
    const result = await posService.createReturn({
        orderId: order.orderId, reason: 'credit back', sessionId: session.id,
        items: [{ orderLineId: line.id, quantity: 1 }]
    }, admin.id);
    assert.equal(result.totalRefund, 60000);
    assert.deepEqual(result.refundMethods.map(m => m.method), ['CREDIT']);
    const receivableId = db.prepare('SELECT receivable_account_id FROM customers WHERE id = ?').get(customer.id).receivable_account_id;
    const recCredit = db.prepare(`
        SELECT SUM(jl.credit) as credit FROM journal_lines jl
        JOIN journal_entries je ON je.id = jl.entry_id
        WHERE je.source_id = ? AND je.source_type = 'POS_RETURNS' AND jl.account_id = ?
    `).get(result.returnId, receivableId).credit;
    assert.equal(Number(recCredit || 0), 60000);
    assertInvariant(db, posService, order.orderId);
    db.close();
});

test('return after a product price change still uses the invoice snapshot', async () => {
    const { db, admin } = createDb();
    const posService = new POSService(db);
    const a = makeProduct(db, 'Meal A', 'PX-A', 50000);
    const b = makeProduct(db, 'Meal B', 'PX-B', 50000);
    seedProductStock(db, a, 10, 1);
    seedProductStock(db, b, 10, 1);
    const session = openSession(posService, admin);
    const order = posService.createOrder({
        sessionId: session.id,
        items: [{ productId: a, quantity: 1 }, { productId: b, quantity: 1 }],
        discountAmount: 10000,
        discountType: 'FIXED',
        paymentMethod: 'CASH'
    }, admin.id);
    db.prepare('UPDATE products SET price = ? WHERE id = ?').run(999999, a);
    db.prepare('UPDATE products SET price = ? WHERE id = ?').run(1, b);
    const [lineA] = orderLinesOf(db, order.orderId);
    const result = await posService.createReturn({
        orderId: order.orderId, reason: 'price moved', sessionId: session.id,
        items: [{ orderLineId: lineA.id, quantity: 1 }]
    }, admin.id);
    assert.equal(result.totalRefund, 45000);
    assertInvariant(db, posService, order.orderId);
    db.close();
});

test('manufactured meal return refunds money without restocking cooked components', async () => {
    const { db, admin } = createDb();
    const posService = new POSService(db);
    const doughId = Number(db.prepare(
        'INSERT INTO products (name, sku, type, price, cost, stock_quantity, min_stock_level) VALUES (?, ?, ?, ?, ?, ?, ?)'
    ).run('Dough', 'MFG-DOUGH', 'RAW_MATERIAL', 0, 1000, 0, 0).lastInsertRowid);
    const pizzaId = Number(db.prepare(
        'INSERT INTO products (name, sku, type, price, cost, stock_quantity, min_stock_level) VALUES (?, ?, ?, ?, ?, ?, ?)'
    ).run('Pizza', 'MFG-PIZZA', 'FINISHED_GOOD', 50000, 0, 0, 0).lastInsertRowid);
    db.prepare('INSERT INTO recipes (product_id, ingredient_id, quantity, waste_percent) VALUES (?, ?, ?, ?)').run(pizzaId, doughId, 2, 0);
    seedProductStock(db, doughId, 10, 1000);
    const session = openSession(posService, admin);
    const order = posService.createOrder({
        sessionId: session.id,
        items: [{ productId: pizzaId, quantity: 1 }],
        discountAmount: 10000,
        discountType: 'FIXED',
        paymentMethod: 'CASH'
    }, admin.id);
    assert.equal(order.totalAmount, 40000);
    assert.equal(db.prepare('SELECT quantity_on_hand FROM inventory_stock WHERE branch_id = 1 AND product_id = ?').get(doughId).quantity_on_hand, 8);
    const [line] = orderLinesOf(db, order.orderId);
    const result = await posService.createReturn({
        orderId: order.orderId, reason: 'mfg back', sessionId: session.id,
        items: [{ orderLineId: line.id, quantity: 1 }]
    }, admin.id);
    assert.equal(result.totalRefund, 40000);
    assert.equal(db.prepare('SELECT quantity_on_hand FROM inventory_stock WHERE branch_id = 1 AND product_id = ?').get(doughId).quantity_on_hand, 8);
    assert.equal(db.prepare("SELECT COUNT(*) as c FROM inventory_movements WHERE reference_id = ? AND type = 'RETURN'").get(result.returnId).c, 0);
    assertInvariant(db, posService, order.orderId);
    db.close();
});
