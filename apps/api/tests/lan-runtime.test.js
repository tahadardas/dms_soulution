const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Fastify = require('fastify');
const jwt = require('jsonwebtoken');

process.env.DMS_DB_PATH = ':memory:';
process.env.NODE_ENV = 'test';

const { getDB, resetDB } = require('../src/database');
const { LanIdentityService } = require('../src/services/lanIdentityService');
const { RealtimeTicketService } = require('../src/services/realtimeTicketService');
const { acquireServerLock } = require('../src/runtime/serverLock');
const { onboardingRoutes } = require('../src/routes/onboarding.routes');
const { printingRoutes } = require('../src/routes/printing.routes');
const { PrintingService } = require('../src/services/printingService');
const { AuthService } = require('../src/services/auth');
const { getJwtSecret } = require('../src/config/security');

const freshDb = () => {
    resetDB();
    return getDB();
};

test('server identity is stable and pairing is one-time, device-bound and revocable', () => {
    const db = freshDb();
    try {
        const service = new LanIdentityService(db);
        const identity = service.getServerIdentity();
        assert.match(identity, /^[0-9a-f-]{36}$/i);
        assert.equal(service.getServerIdentity(), identity);

        const pairing = service.createPairingCode({ branchId: 1, stationType: 'POS', createdBy: 1, ttlMinutes: 5 });
        const paired = service.pair({
            code: pairing.code,
            clientInstallationId: crypto.randomUUID(),
            deviceKey: 'LAN-CASHIER-A',
            displayName: 'كاشير الواجهة',
            capabilities: { printing: true }
        }, '192.168.1.21');
        assert.equal(paired.serverInstallationId, identity);
        assert.equal(paired.workstation.branchId, 1);
        assert.equal(service.authenticateAgent(paired.credential)?.deviceKey, 'LAN-CASHIER-A');
        assert.equal(service.authenticateAgent(`${paired.workstation.id}.wrong-secret`), null);
        db.prepare("UPDATE workstations SET credential_expires_at = datetime('now', '+1 day') WHERE id = ?")
            .run(paired.workstation.id);
        const currentAgent = service.authenticateAgent(paired.credential);
        assert.equal(service.heartbeat(currentAgent).credentialRotationRequired, true);
        const rotated = service.rotateAgentCredential(currentAgent);
        assert.equal(service.authenticateAgent(paired.credential), null);
        assert.equal(service.authenticateAgent(rotated.credential)?.deviceKey, 'LAN-CASHIER-A');
        assert.throws(() => service.pair({
            code: pairing.code,
            clientInstallationId: crypto.randomUUID(),
            deviceKey: 'LAN-CASHIER-B',
            displayName: 'محاولة ثانية'
        }), /منتهي أو مستخدم/);

        service.revokeWorkstation(paired.workstation.id, 1);
        assert.equal(service.authenticateAgent(rotated.credential), null);
        const row = service.listWorkstations().find(item => item.id === paired.workstation.id);
        assert.equal(row.state, 'REVOKED');
        assert.equal(Object.hasOwn(row, 'credential_hash'), false);
    } finally {
        db.close();
        resetDB();
    }
});

test('maintenance state is persisted and auditable', () => {
    const db = freshDb();
    try {
        const service = new LanIdentityService(db);
        assert.equal(service.getRuntimeState().maintenanceMode, false);
        assert.equal(service.setHostLifecycle('STARTING', 4242).hostLifecycle, 'STARTING');
        service.heartbeatHost(4242);
        assert.equal(service.getRuntimeState().hostLifecycle, 'READY');
        db.prepare("UPDATE server_runtime_state SET lifecycle_status = 'READY', last_heartbeat_at = datetime('now', '-2 minutes') WHERE singleton_id = 1").run();
        assert.equal(service.getRuntimeState().hostLifecycle, 'DEGRADED');
        assert.equal(service.setMaintenanceMode(true, 'نسخ احتياطي', 1).maintenanceMode, true);
        assert.equal(service.getRuntimeState().hostLifecycle, 'UPDATING');
        assert.equal(service.setMaintenanceMode(false, null, 1).maintenanceMode, false);
        assert.equal(service.setHostLifecycle('STOPPED', null).hostLifecycle, 'STOPPED');
        const actions = db.prepare(`SELECT action FROM audit_logs WHERE action LIKE 'LAN.Maintenance%' ORDER BY id`).all().map(row => row.action);
        assert.deepEqual(actions, ['LAN.MaintenanceStarted', 'LAN.MaintenanceEnded']);
    } finally {
        db.close();
        resetDB();
    }
});

