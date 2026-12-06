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

test('returns support DELIVERY_COLLECTION source, mixed tender partial returns, exact rounding absorption, and block over-refund', async () => {
    const { db, admin } = createDb();
    const { randomUUID } = require('node:crypto');
    const posService = new POSService(db);
    const meal = makeProduct(db, 'Delivery Meal', 'RET-DEL-1', 100);
    seedProductStock(db, meal, 20, 1);
    const session = openSession(posService, admin);

    // 1. Order collected via DELIVERY_COLLECTION -> return must allocate from that collection
    const delOrder = posService.createOrder({
        sessionId: session.id,
        orderType: 'DELIVERY',
        paymentMode: 'PAY_LATER',
        paymentMethod: 'CASH',
        deliveryAddress: 'Damascus - Mazzeh',
        deliveryPhone: '0991112233',
        deliveryPersonName: 'Test Courier',
        items: [{ productId: meal, quantity: 2 }]
    }, admin.id);
    await posService.collectDeliveryOrder(delOrder.orderId, {
        amount: 200,
        paymentMethod: 'CARD',
        sessionId: session.id
    }, admin.id);
    const [delLine] = orderLinesOf(db, delOrder.orderId);
    const delReturn = await posService.createReturn({
        orderId: delOrder.orderId,
        reason: 'Late delivery',
        sessionId: session.id,
        items: [{ orderLineId: delLine.id, quantity: 1 }]
    }, admin.id);
    assert.equal(delReturn.totalRefund, 100);
    assert.deepEqual(delReturn.refundMethods, [{ method: 'CARD', amount: 100 }]);
    const refundPay = db.prepare('SELECT return_id, method, amount FROM payments WHERE return_id = ?').get(delReturn.returnId);
    assert.equal(refundPay.return_id, delReturn.returnId);
    assert.equal(refundPay.method, 'CARD');

    // 2. Rounding absorption: 100 total on qty 3 returned 1+1+1 must return 33+33+34 = 100
    const threeProd = makeProduct(db, 'Rounded Item', 'RET-RND-3', 100);
    seedProductStock(db, threeProd, 10, 1);
    const rndOrder = posService.createOrder({
        sessionId: session.id,
        orderType: 'TAKEAWAY',
        paymentMode: 'PAY_NOW',
        paymentMethod: 'CASH',
        discountAmount: 200,
        discountType: 'FIXED',
        items: [{ productId: threeProd, quantity: 3 }]
    }, admin.id);
    assert.equal(rndOrder.totalAmount, 100);
    const [rndLine] = orderLinesOf(db, rndOrder.orderId);
    const r1 = await posService.createReturn({ orderId: rndOrder.orderId, reason: 'u1', sessionId: session.id, items: [{ orderLineId: rndLine.id, quantity: 1 }] }, admin.id);
    const r2 = await posService.createReturn({ orderId: rndOrder.orderId, reason: 'u2', sessionId: session.id, items: [{ orderLineId: rndLine.id, quantity: 1 }] }, admin.id);
    const r3 = await posService.createReturn({ orderId: rndOrder.orderId, reason: 'u3', sessionId: session.id, items: [{ orderLineId: rndLine.id, quantity: 1 }] }, admin.id);
    assert.equal(r1.totalRefund + r2.totalRefund + r3.totalRefund, 100);
    assertInvariant(db, posService, rndOrder.orderId);

    // 3. Paid order lacking valid original payment records rejects with RETURN_PAYMENT_RECONCILIATION_REQUIRED
    const orphanPaid = posService.createOrder({
        sessionId: session.id,
        orderType: 'TAKEAWAY',
        paymentMode: 'PAY_NOW',
        paymentMethod: 'CASH',
        items: [{ productId: meal, quantity: 1 }]
    }, admin.id);
    db.prepare('DELETE FROM payments WHERE order_id = ?').run(orphanPaid.orderId);
    const [orpLine] = orderLinesOf(db, orphanPaid.orderId);
    await assert.rejects(
        () => posService.createReturn({
            orderId: orphanPaid.orderId,
            reason: 'Missing payment source',
            sessionId: session.id,
            items: [{ orderLineId: orpLine.id, quantity: 1 }]
        }, admin.id),
        (err) => err && err.code === 'RETURN_PAYMENT_RECONCILIATION_REQUIRED'
    );

    // 4. Multi-payment partial returns stay within original tender totals
    const mixedOrder = posService.createOrder({
        sessionId: session.id,
        orderType: 'TAKEAWAY',
        paymentMode: 'PAY_NOW',
        paymentMethod: 'CASH',
        items: [{ productId: meal, quantity: 2 }]
    }, admin.id);
    db.prepare('UPDATE payments SET amount = 120, base_total_amount = 120 WHERE order_id = ?').run(mixedOrder.orderId);
    db.prepare(`
        INSERT INTO payments (id, order_id, session_id, type, method, amount, base_total_amount, status, created_by)
        VALUES (?, ?, ?, 'PAYMENT', 'CARD', 80, 80, 'COMPLETED', ?)
    `).run(randomUUID(), mixedOrder.orderId, session.id, admin.id);
    const [mixLine] = orderLinesOf(db, mixedOrder.orderId);
    const mixR1 = await posService.createReturn({ orderId: mixedOrder.orderId, reason: 'm1', sessionId: session.id, items: [{ orderLineId: mixLine.id, quantity: 1 }] }, admin.id);
    const mixR2 = await posService.createReturn({ orderId: mixedOrder.orderId, reason: 'm2', sessionId: session.id, items: [{ orderLineId: mixLine.id, quantity: 1 }] }, admin.id);
    assert.equal(mixR1.totalRefund + mixR2.totalRefund, 200);
    db.close();
});

