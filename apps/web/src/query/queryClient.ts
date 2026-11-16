import { QueryClient } from '@tanstack/react-query';
import { ApiError } from '../lib/api';

export const shouldRetryQuery = (failureCount: number, error: unknown): boolean => {
    if (failureCount >= 1) return false;
    if (error instanceof ApiError && error.status >= 400 && error.status < 500) return false;
    return true;
};

/**
 * A single cache for the whole renderer. Query keys always include the runtime,
 * server, user, and branch scope; QueryScopeGuard clears the cache whenever
 * that identity changes.
 */
export const dmsQueryClient = new QueryClient({
    defaultOptions: {
        queries: {
            staleTime: 30_000,
            gcTime: 5 * 60_000,
            retry: shouldRetryQuery,
            refetchOnWindowFocus: false,
            // A workstation can reach its LAN HOST while Windows reports that
            // the public internet is unavailable. Always attempt the selected API.
            networkMode: 'always'
        },
        mutations: {
            // Financial, stock, and printing writes are retried only by their
            // idempotent domain workflow or the existing POS outbox.
            retry: false,
            networkMode: 'always'
        }
    }
});
