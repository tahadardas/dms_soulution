const test = require('node:test');
const assert = require('node:assert/strict');

process.env.DMS_DB_PATH = ':memory:';

const { resetDB, getDB } = require('../src/database');
const { AuthService } = require('../src/services/auth');
const { authenticate } = require('../src/middleware/auth');
const Fastify = require('fastify');
const cors = require('@fastify/cors');
const { CORS_METHODS, getCorsOrigins, getJwtSecret } = require('../src/config/security');

const freshSingletonDb = () => {
    resetDB();
    return getDB();
};

test('default admin login is marked for password change and can change password', async () => {
    const db = freshSingletonDb();
    const login = await AuthService.login('admin', 'admin123');
    assert.equal(login.user.mustChangePassword, true);

    await assert.rejects(
        () => AuthService.changePassword(login.user.id, 'admin123', 'weakpassword1'),
        { code: 'PASSWORD_WEAK', statusCode: 422 }
    );

    const changed = await AuthService.changePassword(login.user.id, 'admin123', 'StrongerPassword123!');
    assert.equal(changed.user.mustChangePassword, false);
    await assert.rejects(() => AuthService.login('admin', 'admin123'), /Invalid credentials/);
    const newLogin = await AuthService.login('admin', 'StrongerPassword123!');
    assert.equal(newLogin.user.mustChangePassword, false);
    resetDB();
});

test('login lockout is applied after repeated failed attempts', async () => {
    const db = freshSingletonDb();
    for (let attempt = 0; attempt < 5; attempt += 1) {
        await assert.rejects(() => AuthService.login('admin', 'wrong-password'), /Invalid credentials/);
    }
    await assert.rejects(() => AuthService.login('admin', 'admin123'), /temporarily locked/i);
    resetDB();
});

test('old access token is rejected after password change increments token_version', async () => {
    const db = freshSingletonDb();
    const login = await AuthService.login('admin', 'admin123');
    const oldAccessToken = login.accessToken;

    await AuthService.changePassword(login.user.id, 'admin123', 'AnotherStrongPassword123!');

    let statusCode = 200;
    const request = {
        headers: { authorization: `Bearer ${oldAccessToken}` },
        url: '/api/protected'
    };
    const reply = {
        code(code) {
            statusCode = code;
            return this;
        },
        send(payload) {
            this.payload = payload;
            return this;
        }
    };

    await authenticate(request, reply);
    assert.equal(statusCode, 401);
    resetDB();
});

test('production rejects default secrets and open CORS', () => {
    const originalNodeEnv = process.env.NODE_ENV;
    const originalJwt = process.env.JWT_SECRET;
    const originalCors = process.env.DMS_CORS_ORIGINS;
    const originalDesktop = process.env.DMS_DESKTOP;

    process.env.NODE_ENV = 'production';
    delete process.env.JWT_SECRET;
    delete process.env.DMS_CORS_ORIGINS;
    delete process.env.DMS_DESKTOP;
    assert.throws(() => getJwtSecret(), /JWT_SECRET/);
    assert.throws(() => getCorsOrigins(), /DMS_CORS_ORIGINS/);

    process.env.JWT_SECRET = 'a-strong-production-secret';
    process.env.DMS_CORS_ORIGINS = '*';
    assert.throws(() => getCorsOrigins(), /cannot contain/);

    process.env.NODE_ENV = originalNodeEnv;
    if (originalJwt === undefined) delete process.env.JWT_SECRET; else process.env.JWT_SECRET = originalJwt;
    if (originalCors === undefined) delete process.env.DMS_CORS_ORIGINS; else process.env.DMS_CORS_ORIGINS = originalCors;
    if (originalDesktop === undefined) delete process.env.DMS_DESKTOP; else process.env.DMS_DESKTOP = originalDesktop;
});

test('production HOST never enables wildcard CORS merely because it was launched by Electron', () => {
    const previous = {
        NODE_ENV: process.env.NODE_ENV,
        DMS_DESKTOP: process.env.DMS_DESKTOP,
        DMS_INSTALLATION_MODE: process.env.DMS_INSTALLATION_MODE,
        DMS_CORS_ORIGINS: process.env.DMS_CORS_ORIGINS
    };
    try {
        process.env.NODE_ENV = 'production';
        process.env.DMS_DESKTOP = 'true';
        process.env.DMS_INSTALLATION_MODE = 'HOST';
        delete process.env.DMS_CORS_ORIGINS;
        assert.throws(() => getCorsOrigins(), /DMS_CORS_ORIGINS/);
        process.env.DMS_CORS_ORIGINS = 'dms-app://bundle,http://127.0.0.1:4780';
        assert.deepEqual(getCorsOrigins(), ['dms-app://bundle', 'http://127.0.0.1:4780']);
        process.env.DMS_CORS_ORIGINS = 'null';
        assert.throws(() => getCorsOrigins(), /null\/file/);
    } finally {
        for (const [key, value] of Object.entries(previous)) {
            if (value === undefined) delete process.env[key]; else process.env[key] = value;
        }
    }
});

