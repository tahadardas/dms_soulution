const test = require('node:test');
const assert = require('node:assert/strict');

process.env.DMS_DB_PATH = ':memory:';

const { initDB } = require('../src/database');
const { InvoiceService } = require('../src/services/invoiceService');

const createProduct = (db) => Number(db.prepare(`
    INSERT INTO products (name, sku, type, price, cost, stock_quantity, min_stock_level)
    VALUES ('Purchase Product', 'PUR-1', 'RAW_MATERIAL', 0, 0, 0, 0)
`).run().lastInsertRowid);

const getJournalAmount = (db, entryId, accountCode, side) => {
    const row = db.prepare(`
        SELECT SUM(jl.${side}) as total
        FROM journal_lines jl
        JOIN accounts a ON a.id = jl.account_id
        WHERE jl.entry_id = ?
          AND a.code = ?
    `).get(entryId, accountCode);
    return row.total || 0;
};

const getPayableCredit = (db, entryId, accountId) => {
    const row = db.prepare(`
        SELECT SUM(credit) as total
        FROM journal_lines
        WHERE entry_id = ?
          AND account_id = ?
    `).get(entryId, accountId);
    return row.total || 0;
};

test('purchase invoice posts inventory, VAT input, supplier payable, and metadata', () => {
    const db = initDB();
    const service = new InvoiceService(db);
    const supplier = service.createSupplier({ name: 'مورد اختبار', phone: '0991000001' });
    const productId = createProduct(db);

    const invoice = service.createPurchaseInvoice({
        supplier_id: supplier.id,
        branch_id: 1,
        invoice_number: 'PI-001',
        date: '2026-01-01',
        lines: [{ product_id: productId, quantity: 2, unit_price: 10, tax_amount: 2, discount_amount: 1 }],
        landed_cost_amount: 3
    }, 1);

    const result = service.postPurchaseInvoice(invoice.id, 1);
    assert.ok(result.journal_entry_id);
    const posted = db.prepare('SELECT status, journal_entry_id, posted_by, posted_at FROM purchase_invoices WHERE id = ?').get(invoice.id);
    assert.equal(posted.status, 'POSTED');
    assert.equal(posted.journal_entry_id, result.journal_entry_id);
    assert.equal(posted.posted_by, 1);
    assert.ok(posted.posted_at);

    const stock = db.prepare('SELECT quantity_on_hand FROM inventory_stock WHERE product_id = ? AND branch_id = 1').get(productId);
    assert.equal(stock.quantity_on_hand, 2);

    const totals = db.prepare(`
        SELECT SUM(jl.debit) as debit, SUM(jl.credit) as credit
        FROM journal_lines jl
        WHERE jl.entry_id = ?
    `).get(result.journal_entry_id);
    assert.equal(totals.debit, totals.credit);
    assert.throws(() => service.postPurchaseInvoice(invoice.id, 1), /Only draft invoices can be posted/i);
    db.close();
});

test('purchase invoice cannot be edited after posting', () => {
    const db = initDB();
    const service = new InvoiceService(db);
    const supplier = service.createSupplier({ name: 'مورد تعديل', phone: '0991000002' });
    const productId = createProduct(db);
    const invoice = service.createPurchaseInvoice({
        supplier_id: supplier.id,
        branch_id: 1,
        invoice_number: 'PI-002',
        date: '2026-01-01',
        lines: [{ product_id: productId, quantity: 1, unit_price: 5 }]
    }, 1);
    service.postPurchaseInvoice(invoice.id, 1);

    assert.throws(() => service.updatePurchaseInvoice(invoice.id, {
        supplier_id: supplier.id,
        branch_id: 1,
        invoice_number: 'PI-002',
        date: '2026-01-02',
        lines: [{ product_id: productId, quantity: 1, unit_price: 6 }]
    }), /Only draft invoices can be updated/i);
    db.close();
});

