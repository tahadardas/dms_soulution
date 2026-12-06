const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');

process.env.DMS_DB_PATH = ':memory:';

const { initDB } = require('../src/database');
const { POSService } = require('../src/services/pos.service');
const { InventoryService } = require('../src/services/inventoryService');
const { SettingsService } = require('../src/services/settingsService');
const { PrintingService } = require('../src/services/printingService');
const { DeliveryCourierService } = require('../src/services/deliveryCourier.service');
const { AuthService } = require('../src/services/auth');

const setup = () => {
    const db = initDB();
    const admin = db.prepare("SELECT id FROM users WHERE username = 'admin'").get();
    db.prepare(`INSERT INTO users (username, password_hash, role_id, branch_id, is_active, must_change_password)
        VALUES ('cash1', ?, 'admin', 1, 1, 0)`).run(AuthService.hashPassword('StrongPass123!'));
    const cash = db.prepare("SELECT id FROM users WHERE username = 'cash1'").get();
    const categoryId = Number(db.prepare("INSERT INTO categories (name, is_active) VALUES ('عام', 1)").run().lastInsertRowid);
    const product = (name, sku, price) => Number(db.prepare(`
        INSERT INTO products (name, sku, type, price, cost, stock_quantity, min_stock_level, category_id)
        VALUES (?, ?, 'FINISHED_GOOD', ?, 0, 0, 0, ?)
    `).run(name, sku, price, categoryId).lastInsertRowid);
    const a = product('صنف أ', 'FH-A', 100);
    const b = product('صنف ب', 'FH-B', 40);
    const inventory = new InventoryService(db);
    inventory.stockIn({ branchId: 1, productId: a, quantity: 200, unitCost: 0 });
    inventory.stockIn({ branchId: 1, productId: b, quantity: 200, unitCost: 0 });
    const pos = new POSService(db);
    const settings = new SettingsService(db);
    const session = pos.openSession({ userId: cash.id, branchId: 1, openingCash: 0, stationId: 'FH-TEST' });
    return { db, admin, cash, pos, settings, session, a, b };
};
const closed = (fn) => async () => { const ctx = setup(); try { return await fn(ctx); } finally { ctx.db.close(); } };
const setLimit = (ctx, patch) => ctx.settings.updateSettings('pos', { ...ctx.settings.getSettings('pos'), ...patch }, ctx.admin.id);
const reasonOf = (fn) => { try { fn(); } catch (e) { return e; } return null; };

test('FIX-02: an edit that exceeds the cashier discount limit needs a fresh manager approval bound to the new amount', closed(async (ctx) => {
    const { db, admin, cash, pos, session, a } = ctx;
    const created = pos.createOrder({ sessionId: session.id, orderType: 'TAKEAWAY', printNow: false, discountAmount: 20, discountType: 'PERCENTAGE', items: [{ productId: a, quantity: 1 }] }, cash.id);
    setLimit(ctx, { maxCashierDiscountPercent: 10 });
    const err = reasonOf(() => pos.editOrder(created.orderId, { printNow: false, items: [{ productId: a, quantity: 10 }] }, cash.id));
    assert.equal(err?.details?.reason, 'edit_discount_exceeds_authority');
    assert.equal(db.prepare('SELECT status FROM orders WHERE id = ?').get(created.orderId).status !== 'VOID', true);
    assert.equal(db.prepare('SELECT COUNT(*) n FROM orders').get().n, 1);

    const approval = await pos.authorizeEditDiscount(created.orderId, err.details, { managerUsername: 'admin', managerPassword: 'admin123' }, cash.id);
    // An approval for 10 units does not cover 20 units.
    const stale = reasonOf(() => pos.editOrder(created.orderId, { printNow: false, items: [{ productId: a, quantity: 20 }] }, cash.id, approval));
    assert.ok(stale, 'approval for another amount must be refused');
    assert.equal(db.prepare('SELECT COUNT(*) n FROM orders').get().n, 1);

    const edited = pos.editOrder(created.orderId, { printNow: false, items: [{ productId: a, quantity: 10 }] }, cash.id, approval);
    assert.equal(db.prepare('SELECT discount_approved_by FROM orders WHERE id = ?').get(edited.orderId).discount_approved_by, admin.id);
}));

