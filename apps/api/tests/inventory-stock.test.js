const test = require('node:test');
const assert = require('node:assert/strict');

process.env.DMS_DB_PATH = ':memory:';

const { initDB } = require('../src/database');
const { InventoryService } = require('../src/services/inventoryService');
const { POSService } = require('../src/services/pos.service');

const createDb = () => {
    const db = initDB();
    const admin = db.prepare('SELECT id FROM users WHERE username = ?').get('admin');
    return { db, admin };
};

const createProduct = (db, name, sku, type = 'RAW_MATERIAL', cost = 0, price = 0) => {
    return Number(db.prepare(`
        INSERT INTO products (name, sku, type, price, cost, stock_quantity, min_stock_level)
        VALUES (?, ?, ?, ?, ?, 0, 0)
    `).run(name, sku, type, price, cost).lastInsertRowid);
};

test('stockIn creates stock row, WAC, and movement', () => {
    const { db } = createDb();
    const service = new InventoryService(db);
    const productId = createProduct(db, 'Flour', 'INV-FLOUR-1');

    service.stockIn({ branchId: 1, productId, quantity: 10, unitCost: 5, referenceId: 'PO-1' });

    const level = service.getStockLevel({ branchId: 1, productId });
    assert.equal(level.quantityOnHand, 10);
    assert.equal(level.averageCost, 5);
    const movement = db.prepare("SELECT type, quantity, unit_cost FROM inventory_movements WHERE reference_id = 'PO-1'").get();
    assert.equal(movement.type, 'IN');
    assert.equal(movement.quantity, 10);
    assert.equal(movement.unit_cost, 5);
    db.close();
});

test('weighted average cost updates on stockIn', () => {
    const { db } = createDb();
    const service = new InventoryService(db);
    const productId = createProduct(db, 'Sugar', 'INV-SUGAR-1');

    service.stockIn({ branchId: 1, productId, quantity: 10, unitCost: 5, referenceId: 'PO-1' });
    service.stockIn({ branchId: 1, productId, quantity: 10, unitCost: 7, referenceId: 'PO-2' });

    const level = service.getStockLevel({ branchId: 1, productId });
    assert.equal(level.quantityOnHand, 20);
    assert.equal(level.averageCost, 6);
    db.close();
});

test('stockOut reduces quantity, preserves WAC, and returns issued cost', () => {
    const { db } = createDb();
    const service = new InventoryService(db);
    const productId = createProduct(db, 'Milk', 'INV-MILK-1');

    service.stockIn({ branchId: 1, productId, quantity: 20, unitCost: 6, referenceId: 'PO-1' });
    const out = service.stockOut({ branchId: 1, productId, quantity: 5, type: 'SALE', referenceId: 'ORD-1' });

    const level = service.getStockLevel({ branchId: 1, productId });
    assert.equal(level.quantityOnHand, 15);
    assert.equal(level.averageCost, 6);
    assert.equal(out.issuedCost, 30);
    db.close();
});

test('negative stock is blocked by default without creating movement', () => {
    const { db } = createDb();
    const service = new InventoryService(db);
    const productId = createProduct(db, 'Beans', 'INV-BEANS-1');

    service.stockIn({ branchId: 1, productId, quantity: 3, unitCost: 2, referenceId: 'PO-1' });
    assert.throws(
        () => service.stockOut({ branchId: 1, productId, quantity: 5, type: 'SALE', referenceId: 'ORD-1' }),
        /Insufficient stock/
    );

    const level = service.getStockLevel({ branchId: 1, productId });
    assert.equal(level.quantityOnHand, 3);
    const saleMovements = db.prepare("SELECT count(*) as count FROM inventory_movements WHERE type = 'SALE'").get();
    assert.equal(saleMovements.count, 0);
    db.close();
});

test('negative stock can be allowed explicitly', () => {
    const { db } = createDb();
    const service = new InventoryService(db);
    const productId = createProduct(db, 'Cups', 'INV-CUPS-1');

    service.stockIn({ branchId: 1, productId, quantity: 3, unitCost: 1, referenceId: 'PO-1' });
    service.stockOut({ branchId: 1, productId, quantity: 5, type: 'SALE', referenceId: 'ORD-1', allowNegativeStock: true });

    const level = service.getStockLevel({ branchId: 1, productId });
    assert.equal(level.quantityOnHand, -2);
    const saleMovements = db.prepare("SELECT count(*) as count FROM inventory_movements WHERE type = 'SALE'").get();
    assert.equal(saleMovements.count, 1);
    db.close();
});

