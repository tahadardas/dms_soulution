const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('crypto');

process.env.DMS_DB_PATH = ':memory:';

const { initDB } = require('../src/database');
const { POSService } = require('../src/services/pos.service');
const { TableService } = require('../src/services/table.service');
const { InventoryService } = require('../src/services/inventoryService');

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

const makeTable = (db) => {
    const tableService = new TableService(db);
    const area = tableService.createArea({ name: 'الصالة' });
    return tableService.createTable({ areaId: area.id, tableNumber: `T${Date.now() % 100000}`, seats: 4 });
};

const openPosSession = (posService, admin) => posService.openSession({
    userId: admin.id, branchId: 1, openingCash: 0
});

const journalTotals = (db, sourceId, sourceType) => db.prepare(`
    SELECT SUM(jl.debit) as debit, SUM(jl.credit) as credit
    FROM journal_lines jl
    JOIN journal_entries je ON je.id = jl.entry_id
    WHERE je.source_id = ? AND je.source_type = ?
`).get(sourceId, sourceType);

test('COUNTER cash sale stays a normal paid order', () => {
    const { db, admin } = createDb();
    const posService = new POSService(db);
    const meal = makeProduct(db, 'Counter Meal', 'CTR-1', 20000);
    seedProductStock(db, meal, 10, 1);
    const session = openPosSession(posService, admin);
    const order = posService.createOrder({
        sessionId: session.id,
        orderType: 'TAKEAWAY',
        paymentMode: 'PAY_NOW',
        paymentMethod: 'CASH',
        items: [{ productId: meal, quantity: 1 }]
    }, admin.id);
    assert.equal(order.paymentStatus, 'PAID');
    const row = db.prepare('SELECT status, payment_status FROM orders WHERE id = ?').get(order.orderId);
    assert.equal(row.status, 'COMPLETED');
    assert.equal(row.payment_status, 'PAID');
    assert.equal(db.prepare("SELECT COUNT(*) as c FROM payments WHERE order_id = ? AND type = 'PAYMENT'").get(order.orderId).c, 1);
    db.close();
});

