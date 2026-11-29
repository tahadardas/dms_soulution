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

test('base currency change is rejected when ledgers exist even with approvedCurrencyConversion flag', () => {
    const { db, accounting, settings } = setupEnv();
    const cash = db.prepare("SELECT id FROM accounts WHERE code = '1010'").get();
    const sales = db.prepare("SELECT id FROM accounts WHERE code = '4100'").get();
    accounting.createJournalEntry({
        date: '2026-06-01',
        description: 'Historical ledger row',
        source_type: 'MANUAL',
        branch_id: 1,
        lines: [
            { account_id: cash.id, debit: 100, credit: 0 },
            { account_id: sales.id, debit: 0, credit: 100 }
        ]
    });

    const currentAccounting = settings.getSettings('accounting') || {};
    assert.throws(() => settings.updateSettings('accounting', {
        ...currentAccounting,
        currencyCode: 'USD',
        baseCurrencyCode: 'USD',
        approvedCurrencyConversion: true
    }, 1), (err) => err && err.code === 'CURRENCY_CONFIGURATION_INVALID');
});

test('forged base amounts and direction mismatches are rejected while reversal inherits original base amounts', () => {
    const { db, accounting } = setupEnv();
    const cash = db.prepare("SELECT id FROM accounts WHERE code = '1010'").get();
    const sales = db.prepare("SELECT id FROM accounts WHERE code = '4100'").get();

    // Forged base amount despite balanced totals (original 100 * rate 1 != base 999)
    assert.throws(() => accounting.createJournalEntry({
        date: '2026-06-01',
        description: 'Forged base amounts',
        source_type: 'MANUAL',
        currency_code: 'SYP',
        base_currency_code: 'SYP',
        exchange_rate: 1,
        lines: [
            { account_id: cash.id, debit: 100, credit: 0, base_debit: 999, base_credit: 0 },
            { account_id: sales.id, debit: 0, credit: 100, base_debit: 0, base_credit: 999 }
        ]
    }), (err) => err && err.code === 'JOURNAL_VALIDATION_FAILED');

    // Direction mismatch (original debit > 0 with base_credit > 0)
    assert.throws(() => accounting.createJournalEntry({
        date: '2026-06-01',
        description: 'Direction mismatch',
        source_type: 'MANUAL',
        lines: [
            { account_id: cash.id, debit: 100, credit: 0, base_debit: 0, base_credit: 100 },
            { account_id: sales.id, debit: 0, credit: 100, base_debit: 100, base_credit: 0 }
        ]
    }), (err) => err && err.code === 'JOURNAL_VALIDATION_FAILED');

    // Valid posted FX entry with reversal exception
    const fxEntry = accounting.createJournalEntry({
        date: '2026-06-01',
        description: 'FX purchase entry',
        source_type: 'MANUAL',
        currency_code: 'USD',
        base_currency_code: 'SYP',
        exchange_rate: 10000,
        lines: [
            { account_id: cash.id, debit: 10, credit: 0, base_debit: 100000, base_credit: 0 },
            { account_id: sales.id, debit: 0, credit: 10, base_debit: 0, base_credit: 100000 }
        ]
    });
    accounting.postEntry(fxEntry.id);
    const reversal = accounting.reverseEntry(fxEntry.id, 1);
    assert.equal(reversal.posted, true);
    assert.equal(reversal.lines[0].base_credit, 100000);
});

test('historical transaction currency resolver preserves stored currency and flags mismatch', () => {
    const { CurrencyService } = require('../src/services/currencyService');
    const { db } = setupEnv();
    const currencySvc = new CurrencyService(db);

    const matched = currencySvc.resolveStoredTransactionCurrency({
        currency_code: 'SYP',
        base_currency_code: 'SYP',
        exchange_rate: 1,
        total_amount: 450,
        base_total_amount: 450
    });
    assert.equal(matched.currencyCode, 'SYP');
    assert.equal(matched.baseTotalAmount, 450);

    assert.throws(() => currencySvc.resolveStoredTransactionCurrency({
        currency_code: 'USD',
        base_currency_code: 'SYP',
        exchange_rate: 12000,
        total_amount: 10,
        base_total_amount: 120000
    }), (err) => err && err.code === 'CURRENCY_HISTORICAL_MISMATCH');
});

