const test = require('node:test');
const assert = require('node:assert/strict');
const Fastify = require('fastify');

process.env.DMS_DB_PATH = ':memory:';

const { resetDB, getDB } = require('../src/database');
const { AuthService } = require('../src/services/auth');
const { inventoryRoutes } = require('../src/routes/inventory.routes');
const { InventoryService } = require('../src/services/inventoryService');
const { KDSService } = require('../src/services/kds.service');
const { POSService } = require('../src/services/pos.service');
const { PrintingService } = require('../src/services/printingService');

const createServer = async () => {
    resetDB();
    const db = getDB();
    db.prepare("UPDATE users SET must_change_password = 0 WHERE username = 'admin'").run();
    const login = await AuthService.login('admin', 'admin123');
    const app = Fastify({ logger: false });
    await app.register(inventoryRoutes);
    await app.ready();
    return { db, app, headers: { authorization: `Bearer ${login.accessToken}` } };
};

test('department endpoints manage station links, product counts and product assignment', async () => {
    const { db, app, headers } = await createServer();
    try {
        const stationId = Number(db.prepare(
            "INSERT INTO kitchen_stations (name, code) VALUES ('محطة الشاورما', 'SHW')"
        ).run().lastInsertRowid);

        const created = await app.inject({
            method: 'POST',
            url: '/inventory/categories',
            headers,
            payload: {
                name: 'الشاورما',
                description: 'قسم الشاورما',
                color: '#dc2626',
                kitchen_station_id: stationId
            }
        });
        assert.equal(created.statusCode, 200);
        const department = created.json();
        assert.equal(department.kitchen_station_id, stationId);
        assert.equal(department.kitchen_station_name, 'محطة الشاورما');
        assert.equal(department.product_count, 0);

        const updated = await app.inject({
            method: 'PUT',
            url: `/inventory/categories/${department.id}`,
            headers,
            payload: { name: 'الشاورما', color: '#16a34a' }
        });
        assert.equal(updated.statusCode, 200);
        assert.equal(updated.json().kitchen_station_id, stationId);
        assert.equal(updated.json().description, 'قسم الشاورما');

        const invalidStation = await app.inject({
            method: 'PUT',
            url: `/inventory/categories/${department.id}`,
            headers,
            payload: { name: 'الشاورما', kitchen_station_id: 999999 }
        });
        assert.equal(invalidStation.statusCode, 400);
        assert.match(invalidStation.json().error, /محطة التحضير/);

        const duplicate = await app.inject({
            method: 'POST',
            url: '/inventory/categories',
            headers,
            payload: { name: 'الشاورما' }
        });
        assert.equal(duplicate.statusCode, 400);
        assert.match(duplicate.json().error, /مستخدم بالفعل/);

        const productA = Number(db.prepare(`
            INSERT INTO products (name, sku, type, price, cost, stock_quantity, category_id, is_active)
            VALUES ('شاورما دجاج', 'DEPT-A', 'FINISHED_GOOD', 12, 5, 10, ?, 1)
        `).run(department.id).lastInsertRowid);
        const productB = Number(db.prepare(`
            INSERT INTO products (name, sku, type, price, cost, stock_quantity, category_id, is_active)
            VALUES ('شاورما لحم', 'DEPT-B', 'FINISHED_GOOD', 15, 6, 10, ?, 1)
        `).run(department.id).lastInsertRowid);
        db.prepare(`
            INSERT INTO products (name, sku, type, price, cost, stock_quantity, category_id, is_active)
            VALUES ('صنف مؤرشف', 'DEPT-ARCHIVED', 'FINISHED_GOOD', 5, 1, 0, ?, 0)
        `).run(department.id);

        const list = await app.inject({ method: 'GET', url: '/inventory/categories', headers });
        const listed = list.json().items.find(item => item.id === department.id);
        assert.equal(listed.product_count, 2);

        const assigned = await app.inject({
            method: 'PUT',
            url: `/inventory/categories/${department.id}/products`,
            headers,
            payload: { productIds: [productA] }
        });
        assert.equal(assigned.statusCode, 200);
        assert.equal(assigned.json().assigned, 1);
        assert.equal(assigned.json().cleared, 1);

        const productRowA = db.prepare('SELECT category_id FROM products WHERE id = ?').get(productA);
        const productRowB = db.prepare('SELECT category_id FROM products WHERE id = ?').get(productB);
        assert.equal(productRowA.category_id, department.id);
        assert.equal(productRowB.category_id, null);

        const printing = new PrintingService(db);
        const printerId = printing.createPrinter({
            name: 'طابعة الشاورما',
            type: 'NETWORK',
            target: 'KITCHEN',
            ip_address: '127.0.0.19',
            port: 9100,
            branch_id: 1,
            is_active: true
        }).id;
        printing.createRoute({
            scope_type: 'CATEGORY',
            scope_value: String(department.id),
            job_type: 'KOT',
            branch_id: null,
            printer_id: printerId,
            is_active: true
        });

        const archived = await app.inject({
            method: 'DELETE',
            url: `/inventory/categories/${department.id}`,
            headers
        });
        assert.equal(archived.statusCode, 200);
        assert.equal(
            db.prepare('SELECT is_active FROM categories WHERE id = ?').get(department.id).is_active,
            0
        );
        assert.equal(
            db.prepare("SELECT COUNT(*) AS count FROM printer_routes WHERE scope_type = 'CATEGORY' AND scope_value = ?")
                .get(String(department.id)).count,
            0
        );

        const posProducts = new POSService(db).getProducts('', 1, 50).items;
        assert.ok(!posProducts.some(product => Number(product.id) === productA));
        assert.ok(posProducts.some(product => Number(product.id) === productB));
    } finally {
        await app.close();
        resetDB();
    }
});

