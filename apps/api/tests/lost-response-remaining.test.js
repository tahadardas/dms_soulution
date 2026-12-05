const test = require('node:test');
const assert = require('node:assert/strict');
const Fastify = require('fastify');
const { randomUUID } = require('node:crypto');

process.env.DMS_DB_PATH = ':memory:';

const { resetDB, getDB } = require('../src/database');
const { AuthService } = require('../src/services/auth');
const { InvoiceService } = require('../src/services/invoiceService');
const { InventoryService } = require('../src/services/inventoryService');
const { AccountingService } = require('../src/services/accountingService');
const { invoiceRoutes } = require('../src/routes/invoice.routes');
const { accountingRoutes } = require('../src/routes/accounting.routes');
const { inventoryRoutes } = require('../src/routes/inventory.routes');
const { wasteRoutes } = require('../src/routes/waste.routes');
const { deliveryCourierRoutes } = require('../src/routes/deliveryCourier.routes');
const { POSService } = require('../src/services/pos.service');
const { posRoutes } = require('../src/routes/pos.routes');
const { getOrCreateDatabaseEpoch } = require('../src/db/databaseEpoch');

async function setup() {
    resetDB();
    const db = getDB();
    db.prepare("UPDATE users SET must_change_password = 0 WHERE username = 'admin'").run();
    const invoices = new InvoiceService(db);
    const inventory = new InventoryService(db);
    const customer = invoices.createCustomer({ name: 'عميل المقبوضات', phone: '0991000012' });
    const product = Number(db.prepare(`
        INSERT INTO products (name, sku, type, price, cost, stock_quantity, min_stock_level)
        VALUES ('LOST-WASTE', 'LOST-WASTE', 'FINISHED_GOOD', 100, 25, 0, 0)
    `).run().lastInsertRowid);
    inventory.stockIn({ branchId: 1, productId: product, quantity: 20, unitCost: 25, referenceId: 'LOST-OPEN' });
    const cash = db.prepare("SELECT id FROM accounts WHERE code = '1010'").get().id;
    const admin = db.prepare("SELECT id, branch_id FROM users WHERE username = 'admin'").get();
    const login = await AuthService.login('admin', 'admin123');
    const headers = {
        authorization: `Bearer ${login.accessToken}`,
        'x-dms-database-epoch': getOrCreateDatabaseEpoch(),
        'x-dms-installation-id': db.prepare('SELECT installation_id FROM server_identity WHERE singleton_id = 1').get().installation_id
    };
    const app = Fastify({ logger: false });
    await app.register(invoiceRoutes);
    await app.register(accountingRoutes);
    await app.register(inventoryRoutes);
    await app.register(wasteRoutes);
    await app.register(deliveryCourierRoutes);
    await app.register(posRoutes);
    await app.ready();

    const post = (url, payload) => app.inject({ method: 'POST', url, headers, payload });
    const get = url => app.inject({ method: 'GET', url, headers });
    const count = (sql, ...params) => db.prepare(sql).get(...params).n;
    const onHand = () => inventory.getStockLevel({ branchId: 1, productId: product }).quantityOnHand;

    /**
     * Sends the request, throws the answer away as a dropped connection would, then sends it again
     * under the same operation id. The lookup the client uses to settle the doubt must agree.
     */
    const loseResponseThenRetry = async (operationType, url, payload, lookupBranchId) => {
        const body = { ...payload, clientOperationUuid: randomUUID() };
        const lost = await post(url, body);
        assert.equal(lost.statusCode, 200, lost.body);
        const retried = await post(url, body);
        assert.equal(retried.statusCode, 200, retried.body);
        assert.equal(retried.json().replayed, true);
        const lookup = await get(`/operations/${operationType}/${body.clientOperationUuid}`);
        assert.equal(lookup.statusCode, 200, lookup.body);
        assert.equal(lookup.json().status, 'COMMITTED');
        assert.equal(lookup.json().branchId, lookupBranchId);
        return { first: lost.json(), retried: retried.json(), body };
    };
    const assertAlteredIsRefused = async (url, body) => {
        const altered = await post(url, body);
        assert.equal(altered.statusCode, 409, altered.body);
        assert.equal(altered.json().code, 'IDEMPOTENCY_CONFLICT');
    };

    return {
        db, customer, product, cash, post, count, onHand, inventory,
        loseResponseThenRetry, assertAlteredIsRefused,
        // Actions not booked under a requested branch belong to the actor's own branch, as the web records them.
        adminId: admin.id,
        ownBranch: Number(admin.branch_id ?? 0),
        close: async () => { await app.close(); resetDB(); }
    };
}

