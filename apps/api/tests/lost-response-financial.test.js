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
const { posRoutes } = require('../src/routes/pos.routes');
const { getOrCreateDatabaseEpoch } = require('../src/db/databaseEpoch');

async function setup() {
    resetDB();
    const db = getDB();
    db.prepare("UPDATE users SET must_change_password = 0 WHERE username = 'admin'").run();
    const invoices = new InvoiceService(db);
    const inventory = new InventoryService(db);
    const customer = invoices.createCustomer({ name: 'عميل الرد المفقود', phone: '0991000002' });
    const supplier = invoices.createSupplier({ name: 'مورد الرد المفقود', phone: '0991000003' });
    const addProduct = (sku, type) => Number(db.prepare(`
        INSERT INTO products (name, sku, type, price, cost, stock_quantity, min_stock_level)
        VALUES (?, ?, ?, 100, 25, 0, 0)
    `).run(sku, sku, type).lastInsertRowid);
    const finished = addProduct('LOST-FG', 'FINISHED_GOOD');
    const raw = addProduct('LOST-RAW', 'RAW_MATERIAL');
    inventory.stockIn({ branchId: 1, productId: finished, quantity: 20, unitCost: 25, referenceId: 'LOST-OPEN' });
    const cash = db.prepare("SELECT id FROM accounts WHERE code = '1010'").get().id;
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
    await app.register(posRoutes);
    await app.ready();

    const post = (url, payload) => app.inject({ method: 'POST', url, headers, payload });
    const get = url => app.inject({ method: 'GET', url, headers });
    const count = (sql, ...params) => db.prepare(sql).get(...params).n;
    const onHand = productId => inventory.getStockLevel({ branchId: 1, productId }).quantityOnHand;
    const postedSalesInvoice = async quantity => {
        const draft = await post('/sales-invoices', {
            customer_id: customer.id, branch_id: 1, date: '2026-09-26',
            lines: [{ product_id: finished, quantity, unit_price: 100 }]
        });
        assert.equal(draft.statusCode, 200, draft.body);
        const posted = await post(`/sales-invoices/${draft.json().id}/post`, {});
        assert.equal(posted.statusCode, 200, posted.body);
        return draft.json().id;
    };
    const postedPurchaseInvoice = async quantity => {
        const draft = await post('/purchase-invoices', {
            supplier_id: supplier.id, branch_id: 1, invoice_number: `LOST-${randomUUID()}`, date: '2026-09-26',
            lines: [{ product_id: raw, quantity, unit_price: 10 }]
        });
        assert.equal(draft.statusCode, 200, draft.body);
        const posted = await post(`/purchase-invoices/${draft.json().id}/post`, {});
        assert.equal(posted.statusCode, 200, posted.body);
        return draft.json().id;
    };

    /**
     * Sends the request, throws the answer away as a dropped connection would, then sends it again
     * under the same operation id. The lookup the client uses to settle the doubt must agree.
     */
    const loseResponseThenRetry = async (operationType, url, payload) => {
        const body = { ...payload, clientOperationUuid: randomUUID() };
        const lost = await post(url, body);
        assert.equal(lost.statusCode, 200, lost.body);
        const retried = await post(url, body);
        assert.equal(retried.statusCode, 200, retried.body);
        assert.equal(retried.json().replayed, true);
        const lookup = await get(`/operations/${operationType}/${body.clientOperationUuid}`);
        assert.equal(lookup.statusCode, 200, lookup.body);
        assert.equal(lookup.json().status, 'COMMITTED');
        assert.equal(lookup.json().branchId, 1);
        return { first: lost.json(), retried: retried.json(), body };
    };

    return {
        db, app, customer, supplier, finished, raw, cash, post, count, onHand, inventory,
        postedSalesInvoice, postedPurchaseInvoice, loseResponseThenRetry,
        close: async () => { await app.close(); resetDB(); }
    };
}

test('lost response: a replayed sales invoice payment records one receipt', async () => {
    const t = await setup();
    try {
        const invoiceId = await t.postedSalesInvoice(2);
        const url = `/sales-invoices/${invoiceId}/payments`;
        const payment = { account_id: t.cash, amount: 50, date: '2026-09-27', payment_method: 'CASH' };
        const { first, retried, body } = await t.loseResponseThenRetry('SALES_INVOICE_PAYMENT', url, payment);

        assert.equal(retried.receipt_id, first.receipt_id);
        assert.equal(t.count('SELECT COUNT(*) AS n FROM customer_receipts'), 1);
        assert.equal(t.db.prepare('SELECT paid_amount FROM sales_invoices WHERE id = ?').get(invoiceId).paid_amount, 50);

        const altered = await t.post(url, { ...body, amount: 60 });
        assert.equal(altered.statusCode, 409, altered.body);
        assert.equal(altered.json().code, 'IDEMPOTENCY_CONFLICT');

        // A second deliberate payment of the same amount carries a new operation id.
        const second = await t.post(url, { ...payment, clientOperationUuid: randomUUID() });
        assert.equal(second.statusCode, 200, second.body);
        assert.equal(t.count('SELECT COUNT(*) AS n FROM customer_receipts'), 2);
    } finally {
        await t.close();
    }
});