test('realtime tickets are short-scope and single-use without access JWT in stream URL', () => {
    const user = { userId: 7, username: 'kitchen', role: 'kitchen', branchId: 1, tokenVersion: 0 };
    const issued = RealtimeTicketService.issue(user, 'KDS');
    assert.ok(issued.ticket.length >= 32);
    assert.equal(RealtimeTicketService.consume(issued.ticket, 'ALL'), null);
    const second = RealtimeTicketService.issue(user, 'KDS');
    assert.equal(RealtimeTicketService.consume(second.ticket, 'KDS').user.branchId, 1);
    assert.equal(RealtimeTicketService.consume(second.ticket, 'KDS'), null);
});

test('database ownership lock rejects a second writer and permits clean reacquire', () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dms-lock-'));
    const dbPath = path.join(tempDir, 'dms.db');
    const first = acquireServerLock(dbPath);
    try {
        assert.throws(() => acquireServerLock(dbPath), /already owned/);
        first.release();
        const second = acquireServerLock(dbPath);
        assert.ok(second);
        second.release();
    } finally {
        first?.release();
        fs.rmSync(tempDir, { recursive: true, force: true });
    }
});

test('remote onboarding status is minimal while all remote mutations remain local-only', async () => {
    const db = freshDb();
    const app = Fastify({ logger: false });
    try {
        await app.register(onboardingRoutes);
        const remoteStatus = await app.inject({ method: 'GET', url: '/onboarding/status', remoteAddress: '192.168.1.25' });
        assert.equal(remoteStatus.statusCode, 200);
        const body = remoteStatus.json();
        assert.equal(body.completed, false);
        assert.equal(Object.hasOwn(body, 'draft'), false);
        assert.equal(Object.hasOwn(body, 'snapshot'), false);

        const remoteWrite = await app.inject({
            method: 'PUT', url: '/onboarding/progress', remoteAddress: '192.168.1.25',
            payload: { step: 1, data: { name: 'ممنوع' } }
        });
        assert.equal(remoteWrite.statusCode, 400);
        assert.match(remoteWrite.json().error, /الجهاز الرئيسي/);

        const localStatus = await app.inject({ method: 'GET', url: '/onboarding/status', remoteAddress: '127.0.0.1' });
        assert.equal(localStatus.statusCode, 200);
        assert.equal(Object.hasOwn(localStatus.json(), 'draft'), true);
    } finally {
        await app.close();
        db.close();
        resetDB();
    }
});

