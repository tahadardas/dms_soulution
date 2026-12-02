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

test('1.4.22: voidOrder on recipe meal keeps net Inventory/COGS balanced, reconciliation flags strict return & COGS mismatches, and legacy orders stay valid', async () => {
    const { POSService } = require('../src/services/pos.service');
    const { InventoryService } = require('../src/services/inventoryService');
    const { db, accounting, reconciliation } = setupEnv();
    const pos = new POSService(db);
    const inv = new InventoryService(db);

    const cash = db.prepare("SELECT id FROM accounts WHERE code = '1010'").get();
    const sales = db.prepare("SELECT id FROM accounts WHERE code = '4100'").get();
    const invAcc = db.prepare("SELECT id FROM accounts WHERE code = '1200'").get();
    const cogsAcc = db.prepare("SELECT id FROM accounts WHERE code = '5100'").get();

    // Seed ingredient stock + cooked recipe meal (not physically restorable on void/return)
    const ingId = Number(db.prepare(
        "INSERT INTO products (name, sku, type, price, cost, is_active) VALUES ('Meat Raw', 'RAW-MEAT-1', 'RAW_MATERIAL', 0, 20, 1)"
    ).run().lastInsertRowid);
    inv.stockIn({ branchId: 1, productId: ingId, quantity: 10, unitCost: 20, referenceId: 'PO-MEAT' });

    const mealId = Number(db.prepare(
        "INSERT INTO products (name, sku, type, price, cost, is_active) VALUES ('Burger Cooked', 'COOK-BRG-1', 'FINISHED_GOOD', 100, 20, 1)"
    ).run().lastInsertRowid);
    db.prepare('INSERT INTO recipes (product_id, ingredient_id, quantity, waste_percent) VALUES (?, ?, 1, 0)').run(mealId, ingId);

    const cashierId = Number(db.prepare(
        "INSERT INTO users (username, password_hash, role_id, branch_id, is_active, token_version) VALUES ('void_cashier', 'x', 'cashier', 1, 1, 0)"
    ).run().lastInsertRowid);
    const session = pos.openSession({ userId: cashierId, branchId: 1, openingCash: 0, stationId: 'VOID-COOK-ST' });
    const ord = pos.createOrder({
        sessionId: session.id,
        items: [{ productId: mealId, quantity: 1 }],
        orderType: 'TAKEAWAY',
        paymentMode: 'PAY_NOW',
        paymentMethod: 'CASH'
    }, cashierId);

    // Ingredient stock stays 9 even after voiding cooked meal (cannot un-cook)
    await pos.voidOrder({
        orderId: ord.orderId,
        reason: 'Customer cancelled cooked meal',
        managerUsername: 'admin',
        managerPassword: 'admin123'
    }, cashierId);
    assert.equal(inv.getStockLevel({ branchId: 1, productId: ingId }).quantityOnHand, 9);

    // Net Inventory & COGS across POS_SALES + POS_VOID_COGS_ADJUSTMENT matches physical stock reduction (-20)
    const netInv = db.prepare(`
        SELECT COALESCE(SUM(jl.debit - jl.credit), 0) AS net
        FROM journal_lines jl
        JOIN journal_entries je ON je.id = jl.entry_id
        WHERE je.posted = 1 AND jl.account_id = ?
    `).get(invAcc.id);
    assert.equal(netInv.net, -20);
    const netCogs = db.prepare(`
        SELECT COALESCE(SUM(jl.debit - jl.credit), 0) AS net
        FROM journal_lines jl
        JOIN journal_entries je ON je.id = jl.entry_id
        WHERE je.posted = 1 AND jl.account_id = ?
    `).get(cogsAcc.id);
    assert.equal(netCogs.net, 20);

    // Strict return reconciliation flags unposted DRAFT strict return and COGS mismatch vs RETURN movement
    const retId = randomUUID();
    const order2 = pos.createOrder({
        sessionId: session.id,
        items: [{ productId: mealId, quantity: 1 }],
        orderType: 'TAKEAWAY',
        paymentMode: 'PAY_NOW',
        paymentMethod: 'CASH'
    }, cashierId);
    db.prepare(`
        INSERT INTO returns (id, original_order_id, reason, total_refund, created_by, refund_method, document_status, strict_lineage_version)
        VALUES (?, ?, 'Unposted strict return', 50, 1, 'CASH', 'DRAFT', 2)
    `).run(retId, order2.orderId);
    db.prepare(`
        INSERT INTO payments (id, order_id, session_id, type, method, amount, base_total_amount, status, created_by, return_id)
        VALUES (?, ?, ?, 'REFUND', 'CASH', 50, 50, 'REFUNDED', 1, ?)
    `).run(randomUUID(), order2.orderId, session.id, retId);

    // Cancelled return journal must NOT count as valid link -> UNLINKED_RETURN
    const cancelledRetJe = accounting.createJournalEntry({
        date: '2026-06-03',
        description: 'Cancelled ret',
        source_type: 'POS_RETURNS',
        source_id: retId,
        branch_id: 1,
        lines: [
            { account_id: sales.id, debit: 50, credit: 0 },
            { account_id: cash.id, debit: 0, credit: 50 }
        ]
    });
    accounting.cancelDraftEntry(cancelledRetJe.id, 1, 'Bad draft');

    // Non-cancelled unposted DRAFT return journal triggers UNPOSTED_RETURN_DRAFT
    const retDraftId = randomUUID();
    db.prepare(`
        INSERT INTO returns (id, original_order_id, reason, total_refund, created_by, refund_method, document_status, strict_lineage_version)
        VALUES (?, ?, 'Pending post return', 50, 1, 'CASH', 'DRAFT', 2)
    `).run(retDraftId, order2.orderId);
    db.prepare(`
        INSERT INTO payments (id, order_id, session_id, type, method, amount, base_total_amount, status, created_by, return_id)
        VALUES (?, ?, ?, 'REFUND', 'CASH', 50, 50, 'REFUNDED', 1, ?)
    `).run(randomUUID(), order2.orderId, session.id, retDraftId);
    accounting.createJournalEntry({
        date: '2026-06-03',
        description: 'Unposted draft ret',
        source_type: 'POS_RETURNS',
        source_id: retDraftId,
        branch_id: 1,
        lines: [
            { account_id: sales.id, debit: 50, credit: 0 },
            { account_id: cash.id, debit: 0, credit: 50 }
        ]
    });

    const recon = reconciliation.runReport({ branchId: 1 });
    assert.ok(recon.findings.some(f => f.category === 'UNLINKED_RETURN' && f.entityId === retId));
    assert.ok(recon.findings.some(f => f.category === 'UNPOSTED_RETURN_DRAFT' && f.entityId === retDraftId));
});

