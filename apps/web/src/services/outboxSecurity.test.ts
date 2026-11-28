import { describe, expect, it } from 'vitest';
import { ApiError, NetworkError } from '../lib/api';
import {
    classifyOutboxSyncError,
    hasMatchingOutboxScope,
    sanitizeAddItemsOutboxPayload,
    sanitizeOrderOutboxPayload
} from './outboxSyncService';
import type { OutboxScope } from './outboxStore';

describe('Offline outbox security & scope isolation', () => {
    it('strips manager credentials and tokens from offline order payloads', () => {
        const sanitized = sanitizeOrderOutboxPayload({
            sessionId: 'sess-1',
            items: [{ productId: 1, quantity: 2 }],
            orderType: 'TAKEAWAY',
            paymentMode: 'PAY_NOW',
            paymentMethod: 'CASH',
            clientOrderUuid: 'uuid-1',
            managerUsername: 'admin',
            managerPassword: 'SuperSecretPassword123!',
            accessToken: 'jwt-secret',
            refreshToken: 'refresh-secret',
            recoveryCode: 'dms-rec-secret'
        });

        expect(sanitized.sessionId).toBe('sess-1');
        expect(sanitized.clientOrderUuid).toBe('uuid-1');
        expect('managerUsername' in sanitized).toBe(false);
        expect('managerPassword' in sanitized).toBe(false);
        expect('accessToken' in sanitized).toBe(false);
        expect('refreshToken' in sanitized).toBe(false);
        expect('recoveryCode' in sanitized).toBe(false);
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

    it('rejects outbox entries whose scope mismatches installation, branch, user, or station', () => {
        const active: OutboxScope = {
            installationId: 'inst-A',
            branchId: 1,
            userId: 7,
            stationId: 'STATION-1'
        };

        expect(hasMatchingOutboxScope(active, active).matches).toBe(true);
        expect(hasMatchingOutboxScope(undefined, active).matches).toBe(false);
        expect(hasMatchingOutboxScope({ ...active, installationId: 'inst-B' }, active).reason).toContain('installation_changed');
        expect(hasMatchingOutboxScope({ ...active, branchId: 2 }, active).reason).toContain('branch_changed');
        expect(hasMatchingOutboxScope({ ...active, userId: 8 }, active).reason).toContain('user_changed');
        expect(hasMatchingOutboxScope({ ...active, stationId: 'STATION-2' }, active).reason).toContain('station_changed');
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
