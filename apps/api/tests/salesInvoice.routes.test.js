const test = require('node:test');
const assert = require('node:assert/strict');
const Fastify = require('fastify');

process.env.DMS_DB_PATH = ':memory:';

const { resetDB, getDB } = require('../src/database');
const { AuthService } = require('../src/services/auth');
const { InvoiceService } = require('../src/services/invoiceService');
const { InventoryService } = require('../src/services/inventoryService');
const { invoiceRoutes } = require('../src/routes/invoice.routes');

test('sales invoice API supports draft refresh, post immutability, and partial/full payment', async () => {
    resetDB();
    const db = getDB();
    db.prepare("UPDATE users SET must_change_password = 0 WHERE username = 'admin'").run();
    const customer = new InvoiceService(db).createCustomer({ name: 'عميل API', phone: '0991000000' });
    const productId = Number(db.prepare(`
        INSERT INTO products (name, sku, type, price, cost, stock_quantity, min_stock_level)
        VALUES ('منتج API طويل للاختبار', 'API-SALE-1', 'FINISHED_GOOD', 100, 25, 0, 0)
    `).run().lastInsertRowid);
    new InventoryService(db).stockIn({ branchId: 1, productId, quantity: 20, unitCost: 25, referenceId: 'API-OPEN' });
    const cash = db.prepare("SELECT id FROM accounts WHERE code = '1010'").get();
    const login = await AuthService.login('admin', 'admin123');
    const headers = { authorization: `Bearer ${login.accessToken}` };
    const app = Fastify({ logger: false });
    await app.register(invoiceRoutes);
    await app.ready();

    try {
        const createdResponse = await app.inject({
            method: 'POST', url: '/sales-invoices', headers,
            payload: {
                customer_id: customer.id,
                branch_id: 1,
                date: '2026-09-26',
                discount_amount: 10,
                lines: [
                    { product_id: productId, quantity: 2, unit_price: 100, discount_rate: 10, tax_amount: 9 },
                    { product_id: productId, quantity: 1, unit_price: 50, tax_amount: 1 }
                ]
            }
        });
        assert.equal(createdResponse.statusCode, 200, createdResponse.body);
        const created = createdResponse.json();
        assert.match(created.invoice_number, /^SI-B1-2026-/);

        const editResponse = await app.inject({
            method: 'PUT', url: `/sales-invoices/${created.id}`, headers,
            payload: {
                customer_id: customer.id, branch_id: 1, date: '2026-09-27', notes: 'مسودة معدلة',
                discount_amount: 10,
                lines: [{ product_id: productId, quantity: 2, unit_price: 100, discount_rate: 10, tax_amount: 10 }]
            }
        });
        assert.equal(editResponse.statusCode, 200, editResponse.body);
        assert.equal(editResponse.json().invoice_number, created.invoice_number);

        const refreshed = await app.inject({ method: 'GET', url: `/sales-invoices/${created.id}`, headers });
        assert.equal(refreshed.statusCode, 200);
        assert.equal(refreshed.json().notes, 'مسودة معدلة');

        const posted = await app.inject({ method: 'POST', url: `/sales-invoices/${created.id}/post`, headers, payload: {} });
        assert.equal(posted.statusCode, 200, posted.body);
        const forbiddenEdit = await app.inject({
            method: 'PUT', url: `/sales-invoices/${created.id}`, headers,
            payload: { customer_id: customer.id, branch_id: 1, date: '2026-09-28', lines: [{ product_id: productId, quantity: 1, unit_price: 1 }] }
        });
        assert.equal(forbiddenEdit.statusCode, 409);
        assert.equal(forbiddenEdit.json().code, 'INVOICE_NOT_DRAFT');

        const partial = await app.inject({
            method: 'POST', url: `/sales-invoices/${created.id}/payments`, headers,
            payload: { account_id: cash.id, amount: 50, date: '2026-09-28', payment_method: 'CASH' }
        });
        assert.equal(partial.statusCode, 200, partial.body);
        assert.equal(partial.json().payment_status, 'PARTIAL');

        const afterPartial = (await app.inject({ method: 'GET', url: `/sales-invoices/${created.id}`, headers })).json();
        assert.equal(afterPartial.due_amount, 130);
        const full = await app.inject({
            method: 'POST', url: `/sales-invoices/${created.id}/payments`, headers,
            payload: { account_id: cash.id, amount: 130, date: '2026-09-29', payment_method: 'CASH' }
        });
        assert.equal(full.statusCode, 200, full.body);
        assert.equal(full.json().payment_status, 'PAID');

        const list = await app.inject({ method: 'GET', url: '/sales-invoices', headers });
        assert.equal(list.statusCode, 200);
        assert.equal(list.json().summary.total_sales, 180);
        assert.equal(list.json().summary.outstanding_amount, 0);

        const secondDraft = await app.inject({
            method: 'POST', url: '/sales-invoices', headers,
            payload: {
                customer_id: customer.id,
                branch_id: 1,
                date: '2026-09-30',
                lines: [{ product_id: productId, quantity: 1, unit_price: 25 }]
            }
        });
        assert.equal(secondDraft.statusCode, 200, secondDraft.body);
        const paged = await app.inject({
            method: 'GET',
            url: '/sales-invoices?page=1&pageSize=10&search=%D8%B9%D9%85%D9%8A%D9%84&sortBy=date&sortDir=desc',
            headers
        });
        assert.equal(paged.statusCode, 200, paged.body);
        assert.equal(paged.json().pagination.total, 2);
        assert.equal(paged.json().pagination.pageSize, 10);
        assert.equal(paged.json().items[0].id, secondDraft.json().id);
        assert.equal(paged.json().summary.posted_count, 1);
        assert.equal(paged.json().summary.total_sales, 180);

        const draftOnly = await app.inject({
            method: 'GET', url: '/sales-invoices?page=1&pageSize=10&status=DRAFT', headers
        });
        assert.equal(draftOnly.statusCode, 200, draftOnly.body);
        assert.equal(draftOnly.json().pagination.total, 1);
        assert.equal(draftOnly.json().summary.total_sales, 0);
    } finally {
        await app.close();
        resetDB();
    }
});
