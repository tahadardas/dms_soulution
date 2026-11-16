const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.DMS_DB_PATH = ':memory:';
process.env.NODE_ENV = 'test';

const { initDB, getDB, resetDB } = require('../src/database');
const { OnboardingService } = require('../src/services/onboardingService');
const { InventoryService } = require('../src/services/inventoryService');
const { StocktakeService } = require('../src/services/stocktakeService');
const { AccountingService } = require('../src/services/accountingService');
const { POSService } = require('../src/services/pos.service');
const { CashReconciliationService } = require('../src/services/cashReconciliationService');
const { ReportingService } = require('../src/services/reportingService');
const { BackupService } = require('../src/services/backupService');

const createDb = () => {
    const db = initDB();
    const admin = db.prepare("SELECT id FROM users WHERE username = 'admin'").get();
    return { db, admin };
};

test('desktop startup records the installed application release', () => {
    const previousVersion = process.env.DMS_APP_VERSION;
    process.env.DMS_APP_VERSION = '1.1.0-test';
    const db = initDB();
    try {
        const release = db.prepare(`
            SELECT version, first_started_at, last_started_at
            FROM application_releases
            WHERE version = ?
        `).get('1.1.0-test');
        assert.equal(release.version, '1.1.0-test');
        assert.ok(release.first_started_at);
        assert.ok(release.last_started_at);
    } finally {
        db.close();
        if (previousVersion === undefined) delete process.env.DMS_APP_VERSION;
        else process.env.DMS_APP_VERSION = previousVersion;
    }
});

test('first-run wizard persists, resumes, completes, and stays idempotent', () => {
    const { db } = createDb();
    try {
        const service = new OnboardingService(db);
        assert.equal(service.getStatus().completed, false);

        service.saveProgress({
            step: 1,
            data: {
                name: 'مطعم الياسمين',
                phone: '011-5555555',
                address: 'دمشق',
                receiptFooter: 'شكراً لزيارتكم'
            }
        });
        service.saveProgress({ step: 2, data: { name: 'الفرع الرئيسي', code: 'MAIN' } });
        service.saveProgress({ step: 3, data: { restaurantMode: 'COUNTER' } });
        service.saveProgress({ step: 4, data: { currencyCode: 'SYP', currencySymbol: 'ل.س' } });
        service.saveProgress({ step: 5, data: { stationId: 'MAIN-POS', stationName: 'الكاشير الرئيسي' } });
        service.saveProgress({
            step: 7,
            data: { username: 'owner', displayName: 'مالك المطعم', password: 'StrongPass!2026' }
        });
        const products = [{
            name: 'شاورما دجاج',
            category: 'شاورما',
            unit: 'قطعة',
            price: 25000,
            cost: 12000,
            openingStock: 15
        }];
        service.saveProgress({ step: 8, data: { products } });
        service.saveProgress({ step: 8, data: { products } });
        service.saveProgress({ step: 9, data: { recipesEnabled: false } });

        const resumed = new OnboardingService(db).getStatus();
        assert.equal(resumed.snapshot.business.name, 'مطعم الياسمين');
        assert.equal(resumed.snapshot.accounting.currencyCode, 'SYP');
        assert.equal(resumed.snapshot.owner.username, 'owner');
        assert.equal(db.prepare("SELECT COUNT(*) AS count FROM products WHERE name = 'شاورما دجاج'").get().count, 1);
        assert.equal(db.prepare("SELECT COUNT(*) AS count FROM inventory_movements WHERE reference_id LIKE 'ONBOARDING-OPENING-%'").get().count, 1);
        assert.doesNotMatch(db.prepare('SELECT draft_json FROM system_onboarding WHERE id = 1').get().draft_json, /StrongPass/);

        const completed = service.complete();
        assert.equal(completed.completed, true);
        assert.equal(completed.currentStep, 10);
        assert.ok(completed.completedAt);
        assert.equal(new OnboardingService(db).getStatus().completed, true);

        const completedAt = completed.completedAt;
        const editing = service.reopen(completed.snapshot.owner.id);
        assert.equal(editing.completed, true);
        assert.equal(editing.completedAt, completedAt);
        assert.equal(editing.currentStep, 1);
        const savedProduct = editing.draft.step8.products[0];
        service.saveProgress({
            step: 8,
            data: { products: [{ ...savedProduct, name: 'شاورما دجاج معدلة', openingStock: 20 }] }
        });
        assert.equal(db.prepare("SELECT COUNT(*) AS count FROM products WHERE name LIKE 'شاورما دجاج%'").get().count, 1);
        assert.equal(db.prepare('SELECT quantity_on_hand FROM inventory_stock WHERE branch_id = 1 AND product_id = ?').get(savedProduct.id).quantity_on_hand, 20);
        assert.equal(db.prepare("SELECT SUM(quantity) AS quantity FROM inventory_movements WHERE reference_id LIKE ?").get(`ONBOARDING-OPENING-${savedProduct.id}%`).quantity, 20);
        const edited = service.completeEdit(completed.snapshot.owner.id);
        assert.equal(edited.completed, true);
        assert.equal(edited.currentStep, 10);
        assert.equal(edited.completedAt, completedAt);
    } finally {
        db.close();
    }
});

