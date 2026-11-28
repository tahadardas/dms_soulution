const test = require('node:test');
const assert = require('node:assert/strict');

process.env.DMS_DB_PATH = ':memory:';

const { initDB } = require('../src/database');
const { normalizePagination } = require('../src/utils/pagination');
const { KDSService } = require('../src/services/kds.service');
const { UserService } = require('../src/services/userService');
const { PolicyService } = require('../src/services/policy.service');
const { POSService } = require('../src/services/pos.service');

function countingDatabase(db) {
    let prepares = 0;
    const proxy = new Proxy(db, {
        get(target, property) {
            if (property === 'prepare') {
                return (sql) => {
                    prepares += 1;
                    return target.prepare(sql);
                };
            }
            const value = target[property];
            return typeof value === 'function' ? value.bind(target) : value;
        }
    });
    return { db: proxy, count: () => prepares };
}

test('pagination rejects unlimited and oversized list requests', () => {
    assert.deepEqual(
        normalizePagination({ page: -4, pageSize: -1 }, { defaultPageSize: 25, maxPageSize: 200 }),
        { page: 1, pageSize: 25, offset: 0 }
    );
    assert.deepEqual(
        normalizePagination({ page: 2, pageSize: 100000 }, { defaultPageSize: 25, maxPageSize: 200 }),
        { page: 2, pageSize: 200, offset: 200 }
    );
});

test('KDS ticket list uses a fixed two-query batch instead of N+1', () => {
    const db = initDB();
    const admin = db.prepare("SELECT id FROM users WHERE username = 'admin'").get();
    const productId = Number(db.prepare(`
        INSERT INTO products (name, sku, type, price, cost, stock_quantity)
        VALUES ('منتج مطبخ للأداء', 'PERF-KDS-1', 'FINISHED_GOOD', 10, 4, 0)
    `).run().lastInsertRowid);
    const product = { id: productId, name: 'منتج مطبخ للأداء' };
    db.prepare(`
        INSERT INTO pos_sessions (id, user_id, branch_id, start_time, opening_cash, status)
        VALUES ('perf-session', ?, 1, datetime('now'), 0, 'OPEN')
    `).run(admin.id);
    db.prepare(`
        INSERT INTO orders (id, session_id, branch_id, order_number, status, total_amount)
        VALUES ('perf-order', 'perf-session', 1, 'PERF-ORDER', 'COMPLETED', 30)
    `).run();
    const lineId = Number(db.prepare(`
        INSERT INTO order_lines (order_id, product_id, quantity, unit_price, total_price)
        VALUES ('perf-order', ?, 1, 10, 10)
    `).run(product.id).lastInsertRowid);
    for (let index = 0; index < 3; index += 1) {
        const ticketId = `perf-ticket-${index}`;
        db.prepare(`
            INSERT INTO kitchen_tickets (id, order_id, ticket_number, status)
            VALUES (?, 'perf-order', ?, 'PENDING')
        `).run(ticketId, `PERF-${index}`);
        db.prepare(`
            INSERT INTO kitchen_ticket_lines (ticket_id, order_line_id, product_id, product_name, quantity)
            VALUES (?, ?, ?, ?, 1)
        `).run(ticketId, lineId, product.id, product.name);
    }
    const counted = countingDatabase(db);
    const service = new KDSService(counted.db);
    const tickets = service.listTickets({}).items;
    assert.equal(tickets.length, 3);
    assert.ok(tickets.every(ticket => ticket.lines.length === 1));
    assert.equal(counted.count(), 2, 'ticket count must not increase the number of line queries');
    db.close();
});

test('user and role lists batch permission state', () => {
    const db = initDB();
    const base = new UserService(db);
    for (let index = 0; index < 8; index += 1) {
        base.createUser({
            username: `batch-user-${index}`,
            password: `StrongPass${index}A!`,
            role_id: 'cashier',
            branch_id: 1
        });
    }
    const counted = countingDatabase(db);
    const service = new UserService(counted.db);
    const users = service.listUsers();
    assert.ok(users.length >= 9);
    assert.equal(counted.count(), 3, 'user count must not increase the number of permission queries');

    const beforeRoles = counted.count();
    const roles = service.listRoles();
    assert.ok(roles.length > 0);
    assert.equal(counted.count() - beforeRoles, 2, 'roles and permissions must be fetched in two batches');
    db.close();
});

test('inventory policy aggregates duplicate product lines before comparing stock', () => {
    const db = initDB();
    db.prepare(`
        INSERT INTO settings (key, value, version)
        VALUES ('inventory', ?, 1)
        ON CONFLICT(key) DO UPDATE SET value = excluded.value
    `).run(JSON.stringify({ allowNegativeStock: false }));
    const productId = Number(db.prepare(`
        INSERT INTO products (name, sku, type, price, cost, stock_quantity, min_stock_level)
        VALUES ('اختبار التجميع', 'PERF-STOCK-1', 'FINISHED_GOOD', 100, 50, 5, 0)
    `).run().lastInsertRowid);
    db.prepare(`
        INSERT INTO inventory_stock (branch_id, product_id, quantity_on_hand, average_cost)
        VALUES (1, ?, 5, 50)
    `).run(productId);

    const policy = new PolicyService(db);
    assert.throws(
        () => policy.validateInventoryAvailability([
            { productId, quantity: 3 },
            { productId, quantity: 3 }
        ], 1),
        /الرصيد غير كافٍ/
    );
    db.close();
});

test('POS product pagination remains bounded at the service boundary', () => {
    const db = initDB();
    const result = new POSService(db).getProducts('', 1, -1);
    assert.equal(result.page, 1);
    assert.equal(result.pageSize, 20);
    assert.ok(result.items.length <= 20);
    db.close();
});

test('performance migration installs composite operational indexes', () => {
    const db = initDB();
    const indexNames = new Set(db.prepare(`
        SELECT name FROM sqlite_master WHERE type = 'index'
    `).all().map(row => row.name));
    for (const name of [
        'idx_audit_logs_branch_created',
        'idx_journal_entries_branch_posted_date',
        'idx_purchase_invoices_branch_status_date',
        'idx_orders_branch_created',
        'idx_print_jobs_device_status_created'
    ]) {
        assert.equal(indexNames.has(name), true, `missing index ${name}`);
    }

    const plans = [
        {
            sql: 'SELECT * FROM orders WHERE branch_id = 1 ORDER BY created_at DESC LIMIT 25',
            index: 'idx_orders_branch_created'
        },
        {
            sql: "SELECT * FROM purchase_invoices WHERE branch_id = 1 AND status = 'POSTED' ORDER BY date DESC LIMIT 25",
            index: 'idx_purchase_invoices_branch_status_date'
        },
        {
            sql: 'SELECT * FROM audit_logs WHERE branch_id = 1 ORDER BY created_at DESC LIMIT 100',
            index: 'idx_audit_logs_branch_created'
        }
    ];
    for (const expectation of plans) {
        const detail = db.prepare(`EXPLAIN QUERY PLAN ${expectation.sql}`).all()
            .map(row => String(row.detail || ''))
            .join(' ');
        assert.match(detail, new RegExp(expectation.index), detail);
    }
    db.close();
});
