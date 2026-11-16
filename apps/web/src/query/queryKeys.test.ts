import { describe, expect, it } from 'vitest';
import { dmsQueryKeys, type DmsQueryScope } from './queryKeys';
import { shouldRetryQuery } from './queryClient';
import { ApiError } from '../lib/api';

const baseScope: DmsQueryScope = {
    server: 'http://192.168.1.20:4780/api',
    serverInstallationId: 'host-a',
    runtimeMode: 'WORKSTATION',
    userId: 7,
    branchId: 3
};

describe('DMS query scoping', () => {
    it('isolates otherwise identical data by server, user, and branch', () => {
        const first = dmsQueryKeys.products(baseScope, { search: 'شاورما' });
        const otherServer = dmsQueryKeys.products({ ...baseScope, serverInstallationId: 'host-b' }, { search: 'شاورما' });
        const otherUser = dmsQueryKeys.products({ ...baseScope, userId: 8 }, { search: 'شاورما' });
        const otherBranch = dmsQueryKeys.products({ ...baseScope, branchId: 4 }, { search: 'شاورما' });

        expect(first).not.toEqual(otherServer);
        expect(first).not.toEqual(otherUser);
        expect(first).not.toEqual(otherBranch);
    });

    it('keeps filters as a stable structural part of the key', () => {
        expect(dmsQueryKeys.printJobs(baseScope, { status: 'FAILED', page: 2 }))
            .toEqual([...dmsQueryKeys.scope(baseScope), 'print-jobs', { status: 'FAILED', page: 2 }]);
    });
});

describe('query retry policy', () => {
    it('never retries client errors and retries a transient failure once', () => {
        const validationError = new ApiError({
            status: 422,
            code: 'VALIDATION_ERROR',
            message: 'VALIDATION_ERROR',
            path: '/products',
            method: 'GET'
        });
        expect(shouldRetryQuery(0, validationError)).toBe(false);
        expect(shouldRetryQuery(0, new Error('temporary'))).toBe(true);
        expect(shouldRetryQuery(1, new Error('temporary'))).toBe(false);
    });
});
