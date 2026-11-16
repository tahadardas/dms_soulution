const test = require('node:test');
const assert = require('node:assert/strict');

process.env.DMS_DB_PATH = ':memory:';

const { initDB } = require('../src/database');
const { InvoiceService } = require('../src/services/invoiceService');
const { InventoryService } = require('../src/services/inventoryService');

const productWithStock = (db) => {
    const id = Number(db.prepare(`
        INSERT INTO products (name, sku, type, price, cost, stock_quantity, min_stock_level)
        VALUES ('Ledger Product', 'LEDGER-PROD-1', 'FINISHED_GOOD', 20, 5, 0, 0)
    `).run().lastInsertRowid);
    new InventoryService(db).stockIn({ branchId: 1, productId: id, quantity: 20, unitCost: 5, referenceId: 'LEDGER-STOCK' });
    return id;
};

test('customer statement includes opening, invoice, payment, and closing balance', () => {
    const db = initDB();
    const service = new InvoiceService(db);
    const customer = service.createCustomer({ name: 'عميل كشف', phone: '0977000001' });
    const productId = productWithStock(db);
    const cash = db.prepare("SELECT id FROM accounts WHERE code = '1010'").get();
    const invoice = service.createSalesInvoice({
        customer_id: customer.id,
        branch_id: 1,
        invoice_number: 'CS-001',
        date: '2026-01-01',
        lines: [{ product_id: productId, quantity: 1, unit_price: 20 }]
    }, 1);
    service.postSalesInvoice(invoice.id, 1);
    const receipt = service.recordSalesInvoicePayment(invoice.id, {
        account_id: cash.id,
        amount: 8,
        date: '2026-01-02',
        payment_method: 'CASH'
    }, 1);
    assert.match(receipt.document_number, /^CR-B1-2026-\d{6}$/);

    const statement = service.getCustomerStatement(customer.id);
    assert.equal(statement.opening_balance, 0);
    assert.ok(statement.items.some(item => item.type === 'invoice' && item.amount === 20));
    assert.ok(statement.items.some(item => item.type === 'payment' && item.amount === -8));
    assert.equal(statement.closing_balance, 12);
    db.close();
});

test('supplier statement includes invoice and payment on payable account', () => {
    const db = initDB();
    const service = new InvoiceService(db);
    const supplier = service.createSupplier({ name: 'مورد كشف', phone: '0966000001' });
    const productId = Number(db.prepare(`
        INSERT INTO products (name, sku, type, price, cost, stock_quantity, min_stock_level)
        VALUES ('Supplier Ledger Product', 'SUP-LEDGER-1', 'RAW_MATERIAL', 0, 0, 0, 0)
    `).run().lastInsertRowid);
    const cash = db.prepare("SELECT id FROM accounts WHERE code = '1010'").get();
    const invoice = service.createPurchaseInvoice({
        supplier_id: supplier.id,
        branch_id: 1,
        invoice_number: 'PS-001',
        date: '2026-01-01',
        lines: [{ product_id: productId, quantity: 1, unit_price: 30 }]
    }, 1);
    service.postPurchaseInvoice(invoice.id, 1);
    const payment = service.recordSupplierPayment({
        supplier_id: supplier.id,
        branch_id: 1,
        account_id: cash.id,
        amount: 10,
        date: '2026-01-02',
        payment_method: 'CASH',
        reference_number: 'PAY-PS-001',
        notes: 'دفعة على حساب فاتورة PS-001'
    }, 1);
    assert.match(payment.document_number, /^SP-B1-2026-\d{6}$/);

    const statement = service.getSupplierStatement(supplier.id);
    const invoiceItem = statement.items.find(item => item.type === 'invoice');
    const paymentItem = statement.items.find(item => item.type === 'payment');
    assert.equal(invoiceItem.amount, 30);
    assert.equal(invoiceItem.document_number, 'PS-001');
    assert.equal(invoiceItem.document_status, 'POSTED');
    assert.equal(invoiceItem.invoice_items.length, 1);
    assert.equal(invoiceItem.invoice_items[0].product_name, 'Supplier Ledger Product');
    assert.equal(invoiceItem.invoice_items[0].quantity, 1);
    assert.equal(invoiceItem.invoice_items[0].unit_price, 30);
    assert.equal(invoiceItem.invoice_items[0].total_price, 30);
    assert.equal(invoiceItem.running_balance, 30);
    assert.equal(paymentItem.amount, -10);
    assert.equal(paymentItem.reference_number, 'PAY-PS-001');
    assert.equal(paymentItem.document_number, payment.document_number);
    assert.equal(paymentItem.payment_method, 'CASH');
    assert.equal(paymentItem.notes, 'دفعة على حساب فاتورة PS-001');
    assert.equal(paymentItem.running_balance, 20);
    assert.equal(statement.closing_balance, 20);

    const filtered = service.getSupplierStatement(supplier.id, { startDate: '2026-01-02' });
    assert.equal(filtered.opening_balance, 30);
    assert.equal(filtered.items.length, 1);
    assert.equal(filtered.items[0].type, 'payment');
    assert.equal(filtered.closing_balance, 20);

    service.reversePostedPurchaseInvoice(invoice.id, 1, 'إرجاع كامل للمورد');
    const afterReturn = service.getSupplierStatement(supplier.id);
    const returnItem = afterReturn.items.find(item => item.type === 'return');
    assert.equal(returnItem.amount, -30);
    assert.equal(returnItem.document_number, 'RETURN-PS-001');
    assert.equal(returnItem.document_status, 'POSTED');
    assert.equal(afterReturn.closing_balance, -10);
    const returnDate = returnItem.date.slice(0, 10);
    const returnDay = service.getSupplierStatement(supplier.id, { startDate: returnDate, endDate: returnDate });
    assert.ok(returnDay.items.some(item => item.type === 'return'));
    assert.equal(returnDay.closing_balance, -10);
    const supplierSummary = service.listSuppliers().find(item => item.id === supplier.id);
    assert.equal(supplierSummary.current_balance, -10);
    assert.equal(supplierSummary.posted_invoice_count, 0);
    assert.equal(supplierSummary.payment_count, 1);
    const paymentAccounts = service.listSupplierPaymentAccounts();
    assert.ok(paymentAccounts.some(account => account.code === '1010'));
    assert.ok(paymentAccounts.some(account => account.code === '1020'));
    assert.ok(paymentAccounts.every(account => account.type === 'ASSET'));
    db.close();
});

