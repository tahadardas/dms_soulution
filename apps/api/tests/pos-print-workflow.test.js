const test = require('node:test');
const assert = require('node:assert/strict');

process.env.DMS_DB_PATH = ':memory:';

const { initDB } = require('../src/database');
const { POSService } = require('../src/services/pos.service');
const { PrintingService } = require('../src/services/printingService');
const { InventoryService } = require('../src/services/inventoryService');
const { SettingsService } = require('../src/services/settingsService');

const createNetworkPrinter = (printing, { name, target, ip }) => printing.createPrinter({
    name,
    type: 'NETWORK',
    target,
    ip_address: ip,
    port: 9100,
    branch_id: 1,
    is_active: true
});

const createProduct = (db, inventory, { name, sku, price, categoryId }) => {
    const productId = Number(db.prepare(`
        INSERT INTO products (name, sku, type, price, cost, stock_quantity, min_stock_level, category_id)
        VALUES (?, ?, 'FINISHED_GOOD', ?, 1, 0, 0, ?)
    `).run(name, sku, price, categoryId ?? null).lastInsertRowid);
    inventory.stockIn({ branchId: 1, productId, quantity: 20, unitCost: 1, referenceId: `OPEN-${sku}` });
    return productId;
};

const updatePrintingSettings = (settings, admin, patch) => {
    const current = settings.getSettings('printing') || {};
    settings.updateSettings('printing', { ...current, ...patch }, admin.id);
};

const jobsInQueueOrder = (db) => db.prepare(`
    SELECT j.id, j.type, j.printer_id, j.content, j.payload, p.name AS printer_name
    FROM print_jobs j
    JOIN printers p ON p.id = j.printer_id
    ORDER BY j.created_at ASC, j.rowid ASC
`).all();