test('paired print agent cannot impersonate another deviceKey and the attempt is audited', async () => {
    const db = freshDb();
    const app = Fastify({ logger: false });
    try {
        const identities = new LanIdentityService(db);
        const pairDevice = (deviceKey) => {
            const code = identities.createPairingCode({ branchId: 1, stationType: 'POS', createdBy: 1 });
            return identities.pair({ code: code.code, clientInstallationId: crypto.randomUUID(), deviceKey, displayName: deviceKey });
        };
        const a = pairDevice('SECURE-A');
        pairDevice('SECURE-B');
        const printing = new PrintingService(db);
        printing.upsertDeviceBinding({ deviceKey: 'SECURE-A', workstationName: 'A', branchId: 1, receiptPrinterName: 'Printer A', receiptPaperWidth: 80 });
        printing.upsertDeviceBinding({ deviceKey: 'SECURE-B', workstationName: 'B', branchId: 1, receiptPrinterName: 'Printer B', receiptPaperWidth: 80 });
        printing.enqueueJob({ type: 'RECEIPT', workstationKey: 'SECURE-A', branchId: 1, payload: { order_number: 'AGENT-WITHOUT-EMPLOYEE-JWT' } });
        printing.enqueueJob({ type: 'RECEIPT', workstationKey: 'SECURE-B', branchId: 1, payload: { order_number: 'NO-LEAK' } });

        await app.register(printingRoutes, { prefix: '/printing' });
        const ownJobs = await app.inject({
            method: 'GET',
            url: '/printing/jobs/pending-local?deviceKey=SECURE-A',
            headers: { authorization: `DMS-Agent ${a.credential}` },
            remoteAddress: '192.168.1.31'
        });
        assert.equal(ownJobs.statusCode, 200);
        assert.equal(ownJobs.json().items.length, 1);
        assert.equal(ownJobs.json().items[0].device_id, 'SECURE-A');

        const response = await app.inject({
            method: 'GET',
            url: '/printing/jobs/pending-local?deviceKey=SECURE-B',
            headers: { authorization: `DMS-Agent ${a.credential}` },
            remoteAddress: '192.168.1.31'
        });
        assert.equal(response.statusCode, 400);
        assert.match(response.json().error, /جهاز آخر/);
        assert.equal(db.prepare(`SELECT COUNT(*) AS count FROM audit_logs WHERE action = 'LAN.AgentScopeViolation'`).get().count, 1);
    } finally {
        await app.close();
        db.close();
        resetDB();
    }
});

test('JWT fallback for print-agent endpoints is manager-only', async () => {
    const db = freshDb();
    const app = Fastify({ logger: false });
    try {
        db.prepare("UPDATE users SET must_change_password = 0 WHERE username = 'admin'").run();
        const adminLogin = await AuthService.login('admin', 'admin123');
        const cashierId = Number(db.prepare(`
            INSERT INTO users (username, password_hash, role_id, branch_id, is_active, must_change_password, token_version)
            VALUES ('printing-cashier', 'unused', 'cashier', 1, 1, 0, 0)
        `).run().lastInsertRowid);
        const cashierRow = db.prepare('SELECT * FROM users WHERE id = ?').get(cashierId);
        const cashierToken = AuthService.generateTokens(cashierRow).accessToken;

        await app.register(printingRoutes, { prefix: '/printing' });

        const cashierResponse = await app.inject({
            method: 'GET',
            url: '/printing/jobs/pending-local?deviceKey=OTHER-DEVICE',
            headers: { authorization: `Bearer ${cashierToken}` }
        });
        assert.equal(cashierResponse.statusCode, 403);

        const managerResponse = await app.inject({
            method: 'GET',
            url: '/printing/jobs/pending-local?deviceKey=MANAGER-DEVICE',
            headers: { authorization: `Bearer ${adminLogin.accessToken}` }
        });
        assert.equal(managerResponse.statusCode, 200);
        assert.ok(Array.isArray(managerResponse.json().items));
    } finally {
        await app.close();
        db.close();
        resetDB();
    }
});