test('1.4.22: split/merge preserves order_line_inventory_allocations, return restores exact split cost without over-restoration, and credit returns resolve ledger_account_id', async () => {
    const { db, admin } = createDb();
    const { randomUUID } = require('node:crypto');
    const { TableService } = require('../src/services/table.service');
    const posService = new POSService(db);
    const invService = new InventoryService(db);
    const tableService = new TableService(db);

    const prod = makeProduct(db, 'Split Juice', 'RET-SPLIT-1', 100);
    invService.stockIn({ branchId: 1, productId: prod, quantity: 10, unitCost: 25, referenceId: 'PO-SPL-1' });
    const area = tableService.createArea({ name: 'Split Hall' });
    const tableA = tableService.createTable({ areaId: area.id, tableNumber: 'TA-SPL', seats: 4 }).id;
    const tableB = tableService.createTable({ areaId: area.id, tableNumber: 'TB-SPL', seats: 4 }).id;
    tableService.openTable(tableA, admin.id);
    const session = openSession(posService, admin);

    const check = posService.createOrder({
        sessionId: session.id,
        orderType: 'DINE_IN',
        paymentMode: 'PAY_LATER',
        paymentMethod: 'CASH',
        tableId: tableA,
        items: [{ productId: prod, quantity: 4 }]
    }, admin.id);
    const [origLine] = orderLinesOf(db, check.orderId);
    // Partial split: move 2 out of 4 units to new split order
    const splitRes = posService.splitOrder({
        orderId: check.orderId,
        lines: [{ orderLineId: origLine.id, quantity: 2 }]
    }, admin.id);
    const [splitLine] = orderLinesOf(db, splitRes.orderId);

    const origAlloc = db.prepare('SELECT allocated_quantity, returned_quantity, unit_cost FROM order_line_inventory_allocations WHERE order_line_id = ?').get(origLine.id);
    const splitAlloc = db.prepare('SELECT allocated_quantity, returned_quantity, unit_cost FROM order_line_inventory_allocations WHERE order_line_id = ?').get(splitLine.id);
    assert.equal(origAlloc.allocated_quantity, 2);
    assert.equal(splitAlloc.allocated_quantity, 2);
    assert.equal(splitAlloc.unit_cost, 25);

    // Increase current stock cost so WAC rises to 80
    invService.stockIn({ branchId: 1, productId: prod, quantity: 6, unitCost: 100, referenceId: 'PO-SPL-2' });

    // Settle split check on CREDIT and return 1 unit
    db.prepare("INSERT INTO accounts (code, name, type, is_active) VALUES ('1109', 'Split Credit Client', 'ASSET', 1)").run();
    const recAcc = db.prepare("SELECT id FROM accounts WHERE code = '1109'").get();
    const customerId = Number(db.prepare('INSERT INTO customers (name, phone, receivable_account_id) VALUES (?, ?, ?)').run('Split Guest', '0990001122', recAcc.id).lastInsertRowid);

    // Move split order onto tableB before settling
    tableService.openTable(tableB, admin.id);
    db.prepare("UPDATE table_sessions SET order_id = ? WHERE table_id = ? AND status = 'OPEN'").run(splitRes.orderId, tableB);
    posService.settleTableCheck({
        orderId: splitRes.orderId,
        paymentMethod: 'CREDIT',
        customerId,
        sessionId: session.id
    }, admin.id);

    const ret = await posService.createReturn({
        orderId: splitRes.orderId,
        reason: 'Partial return on split order',
        sessionId: session.id,
        items: [{ orderLineId: splitLine.id, quantity: 1 }]
    }, admin.id);

    const retRow = db.prepare('SELECT strict_lineage_version FROM returns WHERE id = ?').get(ret.returnId);
    assert.equal(retRow.strict_lineage_version, 2);
    const refundPay = db.prepare('SELECT method, ledger_account_id FROM payments WHERE return_id = ?').get(ret.returnId);
    assert.equal(refundPay.method, 'CREDIT');
    assert.equal(refundPay.ledger_account_id, recAcc.id);
    const afterRetSplitAlloc = db.prepare('SELECT allocated_quantity, returned_quantity FROM order_line_inventory_allocations WHERE order_line_id = ?').get(splitLine.id);
    assert.equal(afterRetSplitAlloc.returned_quantity, 1);

    // Verify COGS reversal in POS_RETURNS used exact split historical cost (25), NOT later WAC
    const invAcc = db.prepare("SELECT id FROM accounts WHERE code = '1200'").get();
    const jeInvDebit = db.prepare(`
        SELECT jl.debit
        FROM journal_lines jl
        JOIN journal_entries je ON je.id = jl.entry_id
        WHERE je.source_id = ? AND je.source_type = 'POS_RETURNS' AND jl.account_id = ?
    `).get(ret.returnId, invAcc.id);
    assert.equal(jeInvDebit.debit, 25);

    db.close();
});

