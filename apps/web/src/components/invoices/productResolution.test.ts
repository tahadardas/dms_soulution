import { describe, expect, it, vi } from 'vitest';
import type { Product } from '../../types/products';
import {
    resolveExactUniqueProduct,
    resolveProductsForPaste
} from './productResolution';

const makeProduct = (overrides: Partial<Product> & { barcode?: string | null }): Product & { barcode?: string | null } => ({
    id: 1,
    name: 'Default Product',
    sku: 'SKU-1',
    type: 'FINISHED_GOOD',
    price: 100,
    cost: 50,
    stock_quantity: 10,
    min_stock_level: 0,
    is_active: 1,
    ...overrides
});

describe('productResolution (FIN-02)', () => {
    it('resolves exact unique SKU first, then exact barcode, then exact unique name, never falling back to first candidate', () => {
        const pool = [
            makeProduct({ id: 10, name: 'Burger Classic', sku: 'BG-01', barcode: '111222' }),
            makeProduct({ id: 11, name: 'Burger Cheese', sku: 'BG-02', barcode: '333444' })
        ];

        expect(resolveExactUniqueProduct('bg-02', pool)).toMatchObject({
            status: 'MATCHED',
            matchType: 'SKU',
            product: { id: 11 }
        });

        expect(resolveExactUniqueProduct('111222', pool)).toMatchObject({
            status: 'MATCHED',
            matchType: 'BARCODE',
            product: { id: 10 }
        });

        expect(resolveExactUniqueProduct('burger cheese', pool)).toMatchObject({
            status: 'MATCHED',
            matchType: 'NAME',
            product: { id: 11 }
        });

        // Partial match MUST return AMBIGUOUS instead of picking candidates[0]
        const partial = resolveExactUniqueProduct('Burger', pool);
        expect(partial.status).toBe('AMBIGUOUS');
        if (partial.status === 'AMBIGUOUS') {
            expect(partial.candidates).toHaveLength(2);
        }

        // Duplicate name MUST return AMBIGUOUS
        const duplicateNamePool = [
            makeProduct({ id: 21, name: 'Cola', sku: 'COLA-1' }),
            makeProduct({ id: 22, name: 'Cola', sku: 'COLA-2' })
        ];
        expect(resolveExactUniqueProduct('Cola', duplicateNamePool).status).toBe('AMBIGUOUS');

        expect(resolveExactUniqueProduct('missing-sku', [])).toEqual({ status: 'NOT_FOUND' });
    });

    it('deduplicates 100 paste queries, caps concurrency <= 4, trusts only the server exact match, and propagates API errors', async () => {
        const queries: string[] = [];
        for (let i = 0; i < 100; i += 1) {
            queries.push(`SKU-${(i % 10) + 1}`);
        }
        queries.push('DUP-NAME', 'SECOND-PAGE', 'UNKNOWN', 'FAIL-QUERY');

        let activeCalls = 0;
        let maxActiveCalls = 0;

        const fetchExactMatch = vi.fn(async (query: string) => {
            activeCalls += 1;
            maxActiveCalls = Math.max(maxActiveCalls, activeCalls);
            await new Promise(resolve => setTimeout(resolve, 5));
            activeCalls -= 1;
            if (query === 'FAIL-QUERY') throw new Error('Backend search failed');
            if (query === 'UNKNOWN') return { status: 'NOT_FOUND' as const, matchCount: 0, candidates: [] };
            if (query === 'DUP-NAME' || query === 'SECOND-PAGE') {
                // The server counts every match, even ones a ten item search page would have hidden.
                return {
                    status: 'AMBIGUOUS' as const,
                    matchType: 'NAME' as const,
                    matchCount: query === 'SECOND-PAGE' ? 12 : 2,
                    candidates: [
                        makeProduct({ id: 501, name: query, sku: 'D-1' }),
                        makeProduct({ id: 502, name: query, sku: 'D-2' })
                    ]
                };
            }
            return {
                status: 'MATCHED' as const,
                matchType: 'SKU' as const,
                matchCount: 1,
                candidates: [makeProduct({ id: Number(query.split('-')[1]), name: `Item ${query}`, sku: query })]
            };
        });

        const results = await resolveProductsForPaste({ queries, fetchExactMatch, concurrency: 4 });

        expect(maxActiveCalls).toBeLessThanOrEqual(4);
        expect(fetchExactMatch).toHaveBeenCalledTimes(14);
        expect(results.get('sku-3')?.status).toBe('MATCHED');
        expect(results.get('dup-name')?.status).toBe('AMBIGUOUS');
        expect(results.get('second-page')?.status).toBe('AMBIGUOUS');
        expect(results.get('unknown')?.status).toBe('NOT_FOUND');
        expect(results.get('fail-query')).toEqual({ status: 'ERROR', message: 'Backend search failed' });
    });

    it('never auto-selects a product the caller cannot use', async () => {
        const results = await resolveProductsForPaste({
            queries: ['SKU-1'],
            fetchExactMatch: async () => ({
                status: 'MATCHED' as const,
                matchType: 'SKU' as const,
                matchCount: 1,
                candidates: [makeProduct({ id: 1, name: 'Old', sku: 'SKU-1' })]
            }),
            filterCandidate: () => false
        });
        expect(results.get('sku-1')?.status).toBe('NOT_FOUND');
    });

    it('stops immediately without calling server or emitting partial matches when aborted', async () => {
        const controller = new AbortController();
        controller.abort();

        const fetchExactMatch = vi.fn(async () => ({ status: 'NOT_FOUND' as const, matchCount: 0, candidates: [] }));
        const results = await resolveProductsForPaste({
            queries: ['SKU-1', 'SKU-2'],
            fetchExactMatch,
            signal: controller.signal
        });

        expect(fetchExactMatch).not.toHaveBeenCalled();
        expect(results.size).toBe(0);
    });
});