test('transfer creates out and in movements with same reference and WAC', () => {
    const { db } = createDb();
    const service = new InventoryService(db);
    const productId = createProduct(db, 'Rice', 'INV-RICE-1');
    const branch2 = Number(db.prepare('INSERT INTO branches (name, settings) VALUES (?, ?)').run('Second Branch', '{}').lastInsertRowid);

    service.stockIn({ branchId: 1, productId, quantity: 10, unitCost: 4, referenceId: 'PO-1' });
    const transfer = service.transferStock({
        fromBranchId: 1,
        toBranchId: branch2,
        items: [{ productId, quantity: 4 }],
        reason: 'Branch transfer',
        referenceId: 'TR-1'
    });

    assert.equal(transfer.reference_id, 'TR-1');
    assert.equal(service.getStockLevel({ branchId: 1, productId }).quantityOnHand, 6);
    const destination = service.getStockLevel({ branchId: branch2, productId });
    assert.equal(destination.quantityOnHand, 4);
    assert.equal(destination.averageCost, 4);
    const movementCount = db.prepare("SELECT count(*) as count FROM inventory_movements WHERE reference_id = 'TR-1'").get();
    assert.equal(movementCount.count, 2);
    db.close();
});

test('transfer to same branch is rejected', () => {
    const { db } = createDb();
    const service = new InventoryService(db);
    const productId = createProduct(db, 'Oil', 'INV-OIL-1');

    service.stockIn({ branchId: 1, productId, quantity: 10, unitCost: 4, referenceId: 'PO-1' });
    assert.throws(
        () => service.transferStock({
            fromBranchId: 1,
            toBranchId: 1,
            items: [{ productId, quantity: 1 }],
            reason: 'Invalid transfer'
        }),
        /different source and destination/
    );
    db.close();
});

test('recipe consumption deducts components and returns component COGS', () => {
    const { db } = createDb();
    const service = new InventoryService(db);
    const doughId = createProduct(db, 'Dough', 'INV-DOUGH-1');
    const cheeseId = createProduct(db, 'Cheese', 'INV-CHEESE-1');
    const pizzaId = createProduct(db, 'Pizza', 'INV-PIZZA-1', 'FINISHED_GOOD', 0, 12);

    db.prepare('INSERT INTO recipes (product_id, ingredient_id, quantity, waste_percent) VALUES (?, ?, ?, ?)').run(pizzaId, doughId, 1, 0);
    db.prepare('INSERT INTO recipes (product_id, ingredient_id, quantity, waste_percent) VALUES (?, ?, ?, ?)').run(pizzaId, cheeseId, 0.2, 0);
    service.stockIn({ branchId: 1, productId: doughId, quantity: 10, unitCost: 1, referenceId: 'PO-DOUGH' });
    service.stockIn({ branchId: 1, productId: cheeseId, quantity: 5, unitCost: 10, referenceId: 'PO-CHEESE' });

    const result = service.consumeRecipe({ branchId: 1, productId: pizzaId, quantity: 2, referenceId: 'ORD-PIZZA' });

    assert.equal(service.getStockLevel({ branchId: 1, productId: doughId }).quantityOnHand, 8);
    assert.equal(service.getStockLevel({ branchId: 1, productId: cheeseId }).quantityOnHand, 4.6);
    assert.equal(result.totalCost, 6);
    const movementCount = db.prepare("SELECT count(*) as count FROM inventory_movements WHERE type = 'RECIPE_CONSUMPTION'").get();
    assert.equal(movementCount.count, 2);
    db.close();
});

test('returnStock restores non-recipe stock and creates RETURN movement', () => {
    const { db } = createDb();
    const service = new InventoryService(db);
    const productId = createProduct(db, 'Juice', 'INV-JUICE-1');

    service.stockIn({ branchId: 1, productId, quantity: 10, unitCost: 4, referenceId: 'PO-1' });
    service.stockOut({ branchId: 1, productId, quantity: 3, type: 'SALE', referenceId: 'ORD-1' });
    service.returnStock({ branchId: 1, productId, quantity: 1, unitCost: 4, referenceId: 'RET-1' });

    assert.equal(service.getStockLevel({ branchId: 1, productId }).quantityOnHand, 8);
    const movement = db.prepare("SELECT type, quantity FROM inventory_movements WHERE reference_id = 'RET-1'").get();
    assert.equal(movement.type, 'RETURN');
    assert.equal(movement.quantity, 1);
    db.close();
});

