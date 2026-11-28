const test = require('node:test');
const assert = require('node:assert/strict');

process.env.DMS_DB_PATH = ':memory:';

const { initDB } = require('../src/database');
const { PrintingService } = require('../src/services/printingService');
const { POSService } = require('../src/services/pos.service');
const { InventoryService } = require('../src/services/inventoryService');

const createPrintingService = () => {
    const db = initDB();
    return { db, service: new PrintingService(db) };
};

test('fresh databases use Arabic templates and do not seed fake network printers', () => {
    const { db, service } = createPrintingService();
    try {
        assert.equal(service.listPrinters().length, 0);
        const templates = service.listTemplates();
        assert.equal(templates.length, 4);
        assert.equal(templates.filter(template => template.is_default === 1).length, 3);
        assert.ok(templates.some(template => template.type === 'RECEIPT' && template.paper_width === 80 && template.content.includes('إيصال بيع')));
        assert.ok(templates.some(template => template.type === 'RECEIPT' && template.paper_width === 58 && template.content.includes('width:48mm')));
        assert.ok(templates.some(template => template.type === 'KOT' && template.content.includes('{{kitchen_items_compact}}')));
        assert.ok(templates.some(template => template.type === 'Z_REPORT' && template.content.includes('تقرير الإغلاق')));
    } finally {
        db.close();
    }
});

test('workstation bindings route jobs to the correct Windows printer and render Arabic payloads', () => {
    const { db, service } = createPrintingService();
    try {
        const deviceA = service.upsertDeviceBinding({
            deviceKey: 'DEVICE-A',
            workstationName: 'كاشير أ',
            branchId: 1,
            receiptPrinterName: 'POS A',
            receiptPaperWidth: 58
        });
        service.upsertDeviceBinding({
            deviceKey: 'DEVICE-B',
            workstationName: 'كاشير ب',
            branchId: 1,
            receiptPrinterName: 'POS B',
            receiptPaperWidth: 80
        });

        const queued = service.enqueueJob({
            type: 'RECEIPT',
            workstationKey: 'DEVICE-A',
            branchId: 1,
            payload: {
                restaurant_name: 'مطعم الاختبار',
                order_number: 'ORD-1',
                receipt_items: '1 × شاورما',
                total: '25,000',
                currency_code: 'ل.س'
            }
        });
        const job = db.prepare(`
            SELECT j.*, p.windows_printer_name, p.device_id, p.paper_width, p.printable_width_mm
            FROM print_jobs j
            JOIN printers p ON p.id = j.printer_id
            WHERE j.id = ?
        `).get(queued.id);

        assert.equal(job.printer_id, deviceA.receipt.id);
        assert.equal(job.windows_printer_name, 'POS A');
        assert.equal(job.device_id, 'DEVICE-A');
        assert.equal(job.paper_width, 58);
        assert.equal(job.printable_width_mm, 48);
        assert.match(job.content, /مطعم الاختبار/);
        assert.match(job.content, /شاورما/);

        const pendingA = service.listPendingLocalJobs('DEVICE-A');
        const pendingB = service.listPendingLocalJobs('DEVICE-B');
        assert.deepEqual(pendingA.map(item => item.id), [queued.id]);
        assert.equal(pendingA[0].paper_width, 58);
        assert.equal(pendingA[0].printable_width_mm, 48);
        assert.equal(pendingA[0].margin_top_mm, 1);
        assert.equal(pendingA[0].margin_bottom_mm, 1);
        assert.equal(pendingA[0].cut_margin_mm, 4);
        assert.equal(pendingA[0].max_page_height_mm, 2000);
        assert.equal(pendingB.length, 0);
    } finally {
        db.close();
    }
});