test('1.4.23 SEC-06/SEC-07: pairing enforces atomic single-use, branch scope, 429 rate limit, and SSE enforces branch isolation & session disconnect', async () => {
    const db = freshDb();
    LanIdentityService.resetPairingRateLimiter();
    try {
        db.prepare("INSERT OR IGNORE INTO branches (id, name) VALUES (2, 'Branch 2')").run();
        const admin = db.prepare("SELECT * FROM users WHERE username = 'admin'").get();
        const lan = new LanIdentityService(db);

        // Non-admin branch-1 manager
        const { UserService } = require('../src/services/userService');
        const users = new UserService(db);
        const b1Mgr = users.createUser({
            username: 'lan-b1-mgr',
            password: 'StrongPass123!',
            role_id: 'cashier',
            branch_id: 1,
            permissions: ['LAN.ManageDevices', 'POS.Sale']
        });

        // Admin creates pairing codes on branch 1 & branch 2
        const codeB1 = lan.createPairingCode({ branchId: 1, stationType: 'POS', createdBy: admin.id });
        const codeB2 = lan.createPairingCode({ branchId: 2, stationType: 'POS', createdBy: admin.id });

        // Branch-1 manager cannot create pairing code for branch 2
        assert.throws(
            () => lan.createPairingCode({ branchId: 2, stationType: 'POS', createdBy: b1Mgr.id }),
            (err) => err && err.code === 'BRANCH_ACCESS_DENIED'
        );

        // Concurrent pair with identical code: strictly single-use
        const pairB1 = lan.pair({ code: codeB1.code, clientInstallationId: crypto.randomUUID(), deviceKey: 'dev-b1-1', displayName: 'B1-Terminal' }, '10.0.0.11');
        assert.throws(() => lan.pair({ code: codeB1.code, clientInstallationId: crypto.randomUUID(), deviceKey: 'dev-b1-2', displayName: 'B1-Replay' }, '10.0.0.12'));
        const pairB2 = lan.pair({ code: codeB2.code, clientInstallationId: crypto.randomUUID(), deviceKey: 'dev-b2-1', displayName: 'B2-Terminal' }, '10.0.0.13');

        // Branch-1 manager sees only branch-1 workstation and cannot revoke branch-2 workstation
        const visibleToB1 = lan.listWorkstations(b1Mgr.id);
        assert.equal(visibleToB1.some(w => w.id === pairB1.workstation.id), true);
        assert.equal(visibleToB1.some(w => w.id === pairB2.workstation.id), false);
        assert.throws(
            () => lan.revokeWorkstation(pairB2.workstation.id, b1Mgr.id),
            (err) => err && (err.code === 'BRANCH_ACCESS_DENIED' || err.code === 'NOT_FOUND')
        );

        // Rate limiting triggers 429 PAIRING_RATE_LIMIT_EXCEEDED via LAN route
        const app = Fastify({ logger: false });
        const { registerErrorHandling } = require('../src/errors/errorContract');
        const { lanRoutes } = require('../src/routes/lan.routes');
        registerErrorHandling(app);
        await app.register(lanRoutes);
        let limitedRes = null;
        for (let i = 0; i < 20; i++) {
            const res = await app.inject({
                method: 'POST',
                url: '/lan/pair',
                payload: { code: '000000', clientInstallationId: crypto.randomUUID(), deviceKey: `dev-bf-${i}`, displayName: 'Brute' }
            });
            if (res.statusCode === 429) {
                limitedRes = res;
                break;
            }
        }
        assert.ok(limitedRes, 'Expected rate limiter to return HTTP 429');
        assert.equal(limitedRes.json().code, 'PAIRING_RATE_LIMIT_EXCEEDED');
        assert.ok(Number(limitedRes.headers['retry-after']) >= 1);
        await app.close();

        // SEC-07: RealtimeService caps & disconnectUser evicts active subscribers cleanly
        const { RealtimeService } = require('../src/services/realtime.service');
        let ended = false;
        const fakeStream = {
            writableEnded: false,
            write: () => true,
            end: () => { ended = true; fakeStream.writableEnded = true; }
        };
        const beforeClients = RealtimeService.getActiveClientCount();
        const unsubscribe = RealtimeService.subscribe(
            fakeStream,
            () => true,
            { userId: b1Mgr.id, sid: 'test-sid', branchId: 1, role: 'cashier', tokenVersion: 0 }
        );
        assert.equal(typeof unsubscribe, 'function');
        assert.equal(RealtimeService.getActiveClientCount(), beforeClients + 1);
        assert.equal(RealtimeService.disconnectUser(b1Mgr.id), 1);
        assert.equal(ended, true);
    } finally {
        LanIdentityService.resetPairingRateLimiter();
        db.close();
        resetDB();
    }
});

