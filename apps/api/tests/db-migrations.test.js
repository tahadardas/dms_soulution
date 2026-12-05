const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { openDatabase } = require('../src/db/connection');
const { migrateDatabase } = require('../src/db/migrate');
const { seedDatabase } = require('../src/db/seed');
const { tableExists, columnExists } = require('../src/db/introspect');
const { migration: arabicPrintingMigration } = require('../src/db/migrations/0038_arabic_printing_defaults');
const { migration: inventoryValuationMigration } = require('../src/db/migrations/0041_normalize_inventory_valuation');
const { migration: arabicAccessCatalogMigration } = require('../src/db/migrations/0048_arabic_access_catalog');
const {
    migration: squareReceiptMigration,
    PREVIOUS_ARABIC_RECEIPT
} = require('../src/db/migrations/0051_square_receipt_items_table');
const { migration: thermalTemplateMigration } = require('../src/db/migrations/0056_thermal_receipt_and_kot_presets');
const {
    LEGACY_DEFAULT_PRINT_TEMPLATES,
    LEGACY_SQUARE_RECEIPT_CONTENT
} = require('../src/config/defaultPrintTemplates');

const getExpectedMigrationVersions = () => {
    const migrationsDir = path.join(__dirname, '../src/db/migrations');
    return fs
        .readdirSync(migrationsDir)
        .filter((file) => /^\d{4}_.+\.(ts|js)$/.test(file) && !file.endsWith('.d.ts'))
        .sort()
        .map((file) => file.slice(0, 4));
};

const migrateThrough = (db, maximumVersion) => {
    const migrationsDir = path.join(__dirname, '../src/db/migrations');
    db.exec(`
        CREATE TABLE IF NOT EXISTS schema_migrations (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            version TEXT NOT NULL UNIQUE,
            name TEXT NOT NULL,
            applied_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
            checksum TEXT
        )
    `);
    const files = fs.readdirSync(migrationsDir)
        .filter(file => /^\d{4}_.+\.ts$/.test(file) && file.slice(0, 4) <= maximumVersion)
        .sort();
    for (const file of files) {
        const { migration } = require(path.join(migrationsDir, file));
        db.pragma('foreign_keys = OFF');
        db.transaction(() => {
            migration.up(db);
            db.prepare('INSERT INTO schema_migrations (version, name, checksum) VALUES (?, ?, ?)')
                .run(migration.version, migration.name, 'acceptance-fixture');
        })();
        db.pragma('foreign_keys = ON');
    }
};