test('kitchen tickets follow the department station and product overrides win', () => {
    resetDB();
    const db = getDB();
    const admin = db.prepare("SELECT id FROM users WHERE username = 'admin'").get();
    const inventory = new InventoryService(db);
    const kds = new KDSService(db);
    const pos = new POSService(db);

    const departmentStation = kds.createStation({ name: 'محطة القسم', code: 'DEPT' });
    const productStation = kds.createStation({ name: 'محطة المنتج', code: 'PROD' });
    const department = inventory.createCategory({
        name: 'قسم الشاورما',
        kitchen_station_id: departmentStation.id
    });

    const productA = Number(db.prepare(`
        INSERT INTO products (name, sku, type, price, cost, stock_quantity, category_id, requires_kitchen)
        VALUES ('شاورما القسم', 'KDS-DEPT-A', 'FINISHED_GOOD', 12, 4, 0, ?, 1)
    `).run(department.id).lastInsertRowid);
    const productB = Number(db.prepare(`
        INSERT INTO products (name, sku, type, price, cost, stock_quantity, category_id, requires_kitchen, kitchen_station_id)
        VALUES ('شاورما المحطة', 'KDS-DEPT-B', 'FINISHED_GOOD', 14, 5, 0, ?, 1, ?)
    `).run(department.id, productStation.id).lastInsertRowid);
    inventory.stockIn({ branchId: 1, productId: productA, quantity: 10, unitCost: 4, referenceId: 'DEPT-OPEN-A' });
    inventory.stockIn({ branchId: 1, productId: productB, quantity: 10, unitCost: 5, referenceId: 'DEPT-OPEN-B' });

    const session = pos.openSession({ userId: admin.id, branchId: 1, openingCash: 0 });
    pos.createOrder({
        sessionId: session.id,
        orderType: 'TAKEAWAY',
        items: [
            { productId: productA, quantity: 1 },
            { productId: productB, quantity: 1 }
        ]
    }, admin.id);

    const tickets = kds.listTickets({}).items;
    assert.equal(tickets.length, 2);
    const departmentTicket = tickets.find(ticket => ticket.station_id === departmentStation.id);
    const productTicket = tickets.find(ticket => ticket.station_id === productStation.id);
    assert.ok(departmentTicket);
    assert.ok(productTicket);
    assert.ok(departmentTicket.lines.some(line => line.product_id === productA));
    assert.ok(productTicket.lines.some(line => line.product_id === productB));

    assert.throws(
        () => kds.archiveStation(departmentStation.id),
        /مرتبطة بأقسام/
    );
    db.prepare('UPDATE categories SET kitchen_station_id = NULL WHERE id = ?').run(department.id);
    assert.deepEqual(kds.archiveStation(departmentStation.id), { success: true });
    resetDB();
});

test('all active departments are listed even before they receive products', async () => {
    const { app, headers } = await createServer();
    try {
        const created = await app.inject({
            method: 'POST',
            url: '/inventory/categories',
            headers,
            payload: { name: 'قسم جديد بلا أصناف', color: '#0ea5e9' }
        });
        assert.equal(created.statusCode, 200);

        const list = await app.inject({ method: 'GET', url: '/inventory/categories', headers });
        const department = list.json().items.find(item => item.name === 'قسم جديد بلا أصناف');
        assert.ok(department);
        assert.equal(department.product_count, 0);
        assert.equal(department.kitchen_station_id, null);

        const archivedList = await app.inject({
            method: 'GET',
            url: '/inventory/categories',
            headers
        });
        assert.ok(archivedList.json().items.some(item => item.id === department.id));
    } finally {
        await app.close();
        resetDB();
    }
});