test('TABLE_SERVICE full cycle: open, initial items, KDS, later addition, delta KOT, settle, close', async () => {
    const { db, admin } = createDb();
    const posService = new POSService(db);
    const tableService = new TableService(db);
    const shawarma = makeProduct(db, 'Shawarma', 'TS-SHW', 50000);
    const fries = makeProduct(db, 'Fries', 'TS-FRS', 30000);
    seedProductStock(db, shawarma, 20, 1000);
    seedProductStock(db, fries, 20, 500);
    const table = makeTable(db);
    const tableSession = tableService.openTable(table.id, admin.id);
    assert.equal(tableSession.table_id, table.id);
    const { PrintingService } = require('../src/services/printingService');
    const printingService = new PrintingService(db);
    const kitchenPrinter = printingService.createPrinter({
        name: 'Cycle Kitchen', type: 'NETWORK', target: 'KITCHEN',
        ip_address: '127.0.0.99', port: 9100, branch_id: 1, is_active: true
    });
    printingService.createRoute({
        scope_type: 'DEFAULT', job_type: 'KOT', branch_id: 1,
        printer_id: kitchenPrinter.id, is_active: true
    });
    const session = openPosSession(posService, admin);

    // 1. Open check: UNPAID, no payment rows, no receipt journal, KDS has items.
    const order = posService.createOrder({
        sessionId: session.id,
        orderType: 'DINE_IN',
        paymentMode: 'PAY_LATER',
        paymentMethod: 'CASH',
        tableId: table.id,
        items: [{ productId: shawarma, quantity: 1 }]
    }, admin.id);
    assert.equal(order.paymentStatus, 'UNPAID');
    let orderRow = db.prepare('SELECT status, payment_status, total_amount FROM orders WHERE id = ?').get(order.orderId);
    assert.equal(orderRow.status, 'OPEN_CHECK');
    assert.equal(orderRow.payment_status, 'UNPAID');
    assert.equal(orderRow.total_amount, 50000);
    assert.equal(db.prepare('SELECT COUNT(*) as c FROM payments WHERE order_id = ?').get(order.orderId).c, 0);
    assert.equal(db.prepare("SELECT COUNT(*) as c FROM journal_entries WHERE source_id = ? AND source_type = 'POS_SALES'").get(order.orderId).c, 0);
    assert.equal(db.prepare('SELECT COUNT(*) as c FROM kitchen_tickets WHERE order_id = ?').get(order.orderId).c, 1);
    assert.equal(db.prepare('SELECT quantity_on_hand FROM inventory_stock WHERE branch_id = 1 AND product_id = ?').get(shawarma).quantity_on_hand, 19);

    // Board sees the open check with its ticket count.
    const board = tableService.getBoard();
    const boardTable = [...board.areas.flatMap(a => a.tables), ...board.unassignedTables].find(t => t.id === table.id);
    assert.equal(boardTable.status, 'OCCUPIED');
    assert.equal(boardTable.session.order_id, order.orderId);
    assert.equal(boardTable.session.payment_status, 'UNPAID');

    // 2. Later addition joins the SAME account (no second check).
    const added = posService.addItemsToCheck(
        order.orderId,
        [{ productId: fries, quantity: 2 }],
        admin.id,
        { notes: ['ملاحظة أضيفت إلى الحساب المفتوح'], sessionId: session.id }
    );
    assert.equal(added.orderId, order.orderId);
    assert.equal(added.replayed, false);
    assert.equal(
        db.prepare('SELECT content FROM order_notes WHERE order_id = ? ORDER BY id DESC LIMIT 1').get(order.orderId).content,
        'ملاحظة أضيفت إلى الحساب المفتوح'
    );
    orderRow = db.prepare('SELECT status, payment_status, total_amount FROM orders WHERE id = ?').get(order.orderId);
    assert.equal(orderRow.status, 'OPEN_CHECK');
    assert.equal(orderRow.total_amount, 110000);
    assert.equal(db.prepare('SELECT COUNT(*) as c FROM orders').get().c, 1);
    // Old stock untouched by the addition; new stock deducted once.
    assert.equal(db.prepare('SELECT quantity_on_hand FROM inventory_stock WHERE branch_id = 1 AND product_id = ?').get(shawarma).quantity_on_hand, 19);
    assert.equal(db.prepare('SELECT quantity_on_hand FROM inventory_stock WHERE branch_id = 1 AND product_id = ?').get(fries).quantity_on_hand, 18);
    // KDS delta: a second ticket covering only the new lines.
    assert.equal(db.prepare('SELECT COUNT(*) as c FROM kitchen_tickets WHERE order_id = ?').get(order.orderId).c, 2);
    const newTicketLines = db.prepare(`
        SELECT ktl.product_name FROM kitchen_ticket_lines ktl
        JOIN kitchen_tickets kt ON kt.id = ktl.ticket_id
        WHERE kt.order_id = ? AND kt.ticket_number LIKE '%-02'
    `).all(order.orderId).map(r => r.product_name);
    assert.ok(newTicketLines.includes('Fries'));
    assert.ok(!newTicketLines.includes('Shawarma'));

    // 3. Delta KOT print carries only the addition, marked as such.
    const printJobs = posService.printOrder(order.orderId, ['KOT'], undefined, {
        onlyLineIds: added.addedLineIds, additionMark: true
    });
    assert.equal(printJobs.length, 1);
    const content = db.prepare('SELECT content FROM print_jobs WHERE id = ?').get(printJobs[0].id).content;
    assert.match(content, /Fries/);
    assert.match(content, /إضافة/);
    assert.doesNotMatch(content, /Shawarma/);

    // 4. Settle in full once: payment row, balanced journal, table still held.
    const settled = posService.settleTableCheck({
        orderId: order.orderId, paymentMethod: 'CASH', sessionId: session.id
    }, admin.id);
    assert.equal(settled.totalAmount, 110000);
    assert.equal(settled.paymentMethod, 'CASH');
    orderRow = db.prepare('SELECT status, payment_status, payment_method FROM orders WHERE id = ?').get(order.orderId);
    assert.equal(orderRow.status, 'COMPLETED');
    assert.equal(orderRow.payment_status, 'PAID');
    assert.equal(db.prepare("SELECT COUNT(*) as c FROM payments WHERE order_id = ? AND type = 'PAYMENT'").get(order.orderId).c, 1);
    const totals = journalTotals(db, order.orderId, 'POS_SALES');
    assert.equal(totals.debit, totals.credit);
    assert.throws(
        () => posService.settleTableCheck({ orderId: order.orderId, paymentMethod: 'CASH' }, admin.id),
        /لا يوجد حساب صالة مفتوح/
    );

    // 5. Close now succeeds and frees the table.
    tableService.closeSession(tableSession.id, admin.id);
    const freed = db.prepare('SELECT status FROM restaurant_tables WHERE id = ?').get(table.id);
    assert.equal(freed.status, 'FREE');
    db.close();
});

