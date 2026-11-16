const test = require('node:test');
const assert = require('node:assert/strict');

process.env.DMS_DB_PATH = ':memory:';
process.env.NODE_ENV = 'test';

const { initDB } = require('../src/database');
const { InventoryService } = require('../src/services/inventoryService');
const { StocktakeService } = require('../src/services/stocktakeService');
const { stocktakeStartSchema } = require('../src/routes/inventory.routes');

test('stocktake start accepts the null draft id emitted by older desktop clients', () => {
    const parsed = stocktakeStartSchema.parse({
        branchId: 1,
        reason: 'جرد دوري',
        notes: null,
        stocktakeId: null,
        items: [{ productId: 1 }]
    });

    assert.equal(parsed.stocktakeId, null);
});

function product(db, sku) {
    return Number(db.prepare(`
        INSERT INTO products (name, sku, type, price, cost, stock_quantity, min_stock_level)
        VALUES (?, ?, 'RAW_MATERIAL', 0, 10, 0, 0)
    `).run(`مادة ${sku}`, sku).lastInsertRowid);
}

test('stocktake settles negative and positive baselines with exact auditable deltas', () => {
    const db = initDB();
    try {
        const inventory = new InventoryService(db);
        const stocktakes = new StocktakeService(db);
        const negativeId = product(db, 'NEGATIVE-COUNT');
        inventory.adjustStock({ branchId: 1, productId: negativeId, quantityDelta: -5, reason: 'اختبار سالب', allowNegativeStock: true });
        const negative = stocktakes.create({ branchId: 1, reason: 'جرد سالب', items: [{ productId: negativeId, actualQuantity: 10 }] });
        const negativeLine = db.prepare('SELECT difference FROM stocktake_lines WHERE stocktake_id = ?').get(negative.id);
        assert.equal(negativeLine.difference, 15);
        assert.equal(inventory.getStockLevel({ branchId: 1, productId: negativeId }).quantityOnHand, 10);

        const positiveId = product(db, 'POSITIVE-COUNT');
        inventory.stockIn({ branchId: 1, productId: positiveId, quantity: 20, unitCost: 10 });
        const positive = stocktakes.create({ branchId: 1, reason: 'جرد موجب', items: [{ productId: positiveId, actualQuantity: 17 }] });
        assert.equal(db.prepare('SELECT difference FROM stocktake_lines WHERE stocktake_id = ?').get(positive.id).difference, -3);
        assert.equal(inventory.getStockLevel({ branchId: 1, productId: positiveId }).quantityOnHand, 17);
        assert.throws(() => stocktakes.create({ branchId: 1, reason: 'مرفوض', items: [{ productId: positiveId, actualQuantity: -2 }] }), /لا يمكن أن تكون سالبة/);
    } finally {
        db.close();
    }
});

test('sale after baseline creates a conflict; explicit reconciliation preserves the sale and submit replay is idempotent', () => {
    const db = initDB();
    try {
        const inventory = new InventoryService(db);
        const stocktakes = new StocktakeService(db);
        const productId = product(db, 'CONCURRENT-COUNT');
        inventory.stockIn({ branchId: 1, productId, quantity: 20, unitCost: 10, referenceId: 'BASE-20' });
        const draft = stocktakes.startCount({ branchId: 1, reason: 'جرد أثناء البيع', items: [{ productId }] });

        inventory.stockOut({ branchId: 1, productId, quantity: 2, referenceId: 'SALE-AFTER-COUNT', type: 'SALE' });
        const conflict = stocktakes.submit(draft.id, { lines: [{ productId, actualQuantity: 17 }] });
        assert.equal(conflict.posted.length, 0);
        assert.equal(conflict.conflicts.length, 1);
        assert.deepEqual({ baseline: conflict.conflicts[0].baselineQuantity, current: conflict.conflicts[0].currentQuantity }, { baseline: 20, current: 18 });
        assert.equal(inventory.getStockLevel({ branchId: 1, productId }).quantityOnHand, 18);

        const reconciled = stocktakes.submit(draft.id, { reconcile: true, lines: [{ productId, actualQuantity: 17 }] });
        assert.equal(reconciled.posted[0].difference, -3);
        assert.equal(inventory.getStockLevel({ branchId: 1, productId }).quantityOnHand, 15);
        assert.equal(db.prepare("SELECT COUNT(*) AS count FROM inventory_movements WHERE reference_id = ?").get(`STOCKTAKE:${draft.id}:${productId}`).count, 1);

        const replay = stocktakes.submit(draft.id, { reconcile: true, lines: [{ productId, actualQuantity: 17 }] });
        assert.deepEqual(replay.skippedReplay, [productId]);
        assert.equal(inventory.getStockLevel({ branchId: 1, productId }).quantityOnHand, 15);
        assert.equal(db.prepare("SELECT COUNT(*) AS count FROM inventory_movements WHERE reference_id = ?").get(`STOCKTAKE:${draft.id}:${productId}`).count, 1);
    } finally {
        db.close();
    }
});
