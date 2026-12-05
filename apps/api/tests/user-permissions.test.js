const test = require('node:test');
const assert = require('node:assert/strict');
const Fastify = require('fastify');
const jwt = require('jsonwebtoken');

process.env.DMS_DB_PATH = ':memory:';

const { getDB, resetDB } = require('../src/database');
const { UserService } = require('../src/services/userService');
const { PermissionService } = require('../src/services/permissionService');
const { AuthService } = require('../src/services/auth');
const { InvoiceService } = require('../src/services/invoiceService');
const userRoutes = require('../src/routes/user.routes').default;
const { invoiceRoutes } = require('../src/routes/invoice.routes');
const { registerErrorHandling } = require('../src/errors/errorContract');
const { getJwtSecret } = require('../src/config/security');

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

test('user and permission mutations are atomic and preserve the last active administrator', () => {
    const db = getDB();
    const users = new UserService(db);
    const admin = db.prepare("SELECT id, role_id FROM users WHERE username = 'admin'").get();

    assert.throws(() => users.updateUser(admin.id, { is_active: false }), { code: 'LAST_ACTIVE_ADMIN_REQUIRED' });
    assert.equal(db.prepare('SELECT is_active FROM users WHERE id = ?').get(admin.id).is_active, 1);

    const countBefore = db.prepare('SELECT COUNT(*) AS count FROM users').get().count;
    assert.throws(() => users.createUser({
        username: 'weak-password-user',
        password: 'password1',
        role_id: 'cashier'
    }), { code: 'PASSWORD_WEAK', statusCode: 422 });
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM users').get().count, countBefore);

    assert.throws(
        () => users.createUser({
            username: 'atomic-create',
            password: 'StrongPass123!',
            role_id: 'cashier',
            permissions: ['UNKNOWN.Permission']
        }),
        { code: 'UNKNOWN_PERMISSION' }
    );
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM users').get().count, countBefore);

    const created = users.createUser({
        username: 'atomic-update',
        password: 'StrongPass123!',
        role_id: 'cashier'
    });
    assert.throws(
        () => users.updateUser(Number(created.id), {
            username: 'must-rollback',
            permissions: ['UNKNOWN.Permission']
        }),
        { code: 'UNKNOWN_PERMISSION' }
    );
    assert.equal(
        db.prepare('SELECT username FROM users WHERE id = ?').get(Number(created.id)).username,
        'atomic-update'
    );

    assert.throws(
        () => users.updateUser(Number(created.id), { role_id: 'supervisor' }, {
            userId: Number(created.id),
            roleId: 'cashier'
        }),
        { code: 'SELF_ACCOUNT_MUTATION_FORBIDDEN' }
    );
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

test('POS cashier can save an Arabic delivery customer and find their contact details', async () => {
    resetDB();
    const db = getDB();
    const users = new UserService(db);
    const { id } = users.createUser({ username: 'delivery-cashier', password: 'StrongPass123!', role_id: 'cashier', branch_id: 1 });
    users.setUserPermissions(Number(id), ['POS.Sale']);
    const { accessToken } = await AuthService.login('delivery-cashier', 'StrongPass123!');
    const headers = { authorization: `Bearer ${accessToken}` };
    const app = Fastify({ logger: false });
    registerErrorHandling(app);
    await app.register(invoiceRoutes);
    try {
        const contact = { name: 'ليان الدمشقي', phone: '٠٩٩١٢٣٤٥٦٧', address: 'دمشق، شارع بغداد' };
        const searchUrl = `/customers?search=${encodeURIComponent('ليان')}`;
        const initialSearch = await app.inject({ url: searchUrl, headers });
        assert.equal(initialSearch.statusCode, 200, initialSearch.body);
        assert.deepEqual(initialSearch.json().items, []);
        assert.equal((await app.inject({ method: 'POST', url: '/pos/customers', payload: contact })).statusCode, 401);
        assert.equal((await app.inject({ method: 'POST', url: '/customers', headers, payload: contact })).statusCode, 403);
        assert.equal((await app.inject({ method: 'POST', url: '/pos/customers', headers, payload: { ...contact, opening_balance: 100 } })).statusCode, 422);

        const created = await app.inject({ method: 'POST', url: '/pos/customers', headers, payload: contact });
        assert.equal(created.statusCode, 201, created.body);
        const saved = created.json();
        const listed = (await app.inject({ url: searchUrl, headers })).json().items;
        assert.equal(listed.length, 1);
        assert.equal(listed[0].id, saved.id);
        for (const [field, value] of Object.entries(contact)) assert.equal(listed[0][field], value);
        assert.equal(listed[0].receivable_account_id, saved.receivable_account_id);
        assert.equal((await app.inject({ method: 'POST', url: '/pos/customers', headers, payload: contact })).statusCode, 409);

        const otherContact = { ...contact, phone: '0998765432', address: 'ريف دمشق' };
        const homonym = await app.inject({ method: 'POST', url: '/pos/customers', headers, payload: otherContact });
        assert.equal(homonym.statusCode, 201, homonym.body);
        assert.notEqual(homonym.json().id, saved.id);

        db.prepare('UPDATE customers SET is_active = 0 WHERE id = ?').run(homonym.json().id);
        const active = await app.inject({ url: `${searchUrl}&activeOnly=true&pageSize=1`, headers });
        assert.equal(active.statusCode, 200, active.body);
        assert.deepEqual(active.json().items.map(customer => customer.id), [saved.id]);
        const literal = await app.inject({ url: '/customers?search=%25_', headers });
        assert.equal(literal.statusCode, 200, literal.body);
        assert.deepEqual(literal.json().items, []);
    } finally {
        await app.close();
        resetDB();
    }
});

test('users API saves profile and permissions in one request and returns stable security errors', async () => {
    resetDB();
    const db = getDB();
    const admin = db.prepare("SELECT id, username, role_id, branch_id, token_version FROM users WHERE username = 'admin'").get();
    db.prepare('UPDATE users SET must_change_password = 0 WHERE id = ?').run(admin.id);
    const token = AuthService.generateTokens(admin).accessToken;
    const headers = { authorization: `Bearer ${token}` };
    const app = Fastify({ logger: false });
    registerErrorHandling(app);
    await app.register(userRoutes);
    try {
        const createdResponse = await app.inject({
            method: 'POST',
            url: '/users',
            headers,
            payload: {
                username: 'api-atomic-user',
                password: 'StrongPass123!',
                role_id: 'cashier',
                branch_id: 1,
                is_active: true,
                permissions: ['POS.Sale', 'POS.CashOut']
            }
        });
        assert.equal(createdResponse.statusCode, 200, createdResponse.body);
        const createdId = Number(createdResponse.json().id);
        const permissionService = new PermissionService(db);
        assert.deepEqual(permissionService.getEffectivePermissions(createdId, 'cashier'), ['POS.CashOut', 'POS.Sale']);

        const selfDeactivate = await app.inject({
            method: 'PUT',
            url: `/users/${admin.id}`,
            headers,
            payload: { is_active: false }
        });
        assert.equal(selfDeactivate.statusCode, 403);
        assert.equal(selfDeactivate.json().code, 'SELF_ACCOUNT_MUTATION_FORBIDDEN');
        assert.equal(typeof selfDeactivate.json().requestId, 'string');
    } finally {
        await app.close();
        db.close();
        resetDB();
    }
});

test('1.4.23 SEC-01: non-admin manager cannot access admin, cross-branch users, or escalate privileges, and mutations revoke active sessions', async () => {
    resetDB();
    const db = getDB();
    const users = new UserService(db);
    db.prepare("INSERT OR IGNORE INTO branches (id, name) VALUES (2, 'Branch Two')").run();

    const admin = db.prepare("SELECT * FROM users WHERE username = 'admin'").get();
    db.prepare('UPDATE users SET must_change_password = 0 WHERE id = ?').run(admin.id);

    // Branch-1 manager with user-management permissions + limited POS permissions (does NOT have all permissions)
    const manager = users.createUser({
        username: 'b1-user-mgr',
        password: 'StrongPass123!',
        role_id: 'cashier',
        branch_id: 1,
        permissions: ['SET.ManageUsers', 'SET.ManageRoles', 'POS.Sale']
    });
    const managerRow = db.prepare('SELECT * FROM users WHERE id = ?').get(manager.id);
    const managerActor = {
        userId: Number(managerRow.id),
        username: managerRow.username,
        role: managerRow.role_id,
        branchId: Number(managerRow.branch_id)
    };

    const branch2User = users.createUser({
        username: 'b2-cashier',
        password: 'StrongPass123!',
        role_id: 'cashier',
        branch_id: 2,
        permissions: ['POS.Sale']
    });
    const peerCashier = users.createUser({
        username: 'b1-cashier',
        password: 'StrongPass123!',
        role_id: 'cashier',
        branch_id: 1,
        permissions: ['POS.Sale']
    });
    const peerToken = AuthService.generateTokens(db.prepare('SELECT * FROM users WHERE id = ?').get(peerCashier.id)).accessToken;

    try {
        // Non-admin listing omits admin & branch-2 users
        const listed = users.listUsers(managerActor);
        assert.equal(listed.some(u => u.username === 'admin'), false);
        assert.equal(listed.some(u => u.username === 'b2-cashier'), false);
        assert.equal(listed.some(u => u.username === 'b1-cashier'), true);

        // Non-admin cannot view, edit, or delete admin account
        assert.throws(() => users.getUser(Number(admin.id), managerActor), (err) => err?.code === 'ADMIN_ACCOUNT_PROTECTED');
        assert.throws(() => users.updateUser(Number(admin.id), { username: 'hijacked' }, managerActor), (err) => err?.code === 'ADMIN_ACCOUNT_PROTECTED');
        assert.throws(() => users.deleteUser(Number(admin.id), managerActor), (err) => err?.code === 'ADMIN_ACCOUNT_PROTECTED');

        // Non-admin cannot touch another branch's user
        assert.throws(() => users.getUser(Number(branch2User.id), managerActor), (err) => err?.code === 'BRANCH_ACCESS_DENIED');

        // Non-admin cannot grant a permission they do not hold
        assert.throws(() => users.createUser({
            username: 'escalated',
            password: 'StrongPass123!',
            role_id: 'cashier',
            branch_id: 1,
            permissions: ['POS.Sale', 'ACC.PostJournal']
        }, managerActor), (err) => err?.code === 'TARGET_PRIVILEGE_EXCEEDS_ACTOR');

        // Mutating peer user permissions increments token_version and revokes auth_sessions immediately
        const beforePeer = db.prepare('SELECT token_version FROM users WHERE id = ?').get(peerCashier.id);
        const beforeSessions = db.prepare('SELECT COUNT(*) AS cnt FROM auth_sessions WHERE user_id = ? AND revoked_at IS NULL').get(peerCashier.id);
        assert.ok(beforeSessions.cnt >= 1);

        users.setUserPermissions(Number(peerCashier.id), ['POS.Sale'], managerActor);

        const afterPeer = db.prepare('SELECT token_version FROM users WHERE id = ?').get(peerCashier.id);
        const afterSessions = db.prepare('SELECT COUNT(*) AS cnt FROM auth_sessions WHERE user_id = ? AND revoked_at IS NULL').get(peerCashier.id);
        assert.ok(Number(afterPeer.token_version) > Number(beforePeer.token_version));
        assert.equal(afterSessions.cnt, 0);

        const app = Fastify({ logger: false });
        registerErrorHandling(app);
        await app.register(userRoutes);
        const staleTokenRes = await app.inject({
            method: 'GET',
            url: '/users',
            headers: { authorization: `Bearer ${peerToken}` }
        });
        assert.equal(staleTokenRes.statusCode, 401);
        await app.close();
    } finally {
        db.close();
        resetDB();
    }
});