test('customer receipt is queued before department tickets and uses the selected receipt printers', async () => {
    const db = initDB();
    try {
        const admin = db.prepare("SELECT id FROM users WHERE username = 'admin'").get();
        const printing = new PrintingService(db);
        const inventory = new InventoryService(db);
        const settings = new SettingsService(db);
        const pos = new POSService(db);

        const receiptA = createNetworkPrinter(printing, { name: 'Customer Receipt A', target: 'CASHIER', ip: '127.0.0.71' });
        const receiptB = createNetworkPrinter(printing, { name: 'Customer Receipt B', target: 'CASHIER', ip: '127.0.0.72' });
        const kitchenA = createNetworkPrinter(printing, { name: 'Grill Station', target: 'KITCHEN', ip: '127.0.0.73' });
        const kitchenB = createNetworkPrinter(printing, { name: 'Bar Station', target: 'BAR', ip: '127.0.0.74' });
        const handover = createNetworkPrinter(printing, { name: 'Handover Station', target: 'HANDOVER', ip: '127.0.0.75' });

        const grillCategory = Number(db.prepare(
            "INSERT INTO categories (name, color, is_active) VALUES ('مشاوي', '#ef4444', 1)"
        ).run().lastInsertRowid);
        const barCategory = Number(db.prepare(
            "INSERT INTO categories (name, color, is_active) VALUES ('مشروبات', '#3b82f6', 1)"
        ).run().lastInsertRowid);

        printing.createRoute({
            scope_type: 'CATEGORY', scope_value: String(grillCategory), job_type: 'KOT',
            branch_id: null, printer_id: kitchenA.id, is_active: true
        });
        printing.createRoute({
            scope_type: 'CATEGORY', scope_value: String(barCategory), job_type: 'KOT',
            branch_id: null, printer_id: kitchenB.id, is_active: true
        });

        updatePrintingSettings(settings, admin, {
            receiptPrinterIds: [receiptA.id, receiptB.id],
            handoverPrinterIds: [handover.id],
            receiptAfterSale: 'AUTO',
            kitchenPrintMode: 'AUTO'
        });

        const grillProduct = createProduct(db, inventory, {
            name: 'مشاوي مشكلة', sku: 'WF-GRILL-1', price: 25, categoryId: grillCategory
        });
        const drinkProduct = createProduct(db, inventory, {
            name: 'عصير ليمون', sku: 'WF-DRINK-1', price: 5, categoryId: barCategory
        });

        const session = pos.openSession({ userId: admin.id, branchId: 1, openingCash: 0 });
        const result = await pos.submitOrder({
            sessionId: session.id,
            orderType: 'TAKEAWAY',
            paymentMode: 'PAY_NOW',
            paymentMethod: 'CASH',
            receiptIntent: 'PRINT',
            kitchenIntent: 'PRINT',
            items: [
                { productId: grillProduct, quantity: 1 },
                { productId: drinkProduct, quantity: 1 }
            ]
        }, admin.id);

        assert.deepEqual(result.printJobs.map(job => job.type), ['RECEIPT', 'RECEIPT', 'KOT', 'KOT', 'KOT']);

        const queued = jobsInQueueOrder(db);
        assert.deepEqual(queued.map(job => job.printer_id), [
            receiptA.id, receiptB.id, kitchenA.id, kitchenB.id, handover.id
        ]);

        const receiptContents = queued.slice(0, 2).map(job => job.content);
        for (const content of receiptContents) {
            assert.match(content, /مشاوي مشكلة/);
            assert.match(content, /عصير ليمون/);
        }

        const grillTicket = queued.find(job => job.printer_id === kitchenA.id);
        const barTicket = queued.find(job => job.printer_id === kitchenB.id);
        assert.match(grillTicket.content, /مشاوي مشكلة/);
        assert.doesNotMatch(grillTicket.content, /عصير ليمون/);
        assert.match(barTicket.content, /عصير ليمون/);
        assert.doesNotMatch(barTicket.content, /مشاوي مشكلة/);

        const handoverTicket = queued.find(job => job.printer_id === handover.id);
        assert.match(handoverTicket.content, /نسخة التسليم/);
        assert.match(handoverTicket.content, /مشاوي مشكلة/);
        assert.match(handoverTicket.content, /عصير ليمون/);
        assert.doesNotMatch(handoverTicket.content, /ل\.س|SYP|المجموع|الإجمالي/); // no prices on the handover paper
    } finally {
        db.close();
    }
});

test('delivery collection prints nothing; the handover copy is printed when the order is placed', async () => {
    const db = initDB();
    try {
        const admin = db.prepare("SELECT id FROM users WHERE username = 'admin'").get();
        const printing = new PrintingService(db);
        const inventory = new InventoryService(db);
        const settings = new SettingsService(db);
        const pos = new POSService(db);

        const kitchen = createNetworkPrinter(printing, { name: 'Delivery Kitchen', target: 'KITCHEN', ip: '127.0.0.81' });
        const handover = createNetworkPrinter(printing, { name: 'Handover Table', target: 'HANDOVER', ip: '127.0.0.82' });
        updatePrintingSettings(settings, admin, {
            receiptPrinterIds: [],
            handoverPrinterIds: [handover.id]
        });

        const productA = createProduct(db, inventory, { name: 'شاورما دجاج', sku: 'DEL-CONF-1', price: 12 });
        const productB = createProduct(db, inventory, { name: 'بطاطا مقلية', sku: 'DEL-CONF-2', price: 4 });
        const session = pos.openSession({ userId: admin.id, branchId: 1, openingCash: 0 });

        const order = await pos.submitOrder({
            sessionId: session.id,
            orderType: 'DELIVERY',
            paymentMode: 'PAY_LATER',
            deliveryPersonName: 'مندوب الاختبار',
            deliveryPhone: '0999000111',
            deliveryAddress: 'دمشق - اختبار',
            receiptIntent: 'NONE',
            kitchenIntent: 'PRINT',
            items: [
                { productId: productA, quantity: 1 },
                { productId: productB, quantity: 2 }
            ]
        }, admin.id);

        assert.deepEqual(order.printJobs.map(job => job.type), ['KOT', 'KOT']);
        const handoverCopy = db.prepare(`
            SELECT j.*, p.name AS printer_name
            FROM print_jobs j JOIN printers p ON p.id = j.printer_id
            WHERE j.printer_id = ?
        `).get(handover.id);
        assert.equal(handoverCopy.type, 'KOT');
        assert.match(handoverCopy.content, /نسخة التسليم/);
        assert.match(handoverCopy.content, /شاورما دجاج/);
        assert.match(handoverCopy.content, /بطاطا مقلية/);
        assert.doesNotMatch(handoverCopy.content, /غير مدفوع|المجموع|الإجمالي/); // no prices/payment on the handover paper

        const jobsBeforeCollection = db.prepare('SELECT COUNT(*) AS count FROM print_jobs').get().count;
        const collection = await pos.collectDeliveryOrder(order.orderId, {
            amount: 20,
            paymentMethod: 'CASH',
            sessionId: session.id
        }, admin.id);

        assert.equal(collection.printJobs, undefined);
        assert.equal(db.prepare('SELECT COUNT(*) AS count FROM print_jobs').get().count, jobsBeforeCollection);
    } finally {
        db.close();
    }
});

