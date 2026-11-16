const test = require('node:test');
const assert = require('node:assert/strict');

process.env.DMS_DB_PATH = ':memory:';

const { initDB } = require('../src/database');
const { PrintingService } = require('../src/services/printingService');
const { POSService } = require('../src/services/pos.service');
const { InventoryService } = require('../src/services/inventoryService');

test('handover printer prints the whole order with products and quantities only (no prices), without a manual route', () => {
    const db = initDB();
    try {
        const printing = new PrintingService(db);
        const admin = db.prepare("SELECT id FROM users WHERE username = 'admin'").get();
        const mkCategory = name => Number(db.prepare('INSERT INTO categories (name, is_active) VALUES (?, 1)').run(name).lastInsertRowid);
        const shawarmaCat = mkCategory('قسم الشاورما');
        const broastedCat = mkCategory('قسم البروستد');
        const mkPrinter = (name, ip, target) => printing.createPrinter({
            name, type: 'NETWORK', target, ip_address: ip, port: 9100, branch_id: 1, is_active: true
        });
        const shawarmaPrinter = mkPrinter('طابعة الشاورما', '127.0.0.61', 'KITCHEN');
        const broastedPrinter = mkPrinter('طابعة البروستد', '127.0.0.62', 'KITCHEN');
        const handoverPrinter = mkPrinter('طابعة التسليم', '127.0.0.63', 'HANDOVER');
        for (const [cat, printer] of [[shawarmaCat, shawarmaPrinter], [broastedCat, broastedPrinter]]) {
            printing.createRoute({ scope_type: 'CATEGORY', scope_value: String(cat), job_type: 'KOT', branch_id: 1, printer_id: printer.id, is_active: true });
        }
        const mkProduct = (name, sku, price, cat) => Number(db.prepare(`
            INSERT INTO products (name, sku, type, price, cost, stock_quantity, min_stock_level, category_id)
            VALUES (?, ?, 'FINISHED_GOOD', ?, 0, 0, 0, ?)
        `).run(name, sku, price, cat).lastInsertRowid);
        const shawarma = mkProduct('شاورما دجاج', 'HO-S', 25000, shawarmaCat);
        const broasted = mkProduct('بروستد أربع قطع', 'HO-B', 40000, broastedCat);
        const inventory = new InventoryService(db);
        inventory.stockIn({ branchId: 1, productId: shawarma, quantity: 10, unitCost: 0 });
        inventory.stockIn({ branchId: 1, productId: broasted, quantity: 10, unitCost: 0 });

        const pos = new POSService(db);
        const session = pos.openSession({ userId: admin.id, branchId: 1, openingCash: 0, stationId: 'HO-TEST' });
        const order = pos.createOrder({
            sessionId: session.id, orderType: 'TAKEAWAY', printNow: false,
            items: [{ productId: shawarma, quantity: 2 }, { productId: broasted, quantity: 1 }]
        }, admin.id);

        const jobs = pos.printOrder(order.orderId, ['KOT']);
        assert.equal(jobs.length, 3); // shawarma + broasted + handover

        const handoverJob = db.prepare('SELECT content, type FROM print_jobs WHERE printer_id = ?').get(handoverPrinter.id);
        assert.ok(handoverJob, 'handover printer received a job');
        assert.equal(handoverJob.type, 'KOT');
        assert.match(handoverJob.content, /نسخة التسليم/);
        assert.match(handoverJob.content, /شاورما دجاج/);
        assert.match(handoverJob.content, /بروستد أربع قطع/);
        assert.doesNotMatch(handoverJob.content, /25,?000|40,?000|50,?000|90,?000|ل\.س|SYP/);
        // Department printers still get only their own items.
        const shawarmaJob = db.prepare('SELECT content FROM print_jobs WHERE printer_id = ?').get(shawarmaPrinter.id);
        assert.doesNotMatch(shawarmaJob.content, /بروستد أربع قطع/);
    } finally {
        db.close();
    }
});
