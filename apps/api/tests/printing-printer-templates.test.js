const test = require('node:test');
const assert = require('node:assert/strict');

process.env.DMS_DB_PATH = ':memory:';

const { initDB } = require('../src/database');
const { PrintingService } = require('../src/services/printingService');

const createService = () => {
    const db = initDB();
    return { db, service: new PrintingService(db) };
};

const createReceiptTemplate = (service, marker) => service.createTemplate({
    name: `إيصال ${marker}`,
    type: 'RECEIPT',
    content: `${marker} {{order_number}}`,
    is_active: true
});

const createKotTemplate = (service, marker) => service.createTemplate({
    name: `مطبخ ${marker}`,
    type: 'KOT',
    content: `${marker} {{order_number}}`,
    is_active: true
});

const createReceiptTemplateWithWidth = (service, marker, paperWidth) => service.createTemplate({
    name: `إيصال ${marker}`,
    type: 'RECEIPT',
    content: `${marker} {{order_number}}`,
    paper_width: paperWidth,
    is_active: true
});

const createNetworkPrinter = (service, name, paperWidth = 80) => service.createPrinter({
    name, type: 'NETWORK', target: 'CASHIER',
    ip_address: '127.0.0.50', port: 9100, branch_id: 1,
    is_active: true, paper_width: paperWidth
});

test('each printer keeps its own template and route templates still win', () => {
    const { db, service } = createService();
    try {
        const templateA = createReceiptTemplate(service, 'TEMPLATE-A');
        const templateB = createReceiptTemplate(service, 'TEMPLATE-B');
        const routeTemplate = createReceiptTemplate(service, 'TEMPLATE-ROUTE');

        const bindingA = service.upsertDeviceBinding({
            deviceKey: 'TPL-A', workstationName: 'كاشير أ', branchId: 1,
            receiptPrinterName: 'Printer A', receiptPaperWidth: 80,
            receiptTemplateId: templateA.id
        });
        const bindingB = service.upsertDeviceBinding({
            deviceKey: 'TPL-B', workstationName: 'كاشير ب', branchId: 1,
            receiptPrinterName: 'Printer B', receiptPaperWidth: 80,
            receiptTemplateId: templateB.id
        });

        const printerA = db.prepare('SELECT receipt_template_id FROM printers WHERE id = ?').get(bindingA.receipt.id);
        const printerB = db.prepare('SELECT receipt_template_id FROM printers WHERE id = ?').get(bindingB.receipt.id);
        assert.equal(printerA.receipt_template_id, templateA.id);
        assert.equal(printerB.receipt_template_id, templateB.id);

        const jobA = service.enqueueJob({
            type: 'RECEIPT', workstationKey: 'TPL-A', branchId: 1,
            payload: { order_number: 'ONE' }
        });
        const jobB = service.enqueueJob({
            type: 'RECEIPT', workstationKey: 'TPL-B', branchId: 1,
            payload: { order_number: 'TWO' }
        });
        assert.equal(service.getJobStatus(jobA.id).template_id, templateA.id);
        assert.match(service.getJobStatus(jobA.id).content, /TEMPLATE-A/);
        assert.match(service.getJobStatus(jobB.id).content, /TEMPLATE-B/);

        // An explicit route template overrides the printer-level template.
        const workstationRoute = service.listRoutes().find(route =>
            route.scope_type === 'WORKSTATION' && route.scope_value === 'TPL-A' && route.job_type === 'RECEIPT'
        );
        assert.ok(workstationRoute);
        service.updateRoute(workstationRoute.id, { template_id: routeTemplate.id });
        const routedJob = service.enqueueJob({
            type: 'RECEIPT', workstationKey: 'TPL-A', branchId: 1,
            payload: { order_number: 'THREE' }
        });
        assert.equal(service.getJobStatus(routedJob.id).template_id, routeTemplate.id);
        assert.match(service.getJobStatus(routedJob.id).content, /TEMPLATE-ROUTE/);
    } finally {
        db.close();
    }
});

