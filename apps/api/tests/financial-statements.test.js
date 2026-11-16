const test = require('node:test');
const assert = require('node:assert/strict');

process.env.DMS_DB_PATH = ':memory:';

const { initDB } = require('../src/database');
const { AccountingService } = require('../src/services/accountingService');
const { FinancialStatementService } = require('../src/services/financialStatementService');

const createDb = () => {
    const db = initDB();
    return {
        db,
        accountingService: new AccountingService(db),
        statementService: new FinancialStatementService(db)
    };
};

test('financial statements: full restaurant cycle with expenses, suppliers, and perfect balance', () => {
    const { db, accountingService, statementService } = createDb();

    // Accounts
    const cash = db.prepare("SELECT id FROM accounts WHERE code = '1010'").get();
    const sales = db.prepare("SELECT id FROM accounts WHERE code = '4110'").get();
    const cogs = db.prepare("SELECT id FROM accounts WHERE code = '5110'").get();
    const inventory = db.prepare("SELECT id FROM accounts WHERE code = '1210'").get();
    const capital = db.prepare("SELECT id FROM accounts WHERE code = '3100'").get();
    const supplier = db.prepare("SELECT id FROM accounts WHERE code = '2110'").get();
    const wages = db.prepare("SELECT id FROM accounts WHERE code = '5310'").get();
    const rent = db.prepare("SELECT id FROM accounts WHERE code = '5210'").get();

    // 1. Initial Capital: Cash 20,000 / Capital 20,000
    const entry1 = accountingService.createJournalEntry({
        date: '2026-01-01',
        description: 'Capital deposit',
        source_type: 'MANUAL',
        lines: [
            { account_id: cash.id, debit: 20000, credit: 0 },
            { account_id: capital.id, debit: 0, credit: 20000 }
        ]
    });
    accountingService.postEntry(entry1.id);

    // 2. Buy Inventory on Credit: Inventory 5,000 / Supplier 5,000
    const entry2 = accountingService.createJournalEntry({
        date: '2026-01-05',
        description: 'Meat purchase on credit',
        source_type: 'PURCHASE_INVOICE',
        lines: [
            { account_id: inventory.id, debit: 5000, credit: 0 },
            { account_id: supplier.id, debit: 0, credit: 5000 }
        ]
    });
    accountingService.postEntry(entry2.id);

    // 3. Sales: Cash 8,000 / Sales 8,000
    const entry3 = accountingService.createJournalEntry({
        date: '2026-01-10',
        description: 'Restaurant dining sales',
        source_type: 'POS_SALES',
        lines: [
            { account_id: cash.id, debit: 8000, credit: 0 },
            { account_id: sales.id, debit: 0, credit: 8000 }
        ]
    });
    accountingService.postEntry(entry3.id);

    // 4. COGS: COGS 2,500 / Inventory 2,500
    const entry4 = accountingService.createJournalEntry({
        date: '2026-01-10',
        description: 'Cost of meat consumed',
        source_type: 'POS_SALES',
        lines: [
            { account_id: cogs.id, debit: 2500, credit: 0 },
            { account_id: inventory.id, debit: 0, credit: 2500 }
        ]
    });
    accountingService.postEntry(entry4.id);

    // 5. Operating Expenses: Wages 1,500 + Rent 1,000 / Cash 2,500
    const entry5 = accountingService.createJournalEntry({
        date: '2026-01-20',
        description: 'January wages and rent',
        source_type: 'MANUAL',
        lines: [
            { account_id: wages.id, debit: 1500, credit: 0 },
            { account_id: rent.id, debit: 1000, credit: 0 },
            { account_id: cash.id, debit: 0, credit: 2500 }
        ]
    });
    accountingService.postEntry(entry5.id);

    // 6. Pay Supplier part of debt: Supplier 2,000 / Cash 2,000
    const entry6 = accountingService.createJournalEntry({
        date: '2026-01-25',
        description: 'Partial supplier payment',
        source_type: 'SUPPLIER_PAYMENT',
        lines: [
            { account_id: supplier.id, debit: 2000, credit: 0 },
            { account_id: cash.id, debit: 0, credit: 2000 }
        ]
    });
    accountingService.postEntry(entry6.id);

    // --- Verify Income Statement ---
    // Revenue = 8,000
    // COGS = 2,500
    // Gross Profit = 5,500 (Gross Margin = 68.75%)
    // Operating Expenses = Wages 1,500 + Rent 1,000 = 2,500
    // Net Profit = 5,500 - 2,500 = 3,000 (Net Margin = 37.5%)
    const inc = statementService.getIncomeStatement({
        startDate: '2026-01-01',
        endDate: '2026-01-31'
    });

    assert.equal(inc.totalRevenue, 8000);
    assert.equal(inc.costOfGoodsSold.total, 2500);
    assert.equal(inc.grossProfit, 5500);
    assert.equal(inc.grossProfitMargin, 68.75);
    assert.equal(inc.totalOperatingExpenses, 2500);
    assert.equal(inc.netProfit, 3000);
    assert.equal(inc.netProfitMargin, 37.5);

    // --- Verify Balance Sheet ---
    // Cash: 20,000 + 8,000 - 2,500 - 2,000 = 23,500
    // Inventory: 5,000 - 2,500 = 2,500
    // Total Assets = 23,500 + 2,500 = 26,000
    // Liabilities: Supplier 5,000 - 2,000 = 3,000
    // Equity: Capital 20,000 + Net Profit 3,000 = 23,000
    // Total Liabilities + Equity = 3,000 + 23,000 = 26,000
    const bs = statementService.getBalanceSheet({
        asOfDate: '2026-01-31'
    });

    assert.equal(bs.assets.totalAssets, 26000);
    assert.equal(bs.liabilities.totalLiabilities, 3000);
    assert.equal(bs.equity.totalEquity, 23000);
    assert.equal(bs.totalLiabilitiesAndEquity, 26000);
    assert.equal(bs.isBalanced, true);
    assert.equal(bs.difference, 0);

    db.close();
});