test('cashier receipt and kitchen ticket for delivery order include customer name, phone, and delivery address', async () => {
    const db = initDB();
    try {
        const admin = db.prepare("SELECT id FROM users WHERE username = 'admin'").get();
        const printing = new PrintingService(db);
        const inventory = new InventoryService(db);
        const settings = new SettingsService(db);
        const pos = new POSService(db);

        const cashierPrinter = createNetworkPrinter(printing, { name: 'Cashier Thermal', target: 'CASHIER', ip: '127.0.0.91' });
        const kitchenPrinter = createNetworkPrinter(printing, { name: 'Kitchen Thermal', target: 'KITCHEN', ip: '127.0.0.92' });
        updatePrintingSettings(settings, admin, {
            receiptPrinterIds: [cashierPrinter.id],
            kitchenPrinterIds: [kitchenPrinter.id]
        });

        const product = createProduct(db, inventory, { name: 'وجبة كريسبي عائلية', sku: 'CRISP-1', price: 45 });
        const session = pos.openSession({ userId: admin.id, branchId: 1, openingCash: 0 });

        const order = await pos.submitOrder({
            sessionId: session.id,
            orderType: 'DELIVERY',
            paymentMode: 'PAY_NOW',
            paymentMethod: 'CASH',
            customerName: 'طارق الأحمد',
            customerPhone: '0988776655',
            deliveryAddress: 'دمشق - المزة - جانب جامع الإيمان',
            deliveryPersonName: 'سامر الدليفري',
            receiptIntent: 'PRINT',
            kitchenIntent: 'PRINT',
            items: [{ productId: product, quantity: 2 }]
        }, admin.id);

        const receiptJob = db.prepare(`
            SELECT * FROM print_jobs WHERE printer_id = ? AND type = 'RECEIPT'
        `).get(cashierPrinter.id);

        assert.ok(receiptJob, 'Receipt job must be queued');
        const payload = JSON.parse(receiptJob.payload);
        assert.equal(payload.customer_name, 'طارق الأحمد');
        assert.equal(payload.customer_phone, '0988776655');
        assert.equal(payload.delivery_address, 'دمشق - المزة - جانب جامع الإيمان');

        // Verify that receipt content renders customer name, phone and address
        assert.match(receiptJob.content, /طارق الأحمد/);
        assert.match(receiptJob.content, /0988776655/);
        assert.match(receiptJob.content, /دمشق - المزة - جانب جامع الإيمان/);

        // Also test order created with customerId link without re-entering name/phone
        const customerId = Number(db.prepare(`
            INSERT INTO customers (name, phone, address, is_active)
            VALUES ('هند العلي', '0933221100', 'دمشق - الشعلان', 1)
        `).run().lastInsertRowid);

        const orderWithCust = await pos.submitOrder({
            sessionId: session.id,
            customerId,
            orderType: 'DELIVERY',
            paymentMode: 'PAY_NOW',
            paymentMethod: 'CASH',
            deliveryPersonName: 'سامر الدليفري',
            receiptIntent: 'PRINT',
            kitchenIntent: 'PRINT',
            items: [{ productId: product, quantity: 1 }]
        }, admin.id);

        const receiptJob2 = db.prepare(`
            SELECT * FROM print_jobs WHERE printer_id = ? AND type = 'RECEIPT' ORDER BY rowid DESC LIMIT 1
        `).get(cashierPrinter.id);

        assert.ok(receiptJob2, 'Receipt job for customerId order must be queued');
        const payload2 = JSON.parse(receiptJob2.payload);
        assert.equal(payload2.customer_name, 'هند العلي');
        assert.equal(payload2.customer_phone, '0933221100');
        assert.equal(payload2.delivery_address, 'دمشق - الشعلان');
        assert.match(receiptJob2.content, /هند العلي/);
        assert.match(receiptJob2.content, /0933221100/);
        assert.match(receiptJob2.content, /دمشق - الشعلان/);
    } finally {
        db.close();
    }
});