test('multiple kitchen printers print the same order with their own templates', () => {
    const { db, service } = createService();
    try {
        const grillCategory = Number(db.prepare("INSERT INTO categories (name, is_active) VALUES ('مشويات', 1)").run().lastInsertRowid);
        const drinksCategory = Number(db.prepare("INSERT INTO categories (name, is_active) VALUES ('مشروبات', 1)").run().lastInsertRowid);
        const grillTemplate = createKotTemplate(service, 'GRILL-TPL');
        const barTemplate = createKotTemplate(service, 'BAR-TPL');

        const grillPrinter = service.createPrinter({
            name: 'Grill Printer', type: 'NETWORK', target: 'KITCHEN',
            ip_address: '127.0.0.10', port: 9100, branch_id: 1, is_active: true,
            paper_width: 80, kot_template_id: grillTemplate.id
        });
        const barPrinter = service.createPrinter({
            name: 'Bar Printer', type: 'NETWORK', target: 'BAR',
            ip_address: '127.0.0.11', port: 9100, branch_id: 1, is_active: true,
            paper_width: 80, kot_template_id: barTemplate.id
        });
        service.createRoute({
            scope_type: 'CATEGORY', scope_value: String(grillCategory), job_type: 'KOT',
            branch_id: 1, printer_id: grillPrinter.id, is_active: true
        });
        service.createRoute({
            scope_type: 'CATEGORY', scope_value: String(drinksCategory), job_type: 'KOT',
            branch_id: 1, printer_id: barPrinter.id, is_active: true
        });

        const grillJob = service.enqueueJob({
            type: 'KOT', branchId: 1, categoryIds: [grillCategory],
            payload: { order_number: 'SPLIT-1', kitchen_items: 'كباب' }
        });
        const barJob = service.enqueueJob({
            type: 'KOT', branchId: 1, categoryIds: [drinksCategory],
            payload: { order_number: 'SPLIT-2', kitchen_items: 'عصير' }
        });

        assert.equal(service.getJobStatus(grillJob.id).printer_id, grillPrinter.id);
        assert.equal(service.getJobStatus(barJob.id).printer_id, barPrinter.id);
        assert.match(service.getJobStatus(grillJob.id).content, /GRILL-TPL/);
        assert.match(service.getJobStatus(barJob.id).content, /BAR-TPL/);
    } finally {
        db.close();
    }
});

test('a printer rejects a template of the wrong document type or an inactive template', () => {
    const { db, service } = createService();
    try {
        const kotTemplate = createKotTemplate(service, 'KOT-ONLY');
        assert.throws(() => service.createPrinter({
            name: 'Wrong Type', type: 'NETWORK', target: 'CASHIER',
            ip_address: '127.0.0.40', port: 9100, branch_id: 1, is_active: true,
            receipt_template_id: kotTemplate.id
        }), /نوع القالب لا يطابق/);

        const receiptTemplate = createReceiptTemplate(service, 'RECEIPT-ONLY');
        assert.throws(() => service.createPrinter({
            name: 'Wrong Type 2', type: 'NETWORK', target: 'CASHIER',
            ip_address: '127.0.0.41', port: 9100, branch_id: 1, is_active: true,
            kot_template_id: receiptTemplate.id
        }), /نوع القالب لا يطابق/);
    } finally {
        db.close();
    }
});

test('a template linked to an active printer cannot be disabled until unlinked', () => {
    const { db, service } = createService();
    try {
        const template = createReceiptTemplate(service, 'BOUND');
        const binding = service.upsertDeviceBinding({
            deviceKey: 'BOUND-DEV', workstationName: 'كاشير', branchId: 1,
            receiptPrinterName: 'Bound Printer', receiptPaperWidth: 80,
            receiptTemplateId: template.id
        });
        assert.throws(() => service.deleteTemplate(template.id), /مرتبط بطابعة|أزل الربط/);

        service.updatePrinter(binding.receipt.id, { receipt_template_id: null });
        service.deleteTemplate(template.id);
        const disabled = db.prepare('SELECT is_active FROM print_templates WHERE id = ?').get(template.id);
        assert.equal(disabled.is_active, 0);
    } finally {
        db.close();
    }
});

test('a printer refuses a template whose paper width differs from its paper', () => {
    const { db, service } = createService();
    try {
        const template58 = createReceiptTemplateWithWidth(service, 'W58', 58);
        const template80 = createReceiptTemplateWithWidth(service, 'W80', 80);

        assert.throws(() => service.createPrinter({
            name: 'Mismatch 1', type: 'NETWORK', target: 'CASHIER',
            ip_address: '127.0.0.60', port: 9100, branch_id: 1, is_active: true,
            paper_width: 80, receipt_template_id: template58.id
        }), /عرض ورق القالب/);

        assert.throws(() => service.createPrinter({
            name: 'Mismatch 2', type: 'NETWORK', target: 'CASHIER',
            ip_address: '127.0.0.61', port: 9100, branch_id: 1, is_active: true,
            paper_width: 58, receipt_template_id: template80.id
        }), /عرض ورق القالب/);

        const printer = createNetworkPrinter(service, 'Width Guard');
        service.updatePrinter(printer.id, { receipt_template_id: template80.id });
        // Changing the paper of a printer that already carries a template must
        // not silently create a mismatched binding.
        assert.throws(() => service.updatePrinter(printer.id, { paper_width: 58 }), /عرض ورق القالب/);
    } finally {
        db.close();
    }
});

