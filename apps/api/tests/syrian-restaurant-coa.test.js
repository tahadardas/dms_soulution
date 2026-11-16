const test = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const { migrateDatabase } = require('../dist/db/migrate');
const { AccountingService } = require('../dist/services/accountingService');

test('Syrian Restaurant Chart of Accounts migration and hierarchical child accounts', () => {
    const db = new Database(':memory:');
    
    // Apply all migrations up to 0070
    const result = migrateDatabase(db, {
        dbPath: ':memory:',
        migrationsDir: require('path').resolve(__dirname, '../dist/db/migrations')
    });
    
    assert.ok(result.applied.includes('0070'), 'Migration 0070 must be applied');

    // 1. Verify accounts have Arabic names matching Syrian Restaurant Chart of Accounts
    const cash = db.prepare("SELECT * FROM accounts WHERE code = '1010'").get();
    assert.ok(cash, 'Cash account 1010 must exist');
    assert.equal(cash.name, 'الصندوق والنقدية');
    assert.equal(cash.type, 'ASSET');

    const bank = db.prepare("SELECT * FROM accounts WHERE code = '1020'").get();
    assert.equal(bank.name, 'المصارف والبنوك');

    const sales = db.prepare("SELECT * FROM accounts WHERE code = '4100'").get();
    assert.equal(sales.name, 'إيرادات مبيعات المطعم (الأغذية والمشروبات)');
    assert.equal(sales.type, 'REVENUE');

    const cogs = db.prepare("SELECT * FROM accounts WHERE code = '5100'").get();
    assert.equal(cogs.name, 'تكلفة المبيعات (تكلفة الأغذية والمشروبات)');
    assert.equal(cogs.type, 'EXPENSE');

    const inv = db.prepare("SELECT * FROM accounts WHERE code = '1200'").get();
    assert.equal(inv.name, 'مخزون الأغذية والمشروبات والمستودعات');

    // 2. Verify Hierarchy (Parent - Child)
    const currentAssets = db.prepare("SELECT * FROM accounts WHERE code = '1100'").get();
    assert.equal(cash.parent_id, currentAssets.id, 'Cash 1010 must be a child of Current Assets 1100');

    // Check specific Syrian restaurant child accounts
    const cashierBox = db.prepare("SELECT * FROM accounts WHERE code = '1011'").get();
    assert.ok(cashierBox, 'Cashier Box 1011 must exist');
    assert.equal(cashierBox.name, 'صندوق الكاشير الرئيسي');
    assert.equal(cashierBox.parent_id, cash.id, '1011 must be child of 1010');

    const meatStock = db.prepare("SELECT * FROM accounts WHERE code = '1210'").get();
    assert.ok(meatStock, 'Meat stock 1210 must exist');
    assert.equal(meatStock.name, 'مستودع اللحوم والدواجن والأسماك');
    assert.equal(meatStock.parent_id, inv.id, '1210 must be child of 1200');

    const fnbMeatCost = db.prepare("SELECT * FROM accounts WHERE code = '5110'").get();
    assert.ok(fnbMeatCost, 'F&B meat cost 5110 must exist');
    assert.equal(fnbMeatCost.name, 'تكلفة اللحوم والدواجن والأسماك');
    assert.equal(fnbMeatCost.parent_id, cogs.id, '5110 must be child of 5100');

    const staffMeals = db.prepare("SELECT * FROM accounts WHERE code = '5340'").get();
    assert.ok(staffMeals, 'Staff meals 5340 must exist');
    assert.equal(staffMeals.name, 'وجبات وطعام العاملين (طعام الموظفين)');

    // 3. Test AccountingService child creation & validation
    const service = new AccountingService(db);
    
    // Test listAccounts returns children_count
    const listed = service.listAccounts();
    const listedCash = listed.find(a => a.code === '1010');
    assert.ok(listedCash.children_count >= 3, 'Cash 1010 should have at least 3 children (1011, 1012, 1013)');

    // Create a new custom child account under 1010
    const newChild = service.createAccount({
        code: '1014',
        name: 'صندوق صالة التراس الخارجي',
        type: 'EXPENSE', // Try to give wrong type, it should be overridden to parent's type ASSET
        parent_id: cash.id,
        is_active: 1
    });
    assert.equal(newChild.type, 'ASSET', 'Child must inherit parent type ASSET');
    assert.equal(newChild.parent_id, cash.id);

    // Verify duplicate code prevention
    assert.throws(() => {
        service.createAccount({
            code: '1014',
            name: 'صندوق مكرر',
            type: 'ASSET'
        });
    }, /مستخدم مسبقاً/);

    // Verify circular reference prevention in update
    assert.throws(() => {
        service.updateAccount(cash.id, {
            parent_id: cash.id
        });
    }, /كأب لنفسه/);

    assert.throws(() => {
        service.updateAccount(cash.id, {
            parent_id: newChild.id
        });
    }, /تكرار دائري/);

    db.close();
});