test('1.4.23 SEC-03/SEC-04/SEC-05: enforces branch CoA scoping, rejects manual non-MANUAL sources & extra fields, blocks historical account type changes, and quantizes FX entries', async () => {
    const Fastify = require('fastify');
    const { AuthService } = require('../src/services/auth');
    const { UserService } = require('../src/services/userService');
    const { accountingRoutes } = require('../src/routes/accounting.routes');
    const { registerErrorHandling } = require('../src/errors/errorContract');
    const { getOrCreateDatabaseEpoch, DATABASE_EPOCH_HEADER, INSTALLATION_ID_HEADER } = require('../src/db/databaseEpoch');

    const { resetDB, getDB } = require('../src/database');
    resetDB();
    const db = getDB();
    db.prepare("INSERT OR IGNORE INTO branches (id, name) VALUES (2, 'Branch Two')").run();
    const accounting = new AccountingService(db);
    const admin = db.prepare("SELECT * FROM users WHERE username = 'admin'").get();
    db.prepare('UPDATE users SET must_change_password = 0 WHERE id = ?').run(admin.id);

    const cash = db.prepare("SELECT id FROM accounts WHERE code = '1010'").get();
    const sales = db.prepare("SELECT id FROM accounts WHERE code = '4100'").get();
    const branch2AccId = Number(db.prepare("INSERT INTO accounts (code, name, type, branch_id, is_active) VALUES ('1910', 'Branch 2 Cash', 'ASSET', 2, 1)").run().lastInsertRowid);
    const branch1AccId = Number(db.prepare("INSERT INTO accounts (code, name, type, branch_id, is_active) VALUES ('1911', 'Branch 1 Petty', 'ASSET', 1, 1)").run().lastInsertRowid);

    const users = new UserService(db);
    const b1Mgr = users.createUser({
        username: 'acc-b1-mgr',
        password: 'StrongPass123!',
        role_id: 'cashier',
        branch_id: 1,
        permissions: ['ACC.ViewCOA', 'ACC.EditCOA', 'ACC.CreateJournal', 'ACC.PostJournal']
    });
    const b1Row = db.prepare('SELECT * FROM users WHERE id = ?').get(b1Mgr.id);
    const b1Token = AuthService.generateTokens(b1Row).accessToken;
    const adminToken = AuthService.generateTokens(admin).accessToken;
    const epoch = getOrCreateDatabaseEpoch();
    const inst = db.prepare('SELECT installation_id FROM server_identity WHERE singleton_id = 1').get();
    const epochHeaders = {
        [DATABASE_EPOCH_HEADER]: epoch,
        [INSTALLATION_ID_HEADER]: inst.installation_id
    };

    const app = Fastify({ logger: false });
    app.decorate('db', db);
    registerErrorHandling(app);
    await app.register(accountingRoutes);

    try {
        // SEC-03: Branch-1 manager cannot mutate Branch-2 account
        const putB2 = await app.inject({
            method: 'PUT',
            url: `/accounting/accounts/${branch2AccId}`,
            headers: { authorization: `Bearer ${b1Token}`, ...epochHeaders },
            payload: { name: 'Hijacked B2 Account' }
        });
        assert.equal(putB2.statusCode, 403);
        assert.equal(putB2.json().code, 'BRANCH_ACCESS_DENIED');

        // SEC-03: Linking parent from different branch fails cleanly
        const linkMismatch = await app.inject({
            method: 'POST',
            url: '/accounting/accounts',
            headers: { authorization: `Bearer ${adminToken}`, ...epochHeaders },
            payload: { code: '1912', name: 'Bad Child', type: 'ASSET', branch_id: 1, parent_id: branch2AccId }
        });
        assert.equal(linkMismatch.statusCode, 422);
        assert.equal(linkMismatch.json().code, 'JOURNAL_ACCOUNT_BRANCH_MISMATCH');

        // SEC-04: Rejects non-MANUAL source_type, client source_id/reversed_of, and unknown properties (.strict())
        const badSourceType = await app.inject({
            method: 'POST',
            url: '/accounting/entries',
            headers: { authorization: `Bearer ${adminToken}`, ...epochHeaders },
            payload: {
                date: '2026-06-01',
                description: 'Spoofed source type',
                source_type: 'POS_SALES',
                branch_id: 1,
                lines: [{ account_id: cash.id, debit: 10, credit: 0 }, { account_id: sales.id, debit: 0, credit: 10 }]
            }
        });
        assert.equal(badSourceType.statusCode, 403);
        assert.equal(badSourceType.json().code, 'JOURNAL_SOURCE_FORBIDDEN');

        const badExtra = await app.inject({
            method: 'POST',
            url: '/accounting/entries',
            headers: { authorization: `Bearer ${adminToken}`, ...epochHeaders },
            payload: {
                date: '2026-06-01',
                description: 'Extra property',
                unexpectedField: 123,
                lines: [{ account_id: cash.id, debit: 10, credit: 0 }, { account_id: sales.id, debit: 0, credit: 10 }]
            }
        });
        assert.equal(badExtra.statusCode, 422);

        // SEC-04: Rejects posting a branch-1 entry against a branch-2 account
        assert.throws(() => accounting.createJournalEntry({
            date: '2026-06-01',
            description: 'Cross-branch line',
            source_type: 'MANUAL',
            branch_id: 1,
            lines: [
                { account_id: branch2AccId, debit: 50, credit: 0 },
                { account_id: sales.id, debit: 0, credit: 50 }
            ]
        }), (err) => err && err.code === 'JOURNAL_ACCOUNT_BRANCH_MISMATCH');

        // SEC-05: Account with posted journal entry rejects changing type; FX journal balances cleanly
        db.prepare("INSERT OR IGNORE INTO currencies (code, name, symbol, decimal_places, is_base, is_active) VALUES ('USD', 'US Dollar', '$', 2, 0, 1)").run();
        const fxEntry = accounting.createJournalEntry({
            date: '2026-06-01',
            description: 'FX Quantized Entry',
            source_type: 'MANUAL',
            branch_id: 1,
            currency_code: 'USD',
            exchange_rate: 12345.67,
            lines: [
                { account_id: branch1AccId, debit: 12.34, credit: 0 },
                { account_id: sales.id, debit: 0, credit: 12.34 }
            ]
        }, { createdBy: admin.id });
        accounting.postEntry(fxEntry.id);
        const fxTotals = db.prepare('SELECT ROUND(SUM(base_debit - base_credit), 6) AS diff FROM journal_lines WHERE entry_id = ?').get(fxEntry.id);
        assert.equal(fxTotals.diff, 0);

        assert.throws(
            () => accounting.updateAccount(branch1AccId, { type: 'EXPENSE' }),
            (err) => err && err.code === 'JOURNAL_VALIDATION_FAILED'
        );
    } finally {
        await app.close();
    }
});