test('FIX-02: a smaller or in-limit discount needs no new approval', closed(async (ctx) => {
    const { db, cash, pos, session, a } = ctx;
    const created = pos.createOrder({ sessionId: session.id, orderType: 'TAKEAWAY', printNow: false, discountAmount: 20, discountType: 'FIXED', items: [{ productId: a, quantity: 2 }] }, cash.id);
    setLimit(ctx, { maxCashierDiscountAmount: 50 });
    const edited = pos.editOrder(created.orderId, { printNow: false, items: [{ productId: a, quantity: 5 }] }, cash.id);
    assert.equal(edited.totalAmount, 480);
    setLimit(ctx, { maxCashierDiscountAmount: 10 });
    const err = reasonOf(() => pos.editOrder(edited.orderId, { printNow: false, items: [{ productId: a, quantity: 6 }] }, cash.id));
    assert.equal(err?.details?.reason, 'edit_discount_exceeds_authority');
    assert.equal(db.prepare("SELECT COUNT(*) n FROM orders WHERE status <> 'VOID'").get().n, 1);
}));

const courierRow = (db, type, value) => Number(db.prepare(`
    INSERT INTO delivery_couriers (name, phone, is_active, commission_enabled, commission_type, commission_value)
    VALUES ('سائق', '0911', 1, 1, ?, ?)`).run(type, value).lastInsertRowid);
const deliveryOrder = (ctx, courierId, type, extra = {}) => ctx.pos.createOrder({
    sessionId: ctx.session.id, orderType: 'DELIVERY', paymentMode: 'PAY_LATER', printNow: false,
    deliveryCourierId: courierId, deliveryCommissionType: type, deliveryPhone: '1', deliveryAddress: 'x',
    items: [{ productId: ctx.a, quantity: 2 }], ...extra
}, ctx.cash.id);

test('FIX-03: an order whose courier commission is paid can be neither edited nor voided', closed(async (ctx) => {
    const { db, admin, cash, pos } = ctx;
    const courier = courierRow(db, 'FIXED_PER_ORDER', 10);
    const order = deliveryOrder(ctx, courier, 'FIXED_PER_ORDER');
    new DeliveryCourierService(db).markCommissionsPaid({ courierId: courier, orderIds: [order.orderId] }, admin.id);
    assert.equal(pos.getOrder(order.orderId).edit.editable, false);
    assert.match(pos.getOrder(order.orderId).edit.reason, /عمولة المندوب/);
    assert.ok(reasonOf(() => pos.editOrder(order.orderId, { printNow: false, items: [{ productId: ctx.a, quantity: 3 }] }, cash.id)));
    await assert.rejects(() => pos.voidOrder({ orderId: order.orderId, reason: 'x', managerUsername: 'admin', managerPassword: 'admin123' }, cash.id),
        (e) => e?.details?.reason === 'courier_commission_paid');
    const row = db.prepare('SELECT status, delivery_commission_status s FROM orders WHERE id = ?').get(order.orderId);
    assert.equal(row.status === 'VOID', false);
    assert.equal(row.s, 'PAID');
    assert.equal(db.prepare('SELECT COUNT(*) n FROM orders').get().n, 1);
}));

test('FIX-03: an unpaid commission is replaced, and cancelled commissions are not counted as earned', closed(async (ctx) => {
    const { db, cash, pos } = ctx;
    const courier = courierRow(db, 'FIXED_PER_ORDER', 10);
    const order = deliveryOrder(ctx, courier, 'FIXED_PER_ORDER');
    pos.editOrder(order.orderId, { printNow: false, items: [{ productId: ctx.a, quantity: 3 }] }, cash.id);
    const stats = new DeliveryCourierService(db).getCourierStats({ courierId: courier })[0];
    assert.equal(stats.earnedCommission, 10);
    assert.equal(stats.pendingCommission, 10);
}));