test('lost response: a replayed supplier payment records one payment', async () => {
    const t = await setup();
    try {
        await t.loseResponseThenRetry('SUPPLIER_PAYMENT', `/suppliers/${t.supplier.id}/payments`, {
            branch_id: 1, account_id: t.cash, amount: 75, date: '2026-09-27', payment_method: 'CASH'
        });
        assert.equal(t.count('SELECT COUNT(*) AS n FROM supplier_payments'), 1);
        assert.equal(t.count("SELECT COUNT(*) AS n FROM journal_entries WHERE source_type = 'SUPPLIER_PAYMENT'"), 1);
    } finally {
        await t.close();
    }
});

test('lost response: a replayed sales invoice return restores stock once', async () => {
    const t = await setup();
    try {
        const invoiceId = await t.postedSalesInvoice(3);
        assert.equal(t.onHand(t.finished), 17);
        const { first, retried } = await t.loseResponseThenRetry(
            'SALES_INVOICE_RETURN', `/sales-invoices/${invoiceId}/return`, { reason: 'بضاعة تالفة' }
        );
        assert.equal(retried.reversal_journal_entry_id, first.reversal_journal_entry_id);
        assert.equal(t.onHand(t.finished), 20);
        assert.equal(t.count("SELECT COUNT(*) AS n FROM journal_entries WHERE source_type = 'SALES_RETURN'"), 1);
    } finally {
        await t.close();
    }
});

test('lost response: a replayed purchase invoice return removes stock once', async () => {
    const t = await setup();
    try {
        await t.postedPurchaseInvoice(10);
        const invoiceId = await t.postedPurchaseInvoice(4);
        assert.equal(t.onHand(t.raw), 14);
        const { first, retried } = await t.loseResponseThenRetry(
            'PURCHASE_INVOICE_RETURN', `/purchase-invoices/${invoiceId}/return`, { reason: 'مرتجع للمورد' }
        );
        assert.equal(retried.reversal_journal_entry_id, first.reversal_journal_entry_id);
        assert.equal(t.onHand(t.raw), 10);
        assert.equal(t.count("SELECT COUNT(*) AS n FROM journal_entries WHERE source_type = 'PURCHASE_RETURN'"), 1);
    } finally {
        await t.close();
    }
});

test('lost response: a replayed journal posting answers success and posts once', async () => {
    const t = await setup();
    try {
        const other = t.db.prepare(`
            SELECT a.id FROM accounts a
            WHERE a.id != ? AND NOT EXISTS (SELECT 1 FROM accounts child WHERE child.parent_id = a.id)
              AND a.code LIKE '4%' LIMIT 1
        `).get(t.cash).id;
        const entry = new AccountingService(t.db).createJournalEntry({
            date: '2026-09-27', description: 'قيد يدوي', source_type: 'MANUAL', branch_id: 1,
            lines: [{ account_id: t.cash, debit: 40, credit: 0 }, { account_id: other, debit: 0, credit: 40 }]
        });
        await t.loseResponseThenRetry('JOURNAL_POST', `/accounting/entries/${entry.id}/post`, {});
        assert.equal(t.db.prepare('SELECT posted FROM journal_entries WHERE id = ?').get(entry.id).posted, 1);
    } finally {
        await t.close();
    }
});

test('lost response: a late replay of a stock settlement does not undo movements made since', async () => {
    const t = await setup();
    try {
        const body = { product_id: t.finished, branch_id: 1, actualQuantity: 18, reason: 'جرد', clientOperationUuid: randomUUID() };
        const lost = await t.post('/inventory/settle', body);
        assert.equal(lost.statusCode, 200, lost.body);
        await t.postedSalesInvoice(5);
        assert.equal(t.onHand(t.finished), 13);

        const retried = await t.post('/inventory/settle', body);
        assert.equal(retried.statusCode, 200, retried.body);
        assert.equal(retried.json().replayed, true);
        assert.equal(retried.json().movementId, lost.json().movementId);
        assert.equal(t.onHand(t.finished), 13);
    } finally {
        await t.close();
    }
});

test('lost response: a settlement that found no difference stays a no-op when replayed later', async () => {
    const t = await setup();
    try {
        const body = { product_id: t.finished, branch_id: 1, actualQuantity: 20, reason: 'جرد', clientOperationUuid: randomUUID() };
        assert.equal((await t.post('/inventory/settle', body)).statusCode, 200);
        await t.postedSalesInvoice(5);
        const { replayed } = (await t.post('/inventory/settle', body)).json();
        assert.equal(replayed, true);
        assert.equal(t.onHand(t.finished), 15);
    } finally {
        await t.close();
    }
});