test('a route refuses a template whose paper width differs from its printer', () => {
    const { db, service } = createService();
    try {
        const printer = createNetworkPrinter(service, 'Route Width Guard', 80);
        const template58 = createReceiptTemplateWithWidth(service, 'ROUTE-W58', 58);
        assert.throws(() => service.createRoute({
            scope_type: 'DEFAULT', job_type: 'RECEIPT', branch_id: 1,
            printer_id: printer.id, template_id: template58.id, is_active: true
        }), /عرض ورق القالب/);

        const printer58 = createNetworkPrinter(service, 'Route Width Guard 58', 58);
        const template80 = createReceiptTemplateWithWidth(service, 'ROUTE-W80', 80);
        const route = service.createRoute({
            scope_type: 'DEFAULT', job_type: 'RECEIPT', branch_id: 1,
            printer_id: printer58.id, is_active: true
        });
        assert.throws(() => service.updateRoute(route.id, { template_id: template80.id }), /عرض ورق القالب/);
    } finally {
        db.close();
    }
});

test('an explicit job template is rejected when its paper width does not match', () => {
    const { db, service } = createService();
    try {
        const printer = createNetworkPrinter(service, 'Job Width Guard', 80);
        const template58 = createReceiptTemplateWithWidth(service, 'JOB-W58', 58);
        assert.throws(() => service.enqueueDirectJob({
            printerId: printer.id,
            type: 'RECEIPT',
            payload: { order_number: 'WIDTH-JOB' },
            templateId: template58.id
        }), /عرض الورق/);
    } finally {
        db.close();
    }
});

test('route scope types and values are validated and stale values are cleared', () => {
    const { db, service } = createService();
    try {
        const printer = createNetworkPrinter(service, 'Scope Guard');
        const base = {
            job_type: 'KOT', branch_id: 1, printer_id: printer.id, is_active: true
        };

        assert.throws(() => service.createRoute({ ...base, scope_type: 'BOGUS' }), /نطاق مسار الطباعة غير صالح/);
        assert.throws(() => service.createRoute({ ...base, scope_type: 'CATEGORY', scope_value: '' }), /قيمة نطاق مسار الطباعة مطلوبة/);
        assert.throws(() => service.createRoute({ ...base, scope_type: 'CATEGORY', scope_value: 'abc' }), /معرّف فئة صالح/);
        assert.throws(() => service.createRoute({ ...base, scope_type: 'CATEGORY', scope_value: '999999' }), /الفئة المحددة.*غير موجودة/);
        assert.throws(() => service.createRoute({ ...base, scope_type: 'REPORT', scope_value: 'Z_REPORT' }), /نطاق التقرير مخصص/);

        const categoryId = Number(db.prepare("INSERT INTO categories (name, is_active) VALUES ('قسم التحقق', 1)").run().lastInsertRowid);
        const route = service.createRoute({
            ...base,
            scope_type: 'CATEGORY',
            scope_value: String(categoryId)
        });
        assert.equal(route.scope_value, String(categoryId));

        // DEFAULT ignores/clears any value instead of keeping the old category.
        service.updateRoute(route.id, { scope_type: 'DEFAULT', scope_value: '' });
        assert.deepEqual(
            db.prepare('SELECT scope_type, scope_value FROM printer_routes WHERE id = ?').get(route.id),
            { scope_type: 'DEFAULT', scope_value: null }
        );

        // Switching scope without a new value must fail, never reuse the old one.
        assert.throws(() => service.updateRoute(route.id, { scope_type: 'STATION' }), /قيمة نطاق مسار الطباعة مطلوبة/);
        service.updateRoute(route.id, { scope_type: 'STATION', scope_value: 'kitchen' });
        assert.equal(
            db.prepare('SELECT scope_value FROM printer_routes WHERE id = ?').get(route.id).scope_value,
            'KITCHEN'
        );

        const defaultWithValue = service.createRoute({
            job_type: 'RECEIPT', branch_id: 1, printer_id: printer.id, is_active: true,
            scope_type: 'DEFAULT', scope_value: '999'
        });
        assert.equal(defaultWithValue.scope_value, null);
    } finally {
        db.close();
    }
});