test('rebuildStockSnapshot recalculates stock from movements', () => {
    const { db } = createDb();
    const service = new InventoryService(db);
    const productId = createProduct(db, 'Water', 'INV-WATER-1');

    service.stockIn({ branchId: 1, productId, quantity: 10, unitCost: 2, referenceId: 'PO-1' });
    service.stockOut({ branchId: 1, productId, quantity: 4, type: 'SALE', referenceId: 'ORD-1' });
    db.prepare('UPDATE inventory_stock SET quantity_on_hand = 999 WHERE product_id = ?').run(productId);

    const result = service.rebuildStockSnapshot();

    assert.ok(result.rebuiltRows >= 1);
    assert.equal(service.getStockLevel({ branchId: 1, productId }).quantityOnHand, 6);
    assert.equal(service.getStockLevel({ branchId: 1, productId }).averageCost, 2);
    db.close();
});

test('POS order rolls back order, movement, and stock when accounting fails', () => {
    const { db, admin } = createDb();
    const inventoryService = new InventoryService(db);
    const posService = new POSService(db);
    const productId = createProduct(db, 'Rollback Item', 'INV-ROLLBACK-1', 'FINISHED_GOOD', 2, 5);

    inventoryService.stockIn({ branchId: 1, productId, quantity: 10, unitCost: 2, referenceId: 'PO-ROLLBACK' });
    const accounting = JSON.parse(db.prepare("SELECT value FROM settings WHERE key = 'accounting'").get().value);
    accounting.chartOfAccountsMapping.revenue = '9999';
    db.prepare("UPDATE settings SET value = ? WHERE key = 'accounting'").run(JSON.stringify(accounting));

    const session = posService.openSession({ userId: admin.id, branchId: 1, openingCash: 0 });
    assert.throws(
        () => posService.createOrder({
            sessionId: session.id,
            items: [{ productId, quantity: 2 }]
        }, admin.id),
        /Account not found/
    );

    assert.equal(db.prepare('SELECT count(*) as count FROM orders').get().count, 0);
    assert.equal(db.prepare("SELECT count(*) as count FROM inventory_movements WHERE type = 'SALE'").get().count, 0);
    assert.equal(inventoryService.getStockLevel({ branchId: 1, productId }).quantityOnHand, 10);
    db.close();
});

test('adjustStock and transferStock are idempotent with clientOperationUuid and reject conflicting payload reuse', () => {
    const { db, admin } = createDb();
    const { randomUUID } = require('node:crypto');
    const service = new InventoryService(db);
    const productId = createProduct(db, 'Sugar Box', 'INV-IDEMP-1');
    const branch2 = Number(db.prepare('INSERT INTO branches (name, settings) VALUES (?, ?)').run('Second Branch', '{}').lastInsertRowid);

    service.stockIn({ branchId: 1, productId, quantity: 20, unitCost: 10, referenceId: 'PO-IDEMP' });

    const adjUuid = randomUUID();
    const adj1 = service.adjustStock({
        branchId: 1,
        productId,
        quantityDelta: -3,
        reason: 'Damaged stock',
        createdBy: admin.id,
        clientOperationUuid: adjUuid
    });
    const adj2 = service.adjustStock({
        branchId: 1,
        productId,
        quantityDelta: -3,
        reason: 'Damaged stock',
        createdBy: admin.id,
        clientOperationUuid: adjUuid
    });
    assert.equal(adj2.idempotent, true);
    assert.equal(adj2.movementId, adj1.movementId);
    assert.equal(service.getStockLevel({ branchId: 1, productId }).quantityOnHand, 17);

    assert.throws(() => service.adjustStock({
        branchId: 1,
        productId,
        quantityDelta: -5,
        reason: 'Damaged stock',
        createdBy: admin.id,
        clientOperationUuid: adjUuid
    }), (err) => err && err.code === 'IDEMPOTENCY_CONFLICT');

    const trUuid = randomUUID();
    const tr1 = service.transferStock({
        fromBranchId: 1,
        toBranchId: branch2,
        items: [{ productId, quantity: 4 }],
        reason: 'Daily restock',
        createdBy: admin.id,
        clientOperationUuid: trUuid
    });
    const tr2 = service.transferStock({
        fromBranchId: 1,
        toBranchId: branch2,
        items: [{ productId, quantity: 4 }],
        reason: 'Daily restock',
        createdBy: admin.id,
        clientOperationUuid: trUuid
    });
    assert.equal(tr2.idempotent, true);
    assert.equal(tr2.reference_id, tr1.reference_id);
    assert.equal(service.getStockLevel({ branchId: 1, productId }).quantityOnHand, 13);
    assert.equal(service.getStockLevel({ branchId: branch2, productId }).quantityOnHand, 4);

    assert.throws(() => service.transferStock({
        fromBranchId: 1,
        toBranchId: branch2,
        items: [{ productId, quantity: 8 }],
        reason: 'Daily restock',
        createdBy: admin.id,
        clientOperationUuid: trUuid
    }), (err) => err && err.code === 'IDEMPOTENCY_CONFLICT');

    db.close();
});