test('POS session stats and listAllOpenSessions agree identically with CashReconciliationService', () => {
    const { POSService } = require('../src/services/pos.service');
    const { db, cashRecon } = setupEnv();
    const pos = new POSService(db);
    const prodId = Number(db.prepare(`
        INSERT INTO products (name, sku, price, cost, type, is_active)
        VALUES ('Tea', 'TEA-PARITY-1', 100, 20, 'SERVICE', 1)
    `).run().lastInsertRowid);

    const s1 = pos.openSession({ userId: 1, branchId: 1, openingCash: 500, stationId: 'PARITY-1' });
    pos.createOrder({
        sessionId: s1.id,
        items: [{ productId: prodId, quantity: 3 }],
        orderType: 'TAKEAWAY',
        paymentMode: 'PAY_NOW',
        paymentMethod: 'CASH'
    }, 1);

    const recon = cashRecon.getSession(s1.id);
    const stats = pos.getSessionStats(s1.id, 1);
    const openListed = pos.listAllOpenSessions(1).find(item => item.id === s1.id);

    assert.ok(openListed);
    assert.equal(stats.expectedCash, recon.expectedCash);
    assert.equal(openListed.stats.expectedCash, recon.expectedCash);
    assert.equal(recon.expectedCash, 800);
});

test('reconciliation links returns by return.id and detects missing delivery collections and orphan payments', () => {
    const { db, accounting, reconciliation } = setupEnv();
    const cash = db.prepare("SELECT id FROM accounts WHERE code = '1010'").get();
    const sales = db.prepare("SELECT id FROM accounts WHERE code = '4100'").get();

    const sessionId = randomUUID();
    db.prepare(`
        INSERT INTO pos_sessions (id, user_id, branch_id, start_time, opening_cash, status, station_id)
        VALUES (?, 1, 1, datetime('now'), 0, 'OPEN', 'RECON-LINK-ST')
    `).run(sessionId);

    const orderId = randomUUID();
    db.prepare(`
        INSERT INTO orders (id, session_id, branch_id, order_number, status, total_amount, order_type, payment_status, payment_method)
        VALUES (?, ?, 1, 'REC-10', 'COMPLETED', 200, 'DELIVERY', 'PAID', 'CASH')
    `).run(orderId, sessionId);

    const saleEntry = accounting.createJournalEntry({
        date: '2026-06-01',
        description: 'Sale entry',
        source_type: 'POS_SALES',
        source_id: orderId,
        branch_id: 1,
        lines: [
            { account_id: cash.id, debit: 200, credit: 0 },
            { account_id: sales.id, debit: 0, credit: 200 }
        ]
    });
    accounting.postEntry(saleEntry.id);
    db.prepare('UPDATE orders SET journal_entry_id = ? WHERE id = ?').run(saleEntry.id, orderId);

    // Return linked to returnId=RET-1, but no POS_RETURNS entry exists yet; DELIVERY_COLLECTION payment also missing journal
    const retId = randomUUID();
    db.prepare(`
        INSERT INTO returns (id, original_order_id, reason, total_refund, created_by, refund_method)
        VALUES (?, ?, 'Wrong item', 100, 1, 'CASH')
    `).run(retId, orderId);
    db.prepare(`
        INSERT INTO payments (id, order_id, session_id, type, method, amount, base_total_amount, status, created_by)
        VALUES (?, ?, ?, 'DELIVERY_COLLECTION', 'CASH', 200, 200, 'COMPLETED', 1)
    `).run(randomUUID(), orderId, sessionId);
    db.prepare(`
        INSERT INTO payments (id, order_id, session_id, type, method, amount, base_total_amount, status, created_by)
        VALUES (?, ?, ?, 'REFUND', 'CASH', 100, 100, 'REFUNDED', 1)
    `).run(randomUUID(), orderId, sessionId);

    const report = reconciliation.runReport({ branchId: 1 });
    assert.ok(report.findings.some(f => f.category === 'UNLINKED_RETURN' && f.entityId === retId));
    assert.ok(report.findings.some(f => f.category === 'UNLINKED_DELIVERY_COLLECTION'));
});

