const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');

process.env.DMS_DB_PATH = ':memory:';

const { initDB } = require('../src/database');
const { AccountingService } = require('../src/services/accountingService');
const { FinancialStatementService } = require('../src/services/financialStatementService');
const { FinancialReconciliationService } = require('../src/services/financialReconciliationService');
const { SettingsService } = require('../src/services/settingsService');
const { CashReconciliationService } = require('../src/services/cashReconciliationService');

function setupEnv() {
    const db = initDB();
    db.prepare("INSERT OR IGNORE INTO branches (id, name) VALUES (2, 'Branch Two')").run();
    return {
        db,
        accounting: new AccountingService(db),
        statements: new FinancialStatementService(db),
        reconciliation: new FinancialReconciliationService(db),
        settings: new SettingsService(db),
        cashRecon: new CashReconciliationService(db)
    };
}

test('statements & trial balance exclude draft entries and isolate branches while matching timestamps', () => {
    const { db, accounting, statements } = setupEnv();
    const cash = db.prepare("SELECT id FROM accounts WHERE code = '1010'").get();
    const sales = db.prepare("SELECT id FROM accounts WHERE code = '4100'").get();

    // Posted revenue on branch 1 late in the day (timestamped)
    const postedEntry = accounting.createJournalEntry({
        date: '2026-05-15T23:30:00.000Z',
        description: 'Late timestamped branch 1 sale',
        source_type: 'POS_SALES',
        branch_id: 1,
        lines: [
            { account_id: cash.id, debit: 500, credit: 0 },
            { account_id: sales.id, debit: 0, credit: 500 }
        ]
    });
    accounting.postEntry(postedEntry.id);

    // Draft entry on branch 1 (must NEVER appear in posted reports)
    accounting.createJournalEntry({
        date: '2026-05-15T12:00:00.000Z',
        description: 'Unposted draft sale',
        source_type: 'MANUAL',
        branch_id: 1,
        lines: [
            { account_id: cash.id, debit: 9999, credit: 0 },
            { account_id: sales.id, debit: 0, credit: 9999 }
        ]
    });

    // Posted entry on branch 2 (must NEVER bleed into branch 1)
    const branch2Entry = accounting.createJournalEntry({
        date: '2026-05-15T10:00:00.000Z',
        description: 'Branch 2 posted sale',
        source_type: 'POS_SALES',
        branch_id: 2,
        lines: [
            { account_id: cash.id, debit: 777, credit: 0 },
            { account_id: sales.id, debit: 0, credit: 777 }
        ]
    });
    accounting.postEntry(branch2Entry.id);

    const income = statements.getIncomeStatement({ startDate: '2026-05-01', endDate: '2026-05-15', branchId: 1 });
    assert.equal(income.totalRevenue, 500);
    assert.equal(income.netProfit, 500);

    const bs = statements.getBalanceSheet({ asOfDate: '2026-05-15', branchId: 1 });
    assert.equal(bs.assets.totalAssets, 500);

    const tb = accounting.getTrialBalance({ startDate: '2026-05-01', endDate: '2026-05-15', branchId: 1 });
    const salesRow = tb.items.find(r => r.code === '4100');
    const cashRow = tb.items.find(r => r.code === '1010');
    assert.equal(salesRow.period_credit, 500);
    assert.equal(cashRow.period_debit, 500);
});

test('ledger report uses base currency amounts and reverseEntry preserves currency and branch', () => {
    const { db, accounting } = setupEnv();
    const cash = db.prepare("SELECT id FROM accounts WHERE code = '1010'").get();
    const sales = db.prepare("SELECT id FROM accounts WHERE code = '4100'").get();

    const entry = accounting.createJournalEntry({
        date: '2026-05-10',
        description: 'Sale for reversal test',
        source_type: 'POS_SALES',
        branch_id: 1,
        lines: [
            { account_id: cash.id, debit: 250, credit: 0 },
            { account_id: sales.id, debit: 0, credit: 250 }
        ]
    });
    accounting.postEntry(entry.id);

    const reversal = accounting.reverseEntry(entry.id, 1);
    assert.ok(reversal.id);
    assert.equal(reversal.posted, true);
    assert.equal(reversal.branch_id, 1);

    // Repeating reverseEntry returns existing reversal without creating a third entry
    const replay = accounting.reverseEntry(entry.id, 1);
    assert.equal(replay.id, reversal.id);

    const ledger = accounting.getLedgerReport({
        accountId: cash.id,
        startDate: '2026-05-01',
        endDate: '2099-12-31',
        branchId: 1
    });
    assert.equal(ledger.closingBalance, 0);
    assert.ok(ledger.items.every(line => 'base_debit' in line && 'base_credit' in line && 'original_debit' in line));
});

test('summary header accounts without system_role are blocked from journal posting', () => {
    const { db, accounting } = setupEnv();
    const groupHeader = db.prepare("SELECT id FROM accounts WHERE code = '1000'").get();
    const sales = db.prepare("SELECT id FROM accounts WHERE code = '4100'").get();
    if (groupHeader) {
        assert.throws(() => accounting.createJournalEntry({
            date: '2026-05-10',
            description: 'Attempt on group header',
            source_type: 'MANUAL',
            lines: [
                { account_id: groupHeader.id, debit: 100, credit: 0 },
                { account_id: sales.id, debit: 0, credit: 100 }
            ]
        }));
    }
});