test('1.4.22: processReturn uses exact order_line_inventory_allocations, respects branch/cap, and throws INVENTORY_LINEAGE_REVIEW_REQUIRED when historical cost is missing', () => {
    const { db, admin } = createDb();
    const { randomUUID } = require('node:crypto');
    const inventoryService = new InventoryService(db);
    const posService = new POSService(db);

    const productId = createProduct(db, 'Juice Bottle', 'INV-ALLOC-1', 'FINISHED_GOOD', 0, 25);
    // Batch 1 at cost 10 (qty 2), then sell line 1 (qty 2); later restock at cost 30 (qty 2), add line 2 (qty 2)
    inventoryService.stockIn({ branchId: 1, productId, quantity: 2, unitCost: 10, referenceId: 'PO-B1' });
    const session = posService.openSession({ userId: admin.id, branchId: 1, openingCash: 0, stationId: 'ALLOC-ST' });

    const { TableService } = require('../src/services/table.service');
    const tableSvc = new TableService(db);
    const area = tableSvc.createArea({ name: 'Alloc Hall' });
    const tableId = tableSvc.createTable({ areaId: area.id, tableNumber: 'T-ALLOC', seats: 4 }).id;
    tableSvc.openTable(tableId, admin.id);

    const check = posService.createOrder({
        sessionId: session.id,
        orderType: 'DINE_IN',
        paymentMode: 'PAY_LATER',
        paymentMethod: 'CASH',
        tableId,
        items: [{ productId, quantity: 2 }]
    }, admin.id);
    const line1 = db.prepare('SELECT id FROM order_lines WHERE order_id = ?').get(check.orderId);

    // Restock at higher unit cost 30 (stock currently 0, so WAC becomes 30) and add second line on same product
    inventoryService.stockIn({ branchId: 1, productId, quantity: 2, unitCost: 30, referenceId: 'PO-B2' });
    posService.addItemsToCheck(check.orderId, [{ productId, quantity: 2 }], admin.id, {
        sessionId: session.id,
        clientOperationUuid: randomUUID()
    });
    const lines = db.prepare('SELECT id, cost_at_time FROM order_lines WHERE order_id = ? ORDER BY id ASC').all(check.orderId);
    assert.equal(lines.length, 2);
    assert.equal(lines[0].cost_at_time, 10);
    assert.equal(lines[1].cost_at_time, 30);

    // Returning from line 1 MUST restore at 10 (its own allocation), even though later WAC is 30!
    const retLine1 = inventoryService.processReturn(productId, 1, randomUUID(), 1, admin.id, 999, {
        originalOrderId: check.orderId,
        orderLineId: lines[0].id
    });
    assert.equal(retLine1.unitCost, 10);
    assert.equal(retLine1.totalCost, 10);

    // Requesting qty exceeding remaining allocated quantity on line 1 is capped strictly at remaining (1)
    const retLine1Cap = inventoryService.processReturn(productId, 5, randomUUID(), 1, admin.id, undefined, {
        originalOrderId: check.orderId,
        orderLineId: lines[0].id
    });
    assert.equal(retLine1Cap.totalCost, 10);

    // Missing historical unit_cost on a pre-allocation movement throws INVENTORY_LINEAGE_REVIEW_REQUIRED instead of guessing current WAC
    const legacyOrdId = randomUUID();
    db.prepare(`
        INSERT INTO orders (id, session_id, branch_id, order_number, status, total_amount, order_type, payment_status, payment_method)
        VALUES (?, ?, 1, 'LEG-MISSING-COST', 'COMPLETED', 50, 'TAKEAWAY', 'PAID', 'CASH')
    `).run(legacyOrdId, session.id);
    db.prepare(`
        INSERT INTO inventory_movements (id, product_id, type, quantity, base_quantity, unit_cost, reference_id, branch_id, date)
        VALUES (?, ?, 'SALE', -1, -1, NULL, ?, 1, datetime('now'))
    `).run(randomUUID(), productId, legacyOrdId);
    assert.throws(
        () => inventoryService.processReturn(productId, 1, randomUUID(), 1, admin.id, undefined, { originalOrderId: legacyOrdId }),
        (err) => err && err.code === 'INVENTORY_LINEAGE_REVIEW_REQUIRED'
    );

    db.close();
});