test('desktop CORS preflight permits onboarding and settings mutation methods', async () => {
    const app = Fastify();
    await app.register(cors, {
        origin: ['dms-app://bundle'],
        methods: CORS_METHODS
    });
    app.put('/api/onboarding/progress', async () => ({ success: true }));

    try {
        const response = await app.inject({
            method: 'OPTIONS',
            url: '/api/onboarding/progress',
            headers: {
                origin: 'dms-app://bundle',
                'access-control-request-method': 'PUT',
                'access-control-request-headers': 'content-type'
            }
        });

        assert.equal(response.statusCode, 204);
        assert.equal(response.headers['access-control-allow-origin'], 'dms-app://bundle');
        const allowedMethods = String(response.headers['access-control-allow-methods'] || '');
        for (const method of ['PUT', 'PATCH', 'DELETE']) {
            assert.match(allowedMethods, new RegExp(`(?:^|,\\s*)${method}(?:,|$)`));
        }
    } finally {
        await app.close();
    }
});

test('basic permissions are successfully seeded and assigned to admin', () => {
    const db = freshSingletonDb();
    const seededPermissions = db.prepare('SELECT code FROM permissions').all().map(p => p.code);
    assert.ok(seededPermissions.includes('REPORT.ViewDashboard'));
    assert.ok(seededPermissions.includes('REPORT.ViewSales'));
    assert.ok(seededPermissions.includes('POS.Sale'));
    assert.ok(seededPermissions.includes('SET.ManageSettings'));
    assert.ok(seededPermissions.includes('SET.ManagePrinters'));

    const adminPermissions = db.prepare('SELECT permission_code FROM role_permissions WHERE role_id = ?').all('admin').map(rp => rp.permission_code);
    assert.ok(adminPermissions.includes('REPORT.ViewDashboard'));
    assert.ok(adminPermissions.includes('REPORT.ViewSales'));
    resetDB();
});

test('1.4.23 SEC-08 & Epoch JWT: transportSecurity is truthful, invalid TLS config fails closed, and stale databaseEpoch token gets 401', async () => {
    const Fastify = require('fastify');
    const { LanIdentityService } = require('../src/services/lanIdentityService');
    const { getOrCreateDatabaseEpoch, rotateDatabaseEpoch } = require('../src/db/databaseEpoch');
    const { resolveTlsServerOptions } = require('../src/index');
    const { registerErrorHandling } = require('../src/errors/errorContract');
    const userRoutes = require('../src/routes/user.routes').default;

    const db = freshSingletonDb();
    const admin = db.prepare("SELECT * FROM users WHERE username = 'admin'").get();
    db.prepare('UPDATE users SET must_change_password = 0 WHERE id = ?').run(admin.id);
    const { accessToken } = AuthService.generateTokens(admin);

    // Without active TLS, transportSecurity must never overclaim TLS
    delete process.env.DMS_TLS_ENABLED;
    const lan = new LanIdentityService(db);
    assert.equal(lan.getServerInfo().transportSecurity, 'LAN_HTTP');

    process.env.DMS_TLS_ENABLED = 'true';
    process.env.DMS_TLS_KEY_PATH = __filename;
    process.env.DMS_TLS_CERT_PATH = __filename;
    try {
        assert.equal(lan.getServerInfo().transportSecurity, 'TLS');
    } finally {
        delete process.env.DMS_TLS_ENABLED;
        delete process.env.DMS_TLS_KEY_PATH;
        delete process.env.DMS_TLS_CERT_PATH;
    }

    // Enabling TLS without key/cert paths must fail closed
    process.env.DMS_TLS_ENABLED = 'true';
    delete process.env.DMS_TLS_KEY_PATH;
    delete process.env.DMS_TLS_CERT_PATH;
    try {
        assert.throws(() => resolveTlsServerOptions(), /DMS_TLS_KEY_PATH|DMS_TLS_CERT_PATH/i);
    } finally {
        delete process.env.DMS_TLS_ENABLED;
    }

    // Rotating databaseEpoch invalidates previously issued JWTs with AUTH_SESSION_EPOCH_MISMATCH
    const beforeEpoch = getOrCreateDatabaseEpoch();
    assert.ok(beforeEpoch);
    rotateDatabaseEpoch(undefined, 'test-epoch-rotation');

    const app = Fastify({ logger: false });
    registerErrorHandling(app);
    await app.register(userRoutes);
    try {
        const res = await app.inject({
            method: 'GET',
            url: '/users',
            headers: { authorization: `Bearer ${accessToken}` }
        });
        assert.equal(res.statusCode, 401);
        assert.equal(res.json().code, 'AUTH_SESSION_EPOCH_MISMATCH');
    } finally {
        await app.close();
        resetDB();
    }
});