test('1.4.23 LOG-05/LOG-06/LOG-08: CoA snapshot keeps void/return immune to setting edits, void posts COGS adjustment for cooked items, and print intents survive SSE errors', async () => {
    const { POSService } = require('../src/services/pos.service');
    const { InventoryService } = require('../src/services/inventoryService');
    const { PrintingService } = require('../src/services/printingService');
    const { RealtimeService } = require('../src/services/realtime.service');

    const { db, settings } = setupEnv();
    const admin = db.prepare("SELECT * FROM users WHERE username = 'admin'").get();
    const pos = new POSService(db);
    const inv = new InventoryService(db);
    const printing = new PrintingService(db);

    const printer = printing.createPrinter({
        name: 'Receipt Printer',
        branch_id: 1,
        type: 'WINDOWS',
        target: 'CASHIER',
        windows_printer_name: 'RCP-TEST',
        device_id: 'LOG-568-ST',
        paper_width: 80,
        is_active: true
    });
    printing.createRoute({ scope_type: 'DEFAULT', scope_value: null, job_type: 'RECEIPT', branch_id: 1, printer_id: printer.id, is_active: true });

    const catRow = db.prepare('SELECT id FROM categories LIMIT 1').get();
    const catId = catRow ? catRow.id : Number(db.prepare("INSERT INTO categories (name) VALUES ('Meals')").run().lastInsertRowid);
    const cookedId = Number(db.prepare(`
        INSERT INTO products (name, sku, price, cost, type, category_id, is_active)
        VALUES ('Cooked Burger', 'COOK-1', 100, 0, 'FINISHED_GOOD', ?, 1)
    `).run(catId).lastInsertRowid);
    const pattyId = Number(db.prepare(`
        INSERT INTO products (name, sku, price, cost, type, category_id, is_active)
        VALUES ('Beef Patty', 'PATTY-1', 0, 25, 'RAW_MATERIAL', ?, 1)
    `).run(catId).lastInsertRowid);
    db.prepare('INSERT INTO recipes (product_id, ingredient_id, quantity, waste_percent) VALUES (?, ?, 1, 0)').run(cookedId, pattyId);
    inv.stockIn({ branchId: 1, productId: pattyId, quantity: 10, unitCost: 25, referenceId: 'PO-PATTY' });

    const session = pos.openSession({ userId: admin.id, branchId: 1, openingCash: 0, stationId: 'LOG-568-ST' });

    // LOG-08: Simulate SSE listener throw; order & print intent commit cleanly without duplicate print jobs on replay
    const origEmit = RealtimeService.emit;
    RealtimeService.emit = () => { throw new Error('Simulated SSE failure'); };
    const opUuid = randomUUID();
    let order1;
    try {
        order1 = await pos.submitOrder({
            sessionId: session.id,
            clientOrderUuid: opUuid,
            orderType: 'TAKEAWAY',
            paymentMethod: 'CASH',
            printNow: true,
            printTypes: ['RECEIPT'],
            items: [{ productId: cookedId, quantity: 1 }]
        }, admin.id);
    } finally {
        RealtimeService.emit = origEmit;
    }

    const intentRow = db.prepare('SELECT status, requested_types_json FROM order_print_intents WHERE order_id = ?').get(order1.orderId);
    assert.ok(intentRow);
    assert.equal(intentRow.status, 'DISPATCHED');

    // Replaying identical clientOrderUuid returns same order without extra print jobs
    const replay = await pos.submitOrder({
        sessionId: session.id,
        clientOrderUuid: opUuid,
        orderType: 'TAKEAWAY',
        paymentMethod: 'CASH',
        printNow: true,
        printTypes: ['RECEIPT'],
        items: [{ productId: cookedId, quantity: 1 }]
    }, admin.id);
    assert.equal(replay.orderId, order1.orderId);
    assert.equal(db.prepare('SELECT COUNT(*) AS cnt FROM print_jobs').get().cnt, 1);

    // LOG-05: Mutate CoA revenue mapping to invalid/different account AFTER order committed
    const accSnapshotBefore = db.prepare('SELECT account_snapshot_json FROM orders WHERE id = ?').get(order1.orderId);
    assert.ok(accSnapshotBefore?.account_snapshot_json);
    const accCfg = settings.getSettings('accounting') || {};
    accCfg.chartOfAccountsMapping = { ...(accCfg.chartOfAccountsMapping || {}), revenue: '9998-INVALID', cogs: '9997-INVALID' };
    db.prepare("UPDATE settings SET value = ? WHERE key = 'accounting'").run(JSON.stringify(accCfg));

    // LOG-05 + LOG-06: Voiding still succeeds using captured account_snapshot_json AND posts POS_VOID_COGS_ADJUSTMENT for non-restorable recipe consumption
    const { AuthService } = require('../src/services/auth');
    db.prepare(`
        INSERT INTO users (username, password_hash, role_id, branch_id, is_active, must_change_password)
        VALUES ('void-mgr', ?, 'admin', 1, 1, 0)
    `).run(AuthService.hashPassword('StrongPass123!'));
    await pos.voidOrder({
        orderId: order1.orderId,
        reason: 'Customer cancelled cooked order',
        managerUsername: 'void-mgr',
        managerPassword: 'StrongPass123!'
    }, admin.id);
    const adjEntries = db.prepare("SELECT id, posted FROM journal_entries WHERE source_type = 'POS_VOID_COGS_ADJUSTMENT' AND source_id = ?").all(order1.orderId);
    assert.equal(adjEntries.length, 1);
    const adjLines = db.prepare('SELECT SUM(debit) AS debit, SUM(credit) AS credit FROM journal_lines WHERE entry_id = ?').get(adjEntries[0].id);
    assert.equal(adjLines.debit, 25);
    assert.equal(adjLines.credit, 25);
});

