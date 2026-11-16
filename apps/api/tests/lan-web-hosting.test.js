const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Fastify = require('fastify');
const { registerPackagedWebHosting } = require('../src/runtime/webHosting');

test('Host serves the packaged SPA while API misses stay JSON and source artifacts stay private', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dms-web-host-'));
    fs.mkdirSync(path.join(dir, 'assets'));
    fs.writeFileSync(path.join(dir, 'index.html'), '<!doctype html><main>DMS LAN</main>');
    fs.writeFileSync(path.join(dir, 'assets', 'app-abc123.js'), 'globalThis.DMS=true');
    fs.writeFileSync(path.join(dir, 'assets', 'app-abc123.js.map'), '{"sources":["secret.ts"]}');
    const app = Fastify();
    registerPackagedWebHosting(app, dir, true);

    try {
        await app.ready();
        const root = await app.inject({ method: 'GET', url: '/' });
        assert.equal(root.statusCode, 200);
        assert.match(root.body, /DMS LAN/);
        assert.equal(root.headers['cache-control'], 'no-store');

        const refreshedRoute = await app.inject({ method: 'GET', url: '/dashboard' });
        assert.equal(refreshedRoute.statusCode, 200);
        assert.match(refreshedRoute.body, /DMS LAN/);

        const asset = await app.inject({ method: 'GET', url: '/assets/app-abc123.js' });
        assert.equal(asset.statusCode, 200);
        assert.match(asset.headers['cache-control'], /immutable/);

        const sourceMap = await app.inject({ method: 'GET', url: '/assets/app-abc123.js.map' });
        assert.equal(sourceMap.statusCode, 404);
        assert.doesNotMatch(sourceMap.body, /secret\.ts/);

        const apiMiss = await app.inject({ method: 'GET', url: '/api/not-real' });
        assert.equal(apiMiss.statusCode, 404);
        assert.match(String(apiMiss.headers['content-type']), /application\/json/);
        assert.deepEqual(apiMiss.json(), { error: 'Not found' });
    } finally {
        await app.close();
        fs.rmSync(dir, { recursive: true, force: true });
    }
});