test('1.4.23 LOG-07: records inventory_recognition_kind & is_restorable across DIRECT, RECIPE, and NON_STOCK items', () => {
    const { db, admin } = createDb();
    const { randomUUID } = require('node:crypto');
    const inventoryService = new InventoryService(db);
    const posService = new POSService(db);

    const directId = createProduct(db, 'Cola Can', 'REC-DIRECT-1', 'FINISHED_GOOD', 0, 10);
    const serviceId = createProduct(db, 'Delivery Fee', 'REC-SVC-1', 'SERVICE', 0, 15);
    const rawId = createProduct(db, 'Flour', 'REC-RAW-1', 'RAW_MATERIAL', 0, 0);
    const cookedId = createProduct(db, 'Bread', 'REC-COOK-1', 'FINISHED_GOOD', 0, 20);
    db.prepare('INSERT INTO recipes (product_id, ingredient_id, quantity, waste_percent) VALUES (?, ?, 2, 0)').run(cookedId, rawId);

    inventoryService.stockIn({ branchId: 1, productId: directId, quantity: 5, unitCost: 4, referenceId: 'PO-REC-1' });
    inventoryService.stockIn({ branchId: 1, productId: rawId, quantity: 10, unitCost: 3, referenceId: 'PO-REC-2' });

    const session = posService.openSession({ userId: admin.id, branchId: 1, openingCash: 0, stationId: 'REC-ST' });
    const order = posService.createOrder({
        sessionId: session.id,
        items: [
            { productId: directId, quantity: 1 },
            { productId: serviceId, quantity: 1 },
            { productId: cookedId, quantity: 1 }
        ]
    }, admin.id);

    const lines = db.prepare('SELECT id, product_id, inventory_recognition_kind FROM order_lines WHERE order_id = ?').all(order.orderId);
    const byProd = new Map(lines.map(l => [l.product_id, l]));
    assert.equal(byProd.get(directId).inventory_recognition_kind, 'DIRECT');
    assert.equal(byProd.get(serviceId).inventory_recognition_kind, 'NON_STOCK');
    assert.equal(byProd.get(cookedId).inventory_recognition_kind, 'RECIPE');

    const cookedAlloc = db.prepare('SELECT movement_type, is_restorable FROM order_line_inventory_allocations WHERE order_line_id = ?').get(byProd.get(cookedId).id);
    assert.equal(cookedAlloc.movement_type, 'RECIPE_CONSUMPTION');
    assert.equal(cookedAlloc.is_restorable, 0);

    // Non-restorable recipe return must skip physical restock and return zero inventory recovery cost
    const retRecipe = inventoryService.processReturn(cookedId, 1, randomUUID(), 1, admin.id, undefined, {
        originalOrderId: order.orderId,
        orderLineId: byProd.get(cookedId).id
    });
    assert.equal(retRecipe.totalCost, 0);
    assert.equal(inventoryService.getStockLevel({ branchId: 1, productId: rawId }).quantityOnHand, 8);

    // Direct stock line whose allocation was wiped must fail with INVENTORY_LINEAGE_REVIEW_REQUIRED (not fall back to current WAC)
    db.prepare('DELETE FROM order_line_inventory_allocations WHERE order_line_id = ?').run(byProd.get(directId).id);
    assert.throws(
        () => inventoryService.processReturn(directId, 1, randomUUID(), 1, admin.id, undefined, {
            originalOrderId: order.orderId,
            orderLineId: byProd.get(directId).id
        }),
        (err) => err && err.code === 'INVENTORY_LINEAGE_REVIEW_REQUIRED'
    );

    db.close();
});

