import { describe, expect, it, vi, afterEach } from 'vitest';
import { ApiError, NetworkError } from '../lib/api';
import { generateOperationUuid } from '../lib/operationUuid';
import {
    classifyOutboxSyncError,
    ensureServerInstallationId,
    hasMatchingOutboxScope,
    isEntrySafeToDiscard,
    sanitizeAddItemsOutboxPayload,
    sanitizeOrderOutboxPayload
} from './outboxSyncService';
import { buildOutboxScopeKey, type OutboxEntry, type OutboxScope } from './outboxStore';
import {
    pendingFinancialOperationService,
    sanitizeFinancialOperationPayload,
    isDefinitePreCommitRejection
} from './pendingFinancialOperationService';

describe('Offline outbox security & scope isolation', () => {
    afterEach(() => {
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    });

    it('strips manager credentials and tokens from offline order payloads while preserving clientOrderUuid', () => {
        const sanitized = sanitizeOrderOutboxPayload({
            sessionId: 'sess-1',
            items: [{ productId: 1, quantity: 2 }],
            orderType: 'TAKEAWAY',
            paymentMode: 'PAY_NOW',
            paymentMethod: 'CASH',
            clientOrderUuid: 'uuid-1',
            deliveryCourierPhone: '0999888777',
            managerUsername: 'admin',
            managerPassword: 'SuperSecretPassword123!',
            accessToken: 'jwt-secret',
            refreshToken: 'refresh-secret',
            recoveryCode: 'dms-rec-secret'
        });

        expect(sanitized.sessionId).toBe('sess-1');
        expect(sanitized.clientOrderUuid).toBe('uuid-1');
        expect(sanitized.deliveryCourierPhone).toBe('0999888777');
        expect('managerUsername' in sanitized).toBe(false);
        expect('managerPassword' in sanitized).toBe(false);
        expect('accessToken' in sanitized).toBe(false);
        expect('refreshToken' in sanitized).toBe(false);
        expect('recoveryCode' in sanitized).toBe(false);

        const retrySanitized = sanitizeOrderOutboxPayload(sanitized);
        expect(retrySanitized.clientOrderUuid).toBe('uuid-1');
    });

    it('sanitizes add-items payloads with strict allowlist', () => {
        const clean = sanitizeAddItemsOutboxPayload({
            items: [{ productId: 5, quantity: 1 }],
            notes: ['بدون مخلل'],
            clientOperationUuid: 'op-1',
            password: 'leak',
            token: 'leak-token'
        });

        expect(clean).toEqual({
            items: [{ productId: 5, quantity: 1 }],
            notes: ['بدون مخلل'],
            clientOperationUuid: 'op-1'
        });
    });

    it('fails closed when currentScope is null and rejects mismatches on installation, branch, user, station, or sessionId', () => {
        const legacyShape: OutboxScope = {
            installationId: 'inst-A',
            branchId: 1,
            userId: 7,
            stationId: 'STATION-1',
            sessionId: 'SESSION-1'
        };
        const active: OutboxScope = {
            ...legacyShape,
            databaseEpoch: 'epoch-1'
        };

        expect(buildOutboxScopeKey(legacyShape)).toBe('inst-A:1:7:STATION-1:SESSION-1');
        expect(hasMatchingOutboxScope(legacyShape, active).reason).toBe('DATABASE_EPOCH_UNVERIFIED');
        expect(hasMatchingOutboxScope(active, active).matches).toBe(true);
        expect(hasMatchingOutboxScope(active, null).matches).toBe(false);
        expect(hasMatchingOutboxScope(undefined, active).matches).toBe(false);
        expect(hasMatchingOutboxScope({ ...active, installationId: 'inst-B' }, active).reason).toContain('installation_changed');
        expect(hasMatchingOutboxScope({ ...active, branchId: 2 }, active).reason).toContain('branch_changed');
        expect(hasMatchingOutboxScope({ ...active, userId: 8 }, active).reason).toContain('user_changed');
        expect(hasMatchingOutboxScope({ ...active, stationId: 'STATION-2' }, active).reason).toContain('station_changed');
        expect(hasMatchingOutboxScope({ ...active, sessionId: 'SESSION-2' }, active).reason).toContain('session_changed');
    });

    it('refuses cached installationId when requireLiveIdentity is enabled and server-info fails', async () => {
        const storage = new Map<string, string>();
        storage.set('dms-outbox-installation-map', JSON.stringify({
            'http://127.0.0.1:4780/api': 'cached-inst-id'
        }));
        vi.stubGlobal('localStorage', {
            getItem: (k: string) => storage.get(k) ?? null,
            setItem: (k: string, v: string) => storage.set(k, v),
            removeItem: (k: string) => storage.delete(k)
        });
        vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));

        const offlineCached = await ensureServerInstallationId('http://127.0.0.1:4780/api', { requireLiveIdentity: false });
        expect(offlineCached).toBe('cached-inst-id');

        const liveCheck = await ensureServerInstallationId('http://127.0.0.1:4780/api', { requireLiveIdentity: true });
        expect(liveCheck).toBeNull();
    });

    it('classifies 429 rate-limit, 401 refresh, non-retryable 4xx, and network errors accurately', () => {
        const rateLimit = classifyOutboxSyncError(new ApiError({
            status: 429,
            code: 'RATE_LIMITED',
            message: 'RATE_LIMITED',
            path: '/pos/orders',
            method: 'POST',
            details: { retryAfterSeconds: 30 }
        }));
        expect(rateLimit.action).toBe('rate-limit');
        expect(rateLimit.retryAfterMs).toBe(30000);

        const unauthorized = classifyOutboxSyncError(new ApiError({
            status: 401,
            code: 'UNAUTHORIZED',
            message: 'UNAUTHORIZED',
            path: '/pos/orders',
            method: 'POST'
        }));
        expect(unauthorized.action).toBe('auth-refresh');

        const closedSession = classifyOutboxSyncError(new ApiError({
            status: 409,
            code: 'SESSION_CLOSED',
            message: 'SESSION_CLOSED',
            path: '/pos/orders',
            method: 'POST'
        }));
        expect(closedSession.action).toBe('needs-attention');

        const transient = classifyOutboxSyncError(new NetworkError({
            message: 'NETWORK_ERROR',
            path: '/pos/orders',
            method: 'POST'
        }));
        expect(transient.action).toBe('retry');
    });

    it('generates RFC4122 v4 UUID using getRandomValues fallback when crypto.randomUUID is unavailable in HTTP LAN', () => {
        vi.stubGlobal('crypto', {
            getRandomValues: (arr: Uint8Array) => {
                for (let i = 0; i < arr.length; i += 1) {
                    arr[i] = (i * 17 + 5) & 0xff;
                }
                return arr;
            }
        });
        const uuid = generateOperationUuid();
        expect(uuid).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);

        vi.stubGlobal('crypto', undefined);
        expect(() => generateOperationUuid()).toThrow('SECURE_RANDOM_UNAVAILABLE');
    });

    it('persists UNCERTAIN operations across simulated restart, refuses UUID swap, enforces epoch, strips credentials, and blocks unsafe discard', async () => {
        pendingFinancialOperationService.enableMemoryStoreForTest(true);
        pendingFinancialOperationService.clearMemoryStoreForTest();

        const first = await pendingFinancialOperationService.prepareOperation({
            operationType: 'POS_CASH_OUT',
            installationId: 'inst-1',
            databaseEpoch: 'epoch-1',
            userId: 5,
            branchId: 2,
            stationId: 'ST-2',
            sessionId: 'SESS-2',
            payload: {
                sessionId: 'SESS-2',
                amount: 150,
                reason: 'Fuel',
                method: 'CASH',
                managerUsername: 'boss',
                managerPassword: 'SuperSecretPassword!',
                accessToken: 'jwt-token-leak'
            }
        });

        expect('managerPassword' in first.operation.payload).toBe(false);
        expect('managerUsername' in first.operation.payload).toBe(false);
        expect('accessToken' in first.operation.payload).toBe(false);

        await pendingFinancialOperationService.markSubmitting(first.operation.operationId, { leaseTtlMs: -1 });
        // Simulate restart recovering an expired interrupted SUBMITTING operation -> UNCERTAIN without minting new UUID
        const recovered = await pendingFinancialOperationService.recoverInterruptedOnStartup();
        expect(recovered).toHaveLength(1);
        expect(recovered[0].operationId).toBe(first.operation.operationId);
        expect(recovered[0].status).toBe('UNCERTAIN');

        // Attempt to change payload for same unresolved operation after simulated lookup failure -> blocked, same UUID kept
        const secondAttempt = await pendingFinancialOperationService.prepareOperation({
            operationType: 'POS_CASH_OUT',
            installationId: 'inst-1',
            databaseEpoch: 'epoch-1',
            userId: 5,
            branchId: 2,
            stationId: 'ST-2',
            sessionId: 'SESS-2',
            payload: {
                sessionId: 'SESS-2',
                amount: 999,
                reason: 'Changed Amount',
                method: 'CASH'
            },
            existingOperationId: first.operation.operationId
        });
        expect(secondAttempt.blockedByUnresolved).toBe(true);
        expect(secondAttempt.operation.operationId).toBe(first.operation.operationId);

        // Database epoch change scoped to installationId moves unresolved operation to NEEDS_ATTENTION
        const otherInstOp = await pendingFinancialOperationService.prepareOperation({
            operationType: 'POS_CASH_IN',
            installationId: 'inst-other',
            databaseEpoch: 'epoch-1',
            userId: 5,
            branchId: 2,
            stationId: 'ST-2',
            sessionId: 'SESS-OTHER',
            payload: { sessionId: 'SESS-OTHER', amount: 50, reason: 'Float', method: 'CASH' }
        });
        const mismatched = await pendingFinancialOperationService.reconcileDatabaseEpoch('inst-1', 'epoch-2-restored');
        expect(mismatched.some(op => op.operationId === first.operation.operationId)).toBe(true);
        const firstAfterEpoch = mismatched.find(op => op.operationId === first.operation.operationId)!;
        expect(firstAfterEpoch.status).toBe('NEEDS_ATTENTION');
        expect(firstAfterEpoch.errorCode).toBe('DATABASE_EPOCH_MISMATCH');
        const otherAfter = await pendingFinancialOperationService.getById(otherInstOp.operation.operationId);
        expect(otherAfter?.status).toBe('DRAFT');

        // Admin with branch_id NULL opens session on branch 2 -> OutboxScope enforces session.branchId & databaseEpoch
        const adminScope: OutboxScope = {
            installationId: 'inst-1',
            databaseEpoch: 'epoch-1',
            branchId: 2,
            userId: 1,
            stationId: 'ST-2',
            sessionId: 'SESS-2'
        };
        expect(hasMatchingOutboxScope(adminScope, { ...adminScope, databaseEpoch: 'epoch-2' }).reason).toContain('DATABASE_EPOCH_MISMATCH');

        // Disallow credential persistence via sanitizeFinancialOperationPayload
        const cleanReturn = sanitizeFinancialOperationPayload('POS_RETURN', {
            orderId: 'ord-1',
            reason: 'Damaged',
            items: [{ orderLineId: 1, quantity: 1 }],
            managerUsername: 'mgr',
            managerPassword: 'secret',
            refreshToken: 'refresh-leak'
        });
        expect('managerPassword' in cleanReturn).toBe(false);
        expect('refreshToken' in cleanReturn).toBe(false);

        // Never discard unresolved outbox entry
        const pendingEntry: OutboxEntry = {
            id: 'op-pending-1',
            clientOrderUuid: 'op-pending-1',
            data: {},
            status: 'needs-attention',
            createdAt: new Date().toISOString(),
            attemptCount: 1,
            errorCode: 'OPERATION_UNCERTAIN'
        };
        expect(isEntrySafeToDiscard(pendingEntry)).toBe(false);
        expect(isEntrySafeToDiscard({ ...pendingEntry, status: 'synced' })).toBe(true);
        expect(isEntrySafeToDiscard({ ...pendingEntry, errorCode: 'REJECTED' })).toBe(true);
    });

    it('enforces durable storage availability, single-flight prepare lock, state transitions, and strict pre-commit error classification', async () => {
        // 1) Refuse silent memory fallback when IndexedDB is unavailable in non-explicit mode
        pendingFinancialOperationService.clearMemoryStoreForTest();
        pendingFinancialOperationService.enableMemoryStoreForTest(false);
        await expect(pendingFinancialOperationService.prepareOperation({
            operationType: 'POS_CASH_IN',
            installationId: 'inst-no-idb',
            databaseEpoch: 'epoch-1',
            userId: 1,
            branchId: 1,
            stationId: 'ST-1',
            sessionId: 'SESS-1',
            payload: { sessionId: 'SESS-1', amount: 10, reason: 'Test', method: 'CASH' }
        })).rejects.toMatchObject({ code: 'DURABLE_OPERATION_STORAGE_UNAVAILABLE' });

        // 2) Single-flight concurrent prepareOperation shares one UUID for identical active context
        pendingFinancialOperationService.enableMemoryStoreForTest(true);
        pendingFinancialOperationService.clearMemoryStoreForTest();
        const [a, b] = await Promise.all([
            pendingFinancialOperationService.prepareOperation({
                operationType: 'POS_ORDER',
                installationId: 'inst-lock',
                databaseEpoch: 'epoch-1',
                userId: 2,
                branchId: 1,
                stationId: 'ST-1',
                sessionId: 'SESS-LOCK',
                payload: { sessionId: 'SESS-LOCK', items: [{ productId: 1, quantity: 1 }] }
            }),
            pendingFinancialOperationService.prepareOperation({
                operationType: 'POS_ORDER',
                installationId: 'inst-lock',
                databaseEpoch: 'epoch-1',
                userId: 2,
                branchId: 1,
                stationId: 'ST-1',
                sessionId: 'SESS-LOCK',
                payload: { sessionId: 'SESS-LOCK', items: [{ productId: 1, quantity: 1 }] }
            })
        ]);
        expect(a.operation.operationId).toBe(b.operation.operationId);

        // 3) Illegal transitions blocked (COMMITTED never reverts to UNCERTAIN; NEEDS_ATTENTION -> SUBMITTING throws)
        const leaseA = await pendingFinancialOperationService.markSubmitting(a.operation.operationId);
        expect(leaseA?.submissionOwnerId && leaseA?.submissionAttemptId).toBeTruthy();
        await pendingFinancialOperationService.markCommitted(
            a.operation.operationId,
            { orderId: 'ORD-1' },
            { ownerId: leaseA!.submissionOwnerId!, attemptId: leaseA!.submissionAttemptId! }
        );
        const afterLateUncertain = await pendingFinancialOperationService.markUncertain(
            a.operation.operationId,
            'LATE_TIMEOUT',
            false,
            { ownerId: leaseA!.submissionOwnerId!, attemptId: leaseA!.submissionAttemptId! }
        );
        expect(afterLateUncertain?.status).toBe('COMMITTED');

        const attn = await pendingFinancialOperationService.prepareOperation({
            operationType: 'POS_CASH_OUT',
            installationId: 'inst-lock',
            databaseEpoch: 'epoch-1',
            userId: 2,
            branchId: 1,
            stationId: 'ST-1',
            sessionId: 'SESS-LOCK',
            payload: { sessionId: 'SESS-LOCK', amount: 20, reason: 'Ops', method: 'CASH' }
        });
        await pendingFinancialOperationService.markNeedsAttention(attn.operation.operationId, 'DATABASE_EPOCH_UNVERIFIED');
        await expect(pendingFinancialOperationService.markSubmitting(attn.operation.operationId)).rejects.toThrow(/INVALID_OPERATION_TRANSITION/);

        // 4) Generic HTTP 400 or NEEDS_ATTENTION codes are NOT treated as definite pre-commit rejections; explicit pre-commit codes are
        expect(isDefinitePreCommitRejection(new ApiError({
            status: 400,
            code: 'HTTP_400',
            message: 'Bad request',
            path: '/pos/orders',
            method: 'POST'
        }))).toBe(false);
        expect(isDefinitePreCommitRejection(new ApiError({
            status: 409,
            code: 'SESSION_CLOSED',
            message: 'Session closed',
            path: '/pos/orders',
            method: 'POST'
        }))).toBe(false);
        expect(isDefinitePreCommitRejection(new ApiError({
            status: 400,
            code: 'VALIDATION_ERROR',
            message: 'Validation failed',
            path: '/pos/orders',
            method: 'POST'
        }))).toBe(true);
    });

    it('1.4.23 LOG-01/02/03: isolates concurrent checkout intents, recovers orphaned ops once, and blocks UNCERTAIN -> REJECTED without server confirmation', async () => {
        pendingFinancialOperationService.enableMemoryStoreForTest(true);
        pendingFinancialOperationService.clearMemoryStoreForTest();

        const sharedScope = {
            installationId: 'inst-intent-test',
            databaseEpoch: 'epoch-intent-1',
            userId: 1,
            branchId: 1,
            stationId: 'ST-INTENT',
            sessionId: 'SESS-INTENT'
        };

        // LOG-01: Identical items & totals with distinct checkout intentId produce independent operations
        const intent1 = generateOperationUuid();
        const intent2 = generateOperationUuid();
        const op1 = await pendingFinancialOperationService.prepareOperation({
            operationType: 'POS_ORDER',
            ...sharedScope,
            intentId: intent1,
            payload: { sessionId: 'SESS-INTENT', items: [{ productId: 10, quantity: 1 }], totalAmount: 50 }
        });
        const op1Lease = await pendingFinancialOperationService.markSubmitting(op1.operation.operationId);
        const op1Uncertain = await pendingFinancialOperationService.markUncertain(
            op1.operation.operationId,
            'OPERATION_UNCERTAIN',
            false,
            { ownerId: op1Lease!.submissionOwnerId!, attemptId: op1Lease!.submissionAttemptId! }
        );

        const op2 = await pendingFinancialOperationService.prepareOperation({
            operationType: 'POS_ORDER',
            ...sharedScope,
            intentId: intent2,
            payload: { sessionId: 'SESS-INTENT', items: [{ productId: 10, quantity: 1 }], totalAmount: 50 }
        });
        expect(op2.operation.operationId).not.toBe(op1.operation.operationId);
        expect(op2.operation.intentId).toBe(intent2);

        // LOG-03: UNCERTAIN operation cannot downgrade to REJECTED unless server explicitly confirms rejection
        expect(op1Uncertain?.hasUncertainAttempt).toBe(true);
        await expect(
            pendingFinancialOperationService.markRejected(op1.operation.operationId, 'TIMEOUT')
        ).rejects.toThrow(/INVALID_OPERATION_TRANSITION/);

        // A caller-supplied flag is not evidence; only a server lookup with matching identity settles it
        await expect(
            pendingFinancialOperationService.markRejected(op1.operation.operationId, 'VALIDATION_ERROR', { serverConfirmedRejection: true })
        ).rejects.toThrow(/REQUIRES_SERVER_CONFIRMATION/);
        const rejectionLookup = {
            status: 'REJECTED',
            operationId: op1.operation.operationId,
            operationType: 'POS_ORDER',
            installationId: sharedScope.installationId,
            databaseEpoch: sharedScope.databaseEpoch,
            branchId: sharedScope.branchId,
            errorCode: 'VALIDATION_ERROR'
        };
        await expect(
            pendingFinancialOperationService.applyServerLookup(op1.operation.operationId, { ...rejectionLookup, databaseEpoch: 'epoch-other' })
        ).rejects.toThrow(/RECONCILIATION_EVIDENCE_MISMATCH/);
        const confirmedReject = await pendingFinancialOperationService.applyServerLookup(op1.operation.operationId, rejectionLookup);
        expect(confirmedReject?.status).toBe('REJECTED');

        // LOG-02: recoverPendingFinancialOperations handles orphaned SUBMITTING/UNCERTAIN ops cleanly in memory/IDB-less test env
        const { recoverPendingFinancialOperations } = await import('./outboxSyncService');
        await pendingFinancialOperationService.markSubmitting(op2.operation.operationId);
        const recResult = await recoverPendingFinancialOperations(null);
        expect(recResult).toEqual({ enqueued: 0, committed: 0, flaggedAttention: 0 });
    });

    it('1.4.24 RC-07/08/09: enforces active submission lease protection, rejects scope fallback with OUTBOX_SCOPE_UNVERIFIED, and separates cached vs live server identity', async () => {
        pendingFinancialOperationService.enableMemoryStoreForTest(true);
        pendingFinancialOperationService.clearMemoryStoreForTest();
        const { hasActiveSubmissionLease } = await import('./pendingFinancialOperationService');
        const {
            recoverPendingFinancialOperations,
            getPreviouslyVerifiedIdentity,
            requireVerifiedServerIdentity
        } = await import('./outboxSyncService');

        // RC-07: Active lease blocks concurrent markSubmitting AND prevents startup recovery from hijacking live submission
        const opRes = await pendingFinancialOperationService.prepareOperation({
            operationType: 'POS_CASH_IN',
            installationId: 'inst-lease',
            databaseEpoch: 'epoch-lease-1',
            userId: 7,
            branchId: 1,
            stationId: 'ST-LEASE',
            sessionId: 'SESS-LEASE',
            payload: { sessionId: 'SESS-LEASE', amount: 25, reason: 'Float', method: 'CASH' }
        });
        const leaseOpts = { ownerId: 'owner-1', attemptId: 'att-1', leaseTtlMs: 30_000 };
        const submitting = await pendingFinancialOperationService.markSubmitting(opRes.operation.operationId, leaseOpts);
        expect(submitting && hasActiveSubmissionLease(submitting)).toBe(true);

        await expect(
            pendingFinancialOperationService.markSubmitting(opRes.operation.operationId, { ownerId: 'owner-2', attemptId: 'att-2' })
        ).rejects.toThrow(/OPERATION_ALREADY_SUBMITTING/);

        // Wrong lease holder cannot overwrite status while lease is valid
        await expect(
            pendingFinancialOperationService.markUncertain(opRes.operation.operationId, 'TIMEOUT', false, { ownerId: 'owner-2', attemptId: 'att-2' })
        ).rejects.toThrow(/SUBMISSION_LEASE_MISMATCH/);

        // recoverInterruptedOnStartup leaves active lease SUBMITTING untouched
        const whileActiveRecovered = await pendingFinancialOperationService.recoverInterruptedOnStartup();
        expect(whileActiveRecovered).toHaveLength(0);
        expect((await pendingFinancialOperationService.getById(opRes.operation.operationId))?.status).toBe('SUBMITTING');

        // Renewing lease extends lifetime
        const renewed = await pendingFinancialOperationService.renewSubmissionLease(opRes.operation.operationId, {
            ownerId: 'owner-1',
            attemptId: 'att-1',
            leaseTtlMs: 40_000
        });
        expect(renewed && renewed.submissionLeaseUntil! > Date.now() + 20_000).toBe(true);

        // Once clock advances past lease expiry, recoverInterruptedOnStartup moves it cleanly to UNCERTAIN
        const afterExpiry = await pendingFinancialOperationService.recoverInterruptedOnStartup({ nowMs: Date.now() + 120_000 });
        expect(afterExpiry).toHaveLength(1);
        expect(afterExpiry[0].status).toBe('UNCERTAIN');

        // RC-08: Missing stationId/sessionId never borrows currentScope; flagged OUTBOX_SCOPE_UNVERIFIED -> NEEDS_ATTENTION
        const missingScopeOp = await pendingFinancialOperationService.prepareOperation({
            operationType: 'POS_CASH_OUT',
            installationId: 'inst-lease',
            databaseEpoch: 'epoch-lease-1',
            userId: 7,
            branchId: 1,
            payload: { sessionId: 'SESS-X', amount: 10, reason: 'No scope', method: 'CASH' }
        });
        await pendingFinancialOperationService.markSubmitting(missingScopeOp.operation.operationId, { leaseTtlMs: -1 });
        // The expired attempt can no longer declare success on its own; server evidence settles it
        await expect(
            pendingFinancialOperationService.markCommitted(opRes.operation.operationId, { ok: true }, { ownerId: 'owner-1', attemptId: 'att-1' })
        ).rejects.toThrow(/COMMITTED_REQUIRES_SERVER_EVIDENCE/);
        await pendingFinancialOperationService.applyServerLookup(opRes.operation.operationId, {
            status: 'COMMITTED',
            operationId: opRes.operation.operationId,
            operationType: 'POS_CASH_IN',
            installationId: 'inst-lease',
            databaseEpoch: 'epoch-lease-1',
            branchId: 1,
            result: { ok: true }
        });
        // Transition afterExpiry op out so only missingScopeOp or handle both cleanly
        const recScope = await recoverPendingFinancialOperations({
            installationId: 'inst-lease',
            databaseEpoch: 'epoch-lease-1',
            userId: 7,
            branchId: 1,
            stationId: 'ST-CURRENT',
            sessionId: 'SESS-CURRENT'
        });
        expect(recScope.flaggedAttention).toBe(1);
        const flagged = await pendingFinancialOperationService.getById(missingScopeOp.operation.operationId);
        expect(flagged?.status).toBe('NEEDS_ATTENTION');
        expect(flagged?.errorCode).toBe('OUTBOX_SCOPE_UNVERIFIED');

        // RC-09: Cached previously verified identity returns synchronously without waiting on /server-info when preferCached is set
        const baseUrl = 'http://localhost:4780';
        const storage = new Map<string, string>();
        storage.set('dms-outbox-installation-map', JSON.stringify({ [baseUrl]: 'inst-cached-1' }));
        storage.set('dms-outbox-epoch-map', JSON.stringify({ [baseUrl]: 'epoch-cached-1' }));
        vi.stubGlobal('localStorage', {
            getItem: (k: string) => storage.get(k) ?? null,
            setItem: (k: string, v: string) => storage.set(k, v),
            removeItem: (k: string) => storage.delete(k)
        });
        const fetchMock = vi.fn().mockRejectedValue(new Error('offline'));
        vi.stubGlobal('fetch', fetchMock);
        expect(getPreviouslyVerifiedIdentity(baseUrl)).toEqual({
            installationId: 'inst-cached-1',
            databaseEpoch: 'epoch-cached-1'
        });
        const cachedIdentity = await requireVerifiedServerIdentity(baseUrl, { preferCached: true });
        expect(cachedIdentity).toEqual({
            installationId: 'inst-cached-1',
            databaseEpoch: 'epoch-cached-1'
        });
        expect(fetchMock).not.toHaveBeenCalled();
        await expect(requireVerifiedServerIdentity(baseUrl, { requireLiveIdentity: true })).rejects.toThrow(/DATABASE_EPOCH_UNVERIFIED/);
        vi.unstubAllGlobals();
    });

    it('1.4.25 FIN-04/FIN-05/FIN-06/UX-06: enforces missing-lease rejection, terminal REJECTED lock, scoped deduplicated pending items, and safe action gating', async () => {
        pendingFinancialOperationService.enableMemoryStoreForTest(true);
        const { evaluateOutboxEntryActions, getUnifiedPendingCenterItems } = await import('./outboxSyncService');

        const scopeA = {
            installationId: 'inst-scope-a',
            databaseEpoch: 'epoch-scope-1',
            userId: 10,
            branchId: 1
        };

        // FIN-06: Transition out of SUBMITTING without lease throws SUBMISSION_LEASE_MISMATCH; matching server evidence recovers COMMITTED
        const prepared = await pendingFinancialOperationService.prepareOperation({
            operationType: 'POS_ORDER',
            ...scopeA,
            stationId: 'ST-A',
            sessionId: 'SESS-A',
            payload: { sessionId: 'SESS-A', items: [{ productId: 5, quantity: 1 }] }
        });
        await pendingFinancialOperationService.markSubmitting(prepared.operation.operationId, {
            ownerId: 'lease-holder-1',
            attemptId: 'lease-att-1',
            leaseTtlMs: 30_000
        });
        await expect(
            pendingFinancialOperationService.markCommitted(prepared.operation.operationId, { orderId: 'ORD-X' })
        ).rejects.toThrow(/SUBMISSION_LEASE_MISMATCH/);
        await expect(
            pendingFinancialOperationService.markUncertain(prepared.operation.operationId, 'TIMEOUT')
        ).rejects.toThrow(/SUBMISSION_LEASE_MISMATCH/);

        const reconciled = await pendingFinancialOperationService.applyServerLookup(prepared.operation.operationId, {
            status: 'COMMITTED',
            operationId: prepared.operation.operationId,
            operationType: 'POS_ORDER',
            installationId: scopeA.installationId,
            databaseEpoch: scopeA.databaseEpoch,
            branchId: scopeA.branchId,
            result: { orderId: 'ORD-X' }
        });
        expect(reconciled?.status).toBe('COMMITTED');

        // FIN-05: Terminal REJECTED stays terminal (never reopens via markUncertain / markNeedsAttention / markSubmitting)
        const rejOp = await pendingFinancialOperationService.prepareOperation({
            operationType: 'POS_CASH_OUT',
            ...scopeA,
            stationId: 'ST-A',
            sessionId: 'SESS-A',
            payload: { sessionId: 'SESS-A', amount: 15, reason: 'Expense', method: 'CASH' }
        });
        await pendingFinancialOperationService.markRejected(rejOp.operation.operationId, 'VALIDATION_ERROR', {
            serverConfirmedRejection: true
        });
        await expect(
            pendingFinancialOperationService.markNeedsAttention(rejOp.operation.operationId, 'DATABASE_EPOCH_MISMATCH')
        ).rejects.toThrow(/INVALID_OPERATION_TRANSITION:REJECTED->NEEDS_ATTENTION/);
        await expect(
            pendingFinancialOperationService.markSubmitting(rejOp.operation.operationId)
        ).rejects.toThrow(/INVALID_OPERATION_TRANSITION/);

        // FIN-04: Scoped pending items enforce userId / branchId / installationId / databaseEpoch isolation
        const opUser10 = await pendingFinancialOperationService.prepareOperation({
            operationType: 'POS_ORDER',
            ...scopeA,
            stationId: 'ST-A',
            sessionId: 'SESS-A',
            payload: { sessionId: 'SESS-A', items: [{ productId: 8, quantity: 1 }] }
        });
        await pendingFinancialOperationService.markNeedsAttention(opUser10.operation.operationId, 'NETWORK_DOWN');

        const opUser99SameBranch = await pendingFinancialOperationService.prepareOperation({
            operationType: 'POS_ORDER',
            installationId: scopeA.installationId,
            databaseEpoch: scopeA.databaseEpoch,
            userId: 99,
            branchId: 1,
            stationId: 'ST-B',
            sessionId: 'SESS-B',
            payload: { sessionId: 'SESS-B', items: [{ productId: 9, quantity: 1 }] }
        });
        await pendingFinancialOperationService.markNeedsAttention(opUser99SameBranch.operation.operationId, 'NETWORK_DOWN');

        const cashierItems = await getUnifiedPendingCenterItems(scopeA, { includeBranchOperations: false });
        expect(cashierItems).toHaveLength(1);
        expect(cashierItems[0].operationId).toBe(opUser10.operation.operationId);

        const managerItems = await getUnifiedPendingCenterItems(scopeA, { includeBranchOperations: true });
        expect(managerItems).toHaveLength(2);

        const wrongEpochItems = await getUnifiedPendingCenterItems({ ...scopeA, databaseEpoch: 'epoch-other' });
        expect(wrongEpochItems).toHaveLength(1);
        expect(wrongEpochItems[0]).toMatchObject({ bucket: 'restoreBlocked', retryAllowed: false, discardAllowed: false });
        expect(wrongEpochItems[0].financialOp).toBeUndefined();
        expect(wrongEpochItems[0].outboxEntry).toBeUndefined();

        // UX-06: Action gating blocks retries for missing op, epoch mismatch, scope mismatch, approval needed, and active lease
        const fakeEntry: OutboxEntry = {
            id: opUser10.operation.operationId,
            clientOrderUuid: opUser10.operation.operationId,
            data: { sessionId: 'SESS-A', items: [] },
            status: 'pending',
            attemptCount: 0,
            createdAt: new Date().toISOString(),
            scope: {
                installationId: scopeA.installationId,
                databaseEpoch: scopeA.databaseEpoch,
                userId: scopeA.userId,
                branchId: scopeA.branchId,
                stationId: 'ST-A',
                sessionId: 'SESS-A'
            }
        };
        expect(evaluateOutboxEntryActions(fakeEntry, undefined, scopeA).retryAllowed).toBe(false);
        expect(evaluateOutboxEntryActions(
            { ...fakeEntry, errorCode: 'DATABASE_EPOCH_MISMATCH' },
            opUser10.operation,
            scopeA
        ).retryAllowed).toBe(false);
        expect(evaluateOutboxEntryActions(
            fakeEntry,
            { ...opUser10.operation, requiresApproval: true },
            scopeA
        ).retryAllowed).toBe(false);
        expect(evaluateOutboxEntryActions(
            fakeEntry,
            {
                ...opUser10.operation,
                status: 'SUBMITTING',
                submissionOwnerId: 'other',
                submissionAttemptId: 'att',
                submissionLeaseUntil: Date.now() + 60_000
            },
            scopeA
        ).retryAllowed).toBe(false);
    });
});