test('closing a table with an unpaid check is refused; void exception path works', async () => {
    const { db, admin } = createDb();
    const posService = new POSService(db);
    const tableService = new TableService(db);
    const meal = makeProduct(db, 'Meal', 'TS-VOID', 40000);
    seedProductStock(db, meal, 10, 1);
    const table = makeTable(db);
    const tableSession = tableService.openTable(table.id, admin.id);
    const session = openPosSession(posService, admin);
    const order = posService.createOrder({
        sessionId: session.id, orderType: 'DINE_IN', paymentMode: 'PAY_LATER',
        paymentMethod: 'CASH', tableId: table.id,
        items: [{ productId: meal, quantity: 1 }]
    }, admin.id);

    await assert.rejects(
        (async () => tableService.closeSession(tableSession.id, admin.id))(),
        /غير مدفوع/
    );
    assert.equal(db.prepare('SELECT status FROM restaurant_tables WHERE id = ?').get(table.id).status, 'OCCUPIED');

    await posService.voidOrder({ orderId: order.orderId, reason: 'ضيافة إدارية' }, admin.id);
    // The authorized void itself releases the table; closing again is a no-op error.
    assert.equal(db.prepare('SELECT status FROM restaurant_tables WHERE id = ?').get(table.id).status, 'FREE');
    assert.throws(() => tableService.closeSession(tableSession.id, admin.id), /غير موجودة أو مغلقة/);
    db.close();
});

test('two employees cannot open two sessions on the same table', () => {
    const { db, admin } = createDb();
    const tableService = new TableService(db);
    const table = makeTable(db);
    tableService.openTable(table.id, admin.id);
    assert.throws(() => tableService.openTable(table.id, admin.id), /مفتوحة مسبقاً/);
    // The database itself rejects a second OPEN row (race-proof guard).
    assert.throws(() => db.prepare(
        "INSERT INTO table_sessions (id, table_id, status, opened_by) VALUES (?, ?, 'OPEN', ?)"
    ).run(randomUUID(), table.id, admin.id), /UNIQUE|unique/i);
    db.close();
});

test('offline F8 replay of an addition never duplicates lines, stock, or KOT', () => {
    const { db, admin } = createDb();
    const posService = new POSService(db);
    const tableService = new TableService(db);
    const meal = makeProduct(db, 'Meal', 'TS-OFF', 25000);
    seedProductStock(db, meal, 10, 1);
    const table = makeTable(db);
    tableService.openTable(table.id, admin.id);
    const session = openPosSession(posService, admin);
    const order = posService.createOrder({
        sessionId: session.id, orderType: 'DINE_IN', paymentMode: 'PAY_LATER',
        paymentMethod: 'CASH', tableId: table.id,
        items: [{ productId: meal, quantity: 1 }]
    }, admin.id);
    const uuid = randomUUID();
    const first = posService.addItemsToCheck(order.orderId, [{ productId: meal, quantity: 1 }], admin.id, { clientOperationUuid: uuid, sessionId: session.id });
    assert.equal(first.replayed, false);
    const second = posService.addItemsToCheck(order.orderId, [{ productId: meal, quantity: 1 }], admin.id, { clientOperationUuid: uuid, sessionId: session.id });
    assert.equal(second.replayed, true);
    assert.deepEqual(second.addedLineIds, first.addedLineIds);
    assert.equal(db.prepare('SELECT COUNT(*) as c FROM order_lines WHERE order_id = ?').get(order.orderId).c, 2);
    assert.equal(db.prepare('SELECT quantity_on_hand FROM inventory_stock WHERE branch_id = 1 AND product_id = ?').get(meal).quantity_on_hand, 8);
    assert.equal(db.prepare('SELECT COUNT(*) as c FROM kitchen_tickets WHERE order_id = ?').get(order.orderId).c, 2);
    db.close();
});