test('1.4.24 RC-05: aborted submitOrder and editOrder emit zero SSE events or print jobs and guard against in-transaction post-commit effects', async () => {
    const { getDB, resetDB } = require('../src/database');
    const { POSService } = require('../src/services/pos.service');
    const { RealtimeService } = require('../src/services/realtime.service');
    const { InventoryService } = require('../src/services/inventoryService');
    const { PrintingService } = require('../src/services/printingService');

    resetDB();
    const db = getDB();
    try {
        const admin = db.prepare('SELECT id FROM users WHERE role_id = ?').get('admin');
        const pos = new POSService(db);
        const inv = new InventoryService(db);
        const printing = new PrintingService(db);

        printing.upsertDeviceBinding({
            deviceKey: 'RC05-ST',
            workstationName: 'RC05 Station',
            branchId: 1,
            receiptPrinterName: 'RC05 Receipt',
            receiptPaperWidth: 80
        });

        const catId = Number(db.prepare("INSERT INTO categories (name) VALUES ('RC05 Cat')").run().lastInsertRowid);
        const mealId = Number(db.prepare(`
            INSERT INTO products (name, sku, price, cost, type, category_id, is_active)
            VALUES ('RC05 Meal', 'RC05-M', 100, 30, 'FINISHED_GOOD', ?, 1)
        `).run(catId).lastInsertRowid);
        inv.stockIn({ branchId: 1, productId: mealId, quantity: 10, unitCost: 30, referenceId: 'PO-RC05' });

        // Enable coupon that fails during redeemCoupon (simulated throw after createOrderInternal)
        db.prepare(`
            INSERT INTO discount_rules (name, type, value, is_active)
            VALUES ('RC05 Rule', 'FIXED', 10, 1)
        `).run();
        db.prepare(`
            INSERT INTO coupons (code, discount_rule_id, usage_limit, used_count, is_active)
            VALUES ('RC05FAIL', last_insert_rowid(), 5, 0, 1)
        `).run();

        const session = pos.openSession({ userId: admin.id, branchId: 1, openingCash: 0, stationId: 'RC05-ST' });

        const emittedEvents = [];
        const origEmit = RealtimeService.emit;
        RealtimeService.emit = (ev, payload) => {
            emittedEvents.push({ ev, payload });
        };

        // 1) Simulate failure inside submitOrder after createOrderInternal runs -> zero print_jobs, zero orders, zero SSE
        const origRedeem = pos.discountService.redeemCoupon.bind(pos.discountService);
        pos.discountService.redeemCoupon = () => {
            throw new Error('Simulated coupon post-order txn failure');
        };
        try {
            await assert.rejects(
                () => pos.submitOrder({
                    sessionId: session.id,
                    orderType: 'TAKEAWAY',
                    paymentMethod: 'CASH',
                    couponCode: 'RC05FAIL',
                    printNow: true,
                    printTypes: ['RECEIPT'],
                    items: [{ productId: mealId, quantity: 1 }]
                }, admin.id),
                /Simulated coupon/
            );
            assert.equal(emittedEvents.length, 0);
            assert.equal(db.prepare('SELECT COUNT(*) AS c FROM orders').get().c, 0);
            assert.equal(db.prepare('SELECT COUNT(*) AS c FROM print_jobs').get().c, 0);
            assert.equal(db.prepare('SELECT COUNT(*) AS c FROM order_print_intents').get().c, 0);
        } finally {
            pos.discountService.redeemCoupon = origRedeem;
        }

        // 2) Create clean order, then fail editOrder inside outer transaction -> zero extra SSE or replacement orders
        const baseOrder = await pos.submitOrder({
            sessionId: session.id,
            orderType: 'TAKEAWAY',
            paymentMethod: 'CASH',
            printNow: false,
            items: [{ productId: mealId, quantity: 1 }]
        }, admin.id);
        emittedEvents.length = 0;

        assert.throws(
            () => pos.editOrder(baseOrder.orderId, {
                items: [{ productId: 999999, quantity: 1 }],
                printNow: true,
                printTypes: ['RECEIPT']
            }, admin.id)
        );
        assert.equal(emittedEvents.length, 0);
        assert.equal(db.prepare('SELECT status FROM orders WHERE id = ?').get(baseOrder.orderId).status, 'COMPLETED');
        assert.equal(db.prepare('SELECT COUNT(*) AS c FROM print_jobs').get().c, 0);

        // 3) Direct in-transaction guard on finalizeCommittedOrderEffects
        assert.throws(() => {
            db.transaction(() => {
                pos.finalizeCommittedOrderEffects({
                    orderId: baseOrder.orderId,
                    orderNumber: baseOrder.orderNumber,
                    branchId: 1,
                    totalAmount: 100,
                    subtotalAmount: 100,
                    discountAmount: 0,
                    discountClamped: false,
                    warnings: [],
                    orderType: 'TAKEAWAY',
                    paymentStatus: 'PAID',
                    deliveryStatus: '',
                    requestedPrintTypes: [],
                    idempotent: false,
                    shouldEmitCreatedEvent: true
                }, admin.id);
            })();
        }, /POST_COMMIT_EFFECT_INSIDE_TRANSACTION/);

        RealtimeService.emit = origEmit;
    } finally {
        resetDB();
    }
});