test('1.4.24 RC-04: void computes recognized consumption from order_line_inventory_allocations and fails closed on GL-vs-allocation mismatch', async () => {
    const { db, admin } = createDb();
    const { AuthService } = require('../src/services/auth');
    const inventoryService = new InventoryService(db);
    const posService = new POSService(db);

    db.prepare(`
        INSERT INTO users (username, password_hash, role_id, branch_id, is_active, must_change_password)
        VALUES ('rc04-void-mgr', ?, 'admin', 1, 1, 0)
    `).run(AuthService.hashPassword('StrongPass123!'));

    const directId = createProduct(db, 'RC04 Drink', 'RC04-DRK', 'FINISHED_GOOD', 0, 15);
    const rawId = createProduct(db, 'RC04 Steak', 'RC04-RAW', 'RAW_MATERIAL', 0, 0);
    const dishId = createProduct(db, 'RC04 Dish', 'RC04-DISH', 'FINISHED_GOOD', 0, 50);
    db.prepare('INSERT INTO recipes (product_id, ingredient_id, quantity, waste_percent) VALUES (?, ?, 2, 0)').run(dishId, rawId);

    inventoryService.stockIn({ branchId: 1, productId: directId, quantity: 10, unitCost: 5, referenceId: 'PO-RC04-1' });
    inventoryService.stockIn({ branchId: 1, productId: rawId, quantity: 10, unitCost: 7, referenceId: 'PO-RC04-2' });

    const session = posService.openSession({ userId: admin.id, branchId: 1, openingCash: 0, stationId: 'RC04-ST' });

    // Mixed restorable (5) + non-restorable (2 * 7 = 14) = total 19
    const ord = posService.createOrder({
        sessionId: session.id,
        items: [
            { productId: directId, quantity: 1 },
            { productId: dishId, quantity: 1 }
        ],
        paymentMethod: 'CASH'
    }, admin.id);

    const consumed = inventoryService.getRecognizedConsumptionForOrder(ord.orderId);
    assert.equal(consumed.totalCost, 19);
    assert.equal(consumed.restorableCost, 5);
    assert.equal(consumed.nonRestorableCost, 14);
    assert.equal(consumed.hasLegacyFallback, false);

    // Corrupt allocation unit cost on a separate order so GL inventory credit (19) != allocation total (5 + 2*1 = 7) -> must reject with HISTORICAL_ACCOUNT_RECONCILIATION_REQUIRED
    const ordCorrupt = posService.createOrder({
        sessionId: session.id,
        items: [
            { productId: directId, quantity: 1 },
            { productId: dishId, quantity: 1 }
        ],
        paymentMethod: 'CASH'
    }, admin.id);
    const dishLine = db.prepare('SELECT id FROM order_lines WHERE order_id = ? AND product_id = ?').get(ordCorrupt.orderId, dishId);
    db.prepare('UPDATE order_line_inventory_allocations SET unit_cost = 1 WHERE order_line_id = ?').run(dishLine.id);

    await assert.rejects(
        () => posService.voidOrder({
            orderId: ordCorrupt.orderId,
            reason: 'Corrupted lineage void',
            managerUsername: 'rc04-void-mgr',
            managerPassword: 'StrongPass123!'
        }, admin.id),
        (err) => err && err.code === 'HISTORICAL_ACCOUNT_RECONCILIATION_REQUIRED'
    );

    // Clean mixed void succeeds and posts 14 non-restorable COGS alignment (19 consumed - 5 restored)
    await posService.voidOrder({
        orderId: ord.orderId,
        reason: 'Clean mixed void',
        managerUsername: 'rc04-void-mgr',
        managerPassword: 'StrongPass123!'
    }, admin.id);
    const adj = db.prepare(`
        SELECT SUM(jl.debit) AS debit, SUM(jl.credit) AS credit
        FROM journal_lines jl
        JOIN journal_entries je ON je.id = jl.entry_id
        WHERE je.source_type = 'POS_VOID_COGS_ADJUSTMENT' AND je.source_id = ?
    `).get(ord.orderId);
    assert.equal(adj.debit, 14);
    assert.equal(adj.credit, 14);

    db.close();
});