test('fresh production database contains defaults only and no usable bootstrap password', () => {
    const previousNodeEnv = process.env.NODE_ENV;
    const previousBootstrapPassword = process.env.DMS_BOOTSTRAP_ADMIN_PASSWORD;
    process.env.NODE_ENV = 'production';
    delete process.env.DMS_BOOTSTRAP_ADMIN_PASSWORD;
    const db = initDB();
    try {
        assert.equal(db.prepare('SELECT COUNT(*) AS count FROM orders').get().count, 0);
        assert.equal(db.prepare('SELECT COUNT(*) AS count FROM pos_sessions').get().count, 0);
        assert.equal(db.prepare('SELECT COUNT(*) AS count FROM products').get().count, 0);
        assert.equal(db.prepare('SELECT COUNT(*) AS count FROM printers').get().count, 0);
        assert.equal(db.prepare("SELECT COUNT(*) AS count FROM print_jobs WHERE status = 'FAILED'").get().count, 0);
        assert.equal(db.prepare('SELECT completed FROM system_onboarding WHERE id = 1').get().completed, 0);
        assert.equal(db.prepare("SELECT is_active FROM users WHERE username = 'admin'").get().is_active, 0);
        assert.equal(db.prepare('SELECT COUNT(*) AS count FROM print_templates').get().count, 4);
    } finally {
        db.close();
        if (previousNodeEnv === undefined) delete process.env.NODE_ENV;
        else process.env.NODE_ENV = previousNodeEnv;
        if (previousBootstrapPassword === undefined) delete process.env.DMS_BOOTSTRAP_ADMIN_PASSWORD;
        else process.env.DMS_BOOTSTRAP_ADMIN_PASSWORD = previousBootstrapPassword;
    }
});

test('batch stocktake posts one auditable movement per changed item', () => {
    const { db, admin } = createDb();
    try {
        const inventory = new InventoryService(db);
        const productId = Number(db.prepare(`
            INSERT INTO products (name, sku, type, price, cost, stock_quantity, min_stock_level)
            VALUES ('مادة جرد', 'STOCKTAKE-ITEM', 'RAW_MATERIAL', 0, 1000, 0, 0)
        `).run().lastInsertRowid);
        inventory.stockIn({ branchId: 1, productId, quantity: 10, unitCost: 1000, referenceId: 'OPENING-STOCKTAKE' });

        const result = new StocktakeService(db).create({
            branchId: 1,
            reason: 'جرد نهاية اليوم',
            notes: 'عد فعلي',
            createdBy: admin.id,
            items: [{ productId, actualQuantity: 7 }]
        });

        assert.equal(result.countedItems, 1);
        assert.equal(result.adjustedItems, 1);
        assert.equal(db.prepare('SELECT quantity_on_hand FROM inventory_stock WHERE branch_id = 1 AND product_id = ?').get(productId).quantity_on_hand, 7);
        const movement = db.prepare("SELECT type, quantity, document_status, source_type FROM inventory_movements WHERE reference_id LIKE 'STOCKTAKE:%'").get();
        assert.equal(movement.type, 'ADJUST');
        assert.equal(movement.quantity, -3);
        assert.equal(movement.document_status, 'POSTED');
        assert.equal(movement.source_type, 'STOCKTAKE');
        assert.equal(db.prepare('SELECT status FROM stocktakes WHERE id = ?').get(result.id).status, 'POSTED');
    } finally {
        db.close();
    }
});

test('journal lines store consistent transaction and base amounts', () => {
    const { db } = createDb();
    try {
        const service = new AccountingService(db);
        const cash = db.prepare("SELECT id FROM accounts WHERE code = '1010'").get();
        const sales = db.prepare("SELECT id FROM accounts WHERE code = '4100'").get();
        const entry = service.createJournalEntry({
            date: '2026-09-21',
            description: 'USD transaction in SYP base',
            source_type: 'MANUAL',
            source_id: null,
            currency_code: 'USD',
            exchange_rate: 13000,
            lines: [
                { account_id: cash.id, debit: 10, credit: 0 },
                { account_id: sales.id, debit: 0, credit: 10 }
            ]
        });
        service.postEntry(entry.id);

        const journal = db.prepare('SELECT currency_code, base_currency_code, exchange_rate, posted FROM journal_entries WHERE id = ?').get(entry.id);
        assert.deepEqual(journal, { currency_code: 'USD', base_currency_code: 'SYP', exchange_rate: 13000, posted: 1 });
        const totals = db.prepare(`
            SELECT SUM(foreign_debit) AS foreign_debit, SUM(foreign_credit) AS foreign_credit,
                   SUM(base_debit) AS base_debit, SUM(base_credit) AS base_credit
            FROM journal_lines WHERE entry_id = ?
        `).get(entry.id);
        assert.equal(totals.foreign_debit, 10);
        assert.equal(totals.foreign_credit, 10);
        assert.equal(totals.base_debit, 130000);
        assert.equal(totals.base_credit, 130000);
    } finally {
        db.close();
    }
});

