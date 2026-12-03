import type { Product } from '../../types/products';

export type ProductResolution<T extends Product = Product> =
    | {
        status: 'MATCHED';
        product: T;
        matchType: 'SKU' | 'BARCODE' | 'NAME';
    }
    | {
        status: 'AMBIGUOUS';
        candidates: T[];
        reason: string;
    }
    | {
        status: 'NOT_FOUND';
    }
    | {
        status: 'ERROR';
        message: string;
    };

type ProductWithOptionalBarcode = Product & { barcode?: string | null };

const normalizeCode = (value: unknown): string => String(value ?? '').trim().toLowerCase();

/**
 * Resolves a product strictly using exact-unique matching priority:
 * 1) Exact SKU
 * 2) Exact Barcode (when present on product records)
 * 3) Exact Name (must be unique)
 * Never auto-selects candidates[0] or partial name matches.
 */
export function resolveExactUniqueProduct<T extends ProductWithOptionalBarcode>(
    query: string,
    candidates: readonly T[]
): ProductResolution<T> {
    const cleanQuery = normalizeCode(query);
    if (!cleanQuery) {
        return { status: 'NOT_FOUND' };
    }

    const dedupedById = new Map<string, T>();
    for (const candidate of candidates) {
        const idKey = String(candidate.id);
        if (!dedupedById.has(idKey)) {
            dedupedById.set(idKey, candidate);
        }
    }
    const pool = Array.from(dedupedById.values());

    const skuMatches = pool.filter(p => normalizeCode(p.sku) === cleanQuery && cleanQuery !== '');
    if (skuMatches.length === 1) {
        return { status: 'MATCHED', product: skuMatches[0], matchType: 'SKU' };
    }
    if (skuMatches.length > 1) {
        return {
            status: 'AMBIGUOUS',
            candidates: skuMatches,
            reason: `يوجد ${skuMatches.length} أصناف تحمل نفس الرمز (${query}).`
        };
    }

    const barcodeMatches = pool.filter(p => normalizeCode(p.barcode) === cleanQuery && cleanQuery !== '');
    if (barcodeMatches.length === 1) {
        return { status: 'MATCHED', product: barcodeMatches[0], matchType: 'BARCODE' };
    }
    if (barcodeMatches.length > 1) {
        return {
            status: 'AMBIGUOUS',
            candidates: barcodeMatches,
            reason: `يوجد ${barcodeMatches.length} أصناف تحمل نفس الباركود (${query}).`
        };
    }

    const exactNameMatches = pool.filter(p => normalizeCode(p.name) === cleanQuery);
    if (exactNameMatches.length === 1) {
        return { status: 'MATCHED', product: exactNameMatches[0], matchType: 'NAME' };
    }
    if (exactNameMatches.length > 1) {
        return {
            status: 'AMBIGUOUS',
            candidates: exactNameMatches,
            reason: `الاسم (${query}) مطابق لأكثر من صنف؛ يلزم اختيار يدوي.`
        };
    }

    if (pool.length > 0) {
        return {
            status: 'AMBIGUOUS',
            candidates: pool,
            reason: `لا توجد مطابقة دقيقة وفريدة لـ "${query}"؛ اختر الصنف يدوياً من النتائج.`
        };
    }

    return { status: 'NOT_FOUND' };
}

export interface BatchResolveOptions<T extends Product> {
    queries: readonly string[];
    localProducts?: readonly T[];
    fetchServerCandidates: (query: string, signal: AbortSignal) => Promise<T[]>;
    filterCandidate?: (product: T) => boolean;
    concurrency?: number;
    signal?: AbortSignal;
    /** When true, always verify non-SKU exact matches with the server even if present in local subset. */
    localCatalogIncomplete?: boolean;
}

/**
 * Deduplicates lookup queries, caches results across the paste operation, bounds concurrency,
 * and proves uniqueness against server results.
 */
export async function resolveProductsForPaste<T extends Product>({
    queries,
    localProducts = [],
    fetchServerCandidates,
    filterCandidate,
    concurrency = 4,
    signal,
    localCatalogIncomplete = true
}: BatchResolveOptions<T>): Promise<Map<string, ProductResolution<T>>> {
    const results = new Map<string, ProductResolution<T>>();
    const uniqueQueries = Array.from(
        new Set(queries.map(q => q.trim()).filter(Boolean))
    );

    const serverCache = new Map<string, Promise<T[]>>();
    const safeFilter = filterCandidate ?? (() => true);

    const fetchDeduped = (query: string): Promise<T[]> => {
        const key = normalizeCode(query);
        const existing = serverCache.get(key);
        if (existing) return existing;

        const requestSignal = signal ?? new AbortController().signal;
        const promise = fetchServerCandidates(query, requestSignal).then(items =>
            items.filter(safeFilter)
        );
        serverCache.set(key, promise);
        return promise;
    };

    const resolveSingle = async (query: string): Promise<ProductResolution<T>> => {
        if (signal?.aborted) {
            return { status: 'ERROR', message: 'تم إلغاء البحث.' };
        }
        const filteredLocal = localProducts.filter(safeFilter);
        const localResolution = resolveExactUniqueProduct(query, filteredLocal);

        // If local catalog is complete and matched uniquely, no roundtrip needed.
        if (!localCatalogIncomplete && localResolution.status === 'MATCHED') {
            return localResolution;
        }

        try {
            const serverCandidates = await fetchDeduped(query);
            if (signal?.aborted) {
                return { status: 'ERROR', message: 'تم إلغاء البحث.' };
            }
            const combined = [...serverCandidates];
            // Merge local matches if server didn't return them (e.g. inactive historical item in local cache)
            // without duplicating IDs, while letting serverCandidates prove uniqueness.
            const serverIds = new Set(serverCandidates.map(c => String(c.id)));
            for (const lp of filteredLocal) {
                if (serverIds.has(String(lp.id))) continue;
                const q = normalizeCode(query);
                if (normalizeCode(lp.sku) === q || normalizeCode(lp.name) === q) {
                    combined.push(lp);
                }
            }
            return resolveExactUniqueProduct(query, combined);
        } catch (err: any) {
            if (signal?.aborted || err?.name === 'AbortError') {
                return { status: 'ERROR', message: 'تم إلغاء العملية.' };
            }
            return {
                status: 'ERROR',
                message: err?.message || 'تعذر الاتصال بالخادم للتحقق من الصنف.'
            };
        }
    };

    const maxWorkers = Math.max(1, Math.min(concurrency, uniqueQueries.length || 1));
    let cursor = 0;

    const worker = async () => {
        while (cursor < uniqueQueries.length) {
            if (signal?.aborted) return;
            const index = cursor;
            cursor += 1;
            const query = uniqueQueries[index];
            const res = await resolveSingle(query);
            results.set(normalizeCode(query), res);
        }
    };

    await Promise.all(Array.from({ length: maxWorkers }, () => worker()));
    return results;
}