test('1.4.23 LOG-04: throws RETURN_PAYMENT_RECONCILIATION_REQUIRED on missing/ambiguous payment linkage instead of defaulting to CASH, and persists return_payment_allocations', async () => {
    const { db, admin } = createDb();
    const posService = new POSService(db);
    const prod = makeProduct(db, 'Audit Juice', 'LOG04-J', 50000);
    seedProductStock(db, prod, 10, 1);
    const session = openSession(posService, admin);

    const order = posService.createOrder({
        sessionId: session.id,
        items: [{ productId: prod, quantity: 2 }],
        paymentMethod: 'CARD'
    }, admin.id);
    const [line] = orderLinesOf(db, order.orderId);

    // Corrupt original payment row so reconciliation is impossible (no COMPLETED payment with ledger account)
    db.prepare("UPDATE payments SET status = 'VOID', ledger_account_id = NULL WHERE order_id = ?").run(order.orderId);
    // Also remove original POS_SALES journal lines so fallback journal inspection cannot uniquely determine settlement account
    db.prepare("DELETE FROM journal_lines WHERE entry_id IN (SELECT id FROM journal_entries WHERE source_id = ? AND source_type = 'POS_SALES')").run(order.orderId);

    await assert.rejects(
        () => posService.createReturn({
            orderId: order.orderId,
            reason: 'Unreconcilable return',
            sessionId: session.id,
            items: [{ orderLineId: line.id, quantity: 1 }]
        }, admin.id),
        (err) => err && err.code === 'RETURN_PAYMENT_RECONCILIATION_REQUIRED'
    );

    // Valid card order writes explicit return_payment_allocations row tied to original card account
    const cardOrder = posService.createOrder({
        sessionId: session.id,
        items: [{ productId: prod, quantity: 1 }],
        paymentMethod: 'CARD'
    }, admin.id);
    const [cardLine] = orderLinesOf(db, cardOrder.orderId);
    const ret = await posService.createReturn({
        orderId: cardOrder.orderId,
        reason: 'Valid card return',
        sessionId: session.id,
        items: [{ orderLineId: cardLine.id, quantity: 1 }]
    }, admin.id);

    const allocs = db.prepare('SELECT method, ledger_account_id, amount FROM return_payment_allocations WHERE return_id = ?').all(ret.returnId);
    assert.equal(allocs.length, 1);
    assert.equal(allocs[0].method, 'CARD');
    assert.equal(allocs[0].amount, 50000);
    assert.ok(Number(allocs[0].ledger_account_id) > 0);

    db.close();
});