test('purchase invoice detail includes supplier, branch, and product display data', () => {
    const db = initDB();
    const service = new InvoiceService(db);
    const supplier = service.createSupplier({ name: 'مورد تفاصيل', phone: '0966000002' });
    const productId = Number(db.prepare(`
        INSERT INTO products (name, sku, type, price, cost, stock_quantity, min_stock_level)
        VALUES ('طحين ممتاز', 'RAW-FLOUR-1', 'RAW_MATERIAL', 0, 12, 0, 0)
    `).run().lastInsertRowid);
    const invoice = service.createPurchaseInvoice({
        supplier_id: supplier.id,
        branch_id: 1,
        invoice_number: 'PS-DETAIL-001',
        date: '2026-01-03',
        lines: [{ product_id: productId, quantity: 2, unit_price: 12 }]
    }, 1);

    const detail = service.getPurchaseInvoice(invoice.id);
    assert.equal(detail.supplier_name, 'مورد تفاصيل');
    assert.match(detail.internal_document_number, /^PI-B1-2026-\d{6}$/);
    assert.equal(detail.invoice_number, 'PS-DETAIL-001');
    assert.ok(detail.branch_name);
    assert.equal(detail.lines[0].product_name, 'طحين ممتاز');
    assert.equal(detail.lines[0].product_sku, 'RAW-FLOUR-1');
    db.close();
});

test('supplier and customer opening balances create posted balanced journals', () => {
    const db = initDB();
    const service = new InvoiceService(db);

    const supplier = service.createSupplier({
        name: 'مورد رصيد افتتاحي',
        phone: '0966000099',
        opening_balance: 450000
    }, { branchId: 1, userId: 1, date: '2026-01-01' });
    assert.ok(supplier.opening_journal_entry_id);

    const supplierEntry = db.prepare(`
        SELECT posted, source_type, source_id FROM journal_entries WHERE id = ?
    `).get(supplier.opening_journal_entry_id);
    assert.equal(supplierEntry.posted, 1);
    assert.equal(supplierEntry.source_type, 'OPENING_BALANCE');
    assert.equal(supplierEntry.source_id, `SUPPLIER-${supplier.id}`);
    const supplierLines = db.prepare(`
        SELECT a.code, jl.debit, jl.credit
        FROM journal_lines jl JOIN accounts a ON a.id = jl.account_id
        WHERE jl.entry_id = ? ORDER BY a.code
    `).all(supplier.opening_journal_entry_id);
    assert.deepEqual(supplierLines, [
        { code: supplier.payable_account_code, debit: 0, credit: 450000 },
        { code: '3300', debit: 450000, credit: 0 }
    ]);
    const supplierStatement = service.getSupplierStatement(supplier.id);
    assert.equal(supplierStatement.closing_balance, 450000);
    assert.equal(supplierStatement.items[0].type, 'opening');

    const customer = service.createCustomer({
        name: 'زبون دفعة مقدمة',
        phone: '0977000099',
        opening_balance: -125000
    }, { branchId: 1, userId: 1, date: '2026-01-01' });
    assert.ok(customer.opening_journal_entry_id);
    const customerTotals = db.prepare(`
        SELECT SUM(debit) AS debit, SUM(credit) AS credit
        FROM journal_lines WHERE entry_id = ?
    `).get(customer.opening_journal_entry_id);
    assert.equal(customerTotals.debit, 125000);
    assert.equal(customerTotals.credit, 125000);
    db.close();
});