test('FIX-04: percentage commission keeps its rate; an amount with a rate type is refused', closed(async (ctx) => {
    const { db, cash, pos, a } = ctx;
    const courier = courierRow(db, 'PERCENT_OF_ORDER', 5);
    const order = deliveryOrder(ctx, courier, 'PERCENT_OF_ORDER', { items: [{ productId: a, quantity: 2 }] });
    let row = db.prepare('SELECT delivery_commission_type t, delivery_commission_value v, delivery_commission_amount m FROM orders WHERE id = ?').get(order.orderId);
    assert.deepEqual([row.t, row.v, row.m], ['PERCENT_OF_ORDER', 5, 10]);
    const edited = pos.editOrder(order.orderId, { printNow: false, items: [{ productId: a, quantity: 3 }] }, cash.id);
    row = db.prepare('SELECT delivery_commission_type t, delivery_commission_value v, delivery_commission_amount m FROM orders WHERE id = ?').get(edited.orderId);
    assert.deepEqual([row.t, row.v, row.m], ['PERCENT_OF_ORDER', 5, 15]);

    for (const bad of [
        { deliveryCommissionType: 'PERCENT_OF_ORDER', deliveryCommissionAmount: 10 },
        { deliveryCommissionType: 'FIXED_PER_ORDER', deliveryCommissionAmount: 10 },
        { deliveryCommissionType: 'PERCENT_OF_ORDER', deliveryCommissionValue: 150 },
        { deliveryCommissionType: 'MANUAL', deliveryCommissionValue: 5 },
        { deliveryCommissionType: 'MANUAL', deliveryCommissionAmount: -1 },
        { deliveryCommissionType: 'MANUAL', deliveryCommissionAmount: NaN }
    ]) {
        const err = reasonOf(() => deliveryOrder(ctx, courier, bad.deliveryCommissionType, bad));
        assert.ok(err, `must refuse ${JSON.stringify(bad)}`);
    }
    const manual = deliveryOrder(ctx, courier, 'MANUAL', { deliveryCommissionAmount: 0 });
    assert.equal(db.prepare('SELECT delivery_commission_amount m FROM orders WHERE id = ?').get(manual.orderId).m, 0);
    const fixed = deliveryOrder(ctx, courierRow(db, 'FIXED_PER_ORDER', 7), 'FIXED_PER_ORDER');
    assert.equal(db.prepare('SELECT delivery_commission_amount m FROM orders WHERE id = ?').get(fixed.orderId).m, 7);
}));

test('FIX-04: a courier with commission switched off earns nothing whatever type is echoed', closed(async (ctx) => {
    const { db } = ctx;
    const courier = courierRow(db, 'PERCENT_OF_ORDER', 5);
    db.prepare('UPDATE delivery_couriers SET commission_enabled = 0 WHERE id = ?').run(courier);
    const order = deliveryOrder(ctx, courier, 'PERCENT_OF_ORDER');
    const row = db.prepare('SELECT delivery_commission_type t, delivery_commission_amount m FROM orders WHERE id = ?').get(order.orderId);
    assert.deepEqual([row.t, row.m], ['NONE', 0]);
}));

const printSetup = (ctx, patch) => {
    const printing = new PrintingService(ctx.db);
    const receipt = printing.createPrinter({ name: 'R', type: 'NETWORK', target: 'CASHIER', ip_address: '127.0.0.101', port: 9100, branch_id: 1, is_active: true });
    const kitchen = printing.createPrinter({ name: 'K', type: 'NETWORK', target: 'KITCHEN', ip_address: '127.0.0.102', port: 9100, branch_id: 1, is_active: true });
    printing.createRoute({ scope_type: 'DEFAULT', job_type: 'RECEIPT', branch_id: 1, printer_id: receipt.id, is_active: true });
    printing.createRoute({ scope_type: 'DEFAULT', job_type: 'KOT', branch_id: 1, printer_id: kitchen.id, is_active: true });
    ctx.settings.updateSettings('printing', { ...ctx.settings.getSettings('printing'), ...patch }, ctx.admin.id);
};
const jobsFor = (db, orderId) => db.prepare('SELECT type, content, status FROM print_jobs WHERE json_extract(payload, \'$.order_id\') = ?').all(orderId);

