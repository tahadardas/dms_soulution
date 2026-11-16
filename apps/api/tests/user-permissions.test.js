const test = require('node:test');
const assert = require('node:assert/strict');

process.env.DMS_DB_PATH = ':memory:';

const { getDB, resetDB } = require('../src/database');
const { UserService } = require('../src/services/userService');
const { PermissionService } = require('../src/services/permissionService');
const { AuthService } = require('../src/services/auth');
const { InvoiceService } = require('../src/services/invoiceService');

test('custom user permissions are exact, enforced, and returned at login', async () => {
    const db = getDB();
    const users = new UserService();
    const created = users.createUser({ username: 'ahmad-pos-only', password: 'StrongPass123!', role_id: 'cashier', branch_id: 1 });
    const userId = Number(created.id);

    users.setUserPermissions(userId, ['POS.Sale', 'POS.CashOut']);
    const permissionService = new PermissionService(db);
    assert.equal(permissionService.hasPermission(userId, 'cashier', 'POS.Sale'), true);
    assert.equal(permissionService.hasPermission(userId, 'cashier', 'POS.CashOut'), true);
    assert.equal(permissionService.hasPermission(userId, 'cashier', 'POS.CloseSession'), false);
    assert.deepEqual(permissionService.getEffectivePermissions(userId, 'cashier'), ['POS.CashOut', 'POS.Sale']);

    const login = await AuthService.login('ahmad-pos-only', 'StrongPass123!');
    assert.deepEqual(login.permissions, ['POS.CashOut', 'POS.Sale']);
    resetDB();
});

test('customer search returns every matching Arabic name with distinguishing details', () => {
    const db = getDB();
    const invoices = new InvoiceService(db);
    invoices.createCustomer({ name: 'طه الأحمد', phone: '0991111111', address: 'دمشق' });
    invoices.createCustomer({ name: 'طه الحسن', phone: '0992222222', address: 'ريف دمشق' });
    invoices.createCustomer({ name: 'محمد طه', phone: '0993333333', address: 'حمص' });
    invoices.createCustomer({ name: 'سليم', phone: '0988888888' });

    const matches = invoices.listCustomers({ search: 'طه', pageSize: 100 });
    assert.equal(matches.length, 3);
    assert.deepEqual(matches.map(row => row.phone).sort(), ['0991111111', '0992222222', '0993333333']);
    resetDB();
});
