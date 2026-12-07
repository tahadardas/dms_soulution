const fs = require('fs');
const path = require('path');
const bcrypt = require('bcryptjs');

const workspaceRoot = path.resolve(__dirname, '..');
const artifactDirectory = path.join(workspaceRoot, 'output', 'playwright');
const databasePath = path.join(artifactDirectory, 'dms-ui-hardening-e2e.db');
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
process.env.DMS_PORT = process.env.DMS_PORT || '3111';
process.env.DMS_HOST = '127.0.0.1';
process.env.DMS_INSTALLATION_MODE = 'HOST';
process.env.DMS_SERVE_WEB = 'true';
process.env.DMS_APP_VERSION = '1.4.24-ui-e2e';
process.env.JWT_SECRET = 'dms-ui-e2e-access-secret-not-for-production';
process.env.REFRESH_SECRET = 'dms-ui-e2e-refresh-secret-not-for-production';
process.env.DMS_BOOTSTRAP_ADMIN_PASSWORD = 'DmsE2E!2026';

const { resetDB, getDB } = require('../apps/api/dist/database.js');
const { spawn } = require('child_process');
const { InvoiceService } = require('../apps/api/dist/services/invoiceService.js');
const { InventoryService } = require('../apps/api/dist/services/inventoryService.js');

const db = getDB();
const admin = db.prepare("SELECT id FROM users WHERE username = 'admin'").get();
const branch = db.prepare('SELECT id FROM branches ORDER BY id LIMIT 1').get();
if (!admin || !branch) throw new Error('E2E seed did not create admin user and default branch.');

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
    name: 'شركة النور للتجارة والتوزيع — اسم عميل طويل جداً لاختبار التفاف النصوص والاتجاهين ABC-102',
    phone: '0999990001',
    address: 'دمشق - شارع الحمرا بناء رقم 14 الطابق 3'
}, { branchId: branch.id, userId: admin.id, date: '2026-09-28' });

invoiceService.createSupplier({
    name: 'مؤسسة الشرق الأوسط للمواد الغذائية',
    phone: '0988880002'
}, { branchId: branch.id, userId: admin.id, date: '2026-09-28' });

const inventoryService = new InventoryService(db);
const rawProduct = inventoryService.createProduct({
    name: 'طحين أبيض فاخر للمعجنات والمخبوزات كيس 25 كغ',
    type: 'RAW_MATERIAL',
    price: 35000,
    cost: 28000,
    is_active: true
}, admin.id);

const finishedProducts = [
    inventoryService.createProduct({
        name: 'شاورما عربي دجاج خاصة بحجم عائلي كبير مع ثوم ومخلل إضافي',
        type: 'FINISHED_GOOD',
        price: 100000,
        is_active: true
    }, admin.id),
    inventoryService.createProduct({
        name: 'بطاطا مقرمشة مع صوص خاص',
        type: 'FINISHED_GOOD',
        price: 50000,
        is_active: true
    }, admin.id),
    inventoryService.createProduct({
        name: 'Classic Double Cheeseburger Combo Large 2026',
        type: 'FINISHED_GOOD',
        price: 85000,
        is_active: true
    }, admin.id)
];

for (const product of [rawProduct, ...finishedProducts]) {
    inventoryService.stockIn({
        branchId: branch.id,
        productId: product.id,
        quantity: 100,
        unitCost: 25000,
        type: 'PURCHASE',
        referenceId: `UI-E2E-${product.id}`,
        sourceType: 'E2E_FIXTURE',
        description: 'رصيد اختبار بصري',
        date: '2026-09-28',
        createdBy: admin.id
    });
}

resetDB();

const child = spawn(
    process.execPath,
    [path.resolve(__dirname, '../apps/api/dist/index.js')],
    { stdio: 'inherit', env: process.env }
);
const forwardSignal = (signal) => {
    if (!child.killed) child.kill(signal);
};
process.on('SIGINT', () => forwardSignal('SIGINT'));
process.on('SIGTERM', () => forwardSignal('SIGTERM'));
child.on('exit', (code) => process.exit(code ?? 0));
