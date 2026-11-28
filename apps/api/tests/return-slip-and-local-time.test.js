const test = require('node:test');
const assert = require('node:assert/strict');

process.env.DMS_DB_PATH = ':memory:';
process.env.TZ = 'Asia/Damascus'; // the computer's own time zone (UTC+3 in this fixture)

const { initDB } = require('../src/database');
const { PrintingService } = require('../src/services/printingService');
const { POSService } = require('../src/services/pos.service');
const { InventoryService } = require('../src/services/inventoryService');

const setup = () => {
    const db = initDB();
    const admin = db.prepare("SELECT id FROM users WHERE username = 'admin'").get();
    const printing = new PrintingService(db);
    const receiptPrinter = printing.createPrinter({
        name: 'Cashier', type: 'NETWORK', target: 'CASHIER', ip_address: '127.0.0.71', port: 9100, branch_id: 1, is_active: true
    });
    printing.createRoute({ scope_type: 'DEFAULT', job_type: 'RECEIPT', branch_id: 1, printer_id: receiptPrinter.id, is_active: true });
    const productId = Number(db.prepare(`
        INSERT INTO products (name, sku, type, price, cost, stock_quantity, min_stock_level)
        VALUES ('شاورما دجاج', 'RET-1', 'FINISHED_GOOD', 25000, 0, 0, 0)
    `).run().lastInsertRowid);
    new InventoryService(db).stockIn({ branchId: 1, productId, quantity: 10, unitCost: 0 });
    const pos = new POSService(db);
    const session = pos.openSession({ userId: admin.id, branchId: 1, openingCash: 0, stationId: 'RET-TEST' });
    return { db, admin, pos, session, productId, receiptPrinter };
};

test('printed receipt shows the computer local time, not UTC', () => {
    const { db, admin, pos, session, productId, receiptPrinter } = setup();
    try {
        const order = pos.createOrder({
            sessionId: session.id, orderType: 'TAKEAWAY', printNow: false,
            items: [{ productId, quantity: 1 }]
        }, admin.id);
        db.prepare("UPDATE orders SET created_at = '2026-10-31 19:15:00' WHERE id = ?").run(order.orderId);
        pos.printOrder(order.orderId, ['RECEIPT']);
        const job = db.prepare('SELECT content FROM print_jobs WHERE printer_id = ? ORDER BY rowid DESC').get(receiptPrinter.id);
        assert.match(job.content, /22:15/);
        assert.doesNotMatch(job.content, /19:15/);
    } finally {
        db.close();
    }
});

test('a return prints a return slip on the receipt printer', async () => {
    const { db, admin, pos, session, productId, receiptPrinter } = setup();
    try {
        const order = pos.createOrder({
            sessionId: session.id, orderType: 'TAKEAWAY', printNow: false,
            items: [{ productId, quantity: 2 }]
        }, admin.id);
        const line = pos.getOrder(order.orderId).lines[0];
        const result = await pos.createReturn({
            orderId: order.orderId, reason: 'خطأ في الطلب', sessionId: session.id,
            items: [{ orderLineId: line.id, quantity: 1 }]
        }, admin.id);

        assert.equal(result.totalRefund, 25000);
        assert.equal(result.printJobs.length, 1);
        assert.deepEqual(result.printErrors, []);
        const job = db.prepare('SELECT content, status, type FROM print_jobs WHERE id = ?').get(result.printJobs[0].id);
        assert.equal(job.type, 'RECEIPT');
        assert.equal(job.status, 'PENDING');
        assert.match(job.content, /إيصال مرتجع/);
        assert.match(job.content, /شاورما دجاج/);
        assert.match(job.content, /خطأ في الطلب/);
        assert.match(job.content, /25,000/);
        assert.equal(db.prepare('SELECT printer_id FROM print_jobs WHERE id = ?').get(result.printJobs[0].id).printer_id, receiptPrinter.id);
    } finally {
        db.close();
    }
});

test('closing a POS session queues a complete Z report with reconciliation amounts', async () => {
    const { db, admin, pos, session, productId, receiptPrinter } = setup();
    try {
        pos.createOrder({
            sessionId: session.id,
            orderType: 'TAKEAWAY',
            paymentMode: 'PAY_NOW',
            paymentMethod: 'CASH',
            printNow: false,
            items: [{ productId, quantity: 1 }]
        }, admin.id);

        const result = await pos.closeSession({
            sessionId: session.id,
            closingCash: 25000,
            notes: 'إغلاق الوردية التجريبي',
            userId: admin.id
        });

        assert.equal(result.printErrors.length, 0);
        assert.equal(result.printJobs.length, 1);
        const report = db.prepare('SELECT type, content, payload, printer_id FROM print_jobs WHERE id = ?')
            .get(result.printJobs[0].id);
        const payload = JSON.parse(report.payload);
        assert.equal(report.type, 'REPORT');
        assert.equal(report.printer_id, receiptPrinter.id);
        assert.equal(payload.orders_count, 1);
        assert.equal(payload.total_sales, '25000.00');
        assert.equal(payload.opening_cash, '0.00');
        assert.equal(payload.expected_cash, '25000.00');
        assert.equal(payload.actual_cash, '25000.00');
        assert.equal(payload.cash_difference, '0.00');
        assert.match(report.content, /تقرير الإغلاق اليومي Z/);
        assert.match(report.content, /النقد المتوقع: 25000\.00/);
        assert.match(report.content, /إغلاق الوردية التجريبي/);
    } finally {
        db.close();
    }
});
