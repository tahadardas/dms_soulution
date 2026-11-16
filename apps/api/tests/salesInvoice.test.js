const test = require('node:test');
const assert = require('node:assert/strict');

process.env.DMS_DB_PATH = ':memory:';

const { initDB } = require('../src/database');
const { InvoiceService } = require('../src/services/invoiceService');
const { InventoryService } = require('../src/services/inventoryService');

const createProductWithStock = (db) => {
    const productId = Number(db.prepare(`
        INSERT INTO products (name, sku, type, price, cost, stock_quantity, min_stock_level)
        VALUES ('Sales Product', 'SAL-1', 'FINISHED_GOOD', 15, 4, 0, 0)
    `).run().lastInsertRowid);
    new InventoryService(db).stockIn({ branchId: 1, productId, quantity: 10, unitCost: 4, referenceId: 'OPEN-SALES' });
    return productId;
};

test('sales invoice posts AR, revenue, VAT, COGS, inventory, and metadata', () => {
    const db = initDB();
    const service = new InvoiceService(db);
    const customer = service.createCustomer({ name: 'زبون اختبار', phone: '0988000001' });
    const productId = createProductWithStock(db);

    const invoice = service.createSalesInvoice({
        customer_id: customer.id,
        branch_id: 1,
        invoice_number: 'SI-001',
        date: '2026-01-01',
        lines: [{ product_id: productId, quantity: 2, unit_price: 15, tax_amount: 3, discount_amount: 2 }]
    }, 1);

    const result = service.postSalesInvoice(invoice.id, 1);
    const posted = db.prepare('SELECT status, payment_status, journal_entry_id, posted_by, posted_at FROM sales_invoices WHERE id = ?').get(invoice.id);
    assert.equal(posted.status, 'POSTED');
    assert.equal(posted.payment_status, 'UNPAID');
    assert.equal(posted.journal_entry_id, result.journal_entry_id);
    assert.equal(posted.posted_by, 1);
    assert.ok(posted.posted_at);

    const stock = db.prepare('SELECT quantity_on_hand FROM inventory_stock WHERE product_id = ? AND branch_id = 1').get(productId);
    assert.equal(stock.quantity_on_hand, 8);
    const totals = db.prepare('SELECT SUM(debit) as debit, SUM(credit) as credit FROM journal_lines WHERE entry_id = ?').get(result.journal_entry_id);
    assert.equal(totals.debit, totals.credit);
    const discountAccount = db.prepare("SELECT id FROM accounts WHERE code = '4200'").get();
    const discountLine = db.prepare('SELECT debit, credit FROM journal_lines WHERE entry_id = ? AND account_id = ?').get(result.journal_entry_id, discountAccount.id);
    assert.equal(discountLine.debit, 2);
    assert.equal(discountLine.credit, 0);
    assert.throws(() => service.postSalesInvoice(invoice.id, 1), /Only draft invoices can be posted/i);
    db.close();
});

test('sales invoice supports partial and full payments', () => {
    const db = initDB();
    const service = new InvoiceService(db);
    const customer = service.createCustomer({ name: 'زبون دفعات', phone: '0988000002' });
    const productId = createProductWithStock(db);
    const cash = db.prepare("SELECT id FROM accounts WHERE code = '1010'").get();
    const invoice = service.createSalesInvoice({
        customer_id: customer.id,
        branch_id: 1,
        invoice_number: 'SI-002',
        date: '2026-01-01',
        lines: [{ product_id: productId, quantity: 2, unit_price: 10 }]
    }, 1);
    service.postSalesInvoice(invoice.id, 1);

    const partial = service.recordSalesInvoicePayment(invoice.id, {
        account_id: cash.id,
        amount: 5,
        date: '2026-01-02',
        payment_method: 'CASH'
    }, 1);
    assert.equal(partial.payment_status, 'PARTIAL');

    const paid = service.recordSalesInvoicePayment(invoice.id, {
        account_id: cash.id,
        amount: 15,
        date: '2026-01-03',
        payment_method: 'CASH'
    }, 1);
    assert.equal(paid.payment_status, 'PAID');
    db.close();
});