test('removing a workstation binding cannot leak jobs to another local workstation', () => {
    const { db, service } = createPrintingService();
    try {
        service.upsertDeviceBinding({
            deviceKey: 'DEVICE-A',
            workstationName: 'A',
            branchId: 1,
            receiptPrinterName: 'POS A'
        });
        service.upsertDeviceBinding({
            deviceKey: 'DEVICE-B',
            workstationName: 'B',
            branchId: 1,
            receiptPrinterName: 'POS B'
        });
        service.upsertDeviceBinding({
            deviceKey: 'DEVICE-A',
            workstationName: 'A',
            branchId: 1,
            receiptPrinterName: null,
            kitchenPrinterName: null
        });

        assert.throws(() => service.enqueueJob({
            type: 'RECEIPT',
            workstationKey: 'DEVICE-A',
            branchId: 1,
            payload: { order_number: 'ORD-NO-LEAK' }
        }), /لا توجد طابعة مهيأة/);
        assert.equal(service.listPendingLocalJobs('DEVICE-B').length, 0);
    } finally {
        db.close();
    }
});

test('template defaults remain valid when templates are changed or disabled', () => {
    const { db, service } = createPrintingService();
    try {
        const custom = service.createTemplate({
            name: 'إيصال مخصص',
            type: 'RECEIPT',
            content: 'الإجمالي {{total}}',
            is_default: true,
            is_active: true
        });
        let defaults = db.prepare(`
            SELECT id FROM print_templates
            WHERE type = 'RECEIPT' AND is_default = 1 AND is_active = 1
        `).all();
        assert.deepEqual(defaults.map(row => row.id), [custom.id]);

        service.deleteTemplate(custom.id);
        defaults = db.prepare(`
            SELECT id FROM print_templates
            WHERE type = 'RECEIPT' AND is_default = 1 AND is_active = 1
        `).all();
        assert.equal(defaults.length, 1);
        assert.notEqual(defaults[0].id, custom.id);

        const kot = db.prepare("SELECT id FROM print_templates WHERE type = 'KOT'").get();
        assert.throws(() => service.deleteTemplate(kot.id), /القالب الافتراضي الوحيد/);
    } finally {
        db.close();
    }
});

test('receipt template profile overrides business identity in rendered receipts', () => {
    const { db, service } = createPrintingService();
    try {
        service.upsertDeviceBinding({
            deviceKey: 'PROFILE-DEVICE',
            workstationName: 'كاشير الهوية',
            branchId: 1,
            receiptPrinterName: 'Profile Printer'
        });
        const template = service.createTemplate({
            name: 'إيصال بهوية الفرع',
            type: 'RECEIPT',
            content: '{{restaurant_name}}\n{{receipt_header}}\n{{receipt_phone}}\n{{receipt_address}}\n{{footer_message}}\n{{total}}',
            restaurant_name: 'مطعم النخيل',
            receipt_header: 'أهلاً بكم',
            receipt_phone: '0999-123456',
            receipt_address: 'دمشق - المزة',
            receipt_footer: 'نسعد بزيارتكم',
            is_default: true,
            is_active: true
        });

        const queued = service.enqueueJob({
            type: 'RECEIPT',
            workstationKey: 'PROFILE-DEVICE',
            branchId: 1,
            payload: {
                restaurant_name: 'اسم الإعدادات العام',
                receipt_header: 'رأس عام',
                receipt_phone: '0000',
                receipt_address: 'عنوان عام',
                footer_message: 'تذييل عام',
                total: '75,000'
            }
        });
        const job = db.prepare('SELECT content, payload, template_id FROM print_jobs WHERE id = ?').get(queued.id);
        const effectivePayload = JSON.parse(job.payload);

        assert.equal(job.template_id, template.id);
        assert.match(job.content, /مطعم النخيل/);
        assert.match(job.content, /0999-123456/);
        assert.match(job.content, /دمشق - المزة/);
        assert.match(job.content, /نسعد بزيارتكم/);
        assert.doesNotMatch(job.content, /اسم الإعدادات العام|تذييل عام/);
        assert.equal(effectivePayload.restaurant_name, 'مطعم النخيل');
        assert.equal(effectivePayload.footer_message, 'نسعد بزيارتكم');
    } finally {
        db.close();
    }
});