test('purchase invoices accept raw materials only', () => {
    const db = initDB();
    const service = new InvoiceService(db);
    const supplier = service.createSupplier({ name: 'مورد المواد الخام', phone: '0991000003' });
    const finishedGoodId = Number(db.prepare(`
        INSERT INTO products (name, sku, type, price, cost, stock_quantity, min_stock_level)
        VALUES ('وجبة جاهزة', 'FINISHED-PURCHASE-1', 'FINISHED_GOOD', 20, 5, 0, 0)
    `).run().lastInsertRowid);

    assert.throws(() => service.createPurchaseInvoice({
        supplier_id: supplier.id,
        branch_id: 1,
        invoice_number: 'PI-RAW-ONLY',
        date: '2026-01-01',
        lines: [{ product_id: finishedGoodId, quantity: 1, unit_price: 5 }]
    }, 1), /المواد الخام فقط/);

    db.close();
});

const purchaseCases = [
    {
        name: 'without tax',
        invoiceNumber: 'PI-CASE-NO-TAX',
        line: { quantity: 2, unit_price: 10 },
        landedCost: 0,
        invoiceDiscount: 0,
        expectedInventory: 20,
        expectedVat: 0,
        expectedPayable: 20
    },
    {
        name: 'with tax',
        invoiceNumber: 'PI-CASE-TAX',
        line: { quantity: 2, unit_price: 10, tax_amount: 2 },
        landedCost: 0,
        invoiceDiscount: 0,
        expectedInventory: 20,
        expectedVat: 2,
        expectedPayable: 22
    },
    {
        name: 'with discount',
        invoiceNumber: 'PI-CASE-DISCOUNT',
        line: { quantity: 2, unit_price: 10, discount_amount: 3 },
        landedCost: 0,
        invoiceDiscount: 0,
        expectedInventory: 17,
        expectedVat: 0,
        expectedPayable: 17
    },
    {
        name: 'with landed cost',
        invoiceNumber: 'PI-CASE-LANDED',
        line: { quantity: 2, unit_price: 10 },
        landedCost: 5,
        invoiceDiscount: 0,
        expectedInventory: 25,
        expectedVat: 0,
        expectedPayable: 25
    },
    {
        name: 'with discount, tax, and landed cost',
        invoiceNumber: 'PI-CASE-COMBO',
        line: { quantity: 2, unit_price: 10, discount_amount: 1, tax_amount: 2 },
        landedCost: 3,
        invoiceDiscount: 2,
        expectedInventory: 20,
        expectedVat: 2,
        expectedPayable: 22
    }
];

for (const scenario of purchaseCases) {
    test(`purchase invoice posts ${scenario.name}`, () => {
        const db = initDB();
        const service = new InvoiceService(db);
        const supplier = service.createSupplier({ name: `Supplier ${scenario.name}`, phone: `0992${scenario.expectedPayable}` });
        const productId = createProduct(db);

        const invoice = service.createPurchaseInvoice({
            supplier_id: supplier.id,
            branch_id: 1,
            invoice_number: scenario.invoiceNumber,
            date: '2026-01-02',
            lines: [{ product_id: productId, ...scenario.line }],
            discount_amount: scenario.invoiceDiscount,
            landed_cost_amount: scenario.landedCost
        }, 1);

        const result = service.postPurchaseInvoice(invoice.id, 1);
        const totals = db.prepare('SELECT SUM(debit) as debit, SUM(credit) as credit FROM journal_lines WHERE entry_id = ?').get(result.journal_entry_id);
        assert.equal(totals.debit, totals.credit);
        assert.equal(getJournalAmount(db, result.journal_entry_id, '1200', 'debit'), scenario.expectedInventory);
        assert.equal(getJournalAmount(db, result.journal_entry_id, '1150', 'debit'), scenario.expectedVat);
        assert.equal(getPayableCredit(db, result.journal_entry_id, supplier.payable_account_id), scenario.expectedPayable);

        const stock = db.prepare('SELECT quantity_on_hand, average_cost FROM inventory_stock WHERE product_id = ? AND branch_id = 1').get(productId);
        assert.equal(stock.quantity_on_hand, scenario.line.quantity);
        assert.equal(stock.average_cost, scenario.expectedInventory / scenario.line.quantity);

        db.close();
    });
}