const leafAccount = (db, prefix) => db.prepare(`
    SELECT a.id FROM accounts a
    WHERE a.code LIKE ? AND NOT EXISTS (SELECT 1 FROM accounts child WHERE child.parent_id = a.id)
    LIMIT 1
`).get(`${prefix}%`).id;

test('lost response: a replayed customer receipt records one receipt', async () => {
    const t = await setup();
    try {
        const url = `/customers/${t.customer.id}/receipts`;
        const receipt = { branch_id: 1, account_id: t.cash, amount: 40, date: '2026-09-27', payment_method: 'CASH' };
        const { first, retried, body } = await t.loseResponseThenRetry('CUSTOMER_RECEIPT', url, receipt, 1);

        assert.equal(retried.receipt_id, first.receipt_id);
        assert.equal(t.count('SELECT COUNT(*) AS n FROM customer_receipts'), 1);
        assert.equal(t.count("SELECT COUNT(*) AS n FROM journal_entries WHERE source_type = 'CUSTOMER_RECEIPT'"), 1);
        await t.assertAlteredIsRefused(url, { ...body, amount: 45 });

        const second = await t.post(url, { ...receipt, clientOperationUuid: randomUUID() });
        assert.equal(second.statusCode, 200, second.body);
        assert.equal(t.count('SELECT COUNT(*) AS n FROM customer_receipts'), 2);
    } finally {
        await t.close();
    }
});

test('lost response: replayed inventory waste removes stock once', async () => {
    const t = await setup();
    try {
        const waste = { branchId: 1, productId: t.product, quantity: 3, reason: 'تلف', reasonCode: 'DAMAGED' };
        const { first, retried, body } = await t.loseResponseThenRetry('INVENTORY_WASTE', '/inventory/waste', waste, t.ownBranch);

        assert.equal(retried.id, first.id);
        assert.equal(t.onHand(), 17);
        assert.equal(t.count('SELECT COUNT(*) AS n FROM waste_events'), 1);
        await t.assertAlteredIsRefused('/inventory/waste', { ...body, quantity: 4 });
        assert.equal(t.onHand(), 17);
    } finally {
        await t.close();
    }
});

test('lost response: replayed opening balances post one entry', async () => {
    const t = await setup();
    try {
        const account = leafAccount(t.db, '12');
        const opening = { date: '2026-01-01T00:00:00.000Z', lines: [{ account_id: account, debit: 500, credit: 0 }] };
        const { first, retried, body } = await t.loseResponseThenRetry(
            'OPENING_BALANCE_POST', '/accounting/opening-balances', opening, t.ownBranch
        );

        assert.equal(retried.id, first.id);
        assert.equal(t.count("SELECT COUNT(*) AS n FROM journal_entries WHERE source_type = 'OPENING_BALANCE'"), 1);
        await t.assertAlteredIsRefused('/accounting/opening-balances', { ...body, lines: [{ account_id: account, debit: 600, credit: 0 }] });
    } finally {
        await t.close();
    }
});