test('local print jobs are locked and completed only by their assigned workstation', () => {
    const { db, service } = createPrintingService();
    try {
        const binding = service.upsertDeviceBinding({
            deviceKey: 'DEVICE-LOCK',
            workstationName: 'محطة الاختبار',
            branchId: 1,
            receiptPrinterName: 'POS Lock'
        });
        const queued = service.enqueueDirectJob({
            printerId: binding.receipt.id,
            type: 'TEST',
            payload: { printer_name: 'POS Lock' },
            content: 'اختبار'
        });

        assert.throws(
            () => service.lockLocalJob({ jobId: queued.id, deviceKey: 'OTHER-DEVICE' }),
            /غير متاحة/
        );
        const locked = service.lockLocalJob({ jobId: queued.id, deviceKey: 'DEVICE-LOCK' });
        assert.equal(locked.status, 'LOCKED');
        service.completeLocalJob({ jobId: queued.id, deviceKey: 'DEVICE-LOCK' });
        assert.equal(service.getJobStatus(queued.id).status, 'SUCCESS');
    } finally {
        db.close();
    }
});

test('POS print action derives the workstation from the saved session', () => {
    const { db, service } = createPrintingService();
    try {
        const admin = db.prepare("SELECT id FROM users WHERE username = 'admin'").get();
        const binding = service.upsertDeviceBinding({
            deviceKey: 'POS-BUTTON-DEVICE',
            workstationName: 'كاشير نقطة البيع',
            branchId: 1,
            receiptPrinterName: 'POS Button Printer',
            kitchenPrinterName: 'POS Kitchen Printer'
        });
        const productId = Number(db.prepare(`
            INSERT INTO products (name, sku, type, price, cost, stock_quantity, min_stock_level)
            VALUES ('وجبة اختبار الطباعة', 'PRINT-MEAL', 'FINISHED_GOOD', 25000, 0, 0, 0)
        `).run().lastInsertRowid);
        new InventoryService(db).stockIn({
            branchId: 1,
            productId,
            quantity: 10,
            unitCost: 0,
            referenceId: 'PRINT-BUTTON-STOCK'
        });
        const posService = new POSService(db);
        const session = posService.openSession({
            userId: admin.id,
            branchId: 1,
            openingCash: 0,
            stationId: 'POS-BUTTON-DEVICE'
        });
        const order = posService.createOrder({
            sessionId: session.id,
            orderType: 'TAKEAWAY',
            items: [{ productId, quantity: 1 }]
        }, admin.id);

        const jobs = posService.printOrder(order.orderId, ['RECEIPT']);
        assert.equal(jobs.length, 1);
        const job = db.prepare('SELECT printer_id, content FROM print_jobs WHERE id = ?').get(jobs[0].id);
        assert.equal(job.printer_id, binding.receipt.id);
        assert.match(job.content, /وجبة اختبار الطباعة/);
        assert.match(job.content, /سفري/);
    } finally {
        db.close();
    }
});

test('template designer preview uses the production renderer and blocks executable markup', () => {
    const { db, service } = createPrintingService();
    try {
        const preview = service.previewTemplate({
            type: 'RECEIPT',
            paper_width: 58,
            content: '<section dir="rtl"><strong>{{restaurant_name}}</strong><div>{{receipt_items_58}}</div><b>{{total}} {{currency_code}}</b></section>',
            restaurant_name: 'مطعم المعاينة',
            show_phone: false,
            payload: {
                receipt_phone: '0999000000',
                receipt_items_58: '<article>شاورما عربية طويلة جدًا بدون قص</article>',
                total: 2500000,
                currency_code: 'ل.س'
            }
        });
        assert.equal(preview.paperWidth, 58);
        assert.equal(preview.printableWidthMm, 48);
        assert.match(preview.html, /مطعم المعاينة/);
        assert.match(preview.html, /شاورما عربية طويلة جدًا بدون قص/);
        assert.doesNotMatch(preview.html, /0999000000/);
        assert.throws(() => service.previewTemplate({
            type: 'RECEIPT',
            paper_width: 80,
            content: '<img src="x" onerror="alert(1)">',
            payload: {}
        }), /معالج أحداث JavaScript/);
        assert.throws(() => service.previewTemplate({
            type: 'KOT',
            paper_width: 80,
            content: '<iframe src="https:\/\/example.com"><\/iframe>',
            payload: {}
        }), /وسم HTML تنفيذي/);
    } finally {
        db.close();
    }
});