test('1.4.25 FIN-09: rejects mixed-lineage double counting, cross-branch legacy movements, and invalid allocation returns', () => {
    const { db, admin } = createDb();
    db.prepare("INSERT OR IGNORE INTO branches (id, name) VALUES (2, 'Branch 2')").run();
    const inventoryService = new InventoryService(db);
    const posService = new POSService(db);

    const itemA = createProduct(db, 'Item A', 'FIN09-A', 'FINISHED_GOOD', 0, 30);
    const itemB = createProduct(db, 'Item B', 'FIN09-B', 'FINISHED_GOOD', 0, 40);
    inventoryService.stockIn({ branchId: 1, productId: itemA, quantity: 10, unitCost: 8, referenceId: 'PO-FIN09-A' });
    inventoryService.stockIn({ branchId: 1, productId: itemB, quantity: 10, unitCost: 12, referenceId: 'PO-FIN09-B' });

    const session = posService.openSession({ userId: admin.id, branchId: 1, openingCash: 0, stationId: 'FIN09-ST' });

    // 1) Mixed lineage: unallocated line + movement shared with another order -> fails closed rather than double-counting
    const ordRef = posService.createOrder({
        sessionId: session.id,
        items: [{ productId: itemA, quantity: 2 }],
        paymentMethod: 'CASH'
    }, admin.id);
    const ordMixed = posService.createOrder({
        sessionId: session.id,
        items: [{ productId: itemA, quantity: 1 }, { productId: itemB, quantity: 1 }],
        paymentMethod: 'CASH'
    }, admin.id);
    const lineB = db.prepare('SELECT id FROM order_lines WHERE order_id = ? AND product_id = ?').get(ordMixed.orderId, itemB);
    db.prepare('DELETE FROM order_line_inventory_allocations WHERE order_line_id = ?').run(lineB.id);
    const movA = db.prepare('SELECT id FROM inventory_movements WHERE reference_id = ? AND product_id = ?').get(ordMixed.orderId, itemA);
    const otherLine = db.prepare('SELECT id FROM order_lines WHERE order_id = ?').get(ordRef.orderId);
    db.prepare('UPDATE order_line_inventory_allocations SET inventory_movement_id = ? WHERE order_line_id = ?').run(movA.id, otherLine.id);
    assert.throws(
        () => inventoryService.getRecognizedConsumptionForOrder(ordMixed.orderId),
        (err) => err && err.code === 'INVENTORY_LINEAGE_REVIEW_REQUIRED'
    );

    // 2) Cross-branch legacy movement fails closed
    const ordLegacy = posService.createOrder({
        sessionId: session.id,
        items: [{ productId: itemA, quantity: 1 }],
        paymentMethod: 'CASH'
    }, admin.id);
    inventoryService.stockIn({ branchId: 2, productId: itemA, quantity: 5, unitCost: 8, referenceId: 'PO-FIN09-B2' });
    inventoryService.stockOut({ branchId: 2, productId: itemA, quantity: 1, referenceId: ordLegacy.orderId });
    db.prepare('DELETE FROM order_line_inventory_allocations WHERE order_line_id IN (SELECT id FROM order_lines WHERE order_id = ?)').run(ordLegacy.orderId);
    assert.throws(
        () => inventoryService.getRecognizedConsumptionForOrder(ordLegacy.orderId),
        (err) => err && err.code === 'INVENTORY_LINEAGE_REVIEW_REQUIRED'
    );

    // 3) Mixed lineage with partial return movements on same referenceId fails closed
    const ordMixedRet = posService.createOrder({
        sessionId: session.id,
        items: [{ productId: itemA, quantity: 1 }, { productId: itemB, quantity: 1 }],
        paymentMethod: 'CASH'
    }, admin.id);
    const lineMixedB = db.prepare('SELECT id FROM order_lines WHERE order_id = ? AND product_id = ?').get(ordMixedRet.orderId, itemB);
    db.prepare('DELETE FROM order_line_inventory_allocations WHERE order_line_id = ?').run(lineMixedB.id);
    inventoryService.returnStock({ branchId: 1, productId: itemB, quantity: 1, unitCost: 12, referenceId: ordMixedRet.orderId });
    assert.throws(
        () => inventoryService.getRecognizedConsumptionForOrder(ordMixedRet.orderId),
        (err) => err && err.code === 'INVENTORY_LINEAGE_REVIEW_REQUIRED'
    );

    // 4) FTS5 search safety with hyphenated SKUs and FTS operator syntax
    assert.doesNotThrow(() => inventoryService.getProducts({ search: 'UNKNOWN-PASTE-SKU' }));
    assert.doesNotThrow(() => inventoryService.getPOSProducts('c:1 AND "OR" --', 1, 20));
    assert.doesNotThrow(() => inventoryService.listInventoryItems({ search: '---', branchId: 1 }));

    db.close();
});