test('explicit edit printing queues the corrected receipt and KOT even when automatic printing is disabled', async () => {
    const db = initDB();
    try {
        const admin = db.prepare("SELECT id FROM users WHERE username = 'admin'").get();
        const printing = new PrintingService(db);
        const inventory = new InventoryService(db);
        const settings = new SettingsService(db);
        const pos = new POSService(db);

        const receipt = createNetworkPrinter(printing, { name: 'Edit Receipt', target: 'CASHIER', ip: '127.0.0.101' });
        const kitchen = createNetworkPrinter(printing, { name: 'Edit Kitchen', target: 'KITCHEN', ip: '127.0.0.102' });
        printing.createRoute({ scope_type: 'DEFAULT', job_type: 'RECEIPT', branch_id: 1, printer_id: receipt.id, is_active: true });
        printing.createRoute({ scope_type: 'DEFAULT', job_type: 'KOT', branch_id: 1, printer_id: kitchen.id, is_active: true });
        updatePrintingSettings(settings, admin, { receiptAfterSale: 'NONE', kitchenPrintMode: 'NONE' });

        const product = createProduct(db, inventory, { name: 'وجبة تعديل الطلب', sku: 'EDIT-PRINT-1', price: 15 });
        const session = pos.openSession({ userId: admin.id, branchId: 1, openingCash: 0, stationId: 'EDIT-PRINT' });
        const original = await pos.submitOrder({
            sessionId: session.id,
            orderType: 'TAKEAWAY',
            paymentMode: 'PAY_NOW',
            paymentMethod: 'CASH',
            receiptIntent: 'NONE',
            kitchenIntent: 'NONE',
            items: [{ productId: product, quantity: 1 }]
        }, admin.id);

        const edited = pos.editOrder(original.orderId, {
            items: [{ productId: product, quantity: 2, note: 'بدون ثوم' }],
            printNow: true,
            printTypes: ['RECEIPT', 'KOT']
        }, admin.id);

        assert.deepEqual(edited.printJobs.map(job => job.type).sort(), ['KOT', 'RECEIPT']);
        assert.deepEqual(edited.printErrors, []);
        const correctedJobs = db.prepare('SELECT type, content FROM print_jobs WHERE payload LIKE ? ORDER BY rowid')
            .all(`%\"order_id\":\"${edited.orderId}\"%`);
        assert.equal(correctedJobs.length, 2);
        for (const job of correctedJobs) {
            assert.match(job.content, /وجبة تعديل الطلب/);
            assert.match(job.content, /بدون ثوم/);
        }
    } finally {
        db.close();
    }
});