test('FIX-06: receipt and kitchen follow their own policies on edit', closed(async (ctx) => {
    const { db, cash, pos, session, a } = ctx;
    printSetup(ctx, { receiptAfterSale: 'ASK', kitchenPrintMode: 'AUTO' });
    const mk = () => pos.createOrder({ sessionId: session.id, orderType: 'TAKEAWAY', printNow: false, items: [{ productId: a, quantity: 1 }] }, cash.id);
    // ASK + client says no: receipt skipped, kitchen still printed.
    let e = pos.editOrder(mk().orderId, { items: [{ productId: a, quantity: 2 }], receiptIntent: 'NONE', kitchenIntent: 'PRINT' }, cash.id);
    assert.deepEqual(e.printJobs.map(j => j.type), ['KOT']);
    // ASK + yes.
    e = pos.editOrder(mk().orderId, { items: [{ productId: a, quantity: 2 }], receiptIntent: 'PRINT', kitchenIntent: 'NONE' }, cash.id);
    assert.deepEqual(e.printJobs.map(j => j.type), ['RECEIPT']);
    // NONE for both.
    e = pos.editOrder(mk().orderId, { items: [{ productId: a, quantity: 2 }], receiptIntent: 'NONE', kitchenIntent: 'NONE' }, cash.id);
    assert.deepEqual(e.printJobs, []);
    // No client answer under ASK prints no receipt on the server.
    e = pos.editOrder(mk().orderId, { items: [{ productId: a, quantity: 2 }] }, cash.id);
    assert.deepEqual(e.printJobs.map(j => j.type), ['KOT']);
    // AUTO receipt.
    ctx.settings.updateSettings('printing', { ...ctx.settings.getSettings('printing'), receiptAfterSale: 'AUTO', kitchenPrintMode: 'NONE' }, ctx.admin.id);
    e = pos.editOrder(mk().orderId, { items: [{ productId: a, quantity: 2 }] }, cash.id);
    assert.deepEqual(e.printJobs.map(j => j.type), ['RECEIPT']);
}));

test('FIX-06: a kitchen amendment lists only what changed and is not duplicated on replay', closed(async (ctx) => {
    const { db, cash, pos, session, a, b } = ctx;
    printSetup(ctx, { receiptAfterSale: 'NONE', kitchenPrintMode: 'AUTO' });
    const original = pos.createOrder({
        sessionId: session.id, orderType: 'TAKEAWAY', printNow: true, printTypes: ['KOT'],
        items: [{ productId: a, quantity: 2 }, { productId: b, quantity: 1 }]
    }, cash.id);
    db.prepare("UPDATE print_jobs SET status = 'SUCCESS' WHERE json_extract(payload, '$.order_id') = ?").run(original.orderId);
    const lines = db.prepare('SELECT id, product_id FROM order_lines WHERE order_id = ? ORDER BY id').all(original.orderId);
    const uuid = randomUUID();
    const input = {
        clientOperationUuid: uuid, receiptIntent: 'NONE', kitchenIntent: 'PRINT',
        items: [{ productId: a, quantity: 4, originalLineId: lines[0].id }]
    };
    const edited = pos.editOrder(original.orderId, input, cash.id);
    assert.equal(edited.kitchenPrintState, 'AMENDMENT');
    const jobs = jobsFor(db, edited.orderId).filter(j => j.type === 'KOT');
    assert.equal(jobs.length, 1);
    assert.match(jobs[0].content, /تعديل طلب مطبخ/);
    assert.match(jobs[0].content, /من 2 إلى 4/);
    assert.match(jobs[0].content, /حذف/);
    assert.match(jobs[0].content, /صنف ب/);
    const again = pos.editOrder(original.orderId, input, cash.id);
    assert.equal(again.idempotent, true);
    assert.equal(jobsFor(db, edited.orderId).filter(j => j.type === 'KOT').length, 1);
}));

test('FIX-06: unknown previous kitchen state is never assumed unprinted, and an unsent order prints in full', closed(async (ctx) => {
    const { db, cash, pos, session, a } = ctx;
    printSetup(ctx, { receiptAfterSale: 'NONE', kitchenPrintMode: 'AUTO' });
    const mk = () => pos.createOrder({ sessionId: session.id, orderType: 'TAKEAWAY', printNow: true, printTypes: ['KOT'], items: [{ productId: a, quantity: 1 }] }, cash.id);
    const unknown = mk();
    db.prepare("UPDATE print_jobs SET status = 'UNKNOWN_OUTCOME' WHERE json_extract(payload, '$.order_id') = ?").run(unknown.orderId);
    const e1 = pos.editOrder(unknown.orderId, { receiptIntent: 'NONE', kitchenIntent: 'PRINT', items: [{ productId: a, quantity: 2 }] }, cash.id);
    assert.equal(e1.kitchenPrintState, 'AMENDMENT_UNCERTAIN');
    assert.ok(e1.kitchenNotice);
    const unsent = mk();
    const e2 = pos.editOrder(unsent.orderId, { receiptIntent: 'NONE', kitchenIntent: 'PRINT', items: [{ productId: a, quantity: 2 }] }, cash.id);
    assert.equal(e2.kitchenPrintState, 'FULL');
    assert.doesNotMatch(jobsFor(db, e2.orderId).find(j => j.type === 'KOT').content, /تعديل طلب مطبخ/);
}));