test('transfer keeps the open check; return on a settled check follows current support', async () => {
    const { db, admin } = createDb();
    const posService = new POSService(db);
    const tableService = new TableService(db);
    const meal = makeProduct(db, 'Meal', 'TS-TR', 30000);
    seedProductStock(db, meal, 10, 1);
    const tableA = makeTable(db);
    const tableB = makeTable(db);
    const tableSession = tableService.openTable(tableA.id, admin.id);
    const session = openPosSession(posService, admin);
    const order = posService.createOrder({
        sessionId: session.id, orderType: 'DINE_IN', paymentMode: 'PAY_LATER',
        paymentMethod: 'CASH', tableId: tableA.id,
        items: [{ productId: meal, quantity: 2 }]
    }, admin.id);
    tableService.transferSession(tableSession.id, tableB.id, admin.id);
    assert.equal(db.prepare('SELECT status FROM restaurant_tables WHERE id = ?').get(tableA.id).status, 'FREE');
    assert.equal(db.prepare('SELECT status FROM restaurant_tables WHERE id = ?').get(tableB.id).status, 'OCCUPIED');
    const moved = db.prepare('SELECT order_id, table_id FROM table_sessions WHERE id = ?').get(tableSession.id);
    assert.equal(moved.order_id, order.orderId);
    assert.equal(moved.table_id, tableB.id);

    posService.settleTableCheck({ orderId: order.orderId, paymentMethod: 'CASH', sessionId: session.id }, admin.id);
    const line = db.prepare('SELECT id FROM order_lines WHERE order_id = ?').get(order.orderId);
    const returned = await posService.createReturn({
        orderId: order.orderId, reason: 'ضيوف غادروا', sessionId: session.id,
        items: [{ orderLineId: line.id, quantity: 1 }]
    }, admin.id);
    assert.ok(returned.returnId);
    assert.equal(returned.totalRefund, 30000);
    db.close();
});

test('dine-in pay-later without a table is rejected; additions to paid orders are rejected', async () => {
    const { db, admin } = createDb();
    const posService = new POSService(db);
    const meal = makeProduct(db, 'Meal', 'TS-EDGE', 20000);
    seedProductStock(db, meal, 10, 1);
    const session = openPosSession(posService, admin);
    await assert.rejects(
        (async () => posService.createOrder({
            sessionId: session.id, orderType: 'DINE_IN', paymentMode: 'PAY_LATER',
            paymentMethod: 'CASH', items: [{ productId: meal, quantity: 1 }]
        }, admin.id))(),
        /الطاولة/
    );
    const paid = posService.createOrder({
        sessionId: session.id, orderType: 'TAKEAWAY', paymentMode: 'PAY_NOW',
        paymentMethod: 'CASH', items: [{ productId: meal, quantity: 1 }]
    }, admin.id);
    assert.throws(
        () => posService.addItemsToCheck(paid.orderId, [{ productId: meal, quantity: 1 }], admin.id, { sessionId: session.id }),
        /حساب صالة مفتوح/
    );
    db.close();
});

test('addItemsToCheck idempotency survives settlement, rejects payload mutation, and preserves base_total_amount', () => {
    const { db, admin } = createDb();
    const posService = new POSService(db);
    const tableService = new TableService(db);
    const meal = makeProduct(db, 'Kebab Plate', 'TS-ADD-BASE', 25000);
    const drink = makeProduct(db, 'Ayran', 'TS-ADD-DRK', 5000);
    seedProductStock(db, meal, 20, 1);
    seedProductStock(db, drink, 20, 1);
    const table = makeTable(db);
    tableService.openTable(table.id, admin.id);
    const session = openPosSession(posService, admin);

    const check = posService.createOrder({
        sessionId: session.id,
        orderType: 'DINE_IN',
        paymentMode: 'PAY_LATER',
        paymentMethod: 'CASH',
        tableId: table.id,
        items: [{ productId: meal, quantity: 1 }]
    }, admin.id);

    const opUuid = randomUUID();
    const added = posService.addItemsToCheck(
        check.orderId,
        [{ productId: drink, quantity: 2 }],
        admin.id,
        { clientOperationUuid: opUuid, sessionId: session.id }
    );
    assert.equal(added.replayed, false);
    assert.equal(added.totalAmount, 35000);

    const rowAfterAdd = db.prepare('SELECT total_amount, base_total_amount FROM orders WHERE id = ?').get(check.orderId);
    assert.equal(Number(rowAfterAdd.total_amount), 35000);
    assert.equal(Number(rowAfterAdd.base_total_amount), 35000);

    // Reject different items/quantities with the same UUID
    assert.throws(() => posService.addItemsToCheck(
        check.orderId,
        [{ productId: drink, quantity: 5 }],
        admin.id,
        { clientOperationUuid: opUuid, sessionId: session.id }
    ), (err) => err && err.code === 'IDEMPOTENCY_CONFLICT');

    // Settle the check completely, then replay the add-items UUID -> must replay previous result cleanly
    posService.settleTableCheck({
        orderId: check.orderId,
        paymentMethod: 'CASH',
        sessionId: session.id
    }, admin.id);

    const replayedAfterSettle = posService.addItemsToCheck(
        check.orderId,
        [{ productId: drink, quantity: 2 }],
        admin.id,
        { clientOperationUuid: opUuid, sessionId: session.id }
    );
    assert.equal(replayedAfterSettle.replayed, true);
    assert.deepEqual(replayedAfterSettle.addedLineIds, added.addedLineIds);
    db.close();
});

