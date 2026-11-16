const test = require('node:test');
const assert = require('node:assert/strict');

process.env.DMS_DB_PATH = ':memory:';

const { initDB } = require('../src/database');
const { POSService } = require('../src/services/pos.service');
const { InventoryService } = require('../src/services/inventoryService');
const { ReportingService } = require('../src/services/reportingService');

test('sales reports include same-day sales and deduct returns as separate activity', async () => {
    const db = initDB();
    const admin = db.prepare("SELECT id FROM users WHERE username = 'admin'").get();
    const inventory = new InventoryService(db);
    const pos = new POSService(db);
    const reporting = new ReportingService(db);

    const productId = Number(db.prepare(`
        INSERT INTO products (name, sku, type, price, cost, stock_quantity, min_stock_level)
        VALUES ('وجبة اختبار التقارير', 'REPORT-1', 'FINISHED_GOOD', 10, 3, 0, 0)
    `).run().lastInsertRowid);
    inventory.stockIn({ branchId: 1, productId, quantity: 10, unitCost: 3, referenceId: 'REPORT-STOCK' });

    const session = pos.openSession({
        userId: admin.id,
        branchId: 1,
        openingCash: 0,
        stationId: 'report-station'
    });
    const sale = pos.createOrder({
        sessionId: session.id,
        items: [{ productId, quantity: 2 }],
        paymentMethod: 'CASH'
    }, admin.id);
    const line = db.prepare('SELECT id FROM order_lines WHERE order_id = ?').get(sale.orderId);

    const returned = await pos.createReturn({
        orderId: sale.orderId,
        sessionId: session.id,
        reason: 'إرجاع جزئي للاختبار',
        items: [{ orderLineId: line.id, quantity: 1 }]
    }, admin.id);

    const activityDate = db.prepare(
        "SELECT date FROM journal_entries WHERE source_type = 'POS_SALES' AND source_id = ?"
    ).get(sale.orderId).date;
    const activityDay = String(activityDate).slice(0, 10);

    const range = {
        startDate: `${activityDay}T00:00:00.000Z`,
        endDate: `${activityDay}T23:59:59.999Z`
    };
    const byItem = reporting.getSalesReport({ ...range, groupBy: 'item' });
    const item = byItem.items.find((row) => Number(row.key) === productId);
    assert.ok(item);
    assert.equal(item.quantity, 1);
    assert.equal(item.revenue, 10);
    assert.equal(item.cost, 3);

    const byPayment = reporting.getSalesReport({ ...range, groupBy: 'payment' });
    const cash = byPayment.items.find((row) => row.key === 'CASH');
    assert.ok(cash);
    assert.equal(cash.revenue, 10);
    assert.equal(cash.orders, 1);

    const dashboard = reporting.getDashboardStats(range.startDate, range.endDate);
    assert.equal(dashboard.totalSales, 10);
    assert.equal(dashboard.totalCOGS, 3);
    assert.equal(dashboard.grossMargin, 7);
    const daily = reporting.getDailySales(range.startDate, range.endDate);
    assert.equal(daily.length, 1);
    assert.equal(daily.reduce((sum, row) => sum + row.revenue, 0), 10);

    const transactions = reporting.getSalesTransactions({
        ...range,
        groupBy: 'item',
        key: String(productId)
    });
    assert.deepEqual(transactions.items.map((row) => row.total_price).sort((a, b) => a - b), [-10, 20]);

    const sessions = reporting.getSessionsReport(range);
    assert.ok(sessions.items.some((row) => row.session_id === session.id));

    const sessionReport = reporting.getSessionReport({ sessionId: session.id });
    assert.equal(sessionReport.summary.session_id, session.id);
    assert.equal(sessionReport.orders.length, 1);
    assert.equal(sessionReport.returns.length, 1);
    assert.equal(sessionReport.products.length, 1);
    assert.equal(sessionReport.products[0].sold_quantity, 2);
    assert.equal(sessionReport.products[0].returned_quantity, 1);
    assert.equal(sessionReport.products[0].net_quantity, 1);
    assert.equal(sessionReport.products[0].net_sales, 10);

    db.close();
});
