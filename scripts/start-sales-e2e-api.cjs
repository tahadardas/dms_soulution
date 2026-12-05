const fs = require('fs');
const path = require('path');
const bcrypt = require('bcryptjs');

const workspaceRoot = path.resolve(__dirname, '..');
const artifactDirectory = path.join(workspaceRoot, 'output', 'playwright');
const databasePath = path.join(artifactDirectory, 'dms-v5-sales-e2e.db');
const relativeDatabasePath = path.relative(artifactDirectory, databasePath);

if (relativeDatabasePath.startsWith('..') || path.isAbsolute(relativeDatabasePath)) {
    throw new Error('Refusing to prepare an E2E database outside output/playwright.');
}

fs.mkdirSync(artifactDirectory, { recursive: true });
for (const suffix of ['', '-wal', '-shm']) {
    const candidate = `${databasePath}${suffix}`;
    if (fs.existsSync(candidate)) fs.rmSync(candidate, { force: true });
}

process.env.NODE_ENV = 'test';
process.env.DMS_DB_PATH = databasePath;
process.env.DMS_PORT = '3000';
process.env.DMS_HOST = '127.0.0.1';
process.env.DMS_INSTALLATION_MODE = 'SINGLE_PC';
process.env.DMS_APP_VERSION = '1.4.8-e2e';
process.env.JWT_SECRET = 'dms-sales-e2e-access-secret-not-for-production';
process.env.REFRESH_SECRET = 'dms-sales-e2e-refresh-secret-not-for-production';
process.env.DMS_BOOTSTRAP_ADMIN_PASSWORD = 'DmsE2E!2026';

const { spawn } = require('child_process');
const { resetDB, getDB } = require('../apps/api/dist/database.js');
const { InvoiceService } = require('../apps/api/dist/services/invoiceService.js');
const { InventoryService } = require('../apps/api/dist/services/inventoryService.js');

const db = getDB();
const admin = db.prepare("SELECT id FROM users WHERE username = 'admin'").get();
const branch = db.prepare('SELECT id FROM branches ORDER BY id LIMIT 1').get();
if (!admin || !branch) throw new Error('E2E seed did not create the admin user and default branch.');

db.prepare(`
    UPDATE users
    SET password_hash = ?, must_change_password = 0, is_active = 1,
        branch_id = ?, token_version = COALESCE(token_version, 0) + 1
    WHERE id = ?
`).run(bcrypt.hashSync('DmsE2E!2026', 10), branch.id, admin.id);

db.prepare(`
    UPDATE system_onboarding
    SET completed = 1, current_step = 10, completed_at = datetime('now'),
        branch_id = ?, owner_user_id = ?, updated_at = datetime('now')
    WHERE id = 1
`).run(branch.id, admin.id);

const invoiceService = new InvoiceService(db);
invoiceService.createCustomer({
    name: 'عميل اختبار فاتورة المبيعات',
    phone: '0999990001'
}, { branchId: branch.id, userId: admin.id, date: '2026-09-28' });

const inventoryService = new InventoryService(db);
const firstProduct = inventoryService.createProduct({
    name: 'شاورما عربي دجاج خاصة بحجم عائلي كبير',
    type: 'FINISHED_GOOD',
    price: 100000,
    is_active: true
}, admin.id);
const secondProduct = inventoryService.createProduct({
    name: 'بطاطا مقرمشة مع صوص خاص',
    type: 'FINISHED_GOOD',
    price: 50000,
    is_active: true
}, admin.id);

for (const [product, unitCost] of [[firstProduct, 45000], [secondProduct, 15000]]) {
    inventoryService.stockIn({
        branchId: branch.id,
        productId: product.id,
        quantity: 100,
        unitCost,
        type: 'PURCHASE',
        referenceId: `E2E-OPENING-${product.id}`,
        sourceType: 'E2E_FIXTURE',
        description: 'رصيد اختبار معزول',
        date: '2026-09-28',
        createdBy: admin.id
    });
}

resetDB();

// The API entry point only listens when it is run directly.
const child = spawn(process.execPath, [path.resolve(__dirname, '../apps/api/dist/index.js')], { stdio: 'inherit', env: process.env });
for (const signal of ['SIGINT', 'SIGTERM']) {
    process.on(signal, () => { if (!child.killed) child.kill(signal); });
}
child.on('exit', (code) => process.exit(code ?? 0));