test('migrations run on an empty database and are idempotent', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dms-test-empty-'));
    const dbPath = path.join(dir, 'dms.db');
    const db = openDatabase(dbPath);

    try {
        const first = migrateDatabase(db, { dbPath });
        assert.deepEqual(first.applied, getExpectedMigrationVersions());
        assert.equal(tableExists(db, 'schema_migrations'), true);
        assert.equal(tableExists(db, 'payments'), true);
        assert.equal(tableExists(db, 'inventory_stock'), true);
        assert.equal(tableExists(db, 'returns'), true);
        assert.equal(tableExists(db, 'return_lines'), true);
        assert.equal(tableExists(db, 'printer_routes'), true);
        assert.equal(tableExists(db, 'print_jobs'), true);
        assert.equal(tableExists(db, 'print_templates'), true);
        assert.equal(columnExists(db, 'print_templates', 'restaurant_name'), true);
        assert.equal(columnExists(db, 'print_templates', 'receipt_header'), true);
        assert.equal(columnExists(db, 'print_templates', 'receipt_phone'), true);
        assert.equal(columnExists(db, 'print_templates', 'receipt_address'), true);
        assert.equal(columnExists(db, 'print_templates', 'receipt_footer'), true);
        assert.equal(tableExists(db, 'manager_approvals'), true);
        assert.equal(tableExists(db, 'fiscal_periods'), true);
        assert.equal(tableExists(db, 'sequences'), true);
        assert.equal(tableExists(db, 'audit_logs'), true);
        assert.equal(tableExists(db, 'settings_history'), true);
        assert.equal(tableExists(db, 'purchase_invoices'), true);
        assert.equal(tableExists(db, 'sales_invoices'), true);
        assert.equal(tableExists(db, 'user_permission_overrides'), true);
        assert.equal(tableExists(db, 'system_onboarding'), true);
        assert.equal(tableExists(db, 'stocktakes'), true);
        assert.equal(tableExists(db, 'stocktake_lines'), true);
        assert.equal(tableExists(db, 'application_releases'), true);
        assert.equal(columnExists(db, 'products', 'pos_sort_order'), true);
        assert.equal(columnExists(db, 'payments', 'base_currency_code'), true);
        assert.equal(columnExists(db, 'payments', 'base_total_amount'), true);
        assert.equal(columnExists(db, 'returns', 'refund_method'), true);

        const second = migrateDatabase(db, { dbPath });
        assert.deepEqual(second.applied, []);
    } finally {
        db.close();
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('migrations preserve existing data and create a backup for non-empty databases', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dms-test-existing-'));
    const dbPath = path.join(dir, 'dms.db');
    let db = openDatabase(dbPath);
    db.exec(`
        CREATE TABLE legacy_keep (
            id INTEGER PRIMARY KEY,
            label TEXT NOT NULL
        );
        INSERT INTO legacy_keep (id, label) VALUES (1, 'keep');
    `);
    db.close();

    db = openDatabase(dbPath);
    try {
        const result = migrateDatabase(db, { dbPath });
        assert.equal(result.backup.created, true);
        assert.ok(result.backup.path);
        assert.equal(fs.existsSync(result.backup.path), true);

        const backupDb = openDatabase(result.backup.path);
        try {
            assert.equal(backupDb.pragma('integrity_check', { simple: true }), 'ok');
            assert.equal(backupDb.prepare('SELECT label FROM legacy_keep WHERE id = 1').get().label, 'keep');
        } finally {
            backupDb.close();
        }

        const row = db.prepare('SELECT label FROM legacy_keep WHERE id = 1').get();
        assert.equal(row.label, 'keep');
    } finally {
        db.close();
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('repair migration restores product image columns when migration history drifted', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dms-test-image-repair-'));
    const dbPath = path.join(dir, 'dms.db');
    const db = openDatabase(dbPath);

    try {
        db.exec(`
            CREATE TABLE schema_migrations (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                version TEXT NOT NULL UNIQUE,
                name TEXT NOT NULL,
                applied_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                checksum TEXT
            );
            CREATE TABLE products (
                id INTEGER PRIMARY KEY,
                name TEXT NOT NULL,
                image_url TEXT,
                created_at TEXT,
                updated_at TEXT
            );
            INSERT INTO products (id, name, image_url, created_at)
            VALUES (1, 'شاورما عربي', '/uploads/products/example.png', '2026-01-01 12:00:00');
        `);

        const priorVersions = getExpectedMigrationVersions().filter((version) => version !== '0037');
        const insertMigration = db.prepare(
            'INSERT INTO schema_migrations (version, name) VALUES (?, ?)'
        );
        for (const version of priorVersions) {
            insertMigration.run(version, `legacy_${version}`);
        }

        const result = migrateDatabase(db, { dbPath });

        assert.deepEqual(result.applied, ['0037']);
        assert.equal(columnExists(db, 'products', 'image_path'), true);
        assert.equal(columnExists(db, 'products', 'thumbnail_url'), true);
        assert.equal(columnExists(db, 'products', 'image_updated_at'), true);

        const product = db.prepare(`
            SELECT image_url, thumbnail_url, image_updated_at
            FROM products
            WHERE id = 1
        `).get();
        assert.equal(product.thumbnail_url, product.image_url);
        assert.equal(product.image_updated_at, '2026-01-01 12:00:00');
    } finally {
        db.close();
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('Arabic printing migration upgrades untouched defaults without overwriting custom templates', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dms-test-printing-ar-'));
    const dbPath = path.join(dir, 'dms.db');
    const db = openDatabase(dbPath);

    try {
        db.exec(`
            CREATE TABLE print_templates (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT NOT NULL,
                type TEXT NOT NULL,
                content TEXT NOT NULL,
                is_default INTEGER NOT NULL DEFAULT 0,
                is_active INTEGER NOT NULL DEFAULT 1,
                updated_at TEXT
            );
            CREATE TABLE printers (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT NOT NULL,
                target TEXT NOT NULL,
                ip_address TEXT,
                device_id TEXT,
                windows_printer_name TEXT,
                is_active INTEGER NOT NULL DEFAULT 1
            );
        `);
        const insertTemplate = db.prepare(`
            INSERT INTO print_templates (name, type, content, is_default, is_active)
            VALUES (?, ?, ?, 1, 1)
        `);
        for (const template of LEGACY_DEFAULT_PRINT_TEMPLATES) {
            insertTemplate.run(template.name, template.type, template.content);
        }
        insertTemplate.run('Default Receipt', 'RECEIPT', 'Custom user content {{total}}');
        db.prepare(`
            INSERT INTO printers (name, target, ip_address, is_active)
            VALUES ('Cashier Printer', 'CASHIER', '192.168.1.200', 1)
        `).run();

        arabicPrintingMigration.up(db);

        const migrated = db.prepare("SELECT name, content FROM print_templates WHERE type = 'KOT' AND is_default = 1").get();
        assert.equal(migrated.name, 'تذكرة المطبخ العربية');
        assert.match(migrated.content, /تذكرة المطبخ/);
        const custom = db.prepare("SELECT content FROM print_templates WHERE content LIKE 'Custom user content%'").get();
        assert.equal(custom.content, 'Custom user content {{total}}');
        const placeholderPrinter = db.prepare("SELECT is_active FROM printers WHERE ip_address = '192.168.1.200'").get();
        assert.equal(placeholderPrinter.is_active, 0);
    } finally {
        db.close();
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('inventory valuation migration repairs legacy FIFO without losing other settings', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dms-test-inventory-valuation-'));
    const dbPath = path.join(dir, 'dms.db');
    const db = openDatabase(dbPath);

    try {
        db.exec(`
            CREATE TABLE settings (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL,
                version INTEGER NOT NULL DEFAULT 1,
                updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
            );
        `);
        const legacy = {
            valuationMethod: 'FIFO',
            allowNegativeStock: true,
            lowStockThresholdGlobal: 7,
            defaultUnit: 'قطعة'
        };
        db.prepare('INSERT INTO settings (key, value, version) VALUES (?, ?, ?)')
            .run('inventory', JSON.stringify(legacy), 4);

        inventoryValuationMigration.up(db);

        const row = db.prepare("SELECT value, version FROM settings WHERE key = 'inventory'").get();
        const migrated = JSON.parse(row.value);
        assert.equal(migrated.valuationMethod, 'WAC');
        assert.equal(migrated.allowNegativeStock, true);
        assert.equal(migrated.lowStockThresholdGlobal, 7);
        assert.equal(migrated.defaultUnit, 'قطعة');
        assert.equal(row.version, 5);
    } finally {
        db.close();
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('upgrade from 0054 through current migrations preserves restaurant data in the database and backup', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dms-test-upgrade-0054-'));
    const dbPath = path.join(dir, 'dms.db');
    const db = openDatabase(dbPath);

    try {
        migrateThrough(db, '0054');
        db.prepare("INSERT INTO settings (key, value) VALUES ('business', ?)").run(JSON.stringify({
            name: 'مطعم الترقية',
            shortName: '',
            phone: '',
            address: '',
            receiptHeader: '',
            receiptFooter: 'شكراً لزيارتكم'
        }));
        db.prepare(`
            INSERT INTO products (name, sku, type, price, cost, stock_quantity, min_stock_level)
            VALUES (?, ?, 'FINISHED_GOOD', 50000, 20000, 7, 2)
        `).run('منتج محفوظ قبل الترقية', 'UPGRADE-0054');
        db.prepare(`
            INSERT INTO print_templates (name, type, content, is_default, is_active)
            VALUES (?, 'RECEIPT', ?, 0, 1)
        `).run('قالب مطعم مخصص', '<div>قالب المستخدم {{total}}</div>');

        const result = migrateDatabase(db, { dbPath });
        assert.deepEqual(result.applied, getExpectedMigrationVersions().filter(version => version > '0054'));
        assert.equal(result.backup.created, true);
        assert.ok(result.backup.path && fs.existsSync(result.backup.path));
        assert.equal(db.pragma('integrity_check', { simple: true }), 'ok');
        assert.equal(db.prepare("SELECT name FROM products WHERE sku = 'UPGRADE-0054'").get().name, 'منتج محفوظ قبل الترقية');
        assert.equal(db.prepare("SELECT content FROM print_templates WHERE name = 'قالب مطعم مخصص'").get().content, '<div>قالب المستخدم {{total}}</div>');
        const business = JSON.parse(db.prepare("SELECT value FROM settings WHERE key = 'business'").get().value);
        assert.equal(business.timeZone, 'Asia/Damascus');

        const backup = openDatabase(result.backup.path);
        try {
            assert.equal(backup.pragma('integrity_check', { simple: true }), 'ok');
            assert.equal(backup.prepare("SELECT name FROM products WHERE sku = 'UPGRADE-0054'").get().name, 'منتج محفوظ قبل الترقية');
            assert.equal(backup.prepare("SELECT content FROM print_templates WHERE name = 'قالب مطعم مخصص'").get().content, '<div>قالب المستخدم {{total}}</div>');
        } finally {
            backup.close();
        }
    } finally {
        db.close();
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('square receipt migration upgrades the untouched text receipt and preserves customized receipts', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dms-test-square-receipt-'));
    const dbPath = path.join(dir, 'dms.db');
    const db = openDatabase(dbPath);

    try {
        db.exec(`
            CREATE TABLE print_templates (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT NOT NULL,
                type TEXT NOT NULL,
                content TEXT NOT NULL,
                is_default INTEGER NOT NULL DEFAULT 0,
                is_active INTEGER NOT NULL DEFAULT 1,
                updated_at TEXT
            );
        `);
        const insert = db.prepare(`
            INSERT INTO print_templates (name, type, content, is_default, is_active)
            VALUES (?, 'RECEIPT', ?, ?, 1)
        `);
        insert.run('إيصال المبيعات العربي', PREVIOUS_ARABIC_RECEIPT, 1);
        insert.run('قالب مخصص', 'محتوى مخصص {{receipt_items}} {{total}}', 0);

        squareReceiptMigration.up(db);

        const upgraded = db.prepare('SELECT name, content FROM print_templates WHERE is_default = 1').get();
        assert.equal(upgraded.name, 'إيصال المبيعات العربي - جدول مربّع');
        assert.match(upgraded.content, /<table[^>]+border-collapse:collapse/);
        assert.match(upgraded.content, /border:2px solid #000/);
        assert.match(upgraded.content, /{{receipt_items_table}}/);
        assert.match(upgraded.content, />الصنف</);

        const customized = db.prepare("SELECT content FROM print_templates WHERE name = 'قالب مخصص'").get();
        assert.equal(customized.content, 'محتوى مخصص {{receipt_items}} {{total}}');
    } finally {
        db.close();
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('thermal template migration adds selectable presets without replacing customized templates', () => {
    const db = openDatabase(':memory:');
    try {
        db.exec(`
            CREATE TABLE print_templates (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT NOT NULL,
                type TEXT NOT NULL,
                content TEXT NOT NULL,
                restaurant_name TEXT,
                receipt_header TEXT,
                receipt_phone TEXT,
                receipt_address TEXT,
                receipt_footer TEXT,
                is_default INTEGER NOT NULL DEFAULT 0,
                is_active INTEGER NOT NULL DEFAULT 1,
                created_at TEXT DEFAULT CURRENT_TIMESTAMP,
                updated_at TEXT
            );
        `);
        const customReceipt = db.prepare(`
            INSERT INTO print_templates (name, type, content, is_default, is_active)
            VALUES ('قالب الزبون', 'RECEIPT', 'محتوى مخصص {{items}} {{total}}', 1, 1)
        `).run();
        const customKot = db.prepare(`
            INSERT INTO print_templates (name, type, content, is_default, is_active)
            VALUES ('مطبخ الزبون', 'KOT', 'مطبخ مخصص {{kitchen_items}}', 1, 1)
        `).run();
        const legacyReceipt = db.prepare(`
            INSERT INTO print_templates (name, type, content, is_default, is_active)
            VALUES (?, 'RECEIPT', ?, 0, 1)
        `).run('إيصال المبيعات العربي - جدول مربّع', LEGACY_SQUARE_RECEIPT_CONTENT);

        thermalTemplateMigration.up(db);
        thermalTemplateMigration.up(db);

        const receiptAfter = db.prepare('SELECT id, content, is_default FROM print_templates WHERE id = ?')
            .get(customReceipt.lastInsertRowid);
        const kotAfter = db.prepare('SELECT id, content, is_default FROM print_templates WHERE id = ?')
            .get(customKot.lastInsertRowid);
        const legacyAfter = db.prepare('SELECT id, content FROM print_templates WHERE id = ?')
            .get(legacyReceipt.lastInsertRowid);
        const presets = db.prepare(`
            SELECT system_key, paper_width, is_default
            FROM print_templates
            WHERE system_key IS NOT NULL
            ORDER BY system_key
        `).all();

        assert.deepEqual(receiptAfter, {
            id: Number(customReceipt.lastInsertRowid),
            content: 'محتوى مخصص {{items}} {{total}}',
            is_default: 1
        });
        assert.deepEqual(kotAfter, {
            id: Number(customKot.lastInsertRowid),
            content: 'مطبخ مخصص {{kitchen_items}}',
            is_default: 1
        });
        assert.equal(legacyAfter.id, Number(legacyReceipt.lastInsertRowid));
        assert.equal(legacyAfter.content, LEGACY_SQUARE_RECEIPT_CONTENT);
        assert.equal(presets.length, 3);
        assert.deepEqual(presets.map(item => item.paper_width).sort((a, b) => Number(a || 0) - Number(b || 0)), [null, 58, 80]);
        assert.ok(presets.every(item => item.is_default === 0));
    } finally {
        db.close();
    }
});

test('Arabic access catalog migration localizes built-in labels and preserves custom role names', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dms-test-access-ar-'));
    const dbPath = path.join(dir, 'dms.db');
    const db = openDatabase(dbPath);

    try {
        db.exec(`
            CREATE TABLE permissions (code TEXT PRIMARY KEY, description TEXT);
            CREATE TABLE roles (id TEXT PRIMARY KEY, name TEXT, description TEXT);
            CREATE TABLE branches (id INTEGER PRIMARY KEY, name TEXT NOT NULL);
            INSERT INTO permissions (code, description) VALUES
                ('POS.Sale', 'POS.Sale'),
                ('ACC.EditCOA', 'ACC.EditCOA');
            INSERT INTO roles (id, name, description) VALUES
                ('cashier', 'Cashier', 'Standard POS operations'),
                ('supervisor', 'مدير الوردية المخصص', 'وصف مخصص');
            INSERT INTO branches (id, name) VALUES
                (1, 'Main Branch'),
                (2, 'فرع المزة');
        `);

        arabicAccessCatalogMigration.up(db);

        assert.equal(db.prepare("SELECT description FROM permissions WHERE code = 'POS.Sale'").get().description, 'البيع واستخدام نقطة البيع');
        assert.equal(db.prepare("SELECT name FROM roles WHERE id = 'cashier'").get().name, 'أمين الصندوق');
        assert.equal(db.prepare("SELECT name FROM roles WHERE id = 'supervisor'").get().name, 'مدير الوردية المخصص');
        assert.equal(db.prepare("SELECT description FROM roles WHERE id = 'supervisor'").get().description, 'وصف مخصص');
        assert.equal(db.prepare('SELECT name FROM branches WHERE id = 1').get().name, 'الفرع الرئيسي');
        assert.equal(db.prepare('SELECT name FROM branches WHERE id = 2').get().name, 'فرع المزة');
    } finally {
        db.close();
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('0062 production data upgrades to LAN schema without replacing restaurant records', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dms-test-lan-upgrade-'));
    const dbPath = path.join(dir, 'dms.db');
    const db = openDatabase(dbPath);

    try {
        migrateThrough(db, '0062');
        seedDatabase(db);
        const productId = Number(db.prepare(`
            INSERT INTO products (name, sku, type, price, cost, stock_quantity, min_stock_level, is_active)
            VALUES ('منتج محفوظ قبل تحديث الشبكة', 'LAN-UPGRADE-KEEP', 'FINISHED_GOOD', 1250000, 500000, 7, 1, 1)
        `).run().lastInsertRowid);
        const legacyWorkstationId = '2192aa04-dfed-4fdc-86d7-e2ae77f55362';
        db.prepare(`
            INSERT INTO workstations (id, name, device_key, branch_id, is_active)
            VALUES (?, 'صندوق قديم', 'LEGACY-DEVICE-KEY', 1, 1)
        `).run(legacyWorkstationId);
        const before = {
            users: db.prepare('SELECT COUNT(*) AS count FROM users').get().count,
            products: db.prepare('SELECT COUNT(*) AS count FROM products').get().count,
            templates: db.prepare('SELECT COUNT(*) AS count FROM print_templates').get().count
        };

        const result = migrateDatabase(db, { dbPath });

        assert.deepEqual(result.applied, getExpectedMigrationVersions().filter(version => version > '0062'));
        assert.equal(result.backup.created, true);
        assert.equal(db.prepare('PRAGMA integrity_check').pluck().get(), 'ok');
        assert.equal(db.prepare('PRAGMA foreign_key_check').all().length, 0);
        assert.deepEqual({
            users: db.prepare('SELECT COUNT(*) AS count FROM users').get().count,
            products: db.prepare('SELECT COUNT(*) AS count FROM products').get().count,
            templates: db.prepare('SELECT COUNT(*) AS count FROM print_templates').get().count
        }, before);
        assert.equal(db.prepare('SELECT name FROM products WHERE id = ?').get(productId).name, 'منتج محفوظ قبل تحديث الشبكة');
        const workstation = db.prepare(`
            SELECT installation_id, state, credential_hash
            FROM workstations WHERE id = ?
        `).get(legacyWorkstationId);
        assert.equal(workstation.installation_id, legacyWorkstationId);
        assert.equal(workstation.state, 'ACTIVE');
        assert.equal(workstation.credential_hash, null);
        const firstIdentity = db.prepare('SELECT installation_id FROM server_identity WHERE singleton_id = 1').get().installation_id;
        assert.match(firstIdentity, /^[0-9a-f-]{36}$/i);
        assert.deepEqual(migrateDatabase(db, { dbPath }).applied, []);
        assert.equal(db.prepare('SELECT installation_id FROM server_identity WHERE singleton_id = 1').get().installation_id, firstIdentity);
    } finally {
        db.close();
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('0054 restaurant copy upgrades through LAN schema with orders and custom templates intact', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dms-test-0054-lan-upgrade-'));
    const dbPath = path.join(dir, 'dms.db');
    const db = openDatabase(dbPath);

    try {
        migrateThrough(db, '0054');
        db.prepare("INSERT OR IGNORE INTO roles (id, name) VALUES ('owner', 'مالك')").run();
        const branchId = Number(db.prepare("INSERT INTO branches (name) VALUES ('فرع محفوظ')").run().lastInsertRowid);
        const userId = Number(db.prepare(`
            INSERT INTO users (username, password_hash, role_id, branch_id)
            VALUES ('legacy-owner', 'preserved-hash', 'owner', ?)
        `).run(branchId).lastInsertRowid);
        const productId = Number(db.prepare(`
            INSERT INTO products (name, sku, type, price, cost, stock_quantity, min_stock_level, is_active)
            VALUES ('شاورما محفوظة من 0054', 'LEGACY-0054-SKU', 'FINISHED_GOOD', 1250000, 500000, 9, 1, 1)
        `).run().lastInsertRowid);
        const customerId = Number(db.prepare(`
            INSERT INTO customers (name, phone, address)
            VALUES ('زبون الترقية', '0990000000', 'عنوان محفوظ')
        `).run().lastInsertRowid);
        const cashAccountId = Number(db.prepare(`
            INSERT INTO accounts (code, name, type, is_system, is_active, branch_id)
            VALUES ('UPGRADE-CASH', 'صندوق الترقية', 'ASSET', 0, 1, ?)
        `).run(branchId).lastInsertRowid);
        const revenueAccountId = Number(db.prepare(`
            INSERT INTO accounts (code, name, type, is_system, is_active, branch_id)
            VALUES ('UPGRADE-REVENUE', 'إيراد الترقية', 'REVENUE', 0, 1, ?)
        `).run(branchId).lastInsertRowid);
        db.prepare(`
            INSERT INTO pos_sessions (id, user_id, branch_id, start_time, opening_cash, status)
            VALUES ('LEGACY-SESSION-0054', ?, ?, datetime('now'), 250000, 'CLOSED')
        `).run(userId, branchId);
        db.prepare(`
            INSERT INTO orders (
                id, session_id, branch_id, order_number, status, total_amount,
                tax_amount, payment_method, order_type, payment_status
            ) VALUES (
                'LEGACY-ORDER-0054', 'LEGACY-SESSION-0054', ?, 'OLD-0054-1',
                'COMPLETED', 1250000, 0, 'CASH', 'TAKEAWAY', 'PAID'
            )
        `).run(branchId);
        db.prepare(`
            INSERT INTO order_lines (order_id, product_id, quantity, unit_price, cost_at_time, total_price, notes)
            VALUES ('LEGACY-ORDER-0054', ?, 1, 1250000, 500000, 1250000, 'بدون ثوم + صوص')
        `).run(productId);
        db.prepare(`
            INSERT INTO payments (
                id, order_id, session_id, method, type, amount, currency_code,
                exchange_rate, status, created_by
            ) VALUES (
                'LEGACY-PAYMENT-0054', 'LEGACY-ORDER-0054', 'LEGACY-SESSION-0054',
                'CASH', 'PAYMENT', 1250000, 'SYP', 1, 'COMPLETED', ?
            )
        `).run(userId);
        db.prepare(`
            INSERT INTO inventory_stock (branch_id, product_id, quantity_on_hand, average_cost)
            VALUES (?, ?, 9, 500000)
        `).run(branchId, productId);
        db.prepare(`
            INSERT INTO journal_entries (
                id, date, description, posted, posted_at, posted_by,
                branch_id, source_type, source_id
            ) VALUES (
                'LEGACY-JOURNAL-0054', '2026-01-01', 'قيد محفوظ من نسخة قديمة',
                1, '2026-01-01 12:00:00', ?, ?, 'POS_ORDER', 'LEGACY-ORDER-0054'
            )
        `).run(userId, branchId);
        db.prepare(`
            INSERT INTO journal_lines (entry_id, account_id, debit, credit, description)
            VALUES
                ('LEGACY-JOURNAL-0054', ?, 1250000, 0, 'نقد محفوظ'),
                ('LEGACY-JOURNAL-0054', ?, 0, 1250000, 'إيراد محفوظ')
        `).run(cashAccountId, revenueAccountId);
        db.prepare(`
            INSERT INTO sales_invoices (
                id, customer_id, branch_id, invoice_number, date, status,
                total_amount, tax_amount, payment_status, paid_amount,
                journal_entry_id, posted_by, posted_at, created_by
            ) VALUES (
                'LEGACY-INVOICE-0054', ?, ?, 'SI-LEGACY-0054', '2026-01-01', 'POSTED',
                1250000, 0, 'PAID', 1250000, 'LEGACY-JOURNAL-0054', ?,
                '2026-01-01 12:00:00', ?
            )
        `).run(customerId, branchId, userId, userId);
        db.prepare(`
            INSERT INTO sales_invoice_lines (
                invoice_id, product_id, quantity, unit_price, cost_at_time,
                total_price, tax_amount, discount_amount, discount_rate
            ) VALUES ('LEGACY-INVOICE-0054', ?, 1, 1250000, 500000, 1250000, 0, 0, 0)
        `).run(productId);
        const customTemplateId = Number(db.prepare(`
            INSERT INTO print_templates (name, type, content, is_default, is_active)
            VALUES ('قالب مطعم محفوظ', 'RECEIPT', 'CUSTOM-0054 {{items}} {{total}}', 1, 1)
        `).run().lastInsertRowid);

        const before = {
            users: db.prepare('SELECT COUNT(*) AS count FROM users').get().count,
            products: db.prepare('SELECT COUNT(*) AS count FROM products').get().count,
            orders: db.prepare('SELECT COUNT(*) AS count FROM orders').get().count,
            orderLines: db.prepare('SELECT COUNT(*) AS count FROM order_lines').get().count,
            payments: db.prepare('SELECT COUNT(*) AS count FROM payments').get().count,
            invoices: db.prepare('SELECT COUNT(*) AS count FROM sales_invoices').get().count,
            journals: db.prepare('SELECT COUNT(*) AS count FROM journal_entries').get().count,
            stockRows: db.prepare('SELECT COUNT(*) AS count FROM inventory_stock').get().count
        };
        const result = migrateDatabase(db, { dbPath });

        assert.deepEqual(result.applied, getExpectedMigrationVersions().filter(version => version > '0054'));
        assert.equal(result.backup.created, true);
        assert.equal(db.pragma('integrity_check', { simple: true }), 'ok');
        assert.equal(db.pragma('foreign_key_check').length, 0);
        assert.deepEqual({
            users: db.prepare('SELECT COUNT(*) AS count FROM users').get().count,
            products: db.prepare('SELECT COUNT(*) AS count FROM products').get().count,
            orders: db.prepare('SELECT COUNT(*) AS count FROM orders').get().count,
            orderLines: db.prepare('SELECT COUNT(*) AS count FROM order_lines').get().count,
            payments: db.prepare('SELECT COUNT(*) AS count FROM payments').get().count,
            invoices: db.prepare('SELECT COUNT(*) AS count FROM sales_invoices').get().count,
            journals: db.prepare('SELECT COUNT(*) AS count FROM journal_entries').get().count,
            stockRows: db.prepare('SELECT COUNT(*) AS count FROM inventory_stock').get().count
        }, before);
        assert.deepEqual(db.prepare(`
            SELECT order_number, total_amount, payment_status FROM orders WHERE id = 'LEGACY-ORDER-0054'
        `).get(), { order_number: 'OLD-0054-1', total_amount: 1250000, payment_status: 'PAID' });
        assert.equal(db.prepare('SELECT notes FROM order_lines WHERE order_id = ?').get('LEGACY-ORDER-0054').notes, 'بدون ثوم + صوص');
        assert.deepEqual(db.prepare(`
            SELECT method, amount, status FROM payments WHERE id = 'LEGACY-PAYMENT-0054'
        `).get(), { method: 'CASH', amount: 1250000, status: 'COMPLETED' });
        assert.deepEqual(db.prepare(`
            SELECT invoice_number, total_amount, paid_amount, payment_status
            FROM sales_invoices WHERE id = 'LEGACY-INVOICE-0054'
        `).get(), {
            invoice_number: 'SI-LEGACY-0054',
            total_amount: 1250000,
            paid_amount: 1250000,
            payment_status: 'PAID'
        });
        assert.deepEqual(db.prepare(`
            SELECT quantity_on_hand, average_cost
            FROM inventory_stock WHERE branch_id = ? AND product_id = ?
        `).get(branchId, productId), { quantity_on_hand: 9, average_cost: 500000 });
        assert.deepEqual(db.prepare(`
            SELECT SUM(debit) AS debit, SUM(credit) AS credit
            FROM journal_lines WHERE entry_id = 'LEGACY-JOURNAL-0054'
        `).get(), { debit: 1250000, credit: 1250000 });
        assert.equal(db.prepare('SELECT content FROM print_templates WHERE id = ?').get(customTemplateId).content, 'CUSTOM-0054 {{items}} {{total}}');

        const backup = openDatabase(result.backup.path);
        try {
            assert.equal(backup.pragma('integrity_check', { simple: true }), 'ok');
            assert.equal(backup.pragma('foreign_key_check').length, 0);
            assert.equal(backup.prepare("SELECT amount FROM payments WHERE id = 'LEGACY-PAYMENT-0054'").get().amount, 1250000);
            assert.equal(backup.prepare("SELECT total_amount FROM sales_invoices WHERE id = 'LEGACY-INVOICE-0054'").get().total_amount, 1250000);
            assert.deepEqual(backup.prepare(`
                SELECT quantity_on_hand, average_cost
                FROM inventory_stock WHERE branch_id = ? AND product_id = ?
            `).get(branchId, productId), { quantity_on_hand: 9, average_cost: 500000 });
            assert.deepEqual(backup.prepare(`
                SELECT SUM(debit) AS debit, SUM(credit) AS credit
                FROM journal_lines WHERE entry_id = 'LEGACY-JOURNAL-0054'
            `).get(), { debit: 1250000, credit: 1250000 });
        } finally {
            backup.close();
        }
        assert.deepEqual(migrateDatabase(db, { dbPath }).applied, []);
    } finally {
        db.close();
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('migration 0077 upgrades cleanly from 0076 preserving legacy orders, returns, and payments while adding allocation & lineage columns', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dms-mig-0077-'));
    const dbPath = path.join(dir, 'upgrade-0076-to-0077.db');
    const db = openDatabase(dbPath);
    try {
        // Apply all migrations up through 0076 first
        migrateThrough(db, '0076');
        assert.equal(db.prepare("SELECT version FROM schema_migrations ORDER BY version DESC LIMIT 1").get().version, '0076');

        const existingBranch = db.prepare('SELECT id FROM branches LIMIT 1').get();
        const branchId = existingBranch
            ? Number(existingBranch.id)
            : Number(db.prepare("INSERT INTO branches (name, settings) VALUES ('Legacy Branch 0076', '{}')").run().lastInsertRowid);
        const existingRole = db.prepare("SELECT id FROM roles LIMIT 1").get();
        const roleId = existingRole
            ? existingRole.id
            : (() => { db.prepare("INSERT INTO roles (id, name) VALUES ('admin', 'Admin')").run(); return 'admin'; })();
        db.prepare("INSERT OR IGNORE INTO roles (id, name) VALUES ('admin', 'Admin')").run();
        const existingUser = db.prepare('SELECT id FROM users LIMIT 1').get();
        const userId = existingUser
            ? Number(existingUser.id)
            : Number(db.prepare("INSERT INTO users (username, password_hash, role_id, branch_id) VALUES ('mig0076', 'x', ?, ?)").run(roleId, branchId).lastInsertRowid);
        const productId = Number(db.prepare(
            "INSERT INTO products (name, sku, type, price, cost, stock_quantity, is_active) VALUES ('Legacy Cola', 'LEG-0076', 'FINISHED_GOOD', 50, 20, 10, 1)"
        ).run().lastInsertRowid);
        const sessId = 'SESS-0076-UPG';
        db.prepare(`
            INSERT INTO pos_sessions (id, user_id, branch_id, start_time, opening_cash, status)
            VALUES (?, ?, ?, datetime('now'), 0, 'OPEN')
        `).run(sessId, userId, branchId);
        const ordId = 'ORD-0076-UPG';
        db.prepare(`
            INSERT INTO orders (id, session_id, branch_id, order_number, status, total_amount, order_type, payment_status, payment_method)
            VALUES (?, ?, ?, 'ORD-0076-1', 'COMPLETED', 50, 'TAKEAWAY', 'PAID', 'CASH')
        `).run(ordId, sessId, branchId);
        db.prepare(`
            INSERT INTO order_lines (order_id, product_id, quantity, unit_price, cost_at_time, total_price)
            VALUES (?, ?, 1, 50, 20, 50)
        `).run(ordId, productId);
        db.prepare(`
            INSERT INTO payments (id, order_id, session_id, type, method, amount, status, created_by)
            VALUES ('PAY-0076-UPG', ?, ?, 'PAYMENT', 'CASH', 50, 'COMPLETED', ?)
        `).run(ordId, sessId, userId);
        db.prepare(`
            INSERT INTO returns (id, original_order_id, reason, total_refund, created_by, refund_method)
            VALUES ('RET-0076-UPG', ?, 'Legacy return', 50, ?, 'CASH')
        `).run(ordId, userId);

        // Upgrade to latest (0077+)
        const upgradeResult = migrateDatabase(db, { dbPath });
        assert.ok(upgradeResult.applied.includes('0077'));
        assert.equal(db.pragma('integrity_check', { simple: true }), 'ok');
        assert.equal(db.pragma('foreign_key_check').length, 0);

        const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'order_line_inventory_allocations'").get();
        assert.ok(tables);
        const paymentCols = db.prepare('PRAGMA table_info(payments)').all().map(c => c.name);
        assert.ok(paymentCols.includes('ledger_account_id'));
        const legacyPay = db.prepare("SELECT ledger_account_id, amount FROM payments WHERE id = 'PAY-0076-UPG'").get();
        assert.equal(legacyPay.amount, 50);
        assert.equal(legacyPay.ledger_account_id, null);

        const legacyRet = db.prepare("SELECT strict_lineage_version, total_refund FROM returns WHERE id = 'RET-0076-UPG'").get();
        assert.equal(legacyRet.total_refund, 50);
        assert.equal(legacyRet.strict_lineage_version, 1);

        // Verify 0078 schema artifacts & strict BACKUP.* grants
        assert.ok(upgradeResult.applied.includes('0078'));
        for (const tableName of ['backup_artifacts', 'return_payment_allocations', 'order_print_intents']) {
            assert.ok(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?").get(tableName), `Missing table ${tableName}`);
        }
        const orderCols = db.prepare('PRAGMA table_info(orders)').all().map(c => c.name);
        assert.ok(orderCols.includes('account_snapshot_json'));
        const allocCols = db.prepare('PRAGMA table_info(order_line_inventory_allocations)').all().map(c => c.name);
        assert.ok(allocCols.includes('is_restorable'));
        assert.ok(allocCols.includes('movement_type'));

        const backupPerms = db.prepare("SELECT code FROM permissions WHERE code LIKE 'BACKUP.%'").all().map(r => r.code).sort();
        assert.deepEqual(backupPerms, ['BACKUP.Configure', 'BACKUP.Create', 'BACKUP.Delete', 'BACKUP.Restore', 'BACKUP.View']);
        const adminBackupGrants = db.prepare("SELECT permission_code FROM role_permissions WHERE role_id = 'admin' AND permission_code LIKE 'BACKUP.%'").all();
        assert.equal(adminBackupGrants.length, 5);
        const nonAdminBackupGrants = db.prepare("SELECT permission_code FROM role_permissions WHERE role_id != 'admin' AND permission_code LIKE 'BACKUP.%'").all();
        assert.equal(nonAdminBackupGrants.length, 0);

        // Verify 0079 release candidate migration artifacts and idempotency
        assert.ok(upgradeResult.applied.includes('0079'));
        assert.equal(columnExists(db, 'workstations', 'credential_database_epoch'), true);
        for (const col of ['attempts', 'next_attempt_at', 'updated_at', 'dispatched_targets_json']) {
            assert.equal(columnExists(db, 'order_print_intents', col), true, `Missing order_print_intents.${col}`);
        }
        const indexes = db.prepare("SELECT name FROM sqlite_master WHERE type = 'index'").all().map(r => r.name);
        assert.ok(indexes.includes('idx_order_print_intents_recovery'));
        assert.ok(indexes.includes('idx_print_jobs_dedup_key_lookup'));
        assert.ok(indexes.includes('idx_olia_order_line_lookup'));

        // Re-running migrateDatabase is an idempotent no-op
        const rerunResult = migrateDatabase(db, { dbPath });
        assert.equal(rerunResult.applied.length, 0);
        assert.equal(db.pragma('integrity_check', { simple: true }), 'ok');
    } finally {
        db.close();
        fs.rmSync(dir, { recursive: true, force: true });
    }
});