test('cancelled draft journal cannot be posted, closed session snapshot never mutates, and inconsistent currency fails', async () => {
    const { POSService } = require('../src/services/pos.service');
    const { CurrencyService } = require('../src/services/currencyService');
    const { db, accounting } = setupEnv();
    const cash = db.prepare("SELECT id FROM accounts WHERE code = '1010'").get();
    const sales = db.prepare("SELECT id FROM accounts WHERE code = '4100'").get();

    // 1. Draft journal cancelled on void cannot be posted or edited
    const draft = accounting.createJournalEntry({
        date: '2026-06-02',
        description: 'Cancelled draft sale',
        source_type: 'POS_SALES',
        branch_id: 1,
        lines: [
            { account_id: cash.id, debit: 150, credit: 0 },
            { account_id: sales.id, debit: 0, credit: 150 }
        ]
    });
    accounting.cancelDraftEntry(draft.id, 1, 'Order voided');
    assert.throws(() => accounting.postEntry(draft.id, 1), (err) => err && err.code === 'JOURNAL_CANCELLED');
    assert.throws(
        () => accounting.updateJournalEntry(draft.id, { date: '2026-06-02', description: 'edit', lines: [{ account_id: cash.id, debit: 150, credit: 0 }, { account_id: sales.id, debit: 0, credit: 150 }] }),
        (err) => err && err.code === 'JOURNAL_CANCELLED'
    );

    // 2. Closed session keeps stored expectedCash & cashDifference even if underlying tables change or lack snapshot
    const pos = new POSService(db);
    const prodId = Number(db.prepare("INSERT INTO products (name, sku, price, cost, type, is_active) VALUES ('Snap Meal', 'SNAP-1', 100, 30, 'SERVICE', 1)").run().lastInsertRowid);
    const s = pos.openSession({ userId: 1, branchId: 1, openingCash: 100, stationId: 'SNAP-ST' });
    pos.createOrder({ sessionId: s.id, items: [{ productId: prodId, quantity: 1 }], orderType: 'TAKEAWAY', paymentMode: 'PAY_NOW', paymentMethod: 'CASH' }, 1);
    await pos.closeSession({ sessionId: s.id, closingCash: 250, reason: 'Test cash variance', userId: 1 });
    db.prepare('DELETE FROM cash_movements WHERE session_id = ?').run(s.id);
    const closedStats = pos.getSessionStats(s.id);
    assert.equal(closedStats.snapshotStatus, 'STORED');
    assert.equal(closedStats.expectedCash, 200);
    assert.equal(closedStats.cashDifference, 50);

    // Legacy session without stored closing snapshot reports HISTORICAL_SNAPSHOT_UNAVAILABLE
    db.prepare('UPDATE pos_sessions SET expected_cash = NULL WHERE id = ?').run(s.id);
    const legacyClosedStats = pos.getSessionStats(s.id);
    assert.equal(legacyClosedStats.snapshotStatus, 'HISTORICAL_SNAPSHOT_UNAVAILABLE');
    assert.equal(legacyClosedStats.expectedCash, null);

    // 3. Zero base_total_amount on a non-zero non-1:1 order cannot be guessed by historical currency resolver
    const currencySvc = new CurrencyService(db);
    assert.throws(() => currencySvc.resolveStoredTransactionCurrency({
        currency_code: 'USD',
        base_currency_code: 'SYP',
        exchange_rate: 12000,
        total_amount: 50,
        base_total_amount: 0
    }), (err) => err && err.code === 'CURRENCY_HISTORICAL_MISMATCH');
});