test('template system test creates a routed local job only for an online matching-width printer', async () => {
    const { db, service } = createPrintingService();
    try {
        const binding = service.upsertDeviceBinding({
            deviceKey: 'DESIGNER-DEVICE',
            workstationName: 'جهاز المصمم',
            branchId: 1,
            receiptPrinterName: 'Thermal 58',
            receiptPaperWidth: 58
        });
        const result = await service.testTemplatePrint({
            type: 'RECEIPT',
            deviceKey: 'DESIGNER-DEVICE',
            paper_width: 58,
            content: '<div>{{restaurant_name}}</div><div>{{receipt_items_compact}}</div><strong>{{total}}</strong>',
            restaurant_name: 'مطعم اختبار المسار',
            payload: { receipt_items: [{ name: 'صنف تجريبي', quantity: 1, unit_price: 10, total: 10 }], total: 10 }
        });
        assert.equal(result.status, 'PENDING');
        assert.equal(result.printer.id, binding.receipt.id);
        assert.equal(result.printer.paperWidth, 58);
        const job = db.prepare('SELECT device_id, paper_width, content FROM print_jobs WHERE id = ?').get(result.jobId);
        assert.equal(job.device_id, 'DESIGNER-DEVICE');
        assert.equal(job.paper_width, 58);
        assert.match(job.content, /مطعم اختبار المسار/);
        await assert.rejects(() => service.testTemplatePrint({
            type: 'RECEIPT',
            deviceKey: 'DESIGNER-DEVICE',
            paper_width: 80,
            content: '<div>{{total}}</div>',
            payload: { total: 10 }
        }), /لا يطابق عرض الطابعة/);
    } finally {
        db.close();
    }
});

test('thermal printer geometry is validated and preserved per Windows printer', () => {
    const { db, service } = createPrintingService();
    try {
        const printer = service.createPrinter({
            name: 'Custom Thermal',
            type: 'WINDOWS',
            target: 'CASHIER',
            port: 9100,
            is_active: true,
            windows_printer_name: 'Custom Thermal',
            device_id: 'THERMAL-DEVICE',
            paper_width: 80,
            printable_width_mm: 70.5,
            margin_top_mm: 0.5,
            margin_bottom_mm: 1.5,
            cut_margin_mm: 5,
            max_page_height_mm: 850
        });

        assert.equal(printer.printable_width_mm, 70.5);
        assert.equal(printer.margin_top_mm, 0.5);
        assert.equal(printer.margin_bottom_mm, 1.5);
        assert.equal(printer.cut_margin_mm, 5);
        assert.equal(printer.max_page_height_mm, 850);

        assert.throws(() => service.updatePrinter(printer.id, {
            printable_width_mm: 81
        }), /عرض منطقة الطباعة/);
    } finally {
        db.close();
    }
});

test('saving with explicit receipt printing returns the queued job for the F9 flow', async () => {
    const { db, service } = createPrintingService();
    try {
        const admin = db.prepare("SELECT id FROM users WHERE username = 'admin'").get();
        const binding = service.upsertDeviceBinding({
            deviceKey: 'F9-DEVICE',
            workstationName: 'كاشير F9',
            branchId: 1,
            receiptPrinterName: 'F9 Receipt Printer'
        });
        const productId = Number(db.prepare(`
            INSERT INTO products (name, sku, type, price, cost, stock_quantity, min_stock_level)
            VALUES ('منتج طويل الاسم لاختبار الحفظ والطباعة المباشرة', 'F9-MEAL', 'FINISHED_GOOD', 31000, 0, 0, 0)
        `).run().lastInsertRowid);
        new InventoryService(db).stockIn({
            branchId: 1,
            productId,
            quantity: 5,
            unitCost: 0,
            referenceId: 'F9-STOCK'
        });
        const posService = new POSService(db);
        const session = posService.openSession({
            userId: admin.id,
            branchId: 1,
            openingCash: 0,
            stationId: 'F9-DEVICE'
        });

        const order = await posService.submitOrder({
            sessionId: session.id,
            orderType: 'TAKEAWAY',
            printNow: true,
            printTypes: ['RECEIPT'],
            items: [{ productId, quantity: 1 }]
        }, admin.id);

        assert.equal(order.printJobs.length, 1);
        assert.equal(order.printJobs[0].type, 'RECEIPT');
        const queuedJob = db.prepare('SELECT printer_id, content, status FROM print_jobs WHERE id = ?')
            .get(order.printJobs[0].id);
        assert.equal(queuedJob.printer_id, binding.receipt.id);
        assert.equal(queuedJob.status, 'PENDING');
        assert.match(queuedJob.content, /منتج طويل الاسم/);
    } finally {
        db.close();
    }
});