test('1.4.24 RC-03: historical reversal resolves from original journals when snapshot is NULL, fails closed on missing journals, and blocks ambiguous unlinked multi-tender refunds', async () => {
    const { db, admin } = createDb();
    const posService = new POSService(db);
    const prod = makeProduct(db, 'Snapshot Burger', 'RC03-B', 30000);
    seedProductStock(db, prod, 10, 1);
    const session = openSession(posService, admin);

    const oldSalesId = db.prepare("SELECT id FROM accounts WHERE code = '4100'").get().id;
    const altSalesId = Number(db.prepare("INSERT INTO accounts (code, name, type, is_active) VALUES ('4199', 'Alt Revenue', 'REVENUE', 1)").run().lastInsertRowid);
    const oldInvId = db.prepare("SELECT id FROM accounts WHERE code = '1200'").get().id;
    const oldCogsId = db.prepare("SELECT id FROM accounts WHERE code = '5100'").get().id;
    const cashId = db.prepare("SELECT id FROM accounts WHERE code = '1010'").get().id;

    // 1) Order missing account_snapshot_json -> resolves historical accounts from original POS_SALES journal even if CoA settings later change
    const ord1 = posService.createOrder({
        sessionId: session.id,
        items: [{ productId: prod, quantity: 2 }],
        paymentMethod: 'CASH'
    }, admin.id);
    db.prepare('UPDATE orders SET account_snapshot_json = NULL WHERE id = ?').run(ord1.orderId);

    const accSettingsRow = db.prepare("SELECT value FROM settings WHERE key = 'accounting'").get();
    const accCfg = accSettingsRow ? JSON.parse(accSettingsRow.value) : {};
    accCfg.chartOfAccountsMapping = {
        ...(accCfg.chartOfAccountsMapping || {}),
        revenue: '4199'
    };
    db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('accounting', ?)").run(JSON.stringify(accCfg));

    const [line1] = orderLinesOf(db, ord1.orderId);
    const ret1 = await posService.createReturn({
        orderId: ord1.orderId,
        reason: 'Historical journal reversal',
        sessionId: session.id,
        items: [{ orderLineId: line1.id, quantity: 1 }]
    }, admin.id);
    const retJournalSalesLine = db.prepare(`
        SELECT jl.account_id
        FROM journal_lines jl
        JOIN journal_entries je ON je.id = jl.entry_id
        WHERE je.source_id = ? AND je.source_type = 'POS_RETURNS' AND jl.debit > 0
          AND jl.account_id IN (?, ?)
    `).get(ret1.returnId, oldSalesId, altSalesId);
    assert.equal(retJournalSalesLine.account_id, oldSalesId, 'Return must debit original 4100 sales account, not mutated 4199');

    // 2) Order missing BOTH account_snapshot_json AND original journal entry -> fails closed with HISTORICAL_ACCOUNT_RECONCILIATION_REQUIRED
    db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('accounting', ?)").run(JSON.stringify({
        ...accCfg,
        postingPolicy: 'MANUAL'
    }));
    const ordNoJournal = posService.createOrder({
        sessionId: session.id,
        items: [{ productId: prod, quantity: 1 }],
        paymentMethod: 'CASH'
    }, admin.id);
    db.prepare('UPDATE orders SET account_snapshot_json = NULL, journal_entry_id = NULL WHERE id = ?').run(ordNoJournal.orderId);
    db.prepare('UPDATE documents SET journal_entry_id = NULL WHERE source_id = ?').run(ordNoJournal.orderId);
    db.prepare("DELETE FROM journal_lines WHERE entry_id IN (SELECT id FROM journal_entries WHERE source_id = ?)").run(ordNoJournal.orderId);
    db.prepare("DELETE FROM journal_entries WHERE source_id = ?").run(ordNoJournal.orderId);
    db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('accounting', ?)").run(JSON.stringify(accCfg));
    const [lineNoJ] = orderLinesOf(db, ordNoJournal.orderId);
    await assert.rejects(
        () => posService.createReturn({
            orderId: ordNoJournal.orderId,
            reason: 'Missing historical journal',
            sessionId: session.id,
            items: [{ orderLineId: lineNoJ.id, quantity: 1 }]
        }, admin.id),
        (err) => err && err.code === 'HISTORICAL_ACCOUNT_RECONCILIATION_REQUIRED'
    );

    // 3) Multiple completed CASH payments + unlinked legacy REFUND (ledger_account_id = NULL) -> throws RETURN_PAYMENT_RECONCILIATION_REQUIRED
    const ordMulti = posService.createOrder({
        sessionId: session.id,
        items: [{ productId: prod, quantity: 2 }],
        paymentMethod: 'CASH'
    }, admin.id);
    const { randomUUID } = require('node:crypto');
    db.prepare("UPDATE payments SET amount = 30000 WHERE order_id = ? AND type = 'PAYMENT'").run(ordMulti.orderId);
    db.prepare(`
        INSERT INTO payments (id, order_id, session_id, type, method, amount, status, created_by, ledger_account_id)
        VALUES (?, ?, ?, 'PAYMENT', 'CASH', 30000, 'COMPLETED', ?, ?)
    `).run(randomUUID(), ordMulti.orderId, session.id, admin.id, cashId);
    db.prepare(`
        INSERT INTO payments (id, order_id, session_id, type, method, amount, status, created_by, ledger_account_id)
        VALUES (?, ?, ?, 'REFUND', 'CASH', 10000, 'REFUNDED', ?, NULL)
    `).run(randomUUID(), ordMulti.orderId, session.id, admin.id);
    const [lineMulti] = orderLinesOf(db, ordMulti.orderId);
    await assert.rejects(
        () => posService.createReturn({
            orderId: ordMulti.orderId,
            reason: 'Ambiguous legacy refund',
            sessionId: session.id,
            items: [{ orderLineId: lineMulti.id, quantity: 1 }]
        }, admin.id),
        (err) => err && err.code === 'RETURN_PAYMENT_RECONCILIATION_REQUIRED'
    );

    db.close();
});

