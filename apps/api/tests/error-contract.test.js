const test = require('node:test');
const assert = require('node:assert/strict');
const Fastify = require('fastify');
const { z } = require('zod');
const { AppError, registerErrorHandling } = require('../src/errors/errorContract');

test('central API error contract covers supported HTTP states without leaking internal messages', async () => {
    const app = Fastify({ logger: false });
    registerErrorHandling(app);
    const cases = [
        [400, 'BAD_REQUEST'], [401, 'UNAUTHORIZED'], [403, 'FORBIDDEN'], [404, 'NOT_FOUND'],
        [409, 'CONFLICT'], [422, 'VALIDATION_ERROR'], [429, 'RATE_LIMITED'], [500, 'INTERNAL_ERROR']
    ];
    for (const [status, code] of cases) {
        app.get(`/case-${status}`, async () => { throw new AppError(code, status); });
    }
    app.get('/legacy-raw', async (_request, reply) => reply.status(500).send({
        error: 'SQLITE_CONSTRAINT: secret schema detail',
        stack: 'internal stack'
    }));
    app.post('/zod', async request => z.object({ stocktakeId: z.string() }).parse(request.body));
    await app.ready();

    try {
        for (const [status, code] of cases) {
            const response = await app.inject({ method: 'GET', url: `/case-${status}` });
            assert.equal(response.statusCode, status);
            const body = response.json();
            assert.equal(body.code, code);
            assert.equal(typeof body.requestId, 'string');
            assert.equal('message' in body, false);
            assert.equal('error' in body, false);
            assert.equal('stack' in body, false);
        }
        const raw = await app.inject({ method: 'GET', url: '/legacy-raw' });
        assert.deepEqual(Object.keys(raw.json()).sort(), ['code', 'requestId']);
        assert.equal(raw.json().code, 'INTERNAL_ERROR');

        const validation = await app.inject({ method: 'POST', url: '/zod', payload: { stocktakeId: null } });
        assert.equal(validation.statusCode, 422);
        assert.equal(validation.json().code, 'VALIDATION_ERROR');
        assert.deepEqual(validation.json().details, [{ field: 'stocktakeId', code: 'ZOD_INVALID_TYPE' }]);
        assert.equal(JSON.stringify(validation.json()).includes('Expected string'), false);
    } finally {
        await app.close();
    }
});