test('sales invoice keeps its server number through draft edits and exposes authoritative posted totals', () => {
    const db = initDB();
    const service = new InvoiceService(db);
    const customer = service.createCustomer({ name: 'زبون عقد الفاتورة', phone: '0988000010' });
    const firstProductId = createProductWithStock(db);
    const secondProductId = Number(db.prepare(`
        INSERT INTO products (name, sku, type, price, cost, stock_quantity, min_stock_level)
        VALUES ('Second Sales Product', 'SAL-2', 'FINISHED_GOOD', 50, 10, 0, 0)
    `).run().lastInsertRowid);
    new InventoryService(db).stockIn({ branchId: 1, productId: secondProductId, quantity: 10, unitCost: 10, referenceId: 'OPEN-SALES-2' });

    const draft = service.createSalesInvoice({
        customer_id: customer.id,
        branch_id: 1,
        date: '2026-09-26',
        discount_amount: 10,
        lines: [
            { product_id: firstProductId, quantity: 2, unit_price: 100, discount_rate: 10, tax_amount: 9 },
            { product_id: secondProductId, quantity: 1, unit_price: 50, tax_amount: 1 }
        ]
    }, 1);

    assert.match(draft.invoice_number, /^SI-B1-2026-\d{6}$/);
    assert.equal(draft.total_amount, 220);
    assert.equal(draft.tax_amount, 10);
    assert.equal(draft.invoice_total, 230);
    assert.deepEqual(service.getSalesInvoiceSummary(), { posted_count: 0, total_sales: 0, outstanding_amount: 0 });

    const edited = service.updateSalesInvoice(draft.id, {
        customer_id: customer.id,
        branch_id: 1,
        invoice_number: 'CLIENT-MUST-NOT-CHANGE-NUMBER',
        date: '2026-09-27',
        notes: 'تم تعديل المسودة',
        discount_amount: 10,
        lines: [
            { product_id: firstProductId, quantity: 2, unit_price: 100, discount_rate: 10, tax_amount: 9 },
            { product_id: secondProductId, quantity: 1, unit_price: 50, tax_amount: 1 }
        ]
    });
    assert.equal(edited.invoice_number, draft.invoice_number);
    assert.equal(edited.notes, 'تم تعديل المسودة');

    service.postSalesInvoice(draft.id, 1);
    assert.throws(() => service.updateSalesInvoice(draft.id, {
        customer_id: customer.id,
        branch_id: 1,
        date: '2026-09-28',
        lines: [{ product_id: firstProductId, quantity: 1, unit_price: 1 }]
    }), /Only draft invoices can be updated/);
    assert.deepEqual(service.getSalesInvoiceSummary(), { posted_count: 1, total_sales: 230, outstanding_amount: 230 });

    const cash = db.prepare("SELECT id FROM accounts WHERE code = '1010'").get();
    service.recordSalesInvoicePayment(draft.id, {
        account_id: cash.id,
        amount: 30,
        date: '2026-09-28',
        payment_method: 'CASH'
    }, 1);
    assert.equal(service.getSalesInvoice(draft.id).due_amount, 200);
    assert.equal(service.getSalesInvoiceSummary().outstanding_amount, 200);

    service.recordSalesInvoicePayment(draft.id, {
        account_id: cash.id,
        amount: 200,
        date: '2026-09-29',
        payment_method: 'CASH'
    }, 1);
    const refreshed = service.getSalesInvoice(draft.id);
    assert.equal(refreshed.payment_status, 'PAID');
    assert.equal(refreshed.paid_amount, 230);
    assert.equal(refreshed.due_amount, 0);
    assert.throws(() => service.reversePostedSalesInvoice(draft.id, 1, 'مرتجع بعد القبض'), /cannot be returned before reversing/i);
    db.close();
});

test('sales invoice quantizes fractional money and percentage discounts deterministically', () => {
    const db = initDB();
    const service = new InvoiceService(db);
    const customer = service.createCustomer({ name: 'زبون الكسور المالية', phone: '0988000011' });
    const firstProductId = createProductWithStock(db);
    const secondProductId = Number(db.prepare(`
        INSERT INTO products (name, sku, type, price, cost, stock_quantity, min_stock_level)
        VALUES ('Large Total Product', 'SAL-LARGE', 'FINISHED_GOOD', 1250000, 1, 0, 0)
    `).run().lastInsertRowid);
    new InventoryService(db).stockIn({ branchId: 1, productId: secondProductId, quantity: 2, unitCost: 1, referenceId: 'OPEN-LARGE' });

    const invoice = service.createSalesInvoice({
        customer_id: customer.id,
        branch_id: 1,
        date: '2026-09-28',
        discount_amount: 0.02,
        lines: [
            { product_id: firstProductId, quantity: 3, unit_price: 0.1, discount_rate: 10, tax_amount: 0.05 },
            { product_id: secondProductId, quantity: 1, unit_price: 1250000, discount_rate: 12.5 }
        ]
    }, 1);

    assert.equal(invoice.lines[0].total_price, 0.27);
    assert.equal(invoice.lines[0].discount_amount, 0.03);
    assert.equal(invoice.lines[1].discount_amount, 156250);
    assert.equal(invoice.total_amount, 1093750.25);
    assert.equal(invoice.tax_amount, 0.05);
    assert.equal(invoice.invoice_total, 1093750.3);
    const document = db.prepare(`
        SELECT total_before_discount, discount_amount, tax_amount, total_amount
        FROM documents WHERE document_type_code = 'SALES_INVOICE' AND source_id = ?
    `).get(invoice.id);
    assert.deepEqual(document, {
        total_before_discount: 1250000.3,
        discount_amount: 156250.05,
        tax_amount: 0.05,
        total_amount: 1093750.3
    });
    db.close();
});