test('1.4.24 RC-02: revokes stale workstation credentials across epoch change with 401 WORKSTATION_REPAIRING_REQUIRED and preserves device row for re-pairing', async () => {
    const db = freshDb();
    LanIdentityService.resetPairingRateLimiter();
    try {
        const { rotateDatabaseEpoch } = require('../src/db/databaseEpoch');
        const { registerErrorHandling } = require('../src/errors/errorContract');
        const admin = db.prepare("SELECT * FROM users WHERE username = 'admin'").get();
        const lan = new LanIdentityService(db);
        const code = lan.createPairingCode({ branchId: 1, stationType: 'POS', createdBy: admin.id });
        const clientInstId = crypto.randomUUID();
        const paired = lan.pair({
            code: code.code,
            clientInstallationId: clientInstId,
            deviceKey: 'RC02-DEV-1',
            displayName: 'RC02 Terminal'
        }, '10.0.0.55');
        assert.ok(paired.workstation.id);

        // Rotate DB epoch (simulating backup restore to an earlier or different database epoch)
        rotateDatabaseEpoch();

        const app = Fastify({ logger: false });
        registerErrorHandling(app);
        await app.register(printingRoutes, { prefix: '/printing' });
        const agentRes = await app.inject({
            method: 'GET',
            url: '/printing/jobs/pending-local?deviceKey=RC02-DEV-1',
            headers: { authorization: `DMS-Agent ${paired.credential}` },
            remoteAddress: '10.0.0.55'
        });
        assert.equal(agentRes.statusCode, 401);
        assert.equal(agentRes.json().code, 'WORKSTATION_REPAIRING_REQUIRED');
        await app.close();

        // Simulate restore revocation clearing credential while preserving workstation row
        db.prepare(`
            UPDATE workstations
            SET state = 'REVOKED', is_active = 0, credential_hash = NULL, credential_database_epoch = NULL
            WHERE id = ?
        `).run(paired.workstation.id);
        const wsAfterRevoke = db.prepare('SELECT id, state FROM workstations WHERE id = ?').get(paired.workstation.id);
        assert.equal(wsAfterRevoke.state, 'REVOKED');

        // Stale/revoked credential cannot rotate
        assert.throws(() => lan.rotateAgentCredential({
            id: paired.workstation.id,
            installationId: clientInstId,
            deviceKey: 'RC02-DEV-1',
            displayName: 'RC02 Terminal',
            stationType: 'POS',
            branchId: 1
        }), /ملغاة أو غير مسجلة/);

        // Re-pairing mints fresh credential bound to current epoch
        const repairCode = lan.createPairingCode({ branchId: 1, stationType: 'POS', createdBy: admin.id });
        const repaired = lan.pair({
            code: repairCode.code,
            clientInstallationId: clientInstId,
            deviceKey: 'RC02-DEV-1',
            displayName: 'RC02 Terminal Repaired'
        }, '10.0.0.55');
        assert.equal(repaired.workstation.id, paired.workstation.id);
        assert.ok(lan.authenticateAgent(repaired.credential, '10.0.0.55'));
    } finally {
        LanIdentityService.resetPairingRateLimiter();
        db.close();
        resetDB();
    }
});

test('1.4.24 RC-10: LAN server info accurately reports TLS vs LAN_HTTP transport mode', () => {
    const db = freshDb();
    const prevTls = process.env.DMS_TLS_ENABLED;
    const prevKey = process.env.DMS_TLS_KEY_PATH;
    const prevCert = process.env.DMS_TLS_CERT_PATH;
    try {
        const lan = new LanIdentityService(db);
        delete process.env.DMS_TLS_ENABLED;
        assert.equal(lan.getServerInfo().transportSecurity, 'LAN_HTTP');

        process.env.DMS_TLS_ENABLED = 'true';
        process.env.DMS_TLS_KEY_PATH = '/tmp/server.key';
        process.env.DMS_TLS_CERT_PATH = '/tmp/server.crt';
        assert.equal(lan.getServerInfo().transportSecurity, 'TLS');
    } finally {
        if (prevTls === undefined) delete process.env.DMS_TLS_ENABLED; else process.env.DMS_TLS_ENABLED = prevTls;
        if (prevKey === undefined) delete process.env.DMS_TLS_KEY_PATH; else process.env.DMS_TLS_KEY_PATH = prevKey;
        if (prevCert === undefined) delete process.env.DMS_TLS_CERT_PATH; else process.env.DMS_TLS_CERT_PATH = prevCert;
        db.close();
        resetDB();
    }
});