test('refund is returned to the original non-cash tender', async () => {
    const { db, admin } = createDb();
    try {
        const pos = new POSService(db);
        const productId = Number(db.prepare(`
            INSERT INTO products (name, sku, type, price, cost, stock_quantity, min_stock_level)
            VALUES ('وجبة بطاقة', 'CARD-REFUND', 'FINISHED_GOOD', 50000, 20000, 0, 0)
        `).run().lastInsertRowid);
        new InventoryService(db).stockIn({ branchId: 1, productId, quantity: 5, unitCost: 20000 });
        const session = pos.openSession({ userId: admin.id, branchId: 1, openingCash: 100000 });
        const order = pos.createOrder({
            sessionId: session.id,
            paymentMethod: 'CARD',
            items: [{ productId, quantity: 1 }]
        }, admin.id);
        const orderLine = db.prepare('SELECT id FROM order_lines WHERE order_id = ?').get(order.orderId);

        const returned = await pos.createReturn({
            orderId: order.orderId,
            sessionId: session.id,
            reason: 'إرجاع إلى البطاقة الأصلية',
            items: [{ orderLineId: orderLine.id, quantity: 1 }]
        }, admin.id);

        assert.deepEqual(returned.refundMethods, [{ method: 'CARD', amount: 50000 }]);
        assert.deepEqual(db.prepare("SELECT method, amount, status FROM payments WHERE order_id = ? AND type = 'REFUND'").get(order.orderId), {
            method: 'CARD', amount: 50000, status: 'REFUNDED'
        });
        assert.equal(db.prepare('SELECT refund_method, document_status FROM returns WHERE id = ?').get(returned.returnId).refund_method, 'CARD');
        assert.equal(pos.getSessionStats(session.id).expectedCash, 100000);
    } finally {
        db.close();
    }
});

test('cash reconciliation is identical for POS, dashboard, and session report', async () => {
    const { db, admin } = createDb();
    try {
        const pos = new POSService(db);
        const cashProductId = Number(db.prepare(`
            INSERT INTO products (name, sku, type, price, cost, stock_quantity)
            VALUES ('مبيعات نقدية يومية', 'DAY-CASH', 'SERVICE', 500000, 0, 0)
        `).run().lastInsertRowid);
        const cardProductId = Number(db.prepare(`
            INSERT INTO products (name, sku, type, price, cost, stock_quantity)
            VALUES ('مبيعات بطاقة يومية', 'DAY-CARD', 'SERVICE', 300000, 0, 0)
        `).run().lastInsertRowid);
        const session = pos.openSession({ userId: admin.id, branchId: 1, openingCash: 100000 });
        const cashOrder = pos.createOrder({
            sessionId: session.id,
            paymentMethod: 'CASH',
            items: [{ productId: cashProductId, quantity: 1 }]
        }, admin.id);
        pos.createOrder({
            sessionId: session.id,
            paymentMethod: 'CARD',
            items: [{ productId: cardProductId, quantity: 1 }]
        }, admin.id);
        await pos.cashIn({ sessionId: session.id, amount: 50000, reason: 'عهدة إضافية' }, admin.id);
        const settingsRow = db.prepare("SELECT value FROM settings WHERE key = 'pos'").get();
        const posSettings = JSON.parse(settingsRow.value);
        posSettings.managerRequiredCashOutAmount = 1000000000;
        db.prepare("UPDATE settings SET value = ? WHERE key = 'pos'").run(JSON.stringify(posSettings));
        await pos.cashOut({ sessionId: session.id, amount: 20000, reason: 'مصروف تشغيلي' }, admin.id);
        const line = db.prepare('SELECT id FROM order_lines WHERE order_id = ?').get(cashOrder.orderId);
        await pos.createReturn({
            orderId: cashOrder.orderId,
            sessionId: session.id,
            reason: 'مرتجع نقدي جزئي',
            items: [{ orderLineId: line.id, quantity: 0.06 }]
        }, admin.id);

        const reconciliation = new CashReconciliationService(db).getSession(session.id);
        assert.deepEqual(reconciliation, {
            openingCash: 100000,
            cashSales: 500000,
            cashIn: 50000,
            cashRefunds: 30000,
            cashOut: 20000,
            expectedCash: 600000
        });
        assert.equal(pos.getSessionStats(session.id).expectedCash, 600000);

        const reporting = new ReportingService(db);
        const start = '2000-01-01T00:00:00.000Z';
        const end = '2100-01-01T00:00:00.000Z';
        assert.equal(reporting.getDashboardStats(start, end).cashOnHand, 600000);
        const sessionRow = reporting.getSessionsReport({ startDate: start, endDate: end }).items
            .find(row => row.session_id === session.id);
        assert.equal(sessionRow.expected_cash, 600000);
        assert.equal(sessionRow.cash_sales, 500000);
        assert.equal(sessionRow.cash_refunds, 30000);
    } finally {
        db.close();
    }
});