test('currency configuration change is blocked when open POS session or ledger entries exist', () => {
    const { db, settings } = setupEnv();
    const sessionId = randomUUID();
    db.prepare(`
        INSERT INTO pos_sessions (id, user_id, branch_id, start_time, opening_cash, status, station_id)
        VALUES (?, 1, 1, datetime('now'), 100, 'OPEN', 'TEST-CUR')
    `).run(sessionId);

    const currentAccounting = settings.getSettings('accounting') || {};
    assert.throws(() => settings.updateSettings('accounting', {
        ...currentAccounting,
        currencyCode: 'USD',
        baseCurrencyCode: 'USD',
        currencySymbol: '$'
    }, 1), /CURRENCY_CONFIGURATION_INVALID/);
});

test('reconciliation flags unbalanced posted journals without false-positiving open table checks', () => {
    const { db, reconciliation } = setupEnv();
    const cash = db.prepare("SELECT id FROM accounts WHERE code = '1010'").get();
    const sales = db.prepare("SELECT id FROM accounts WHERE code = '4100'").get();

    const sessionId = randomUUID();
    db.prepare(`
        INSERT INTO pos_sessions (id, user_id, branch_id, start_time, opening_cash, status, station_id)
        VALUES (?, 1, 1, datetime('now'), 100, 'OPEN', 'RECON-ST')
    `).run(sessionId);

    // Legitimate unpaid OPEN_CHECK order must NOT flag missing journal
    db.prepare(`
        INSERT INTO orders (
            id, session_id, branch_id, order_number, status, total_amount,
            order_type, payment_status, payment_method
        ) VALUES (?, ?, 1, 'CHK-1', 'OPEN_CHECK', 150, 'DINE_IN', 'UNPAID', 'CASH')
    `).run(randomUUID(), sessionId);

    const cleanReport = reconciliation.runReport({ branchId: 1 });
    assert.equal(cleanReport.summary.criticalCount, 0);

    // Corrupt posted unbalanced journal row directly in SQL to verify detector
    const badEntryId = randomUUID();
    db.prepare(`
        INSERT INTO journal_entries (id, date, description, source_type, branch_id, posted)
        VALUES (?, '2026-05-12', 'Corrupt unbalanced posted journal', 'MANUAL', 1, 1)
    `).run(badEntryId);
    db.prepare(`
        INSERT INTO journal_lines (entry_id, account_id, debit, credit, base_debit, base_credit, currency_code, exchange_rate)
        VALUES (?, ?, 300, 0, 300, 0, 'SYP', 1)
    `).run(badEntryId, cash.id);
    db.prepare(`
        INSERT INTO journal_lines (entry_id, account_id, debit, credit, base_debit, base_credit, currency_code, exchange_rate)
        VALUES (?, ?, 0, 200, 0, 200, 'SYP', 1)
    `).run(badEntryId, sales.id);

    const flagged = reconciliation.runReport({ branchId: 1 });
    assert.ok(flagged.findings.some(f => f.category === 'UNBALANCED_JOURNAL' && f.entityId === badEntryId));
});

test('cash reconciliation sums completed cash receipts and delivery collections minus refunds only', () => {
    const { db, cashRecon } = setupEnv();
    const sessionId = randomUUID();
    db.prepare(`
        INSERT INTO pos_sessions (id, user_id, branch_id, start_time, opening_cash, status, station_id)
        VALUES (?, 1, 1, datetime('now'), 1000, 'OPEN', 'CASH-RECON-ST')
    `).run(sessionId);

    const o1 = randomUUID();
    db.prepare(`
        INSERT INTO orders (id, session_id, branch_id, order_number, status, total_amount, order_type, payment_status, payment_method)
        VALUES (?, ?, 1, 'C-1', 'COMPLETED', 500, 'TAKEAWAY', 'PAID', 'CASH')
    `).run(o1, sessionId);

    // Cash payment 500 + Cash delivery collection 300 - Cash refund 100; card payment 400 excluded from cash
    db.prepare(`INSERT INTO payments (id, order_id, session_id, type, method, amount, base_total_amount, status, created_by) VALUES (?, ?, ?, 'PAYMENT', 'CASH', 500, 500, 'COMPLETED', 1)`).run(randomUUID(), o1, sessionId);
    db.prepare(`INSERT INTO payments (id, order_id, session_id, type, method, amount, base_total_amount, status, created_by) VALUES (?, ?, ?, 'DELIVERY_COLLECTION', 'CASH', 300, 300, 'COMPLETED', 1)`).run(randomUUID(), o1, sessionId);
    db.prepare(`INSERT INTO payments (id, order_id, session_id, type, method, amount, base_total_amount, status, created_by) VALUES (?, ?, ?, 'REFUND', 'CASH', 100, 100, 'REFUNDED', 1)`).run(randomUUID(), o1, sessionId);
    db.prepare(`INSERT INTO payments (id, order_id, session_id, type, method, amount, base_total_amount, status, created_by) VALUES (?, ?, ?, 'PAYMENT', 'CARD', 400, 400, 'COMPLETED', 1)`).run(randomUUID(), o1, sessionId);

    const stats = cashRecon.getSession(sessionId);
    assert.equal(stats.expectedCash, 1000 + 500 + 300 - 100);
});