test('mixed kitchen orders keep primary items separated without duplicating another section items', () => {
    const { db, service } = createPrintingService();
    try {
        const admin = db.prepare("SELECT id FROM users WHERE username = 'admin'").get();
        const shawarmaCategoryId = Number(db.prepare(
            "INSERT INTO categories (name, is_active) VALUES ('قسم الشاورما', 1)"
        ).run().lastInsertRowid);
        const broastedCategoryId = Number(db.prepare(
            "INSERT INTO categories (name, is_active) VALUES ('قسم البروستد', 1)"
        ).run().lastInsertRowid);
        const shawarmaPrinter = service.createPrinter({
            name: 'طابعة الشاورما',
            type: 'NETWORK',
            target: 'KITCHEN',
            ip_address: '127.0.0.10',
            port: 9100,
            branch_id: 1,
            is_active: true
        });
        const broastedPrinter = service.createPrinter({
            name: 'طابعة البروستد',
            type: 'NETWORK',
            target: 'KITCHEN',
            ip_address: '127.0.0.11',
            port: 9100,
            branch_id: 1,
            is_active: true
        });
        service.createRoute({
            scope_type: 'CATEGORY',
            scope_value: String(shawarmaCategoryId),
            job_type: 'KOT',
            branch_id: 1,
            printer_id: shawarmaPrinter.id,
            is_active: true
        });
        service.createRoute({
            scope_type: 'CATEGORY',
            scope_value: String(broastedCategoryId),
            job_type: 'KOT',
            branch_id: 1,
            printer_id: broastedPrinter.id,
            is_active: true
        });

        const shawarmaProductId = Number(db.prepare(`
            INSERT INTO products (name, sku, type, price, cost, stock_quantity, min_stock_level, category_id)
            VALUES ('شاورما دجاج', 'ROUTE-SHAWARMA', 'FINISHED_GOOD', 25000, 0, 0, 0, ?)
        `).run(shawarmaCategoryId).lastInsertRowid);
        const broastedProductId = Number(db.prepare(`
            INSERT INTO products (name, sku, type, price, cost, stock_quantity, min_stock_level, category_id)
            VALUES ('بروستد أربع قطع', 'ROUTE-BROASTED', 'FINISHED_GOOD', 40000, 0, 0, 0, ?)
        `).run(broastedCategoryId).lastInsertRowid);
        const inventory = new InventoryService(db);
        inventory.stockIn({ branchId: 1, productId: shawarmaProductId, quantity: 10, unitCost: 0 });
        inventory.stockIn({ branchId: 1, productId: broastedProductId, quantity: 10, unitCost: 0 });

        const posService = new POSService(db);
        const session = posService.openSession({
            userId: admin.id,
            branchId: 1,
            openingCash: 0,
            stationId: 'ROUTING-TEST'
        });
        const order = posService.createOrder({
            sessionId: session.id,
            orderType: 'TAKEAWAY',
            printNow: false,
            items: [
                { productId: shawarmaProductId, quantity: 2 },
                { productId: broastedProductId, quantity: 1 }
            ]
        }, admin.id);

        assert.equal(db.prepare('SELECT COUNT(*) AS count FROM print_jobs').get().count, 0);
        const jobs = posService.printOrder(order.orderId, ['KOT']);
        assert.equal(jobs.length, 2);

        const shawarmaJob = db.prepare('SELECT content FROM print_jobs WHERE printer_id = ?').get(shawarmaPrinter.id);
        const broastedJob = db.prepare('SELECT content FROM print_jobs WHERE printer_id = ?').get(broastedPrinter.id);
        assert.match(shawarmaJob.content, /شاورما دجاج/);
        assert.match(shawarmaJob.content, /مشترك مع:/);
        assert.doesNotMatch(shawarmaJob.content, /بروستد أربع قطع/);
        assert.match(shawarmaJob.content, /قسم البروستد/);
        assert.match(broastedJob.content, /بروستد أربع قطع/);
        assert.match(broastedJob.content, /مشترك مع:/);
        assert.doesNotMatch(broastedJob.content, /شاورما دجاج/);
        assert.match(broastedJob.content, /قسم الشاورما/);
    } finally {
        db.close();
    }
});

