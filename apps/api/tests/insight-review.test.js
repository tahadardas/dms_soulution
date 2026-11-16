const test = require('node:test');
const assert = require('node:assert/strict');

process.env.DMS_DB_PATH = ':memory:';

const { initDB } = require('../src/database');
const { InsightService } = require('../src/services/insightService');

test('smart recommendation review exposes evidence and applies a validated cost exactly once', async () => {
    const db = initDB();
    const admin = db.prepare("SELECT id FROM users WHERE username = 'admin'").get();
    const productId = Number(db.prepare(`
        INSERT INTO products (name, sku, type, price, cost, stock_quantity, min_stock_level)
        VALUES ('فروج مشوي', 'INSIGHT-1', 'FINISHED_GOOD', 200, 100, 0, 0)
    `).run().lastInsertRowid);
    db.prepare(`
        INSERT INTO ai_insights (id, type, status, source_type, source_id, title, explanation, suggested_data)
        VALUES ('insight-cost', 'ANOMALY', 'PENDING', 'product', ?, 'تغير تكلفة', 'ارتفعت التكلفة بنسبة كبيرة', ?)
    `).run(String(productId), JSON.stringify({ oldCost: 100, newCost: 150 }));

    const service = new InsightService(db);
    const pending = service.getPendingInsights();
    assert.equal(pending.items.length, 1);
    assert.equal(pending.items[0].sourceName, 'فروج مشوي');
    assert.equal(pending.items[0].currentValue, 100);
    assert.equal(pending.items[0].suggestedValue, 150);
    assert.equal(pending.items[0].estimatedEffect, 50);

    await service.applyInsight('insight-cost', admin.id);
    assert.equal(db.prepare('SELECT cost FROM products WHERE id = ?').get(productId).cost, 150);
    assert.equal(db.prepare("SELECT status FROM ai_insights WHERE id = 'insight-cost'").get().status, 'APPLIED');
    await assert.rejects(() => service.applyInsight('insight-cost', admin.id), /already processed|مراجعة/);
    db.close();
});

test('invalid recommendations never mutate operational data and dismiss is single-use', async () => {
    const db = initDB();
    const admin = db.prepare("SELECT id FROM users WHERE username = 'admin'").get();
    const productId = Number(db.prepare(`
        INSERT INTO products (name, sku, type, price, cost, stock_quantity, min_stock_level)
        VALUES ('بطاطا', 'INSIGHT-2', 'FINISHED_GOOD', 50, 25, 0, 0)
    `).run().lastInsertRowid);
    db.prepare(`
        INSERT INTO ai_insights (id, type, status, source_type, source_id, title, explanation, suggested_data)
        VALUES ('insight-invalid', 'ANOMALY', 'PENDING', 'product', ?, 'تكلفة غير صالحة', 'بيانات تالفة', ?)
    `).run(String(productId), JSON.stringify({ newCost: -1 }));

    const service = new InsightService(db);
    await assert.rejects(() => service.applyInsight('insight-invalid', admin.id), /غير صالحة/);
    assert.equal(db.prepare('SELECT cost FROM products WHERE id = ?').get(productId).cost, 25);
    assert.equal(db.prepare("SELECT status FROM ai_insights WHERE id = 'insight-invalid'").get().status, 'PENDING');
    await service.dismissInsight('insight-invalid', admin.id);
    await assert.rejects(() => service.dismissInsight('insight-invalid', admin.id), /مراجع/);
    db.close();
});
