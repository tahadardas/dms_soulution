const test = require('node:test');
const assert = require('node:assert/strict');
const Fastify = require('fastify');

process.env.DMS_DB_PATH = ':memory:';

const { resetDB, getDB } = require('../src/database');
const { AuthService } = require('../src/services/auth');
const { inventoryRoutes } = require('../src/routes/inventory.routes');

test('category colors are preserved by inventory create and update endpoints', async () => {
    resetDB();
    const db = getDB();
    db.prepare("UPDATE users SET must_change_password = 0 WHERE username = 'admin'").run();
    const login = await AuthService.login('admin', 'admin123');
    const app = Fastify({ logger: false });
    await app.register(inventoryRoutes);
    await app.ready();

    try {
        const createdResponse = await app.inject({
            method: 'POST',
            url: '/inventory/categories',
            headers: { authorization: `Bearer ${login.accessToken}` },
            payload: {
                name: 'الشاورما',
                description: 'قسم الشاورما',
                color: '#dc2626'
            }
        });

        assert.equal(createdResponse.statusCode, 200);
        const created = createdResponse.json();
        assert.equal(created.color, '#dc2626');

        const updatedResponse = await app.inject({
            method: 'PUT',
            url: `/inventory/categories/${created.id}`,
            headers: { authorization: `Bearer ${login.accessToken}` },
            payload: {
                name: 'الشاورما',
                description: 'قسم الشاورما',
                color: '#16a34a',
                is_active: 1
            }
        });

        assert.equal(updatedResponse.statusCode, 200);
        assert.equal(updatedResponse.json().color, '#16a34a');

        const listResponse = await app.inject({
            method: 'GET',
            url: '/inventory/categories',
            headers: { authorization: `Bearer ${login.accessToken}` }
        });
        assert.equal(listResponse.statusCode, 200);
        const savedCategory = listResponse.json().items.find((category) => category.id === created.id);
        assert.equal(savedCategory.color, '#16a34a');
    } finally {
        await app.close();
        resetDB();
    }
});

test('inventory products endpoint applies the requested product type', async () => {
    resetDB();
    const db = getDB();
    db.prepare("UPDATE users SET must_change_password = 0 WHERE username = 'admin'").run();
    db.prepare(
        'INSERT INTO products (name, sku, type, price, cost, stock_quantity) VALUES (?, ?, ?, ?, ?, ?)'
    ).run('طحين للشراء', 'FILTER-RAW-1', 'RAW_MATERIAL', 0, 1, 5);
    db.prepare(
        'INSERT INTO products (name, sku, type, price, cost, stock_quantity) VALUES (?, ?, ?, ?, ?, ?)'
    ).run('وجبة للبيع', 'FILTER-FIN-1', 'FINISHED_GOOD', 10, 3, 5);
    const login = await AuthService.login('admin', 'admin123');
    const app = Fastify({ logger: false });
    await app.register(inventoryRoutes);
    await app.ready();

    try {
        const response = await app.inject({
            method: 'GET',
            url: '/inventory/products?isActive=true&type=RAW_MATERIAL&pageSize=100',
            headers: { authorization: `Bearer ${login.accessToken}` }
        });

        assert.equal(response.statusCode, 200);
        assert.ok(response.json().items.some((product) => product.sku === 'FILTER-RAW-1'));
        assert.equal(response.json().items.some((product) => product.sku === 'FILTER-FIN-1'), false);
        assert.ok(response.json().items.every((product) => product.type === 'RAW_MATERIAL'));
    } finally {
        await app.close();
        resetDB();
    }
});