test('thermal receipt presets keep long Arabic orders readable and KOT payloads financial-free', () => {
    const { db, service } = createPrintingService();
    try {
        const admin = db.prepare("SELECT id FROM users WHERE username = 'admin'").get();
        const device58 = service.upsertDeviceBinding({
            deviceKey: 'THERMAL-CONTENT-58',
            workstationName: 'اختبار حراري 58',
            branchId: 1,
            receiptPrinterName: 'Receipt 58',
            receiptPaperWidth: 58,
            kitchenPrinterName: 'Kitchen 58',
            kitchenPaperWidth: 58
        });
        const device80 = service.upsertDeviceBinding({
            deviceKey: 'THERMAL-CONTENT-80',
            workstationName: 'اختبار حراري 80',
            branchId: 1,
            receiptPrinterName: 'Receipt 80',
            receiptPaperWidth: 80
        });

        const longArabicName = 'وجبة شاورما عربية كبيرة جداً مع إضافات خاصة';
        assert.ok(longArabicName.length >= 30);
        const insertProduct = db.prepare(`
            INSERT INTO products (name, sku, type, price, cost, stock_quantity, min_stock_level)
            VALUES (?, ?, 'SERVICE', ?, 0, 0, 0)
        `);
        const productIds = [Number(insertProduct.run(longArabicName, 'THERMAL-LONG-01', 1250000).lastInsertRowid)];
        for (let index = 2; index <= 20; index += 1) {
            const productName = index === 2 ? 'صنف بدون ملاحظة' : `صنف اختبار حراري رقم ${index}`;
            productIds.push(Number(insertProduct.run(productName, `THERMAL-${index}`, 1000 + index).lastInsertRowid));
        }

        const posService = new POSService(db);
        const session = posService.openSession({
            userId: admin.id,
            branchId: 1,
            openingCash: 0,
            stationId: 'THERMAL-CONTENT-58'
        });
        const order = posService.createOrder({
            sessionId: session.id,
            orderType: 'DELIVERY',
            paymentMode: 'PAY_NOW',
            paymentMethod: 'CASH',
            customerName: 'عميل التوصيل',
            customerPhone: '0999000000',
            deliveryPersonName: 'مندوب الاختبار',
            deliveryPhone: '0999000000',
            deliveryAddress: 'دمشق',
            discountType: 'FIXED',
            discountAmount: 50000,
            notes: ['بدون بصل للطلب كامل <عاجل>', 'التسليم سريعاً'],
            printNow: false,
            items: productIds.map((productId, index) => ({
                productId,
                quantity: index === 0 ? 1.5 : 1,
                ...(index === 0 ? { note: 'بدون ثوم + صوص <خاص>' } : {})
            }))
        }, admin.id);
        db.prepare("UPDATE orders SET table_number = 'T-12' WHERE id = ?").run(order.orderId);

        const jobs58 = posService.printOrder(order.orderId, ['RECEIPT', 'KOT'], 'THERMAL-CONTENT-58');
        const receipt58Id = jobs58.find(job => job.type === 'RECEIPT').id;
        const kotId = jobs58.find(job => job.type === 'KOT').id;
        const receipt58 = db.prepare(`
            SELECT j.content, j.payload, t.paper_width, t.system_key
            FROM print_jobs j
            JOIN print_templates t ON t.id = j.template_id
            WHERE j.id = ?
        `).get(receipt58Id);
        const kot = db.prepare('SELECT content, payload FROM print_jobs WHERE id = ?').get(kotId);
        const receiptPayload = JSON.parse(receipt58.payload);
        const kitchenPayload = JSON.parse(kot.payload);
        const storedOrder = db.prepare('SELECT total_amount FROM orders WHERE id = ?').get(order.orderId);

        assert.equal(receipt58.paper_width, 58);
        assert.match(receipt58.system_key, /receipt\.thermal\.58/);
        assert.match(receipt58.content, /width:48mm/);
        assert.match(receipt58.content, new RegExp(longArabicName));
        assert.match(receipt58.content, /1\.5 × 1,250,000/);
        assert.match(receipt58.content, /بدون ثوم \+ صوص &lt;خاص&gt;/);
        assert.match(receipt58.content, /ملاحظات الطلب:/);
        assert.match(receipt58.content, /بدون بصل للطلب كامل &lt;عاجل&gt;/);
        assert.match(receipt58.content, /التسليم سريعاً/);
        assert.match(receipt58.content, /الخصم:/);
        assert.match(receipt58.content, /توصيل/);
        assert.match(receipt58.content, /T-12/);
        assert.equal((receipt58.content.match(/<article/g) || []).length, 20);
        assert.equal((receipt58.content.match(/ملاحظة:/g) || []).length, 1);
        assert.doesNotMatch(receipt58.content, /overflow\s*:\s*hidden|text-overflow|max-height|(?:^|[;"])\s*height:\s*\d/);
        assert.equal(Number(String(receiptPayload.total).replace(/,/g, '')), storedOrder.total_amount);

        assert.match(kot.content, new RegExp(longArabicName));
        assert.match(kot.content, /بدون ثوم \+ صوص &lt;خاص&gt;/);
        assert.match(kot.content, /بدون بصل للطلب كامل &lt;عاجل&gt;/);
        assert.match(kot.content, /التسليم سريعاً/);
        assert.equal((kot.content.match(/<article/g) || []).length, 20);
        assert.doesNotMatch(kot.content, /1,250,000|الخصم|الإجمالي|طريقة الدفع/);
        for (const forbidden of ['subtotal', 'discount', 'service_charge', 'tips', 'tax', 'total', 'payment_status', 'payment_method', 'currency_code', 'receipt_items']) {
            assert.equal(Object.prototype.hasOwnProperty.call(kitchenPayload, forbidden), false, `KOT leaked ${forbidden}`);
        }

        const jobs80 = posService.printOrder(order.orderId, ['RECEIPT'], 'THERMAL-CONTENT-80');
        const receipt80 = db.prepare(`
            SELECT j.content, t.paper_width, t.system_key
            FROM print_jobs j
            JOIN print_templates t ON t.id = j.template_id
            WHERE j.id = ?
        `).get(jobs80[0].id);
        assert.equal(receipt80.paper_width, 80);
        assert.match(receipt80.system_key, /receipt\.thermal\.80/);
        assert.match(receipt80.content, /width:72mm/);
        assert.match(receipt80.content, new RegExp(longArabicName));
        assert.match(receipt80.content, /بدون بصل للطلب كامل &lt;عاجل&gt;/);
        assert.equal((receipt80.content.match(/بدون بصل للطلب كامل/g) || []).length, 1);
        assert.equal(receipt58.content.includes('هاتف: </div>'), false);
        assert.equal(device58.receipt.paper_width, 58);
        assert.equal(device80.receipt.paper_width, 80);
    } finally {
        db.close();
    }
});

test('legacy customized receipts receive persisted order notes without rewriting the template', () => {
    const { db } = createPrintingService();
    try {
        const admin = db.prepare("SELECT id FROM users WHERE username = 'admin'").get();
        const legacyContent = '<div dir="rtl"><b>{{order_number}}</b>{{receipt_items}}<strong>{{total}}</strong></div>';
        db.prepare("UPDATE print_templates SET is_default = 0 WHERE type = 'RECEIPT'").run();
        const templateId = Number(db.prepare(`
            INSERT INTO print_templates (name, type, content, paper_width, is_default, is_active)
            VALUES ('قالب مخصص قديم', 'RECEIPT', ?, 80, 1, 1)
        `).run(legacyContent).lastInsertRowid);

        const printingService = new PrintingService(db);
        printingService.upsertDeviceBinding({
            deviceKey: 'LEGACY-NOTES-80', workstationName: 'اختبار قالب قديم', branchId: 1,
            receiptPrinterName: 'Legacy Receipt 80', receiptPaperWidth: 80
        });
        const productId = Number(db.prepare(`
            INSERT INTO products (name, sku, type, price, cost, stock_quantity, min_stock_level)
            VALUES ('صنف اختبار الملاحظة', 'LEGACY-NOTE-1', 'SERVICE', 1000, 0, 0, 0)
        `).run().lastInsertRowid);
        const posService = new POSService(db);
        const session = posService.openSession({ userId: admin.id, branchId: 1, openingCash: 0, stationId: 'LEGACY-NOTES-80' });
        const order = posService.createOrder({
            sessionId: session.id,
            orderType: 'TAKEAWAY',
            notes: ['ملاحظة طلب لا يجوز إسقاطها <آمن>'],
            printNow: false,
            items: [{ productId, quantity: 1 }]
        }, admin.id);

        const jobs = posService.printOrder(order.orderId, ['RECEIPT'], 'LEGACY-NOTES-80');
        const printed = db.prepare('SELECT content FROM print_jobs WHERE id = ?').get(jobs[0].id);
        const storedTemplate = db.prepare('SELECT content FROM print_templates WHERE id = ?').get(templateId);
        assert.match(printed.content, /ملاحظات الطلب:/);
        assert.match(printed.content, /ملاحظة طلب لا يجوز إسقاطها &lt;آمن&gt;/);
        assert.equal(storedTemplate.content, legacyContent);
    } finally {
        db.close();
    }
});

test('desktop print jobs support failure, retry, and stale-lock recovery', () => {
    const { db, service } = createPrintingService();
    try {
        service.upsertDeviceBinding({
            deviceKey: 'RECOVERY-DEVICE',
            workstationName: 'محطة اختبار الاستعادة',
            branchId: 1,
            receiptPrinterName: 'Mock Windows Printer'
        });
        const job = service.enqueueJob({
            type: 'RECEIPT',
            workstationKey: 'RECOVERY-DEVICE',
            branchId: 1,
            payload: { order_number: 'RECOVERY-1', receipt_items: 'اختبار', total: '1', currency_code: 'ل.س' }
        });

        service.lockLocalJob({ jobId: job.id, deviceKey: 'RECOVERY-DEVICE' });
        service.failLocalJob({ jobId: job.id, deviceKey: 'RECOVERY-DEVICE', errorMessage: 'Mock printer offline' });
        let row = service.getJobStatus(job.id);
        assert.equal(row.status, 'PENDING');
        assert.equal(row.attempts, 1);
        assert.match(row.error_message, /offline/);

        service.lockLocalJob({ jobId: job.id, deviceKey: 'RECOVERY-DEVICE' });
        db.prepare("UPDATE print_jobs SET locked_at = datetime('now', '-120 minutes') WHERE id = ?").run(job.id);
        assert.equal(service.recoverStaleLocks(90).recovered, 1);
        row = service.getJobStatus(job.id);
        assert.equal(row.status, 'PENDING');
        assert.equal(row.locked_by, null);

        service.retryJob(job.id);
        row = service.getJobStatus(job.id);
        assert.equal(row.status, 'PENDING');
        assert.equal(row.attempts, 0);
        assert.equal(row.error_message, null);
    } finally {
        db.close();
    }
});

test('job list limits are bounded and never become unlimited', () => {
    const { db, service } = createPrintingService();
    try {
        const printer = service.createPrinter({
            name: 'Limit Printer', type: 'NETWORK', target: 'KITCHEN',
            ip_address: '127.0.0.8', port: 9100, branch_id: 1, is_active: true, paper_width: 80
        });
        const insert = db.prepare(`
            INSERT INTO print_jobs (id, printer_id, status, type, content, payload, created_at, updated_at)
            VALUES (?, ?, 'SUCCESS', 'RECEIPT', '', '{}', datetime('now'), datetime('now'))
        `);
        db.transaction(() => {
            for (let index = 0; index < 505; index += 1) {
                insert.run(`LIMIT-JOB-${index}`, printer.id);
            }
        })();

        assert.equal(service.listJobs({ limit: 100000 }).items.length, 500);
        assert.equal(service.listJobs({ limit: -1 }).items.length, 1);
        assert.equal(service.listJobs({ limit: 0 }).items.length, 1);
        assert.equal(service.listJobs({ limit: 100000 }).total, 505);
    } finally {
        db.close();
    }
});