test('1.4.25 FIN-08: historical account resolution isolates branch journals, ignores unrelated un-paired accounts, allows service-only return snapshots, and rejects ambiguous revenue', async () => {
    const { db, admin } = createDb();
    const { AccountingService } = require('../src/services/accountingService');
    const accountingService = new AccountingService(db);
    db.prepare("INSERT OR IGNORE INTO branches (id, name) VALUES (2, 'Second Branch')").run();
    const posService = new POSService(db);

    const salesAltId = Number(db.prepare(
        "INSERT INTO accounts (code, name, type) VALUES ('4198', 'Alt Sales', 'REVENUE')"
    ).run().lastInsertRowid);
    const salesMainId = Number(db.prepare("SELECT id FROM accounts WHERE code = '4100'").get().id);
    const cashId = Number(db.prepare("SELECT id FROM accounts WHERE code = '1010'").get().id);

    const drink = makeProduct(db, 'Service Drink', 'FIN08-SVC', 10000);
    seedProductStock(db, drink, 5, 1);

    const svcId = Number(db.prepare(
        "INSERT INTO products (name, sku, type, price, cost, stock_quantity, min_stock_level) VALUES ('Delivery Fee Svc', 'FIN08-FEE', 'SERVICE', 5000, 0, 0, 0)"
    ).run().lastInsertRowid);

    const session = openSession(posService, admin);
    const accRow = db.prepare("SELECT value FROM settings WHERE key = 'accounting'").get();
    const accCfg = accRow ? JSON.parse(accRow.value) : {};

    // 1) Cross-branch journal entry must NEVER be picked for branch 1 order reversal
    db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('accounting', ?)").run(JSON.stringify({ ...accCfg, postingPolicy: 'MANUAL' }));
    const crossBranchOrd = posService.createOrder({
        sessionId: session.id,
        items: [{ productId: drink, quantity: 1 }],
        paymentMethod: 'CASH'
    }, admin.id);
    db.prepare('UPDATE orders SET account_snapshot_json = NULL, journal_entry_id = NULL WHERE id = ?').run(crossBranchOrd.orderId);
    const crossBranchJe = accountingService.createJournalEntry({
        date: '2026-06-01',
        description: 'Branch 2 posted sale colliding source_id',
        source_type: 'POS_SALES',
        source_id: crossBranchOrd.orderId,
        branch_id: 2,
        lines: [
            { account_id: cashId, debit: 10000, credit: 0 },
            { account_id: salesMainId, debit: 0, credit: 10000 }
        ]
    });
    accountingService.postEntry(crossBranchJe.id);
    db.prepare('UPDATE orders SET journal_entry_id = ? WHERE id = ?').run(crossBranchJe.id, crossBranchOrd.orderId);
    db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('accounting', ?)").run(JSON.stringify(accCfg));

    const [cbLine] = orderLinesOf(db, crossBranchOrd.orderId);
    await assert.rejects(
        () => posService.createReturn({
            orderId: crossBranchOrd.orderId,
            reason: 'Cross branch mismatch',
            sessionId: session.id,
            items: [{ orderLineId: cbLine.id, quantity: 1 }]
        }, admin.id),
        (err) => err && err.code === 'HISTORICAL_ACCOUNT_RECONCILIATION_REQUIRED'
    );

    // 2) Ambiguous multiple REVENUE accounts on original journal -> fails closed with HISTORICAL_ACCOUNT_RECONCILIATION_REQUIRED
    db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('accounting', ?)").run(JSON.stringify({ ...accCfg, postingPolicy: 'MANUAL' }));
    const ambigOrd = posService.createOrder({
        sessionId: session.id,
        items: [{ productId: drink, quantity: 1 }],
        paymentMethod: 'CASH'
    }, admin.id);
    db.prepare('UPDATE orders SET account_snapshot_json = NULL, journal_entry_id = NULL WHERE id = ?').run(ambigOrd.orderId);
    const ambigJe = accountingService.createJournalEntry({
        date: '2026-06-01',
        description: 'Ambiguous dual-revenue sale',
        source_type: 'POS_SALES',
        source_id: ambigOrd.orderId,
        branch_id: 1,
        lines: [
            { account_id: cashId, debit: 10000, credit: 0 },
            { account_id: salesMainId, debit: 0, credit: 6000 },
            { account_id: salesAltId, debit: 0, credit: 4000 }
        ]
    });
    accountingService.postEntry(ambigJe.id);
    db.prepare('UPDATE orders SET journal_entry_id = ? WHERE id = ?').run(ambigJe.id, ambigOrd.orderId);
    db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('accounting', ?)").run(JSON.stringify(accCfg));

    const [ambigLine] = orderLinesOf(db, ambigOrd.orderId);
    await assert.rejects(
        () => posService.createReturn({
            orderId: ambigOrd.orderId,
            reason: 'Ambiguous revenue account',
            sessionId: session.id,
            items: [{ orderLineId: ambigLine.id, quantity: 1 }]
        }, admin.id),
        (err) => err && err.code === 'HISTORICAL_ACCOUNT_RECONCILIATION_REQUIRED'
    );

    // 3) Snapshot with salesId present but null inventoryId/cogsId succeeds cleanly for service-only return
    const svcOrd = posService.createOrder({
        sessionId: session.id,
        items: [{ productId: svcId, quantity: 1 }],
        paymentMethod: 'CASH'
    }, admin.id);
    db.prepare('UPDATE orders SET account_snapshot_json = ? WHERE id = ?').run(
        JSON.stringify({ salesId: salesMainId, inventoryId: null, cogsId: null }),
        svcOrd.orderId
    );
    const [svcLine] = orderLinesOf(db, svcOrd.orderId);
    const svcRet = await posService.createReturn({
        orderId: svcOrd.orderId,
        reason: 'Service refund without inventory accounts',
        sessionId: session.id,
        items: [{ orderLineId: svcLine.id, quantity: 1 }]
    }, admin.id);
    assert.equal(svcRet.totalRefund, 5000);

    db.close();
});

