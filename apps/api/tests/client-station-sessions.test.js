const test = require('node:test');
const assert = require('node:assert/strict');

process.env.DMS_DB_PATH = ':memory:';

const { initDB } = require('../src/database');
const { POSService } = require('../src/services/pos.service');
const { InventoryService } = require('../src/services/inventoryService');

test('Client station can open its own session isolated from Manager/Host station with full drawer report', async () => {
    const db = initDB();
    const admin = db.prepare("SELECT id FROM users WHERE username = 'admin'").get();
    const inventory = new InventoryService(db);
    const pos = new POSService(db);

    const productId = Number(db.prepare(`
        INSERT INTO products (name, sku, type, price, cost, stock_quantity, min_stock_level)
        VALUES ('Shawarma Meal', 'MEAL-1', 'FINISHED_GOOD', 15000, 8000, 0, 0)
    `).run().lastInsertRowid);
    inventory.stockIn({ branchId: 1, productId, quantity: 100, unitCost: 8000, referenceId: 'INIT-MEAL' });

    // 1. Manager on Host station opens session 1
    const sessionManager = pos.openSession({
        userId: admin.id,
        branchId: 1,
        openingCash: 50000,
        stationId: 'STATION-HOST'
    });
    assert.ok(sessionManager.id);

    // 2. Client on Station B queries for active session with strictStation = true
    const activeClient = pos.getActiveSession(admin.id, 'STATION-CLIENT', true);
    assert.equal(activeClient, null, 'Client station must NOT inherit Host session; it must see null so it can open its own session');

    // 3. Client opens its OWN session with its own opening cash
    const sessionClient = pos.openSession({
        userId: admin.id,
        branchId: 1,
        openingCash: 20000,
        stationId: 'STATION-CLIENT'
    });
    assert.ok(sessionClient.id);
    assert.notEqual(sessionClient.id, sessionManager.id, 'Client session must be separate from Host session');

    // 4. Host places an order on Session Manager
    const orderManager = pos.createOrder({
        sessionId: sessionManager.id,
        items: [{ productId, quantity: 2 }],
        paymentMethod: 'CASH'
    }, admin.id);

    // 5. Client places an order on Session Client
    const orderClient = pos.createOrder({
        sessionId: sessionClient.id,
        items: [{ productId, quantity: 1 }],
        paymentMethod: 'CASH'
    }, admin.id);

    // Record cash in and cash out on Client's session
    await pos.cashIn({ sessionId: sessionClient.id, amount: 5000, reason: 'Small Change', method: 'CASH' }, admin.id);
    await pos.cashOut({ sessionId: sessionClient.id, amount: 2000, reason: 'Bread purchase', method: 'CASH' }, admin.id);

    // 6. Check Client session stats & full drawer report
    const clientStats = pos.getSessionStats(sessionClient.id);
    assert.equal(clientStats.openingCash, 20000);
    assert.equal(clientStats.cashPayments, 15000); // 1 meal = 15,000
    assert.equal(clientStats.cashIn, 5000);
    assert.equal(clientStats.cashOut, 2000);
    // Expected Cash = 20,000 (opening) + 15,000 (cash sales) + 5,000 (cash in) - 2,000 (cash out) = 38,000
    assert.equal(clientStats.expectedCash, 38000);
    assert.equal(clientStats.sessionInfo.station_id, 'STATION-CLIENT');
    assert.equal(clientStats.cashMovements.length, 2);

    // 7. Check Manager session stats
    const managerStats = pos.getSessionStats(sessionManager.id);
    assert.equal(managerStats.openingCash, 50000);
    assert.equal(managerStats.cashPayments, 30000); // 2 meals = 30,000
    assert.equal(managerStats.expectedCash, 80000);

    // 8. Client closes session with 38,000 cash counted
    const clientClose = await pos.closeSession({
        sessionId: sessionClient.id,
        closingCash: 38000,
        userId: admin.id
    });
    assert.equal(clientClose.cashDifference, 0);

    // Verify Manager session is still OPEN
    const hostActive = pos.getActiveSession(admin.id, 'STATION-HOST', true);
    assert.equal(hostActive.id, sessionManager.id);
    assert.equal(hostActive.status, 'OPEN');

    db.close();
});
