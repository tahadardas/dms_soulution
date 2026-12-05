const { test, expect } = require('@playwright/test');

const API = 'http://api.dms.test';
const SCOPE = { installationId: 'inst-idb', databaseEpoch: 'epoch-idb', userId: 7, branchId: 1, stationId: 'ST-1', sessionId: 'SESS-1' };

/** A tab of the app origin with the real modules loaded and a verified identity. */
async function openWindow(context) {
    const page = await context.newPage();
    await page.route('**/__idb', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>idb</title>' }));
    await page.goto('/__idb');
    await page.evaluate(async ({ API, SCOPE }) => {
        localStorage.setItem('dms-outbox-installation-map', JSON.stringify({ [API]: SCOPE.installationId }));
        localStorage.setItem('dms-outbox-epoch-map', JSON.stringify({ [API]: SCOPE.databaseEpoch }));
        sessionStorage.setItem('dms-auth', JSON.stringify({ user: { id: SCOPE.userId }, accessToken: 'token-1', refreshToken: 'r', permissions: [] }));
        const [ops, store, sync] = await Promise.all([
            import('/src/services/pendingFinancialOperationService.ts'),
            import('/src/services/outboxStore.ts'),
            import('/src/services/outboxSyncService.ts')
        ]);
        sync.setOutboxSyncBaseUrl(API);
        window.dms = {
            ops: ops.pendingFinancialOperationService,
            store: store.outboxStore,
            sync,
            async prepare(reason) {
                const { operation } = await ops.pendingFinancialOperationService.prepareOperation({
                    operationType: 'POS_ORDER', ...SCOPE, intentId: reason,
                    payload: { sessionId: SCOPE.sessionId, items: [{ productId: 1, quantity: 1 }], notes: reason }
                });
                return operation;
            },
            entry(operation) {
                return {
                    id: operation.operationId, clientOrderUuid: operation.operationId, data: operation.payload,
                    status: 'pending', attemptCount: 0, createdAt: new Date().toISOString(), kind: 'order', scope: SCOPE
                };
            },
            async code(work) {
                try { await work(); return 'OK'; } catch (error) { return error.message; }
            }
        };
    }, { API, SCOPE });
    return page;
}

test('a stale attempt cannot overwrite the new owner or reopen a committed operation', async ({ context }) => {
    const a = await openWindow(context);
    const b = await openWindow(context);
    const id = await a.evaluate(async () => {
        const op = await window.dms.prepare('stale');
        await window.dms.ops.markSubmitting(op.operationId, { ownerId: 'A', attemptId: 'a1', leaseTtlMs: 50 });
        return op.operationId;
    });
    await a.waitForTimeout(120);
    await b.evaluate(id => window.dms.ops.markSubmitting(id, { ownerId: 'B', attemptId: 'b1', leaseTtlMs: 30000 }), id);

    const late = await a.evaluate(async id => {
        const lease = { ownerId: 'A', attemptId: 'a1' };
        const uncertain = await window.dms.code(() => window.dms.ops.markUncertain(id, 'LATE', false, lease));
        const rejected = await window.dms.code(() => window.dms.ops.markRejected(id, 'LATE', { serverConfirmedRejection: true, ...lease }));
        return { uncertain, rejected, current: await window.dms.ops.getById(id) };
    }, id);
    expect(late.uncertain).toContain('SUBMISSION_LEASE_MISMATCH');
    expect(late.rejected).toContain('SUBMISSION_LEASE_MISMATCH');
    expect(late.current).toMatchObject({ status: 'SUBMITTING', submissionOwnerId: 'B', submissionAttemptId: 'b1' });

    await b.evaluate(id => window.dms.ops.markCommitted(id, { orderId: 'ORD-B' }, { ownerId: 'B', attemptId: 'b1' }), id);
    const after = await a.evaluate(async id => {
        await window.dms.code(() => window.dms.ops.markUncertain(id, 'LATE', false, { ownerId: 'A', attemptId: 'a1' }));
        const op = await window.dms.ops.getById(id);
        const queued = await window.dms.store.saveEntryWithUncertainOperation(window.dms.entry(op), 'LATE');
        return { status: op.status, result: op.result, queued: queued.status, pending: (await window.dms.store.getAll('pending')).length };
    }, id);
    expect(after).toEqual({ status: 'COMMITTED', result: { orderId: 'ORD-B' }, queued: 'ALREADY_COMMITTED', pending: 0 });
});

test('no POST leaves without ownership, including after a lease is lost during auth refresh', async ({ context }) => {
    const page = await openWindow(context);
    let posts = 0;
    await context.route(`${API}/**`, route => {
        const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' };
        if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
        if (route.request().method() === 'POST') posts += 1;
        return route.fulfill({ status: 401, headers, contentType: 'application/json', body: JSON.stringify({ code: 'UNAUTHORIZED', message: 'expired' }) });
    });

    const refused = await page.evaluate(async () => {
        const op = await window.dms.prepare('no-owner');
        await window.dms.ops.markSubmitting(op.operationId, { ownerId: 'A', attemptId: 'a1' });
        return window.dms.code(() => window.dms.sync.dispatchOwnedFinancialOperation({
            operationId: op.operationId, lease: { ownerId: 'B', attemptId: 'b1' }, path: '/pos/orders', body: op.payload, refreshAuth: null
        }));
    });
    expect(refused).toContain('DISPATCH_REFUSED:SUBMISSION_LEASE_MISMATCH');
    expect(posts).toBe(0);

    const duringRefresh = await page.evaluate(async () => {
        const op = await window.dms.prepare('refresh');
        const lease = { ownerId: 'A', attemptId: 'a2' };
        await window.dms.ops.markSubmitting(op.operationId, lease);
        const message = await window.dms.code(() => window.dms.sync.dispatchOwnedFinancialOperation({
            operationId: op.operationId, lease, path: '/pos/orders', body: op.payload,
            refreshAuth: async () => {
                // The lease lapses and another window takes the operation while the token refreshes
                await window.dms.ops.renewSubmissionLease(op.operationId, { ...lease, leaseTtlMs: -1 });
                await window.dms.ops.markSubmitting(op.operationId, { ownerId: 'B', attemptId: 'b2' });
                return 'token-2';
            }
        }));
        return { message, current: await window.dms.ops.getById(op.operationId) };
    });
    expect(posts).toBe(1);
    expect(duringRefresh.message).not.toBe('OK');
    expect(duringRefresh.current).toMatchObject({ status: 'SUBMITTING', submissionOwnerId: 'B' });
});

test('a failed transaction stores nothing and is never reported as queued', async ({ context }) => {
    const page = await openWindow(context);
    const outcome = await page.evaluate(async () => {
        const op = await window.dms.prepare('abort');
        const lease = { ownerId: 'A', attemptId: 'a1' };
        await window.dms.ops.markSubmitting(op.operationId, lease);
        // A value IndexedDB cannot clone makes the write of the pair fail inside the transaction
        const broken = { ...window.dms.entry(op), serverResult: { handler: () => 1 } };
        let status = 'THREW';
        try { status = (await window.dms.store.saveEntryWithUncertainOperation(broken, 'X', undefined, lease)).status; } catch { /* expected */ }
        return {
            status,
            entry: await window.dms.store.get(op.operationId),
            operation: (await window.dms.ops.getById(op.operationId)).status
        };
    });
    expect(outcome).toEqual({ status: 'THREW', entry: null, operation: 'SUBMITTING' });
});

test('other users and restored databases never expose or replay a payload', async ({ context }) => {
    const page = await openWindow(context);
    const views = await page.evaluate(async SCOPE => {
        const op = await window.dms.prepare('scope');
        const lease = { ownerId: 'A', attemptId: 'a1' };
        await window.dms.ops.markSubmitting(op.operationId, lease);
        await window.dms.store.saveEntryWithUncertainOperation(window.dms.entry(op), 'OFFLINE', undefined, lease);
        return {
            owner: await window.dms.sync.getUnifiedPendingCenterItems(SCOPE),
            otherUser: await window.dms.sync.getUnifiedPendingCenterItems({ ...SCOPE, userId: 99 }),
            otherInstallation: await window.dms.sync.getUnifiedPendingCenterItems({ ...SCOPE, installationId: 'inst-x' }),
            restored: await window.dms.sync.getUnifiedPendingCenterItems({ ...SCOPE, databaseEpoch: 'epoch-restored' })
        };
    }, SCOPE);
    expect(views.owner).toHaveLength(1);
    expect(views.otherUser).toHaveLength(0);
    expect(views.otherInstallation).toHaveLength(0);
    expect(views.restored).toHaveLength(1);
    expect(views.restored[0]).toMatchObject({ bucket: 'restoreBlocked', retryAllowed: false, discardAllowed: false });
    expect(views.restored[0].outboxEntry).toBeUndefined();
    expect(views.restored[0].financialOp).toBeUndefined();
});