test('lost response: a late replay of a commission payment does not settle commissions earned since', async () => {
    const t = await setup();
    try {
        const created = await t.post('/delivery-couriers', { name: 'مندوب الرد المفقود', phone: '0991000013' });
        assert.equal(created.statusCode, 200, created.body);
        const courierId = Number(created.json().id);
        const session = new POSService(t.db).openSession({ userId: t.adminId, branchId: 1, openingCash: 0 });
        const earn = () => {
            const id = randomUUID();
            t.db.prepare(`
                INSERT INTO orders (id, session_id, status, total_amount, delivery_courier_id, delivery_commission_amount, delivery_commission_status)
                VALUES (?, ?, 'COMPLETED', 100, ?, 10, 'EARNED')
            `).run(id, session.id, courierId);
            return id;
        };
        const status = id => t.db.prepare('SELECT delivery_commission_status AS s FROM orders WHERE id = ?').get(id).s;
        const url = `/delivery-couriers/${courierId}/pay-commission`;

        const paidOrder = earn();
        const body = { clientOperationUuid: randomUUID() };
        const lost = await t.post(url, body);
        assert.equal(lost.statusCode, 200, lost.body);
        assert.equal(lost.json().count, 1);
        const laterOrder = earn();

        const retried = await t.post(url, body);
        assert.equal(retried.statusCode, 200, retried.body);
        assert.equal(retried.json().replayed, true);
        assert.equal(retried.json().count, 1);
        assert.equal(status(paidOrder), 'PAID');
        assert.equal(status(laterOrder), 'EARNED');
        await t.assertAlteredIsRefused(url, { ...body, orderIds: [laterOrder] });

        const { retried: next } = await t.loseResponseThenRetry('COURIER_COMMISSION_PAY', url, {}, t.ownBranch);
        assert.equal(next.count, 1);
        assert.equal(status(laterOrder), 'PAID');
    } finally {
        await t.close();
    }
});

// The two routes below already refuse to act twice, so they need no operation id.

test('lost response: repeating a journal reversal returns the same reversal', async () => {
    const t = await setup();
    try {
        const accounting = new AccountingService(t.db);
        const entry = accounting.createJournalEntry({
            date: '2026-09-27', description: 'قيد يدوي', source_type: 'MANUAL', branch_id: 1,
            lines: [{ account_id: t.cash, debit: 40, credit: 0 }, { account_id: leafAccount(t.db, '4'), debit: 0, credit: 40 }]
        });
        accounting.postEntry(entry.id);

        const lost = await t.post(`/accounting/entries/${entry.id}/reverse`);
        assert.equal(lost.statusCode, 200, lost.body);
        const retried = await t.post(`/accounting/entries/${entry.id}/reverse`);
        assert.equal(retried.statusCode, 200, retried.body);
        assert.equal(retried.json().id, lost.json().id);
        assert.equal(t.count('SELECT COUNT(*) AS n FROM journal_entries WHERE reversed_of = ?', entry.id), 1);
    } finally {
        await t.close();
    }
});

test('lost response: repeating a stocktake submit moves stock once, even after later movements', async () => {
    const t = await setup();
    try {
        const start = await t.post('/inventory/stocktakes/start', {
            branchId: 1, reason: 'جرد', items: [{ productId: t.product }]
        });
        assert.equal(start.statusCode, 200, start.body);
        const url = `/inventory/stocktakes/${start.json().id}/submit`;
        const body = { lines: [{ productId: t.product, actualQuantity: 18 }], reconcile: true };

        const lost = await t.post(url, body);
        assert.equal(lost.statusCode, 200, lost.body);
        assert.equal(t.onHand(), 18);
        t.inventory.stockIn({ branchId: 1, productId: t.product, quantity: 5, unitCost: 25, referenceId: 'LOST-LATER' });
        const movements = t.count('SELECT COUNT(*) AS n FROM inventory_movements');

        const retried = await t.post(url, body);
        assert.equal(retried.statusCode, 200, retried.body);
        assert.deepEqual(retried.json().skippedReplay, [t.product]);
        assert.equal(retried.json().posted.length, 0);
        assert.equal(t.onHand(), 23);
        assert.equal(t.count('SELECT COUNT(*) AS n FROM inventory_movements'), movements);
    } finally {
        await t.close();
    }
});