test('addItemsToCheck enforces active session scope and rejects missing/closed/cross-branch sessions; settleTableCheck saves customer snapshots and ledger_account_id', () => {
    const { db, admin } = createDb();
    const posService = new POSService(db);
    const tableService = new TableService(db);
    const meal = makeProduct(db, 'Mansaf', 'TS-SCOPE-1', 40000);
    seedProductStock(db, meal, 20, 1);
    const table = makeTable(db);
    tableService.openTable(table.id, admin.id);
    const session = openPosSession(posService, admin);

    const branch2Id = Number(db.prepare("INSERT INTO branches (name, settings) VALUES ('Branch Two', '{}')").run().lastInsertRowid);
    db.prepare(`
        INSERT INTO accounts (code, name, type, is_active) VALUES ('1101', 'Customer Test Rec', 'ASSET', 1)
    `).run();
    const recAcc = db.prepare("SELECT id FROM accounts WHERE code = '1101'").get();
    const customerId = Number(db.prepare(`
        INSERT INTO customers (name, phone, receivable_account_id) VALUES ('Tariq Client', '0998877665', ?)
    `).run(recAcc.id).lastInsertRowid);

    const check = posService.createOrder({
        sessionId: session.id,
        orderType: 'DINE_IN',
        paymentMode: 'PAY_LATER',
        paymentMethod: 'CASH',
        tableId: table.id,
        items: [{ productId: meal, quantity: 1 }]
    }, admin.id);

    // 1) Missing sessionId throws SESSION_SCOPE_MISMATCH
    assert.throws(
        () => posService.addItemsToCheck(check.orderId, [{ productId: meal, quantity: 1 }], admin.id, { clientOperationUuid: randomUUID() }),
        (err) => err && err.code === 'SESSION_SCOPE_MISMATCH'
    );

    // 2) Cross-branch open session throws BRANCH_ACCESS_DENIED
    const branch2Session = posService.openSession({ userId: admin.id, branchId: branch2Id, openingCash: 0, stationId: 'BR2-ST' });
    assert.throws(
        () => posService.addItemsToCheck(check.orderId, [{ productId: meal, quantity: 1 }], admin.id, {
            clientOperationUuid: randomUUID(),
            sessionId: branch2Session.id
        }),
        (err) => err && err.code === 'BRANCH_ACCESS_DENIED'
    );

    // 3) Closed session rejects new add-items
    const closedSession = posService.openSession({ userId: admin.id, branchId: 1, openingCash: 0, stationId: 'CLOSED-ST' });
    db.prepare("UPDATE pos_sessions SET status = 'CLOSED', end_time = datetime('now') WHERE id = ?").run(closedSession.id);
    assert.throws(
        () => posService.addItemsToCheck(check.orderId, [{ productId: meal, quantity: 1 }], admin.id, {
            clientOperationUuid: randomUUID(),
            sessionId: closedSession.id
        }),
        (err) => err && (err.code === 'SESSION_CLOSED' || err.code === 'SESSION_NOT_OPEN')
    );

    // 4) Credit settlement updates customer_id, snapshots, and payments.ledger_account_id
    posService.settleTableCheck({
        orderId: check.orderId,
        paymentMethod: 'CREDIT',
        sessionId: session.id,
        customerId,
        clientOperationUuid: randomUUID()
    }, admin.id);

    const settledOrder = db.prepare('SELECT customer_id, customer_name_snapshot, customer_phone_snapshot FROM orders WHERE id = ?').get(check.orderId);
    assert.equal(settledOrder.customer_id, customerId);
    assert.equal(settledOrder.customer_name_snapshot, 'Tariq Client');
    assert.equal(settledOrder.customer_phone_snapshot, '0998877665');

    const settledPay = db.prepare("SELECT method, ledger_account_id FROM payments WHERE order_id = ? AND type = 'PAYMENT'").get(check.orderId);
    assert.equal(settledPay.method, 'CREDIT');
    assert.equal(settledPay.ledger_account_id, recAcc.id);
    db.close();
});
