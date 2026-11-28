import { describe, expect, it, vi, afterEach } from 'vitest';
import { ApiError, NetworkError } from '../lib/api';
import {
    classifyOutboxSyncError,
    ensureServerInstallationId,
    hasMatchingOutboxScope,
    sanitizeAddItemsOutboxPayload,
    sanitizeOrderOutboxPayload
} from './outboxSyncService';
import { buildOutboxScopeKey, type OutboxScope } from './outboxStore';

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
        const active: OutboxScope = {
            installationId: 'inst-A',
            branchId: 1,
            userId: 7,
            stationId: 'STATION-1',
            sessionId: 'SESSION-1'
        };

        expect(buildOutboxScopeKey(active)).toBe('inst-A:1:7:STATION-1:SESSION-1');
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
});