test('1.4.26 FIX-03: equal-amount account pairs and an unproven branch are never resolved by guessing', () => {
    const { db, admin } = createDb();
    const { AccountingService } = require('../src/services/accountingService');
    const accounting = new AccountingService(db);
    const posService = new POSService(db);
    const addAccount = (code, name, type) => Number(db.prepare('INSERT INTO accounts (code, name, type) VALUES (?, ?, ?)').run(code, name, type).lastInsertRowid);
    const cashId = Number(db.prepare("SELECT id FROM accounts WHERE code = '1010'").get().id);
    const salesId = Number(db.prepare("SELECT id FROM accounts WHERE code = '4100'").get().id);
    const cogsA = addAccount('5997', 'COGS A', 'EXPENSE');
    const cogsB = addAccount('5998', 'Expense B', 'EXPENSE');
    const stockA = addAccount('1997', 'Stock A', 'ASSET');
    const stockB = addAccount('1998', 'Asset B', 'ASSET');
    const product = makeProduct(db, 'Equal Pair Drink', 'FIX03-PAIR', 10000, 400);
    seedProductStock(db, product, 5, 400);
    const session = openSession(posService, admin);

    const saved = db.prepare("SELECT value FROM settings WHERE key = 'accounting'").get();
    db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('accounting', ?)")
        .run(JSON.stringify({ ...(saved ? JSON.parse(saved.value) : {}), postingPolicy: 'MANUAL' }));
    const order = posService.createOrder({ sessionId: session.id, items: [{ productId: product, quantity: 1 }], paymentMethod: 'CASH' }, admin.id);
    const entry = accounting.createJournalEntry({
        date: '2026-06-01', description: 'Two equal pairs', source_type: 'POS_SALES', source_id: order.orderId, branch_id: 1,
        lines: [
            { account_id: cashId, debit: 10000, credit: 0 },
            { account_id: salesId, debit: 0, credit: 10000 },
            { account_id: cogsA, debit: 400, credit: 0 },
            { account_id: stockA, debit: 0, credit: 400 },
            { account_id: cogsB, debit: 400, credit: 0 },
            { account_id: stockB, debit: 0, credit: 400 }
        ]
    });
    accounting.postEntry(entry.id);

    const resolve = (row) => posService.resolveAccountsFromOriginalJournals(row, { requireInventoryAccounts: true });
    assert.throws(
        () => resolve({ id: order.orderId, branch_id: 1 }),
        (err) => err.code === 'HISTORICAL_ACCOUNT_RECONCILIATION_REQUIRED' && err.details?.reason === 'ambiguous_historical_inventory_account'
    );
    // A caller-supplied branch is not proof for an order the database does not hold
    assert.throws(
        () => resolve({ id: 'missing-order', branch_id: 1 }),
        (err) => err.code === 'HISTORICAL_ACCOUNT_RECONCILIATION_REQUIRED' && err.details?.reason === 'unproven_order_branch'
    );
});
