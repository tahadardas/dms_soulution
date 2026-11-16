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
    assert.equal(RealtimeTicketService.consume(second.ticket, 'KDS').branchId, 1);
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
        const cashierToken = jwt.sign({
            userId: cashierId,
            username: 'printing-cashier',
            role: 'cashier',
            branchId: 1,
            mustChangePassword: false,
            tokenVersion: 0
        }, getJwtSecret(), { expiresIn: '5m' });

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