test('offline retry with the same client UUID does not duplicate side effects', () => {
    const { db, admin } = createDb();
    try {
        const pos = new POSService(db);
        const productId = Number(db.prepare(`
            INSERT INTO products (name, sku, type, price, cost, stock_quantity, min_stock_level)
            VALUES ('طلب أوفلاين', 'OFFLINE-IDEMPOTENT', 'FINISHED_GOOD', 15000, 5000, 0, 0)
        `).run().lastInsertRowid);
        new InventoryService(db).stockIn({ branchId: 1, productId, quantity: 10, unitCost: 5000 });
        const session = pos.openSession({ userId: admin.id, branchId: 1, openingCash: 0 });
        const payload = {
            sessionId: session.id,
            clientOrderUuid: 'f6a1d9c5-5fd7-4d54-9785-d44813ed896a',
            clientSubmittedAt: new Date().toISOString(),
            paymentMethod: 'CASH',
            items: [{ productId, quantity: 2 }]
        };

        const first = pos.createOrder(payload, admin.id);
        const retry = pos.createOrder(payload, admin.id);
        assert.equal(retry.orderId, first.orderId);
        assert.equal(db.prepare('SELECT COUNT(*) AS count FROM orders WHERE client_order_uuid = ?').get(payload.clientOrderUuid).count, 1);
        assert.equal(db.prepare("SELECT COUNT(*) AS count FROM inventory_movements WHERE type = 'SALE' AND reference_id = ?").get(first.orderId).count, 1);
        assert.equal(db.prepare("SELECT COUNT(*) AS count FROM journal_entries WHERE source_type = 'POS_SALES' AND source_id = ?").get(first.orderId).count, 1);
        assert.equal(db.prepare('SELECT COUNT(*) AS count FROM kitchen_tickets WHERE order_id = ?').get(first.orderId).count, 1);
        assert.equal(db.prepare('SELECT quantity_on_hand FROM inventory_stock WHERE branch_id = 1 AND product_id = ?').get(productId).quantity_on_hand, 8);
    } finally {
        db.close();
    }
});

test('backup restore replaces data, passes integrity check, and reopens cleanly', async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'dms-backup-restore-'));
    const databasePath = path.join(directory, 'data', 'dms.db');
    const backupDirectory = path.join(directory, 'backups');
    const previousDbPath = process.env.DMS_DB_PATH;
    const previousBackupDir = process.env.DMS_BACKUP_DIR;
    process.env.DMS_DB_PATH = databasePath;
    process.env.DMS_BACKUP_DIR = backupDirectory;
    resetDB();
    try {
        const db = getDB();
        db.prepare("UPDATE settings SET value = ? WHERE key = 'business'")
            .run(JSON.stringify({ name: 'قبل التعديل' }));
        const service = new BackupService(db);
        const filename = await service.createBackup();
        db.prepare("UPDATE settings SET value = ? WHERE key = 'business'")
            .run(JSON.stringify({ name: 'بعد التعديل' }));

        await service.restoreBackup(filename);
        const restored = getDB();
        const business = JSON.parse(restored.prepare("SELECT value FROM settings WHERE key = 'business'").get().value);
        assert.equal(business.name, 'قبل التعديل');
        assert.equal(restored.pragma('integrity_check', { simple: true }), 'ok');
        assert.ok(restored.prepare("SELECT 1 FROM schema_migrations WHERE version = '0046'").get());
    } finally {
        resetDB();
        if (previousDbPath === undefined) delete process.env.DMS_DB_PATH;
        else process.env.DMS_DB_PATH = previousDbPath;
        if (previousBackupDir === undefined) delete process.env.DMS_BACKUP_DIR;
        else process.env.DMS_BACKUP_DIR = previousBackupDir;
        fs.rmSync(directory, { recursive: true, force: true });
    }
});
