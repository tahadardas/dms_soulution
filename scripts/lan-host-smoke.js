'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const repositoryRoot = path.resolve(__dirname, '..');
const apiEntry = path.join(repositoryRoot, 'apps', 'api', 'dist', 'index.js');
const webDist = path.join(repositoryRoot, 'apps', 'web', 'dist');

const reservePort = () => new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
        const address = server.address();
        const port = typeof address === 'object' && address ? address.port : 0;
        server.close(error => error ? reject(error) : resolve(port));
    });
});

const request = (port, requestPath) => new Promise((resolve, reject) => {
    const call = http.get({ hostname: '127.0.0.1', port, path: requestPath, timeout: 3_000 }, response => {
        const chunks = [];
        response.on('data', chunk => chunks.push(chunk));
        response.on('end', () => resolve({
            status: response.statusCode,
            headers: response.headers,
            body: Buffer.concat(chunks)
        }));
    });
    call.once('timeout', () => call.destroy(new Error(`Timeout requesting ${requestPath}`)));
    call.once('error', reject);
});

const waitForHealth = async (port, child) => {
    const deadline = Date.now() + 30_000;
    while (Date.now() < deadline) {
        if (child.exitCode !== null) throw new Error(`Host exited early with code ${child.exitCode}`);
        try {
            const response = await request(port, '/api/health');
            if (response.status === 200) return;
        } catch {
            // The first migrations may still be running.
        }
        await new Promise(resolve => setTimeout(resolve, 200));
    }
    throw new Error('Timed out waiting for the DMS Host API.');
};

const terminate = child => new Promise(resolve => {
    if (child.exitCode !== null) return resolve();
    const timeout = setTimeout(() => {
        child.kill('SIGKILL');
        resolve();
    }, 5_000);
    child.once('exit', () => {
        clearTimeout(timeout);
        resolve();
    });
    child.kill('SIGTERM');
});

const run = async () => {
    assert.ok(fs.existsSync(apiEntry), 'Build apps/api before running the LAN Host smoke test.');
    assert.ok(fs.existsSync(path.join(webDist, 'index.html')), 'Build apps/web before running the LAN Host smoke test.');

    const temporaryRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dms-lan-host-smoke-'));
    const uploadsDirectory = path.join(temporaryRoot, 'uploads');
    const backupsDirectory = path.join(temporaryRoot, 'backups');
    fs.mkdirSync(uploadsDirectory, { recursive: true });
    fs.mkdirSync(backupsDirectory, { recursive: true });
    fs.writeFileSync(path.join(uploadsDirectory, 'probe.txt'), 'DMS-UPLOAD-PROBE', 'utf8');
    const port = await reservePort();
    const output = [];
    const child = spawn(process.execPath, [apiEntry], {
        cwd: repositoryRoot,
        windowsHide: true,
        env: {
            ...process.env,
            NODE_ENV: 'production',
            DMS_PORT: String(port),
            DMS_HOST: '127.0.0.1',
            DMS_DB_PATH: path.join(temporaryRoot, 'dms.db'),
            DMS_UPLOADS_DIR: uploadsDirectory,
            DMS_BACKUP_DIR: backupsDirectory,
            DMS_INSTALLATION_MODE: 'HOST',
            DMS_SERVE_WEB: 'true',
            DMS_WEB_DIST: webDist,
            DMS_ENABLE_LEGACY_ROOT_ROUTES: 'false',
            DMS_APP_VERSION: 'lan-smoke',
            DMS_CORS_ORIGINS: `dms-app://bundle,http://127.0.0.1:${port}`,
            JWT_SECRET: 'lan-smoke-jwt-secret-with-at-least-thirty-two-characters',
            REFRESH_SECRET: 'lan-smoke-refresh-secret-with-at-least-thirty-two-characters',
            DMS_BOOTSTRAP_ADMIN_PASSWORD: 'Dms-Smoke-Admin-Only-2026!'
        },
        stdio: ['ignore', 'pipe', 'pipe']
    });
    child.stdout.on('data', chunk => output.push(String(chunk)));
    child.stderr.on('data', chunk => output.push(String(chunk)));

    try {
        await waitForHealth(port, child);

        const health = await request(port, '/api/health');
        assert.equal(health.status, 200);
        assert.equal(JSON.parse(health.body.toString('utf8')).status, 'ok');

        const serverInfo = await request(port, '/api/server-info');
        assert.equal(serverInfo.status, 200);
        const identity = JSON.parse(serverInfo.body.toString('utf8'));
        assert.equal(identity.product, 'DMS Restaurant POS');
        assert.equal(identity.installationMode, 'HOST');
        assert.match(identity.installationId, /^[0-9a-f-]{36}$/i);
        assert.equal(identity.hostLifecycle, 'READY');

        for (const spaPath of ['/', '/login', '/dashboard', '/kds']) {
            const page = await request(port, spaPath);
            assert.equal(page.status, 200, `${spaPath} must resolve through the SPA fallback`);
            assert.match(page.headers['content-type'] || '', /text\/html/);
            assert.match(page.body.toString('utf8'), /<div id="root"><\/div>/);
        }

        const upload = await request(port, '/uploads/probe.txt');
        assert.equal(upload.status, 200);
        assert.equal(upload.body.toString('utf8'), 'DMS-UPLOAD-PROBE');

        const apiMiss = await request(port, '/api/route-that-does-not-exist');
        assert.equal(apiMiss.status, 404);
        assert.match(apiMiss.headers['content-type'] || '', /application\/json/);
        const apiMissBody = JSON.parse(apiMiss.body.toString('utf8'));
        assert.equal(apiMissBody.code, 'NOT_FOUND');
        assert.match(apiMissBody.requestId, /^req-/);
        assert.equal('error' in apiMissBody, false);
        assert.equal('stack' in apiMissBody, false);

        const blockedSourceMap = await request(port, '/assets/private.map');
        assert.equal(blockedSourceMap.status, 404);
        assert.match(blockedSourceMap.headers['content-type'] || '', /application\/json/);

        assert.ok(fs.existsSync(path.join(temporaryRoot, 'dms.db')), 'Host database was not created.');
        process.stdout.write(`LAN Host smoke PASS (HTTP ${port}, isolated database)\n`);
    } catch (error) {
        const recentOutput = output.join('').slice(-12_000);
        throw new Error(`${error.stack || error}\n--- Host output ---\n${recentOutput}`);
    } finally {
        await terminate(child);
        fs.rmSync(temporaryRoot, { recursive: true, force: true });
    }
};

run().catch(error => {
    process.stderr.write(`${error.stack || error}\n`);
    process.exitCode = 1;
});