test('1.4.26 FIX-08: exact product match counts the whole catalog and never picks among duplicates', () => {
    const { db } = createDb();
    const inventory = new InventoryService(db);
    const unique = createProduct(db, 'Match Unique Sauce', 'MATCH-UNIQUE', 'FINISHED_GOOD', 1, 2);
    createProduct(db, 'Match Twin Bread', 'MATCH-TWIN-A', 'FINISHED_GOOD', 1, 2);
    for (let i = 0; i < 60; i += 1) createProduct(db, `Match Twin Bread ${i}`, `MATCH-FILL-${i}`, 'FINISHED_GOOD', 1, 2);
    createProduct(db, 'Match Twin Bread', 'MATCH-TWIN-B', 'FINISHED_GOOD', 1, 2);
    const inactive = createProduct(db, 'Match Retired', 'MATCH-RETIRED', 'FINISHED_GOOD', 1, 2);
    db.prepare('UPDATE products SET is_active = 0 WHERE id = ?').run(inactive);

    assert.deepEqual(
        [inventory.matchProductExact('  match unique sauce ').status, inventory.matchProductExact('match-unique').matchType],
        ['MATCHED', 'SKU']
    );
    assert.equal(inventory.matchProductExact('Match Unique Sauce').candidates[0].id, unique);
    const twins = inventory.matchProductExact('Match Twin Bread');
    assert.equal(twins.status, 'AMBIGUOUS');
    assert.equal(twins.matchCount, 2);
    assert.equal(inventory.matchProductExact('Match Retired').status, 'NOT_FOUND');
    assert.equal(inventory.matchProductExact('MATCH-RETIRED').status, 'NOT_FOUND');
    assert.equal(inventory.matchProductExact('Match Unique Sauce', { type: 'RAW_MATERIAL' }).status, 'NOT_FOUND');
    db.close();
});

test('1.4.26 FIX-04: splitting a line with more returned than allocated is refused without changes', () => {
    const { db, admin } = createDb();
    const inventory = new InventoryService(db);
    const posService = new POSService(db);
    const productId = createProduct(db, 'Lineage Bottle', 'LINEAGE-1', 'FINISHED_GOOD', 0, 25);
    inventory.stockIn({ branchId: 1, productId, quantity: 4, unitCost: 10, referenceId: 'PO-LINEAGE' });
    const session = posService.openSession({ userId: admin.id, branchId: 1, openingCash: 0, stationId: 'LINEAGE-ST' });
    const order = posService.createOrder({
        sessionId: session.id, orderType: 'TAKEAWAY', paymentMode: 'PAY_NOW', paymentMethod: 'CASH',
        items: [{ productId, quantity: 2 }]
    }, admin.id);
    const line = db.prepare('SELECT id FROM order_lines WHERE order_id = ?').get(order.orderId);
    // The schema forbids this today; it stands in for rows written before the constraint existed
    db.pragma('ignore_check_constraints = ON');
    db.prepare('UPDATE order_line_inventory_allocations SET returned_quantity = allocated_quantity + 1 WHERE order_line_id = ?').run(line.id);
    db.pragma('ignore_check_constraints = OFF');
    const read = () => db.prepare('SELECT order_line_id, allocated_quantity, returned_quantity FROM order_line_inventory_allocations ORDER BY id').all();
    const before = read();
    assert.throws(
        () => db.transaction(() => inventory.splitOrderLineAllocations(line.id, line.id + 1000, 1, 2))(),
        (err) => err && err.code === 'INVENTORY_LINEAGE_REVIEW_REQUIRED'
    );
    assert.deepEqual(read(), before);
    db.close();
});
