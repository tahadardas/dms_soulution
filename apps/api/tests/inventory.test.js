const test = require('node:test');
const assert = require('node:assert/strict');

process.env.DMS_DB_PATH = ':memory:';

const { initDB } = require('../src/database');
const { InventoryService } = require('../src/services/inventoryService');
const { SettingsService } = require('../src/services/settingsService');

test('legacy FIFO setting is normalized to the supported WAC valuation', () => {
    const db = initDB();
    const settings = new SettingsService(db);

    settings.updateSettings('inventory', {
        valuationMethod: 'FIFO',
        defaultUnit: 'Unit',
        lowStockThresholdGlobal: 10,
        autoDeductStockOnSale: true,
        allowNegativeStock: false,
        quantityPrecision: 2,
        unitConversionPolicy: 'STRICT'
    }, 1);

    const saved = settings.getSettings('inventory');
    assert.equal(saved.valuationMethod, 'WAC');

    db.close();
});

test('purchase by carton stores base quantity in pieces', () => {
    const db = initDB();
    const service = new InventoryService(db);
    const piece = service.createUnit({ name: 'Piece Test', abbreviation: 'pc-t' }, 1);
    const carton = service.createUnit({ name: 'Carton Test', abbreviation: 'ctn-t' }, 1);
    service.upsertUnitConversion({ from_unit_id: carton.id, to_unit_id: piece.id, multiplier: 12 }, 1);
    const product = service.createProduct({
        name: 'Arabic Tea شاي',
        sku: 'UNIT-TEA-1',
        type: 'RAW_MATERIAL',
        price: 0,
        unit_id: piece.id,
        base_unit_id: piece.id
    }, 1);

    service.stockIn({
        branchId: 1,
        productId: Number(product.id),
        quantity: 2,
        unitCost: 3,
        referenceId: 'PO-CARTON',
        enteredUnitId: carton.id,
        enteredQuantity: 2
    });

    const level = service.getStockLevel({ branchId: 1, productId: Number(product.id) });
    assert.equal(level.quantityOnHand, 24);
    const movement = db.prepare("SELECT entered_quantity, entered_unit_id, base_quantity FROM inventory_movements WHERE reference_id = 'PO-CARTON'").get();
    assert.equal(movement.entered_quantity, 2);
    assert.equal(movement.entered_unit_id, carton.id);
    assert.equal(movement.base_quantity, 24);
    db.close();
});

test('missing unit conversion is blocked', () => {
    const db = initDB();
    const service = new InventoryService(db);
    const piece = service.createUnit({ name: 'Piece Missing', abbreviation: 'pcm' }, 1);
    const box = service.createUnit({ name: 'Box Missing', abbreviation: 'boxm' }, 1);
    const product = service.createProduct({
        name: 'No Conversion',
        sku: 'NO-CONV-1',
        type: 'RAW_MATERIAL',
        price: 0,
        unit_id: piece.id,
        base_unit_id: piece.id
    }, 1);

    assert.throws(() => service.stockIn({
        branchId: 1,
        productId: Number(product.id),
        quantity: 1,
        unitCost: 1,
        enteredUnitId: box.id,
        enteredQuantity: 1
    }), /Missing unit conversion/i);
    db.close();
});

test('inventory movement paging returns all-filtered summary and stable sorting', () => {
    const db = initDB();
    const service = new InventoryService(db);
    const product = service.createProduct({
        name: 'مادة حركة مخزون',
        sku: 'MOVE-SUMMARY-1',
        type: 'RAW_MATERIAL',
        price: 0
    }, 1);
    const productId = Number(product.id);

    service.stockIn({ branchId: 1, productId, quantity: 12, unitCost: 5, referenceId: 'MOVE-IN' });
    service.stockOut({ branchId: 1, productId, quantity: 3, referenceId: 'MOVE-OUT' });
    service.stockIn({ branchId: 1, productId, quantity: 2, unitCost: 5, referenceId: 'MOVE-RETURN', type: 'RETURN' });

    const page = service.listMovements({
        branchId: 1,
        productId,
        page: 1,
        pageSize: 10,
        sortBy: 'quantity',
        sortDir: 'asc'
    });

    assert.equal(page.total, 3);
    assert.equal(page.pageCount, 1);
    assert.deepEqual(page.summary, { total: 3, inbound: 14, outbound: 3 });
    assert.deepEqual(page.items.map((item) => item.quantity), [-3, 2, 12]);
    db.close();
});
