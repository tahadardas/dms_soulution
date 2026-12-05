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

/** The server's exact-match answer: counted across the whole catalogue, not one search page. */
export interface ExactProductMatch<T extends Product = Product> {
    status: 'MATCHED' | 'AMBIGUOUS' | 'NOT_FOUND';
    matchType?: 'SKU' | 'BARCODE' | 'NAME';
    matchCount: number;
    candidates: T[];
}

export interface BatchResolveOptions<T extends Product> {
    queries: readonly string[];
    fetchExactMatch: (query: string, signal: AbortSignal) => Promise<ExactProductMatch<T>>;
    filterCandidate?: (product: T) => boolean;
    concurrency?: number;
    signal?: AbortSignal;
}

function toResolution<T extends Product>(
    query: string,
    match: ExactProductMatch<T>,
    isUsable: (product: T) => boolean
): ProductResolution<T> {
    const usable = (match.candidates || []).filter(isUsable);
    if (match.status === 'MATCHED' && match.matchCount === 1 && usable.length === 1 && match.matchType) {
        return { status: 'MATCHED', product: usable[0], matchType: match.matchType };
    }
    if (match.status === 'AMBIGUOUS' && usable.length > 0) {
        return {
            status: 'AMBIGUOUS',
            candidates: usable,
            reason: `يوجد ${match.matchCount} أصناف مطابقة لـ "${query}"؛ يلزم اختيار يدوي.`
        };
    }
    return { status: 'NOT_FOUND' };
}

/**
 * Deduplicates lookup queries, bounds concurrency, and accepts a product only on the server's
 * proof of uniqueness. Locally cached products are never used to auto-select.
 */
export async function resolveProductsForPaste<T extends Product>({
    queries,
    fetchExactMatch,
    filterCandidate,
    concurrency = 4,
    signal
}: BatchResolveOptions<T>): Promise<Map<string, ProductResolution<T>>> {
    const results = new Map<string, ProductResolution<T>>();
    const uniqueQueries = new Map<string, string>();
    for (const raw of queries) {
        const query = raw.trim();
        if (query && !uniqueQueries.has(normalizeCode(query))) uniqueQueries.set(normalizeCode(query), query);
    }
    const pending = Array.from(uniqueQueries.entries());
    const isUsable = filterCandidate ?? (() => true);
    const requestSignal = signal ?? new AbortController().signal;

    const resolveSingle = async (query: string): Promise<ProductResolution<T>> => {
        try {
            const match = await fetchExactMatch(query, requestSignal);
            if (requestSignal.aborted) return { status: 'ERROR', message: 'تم إلغاء البحث.' };
            return toResolution(query, match, isUsable);
        } catch (err: any) {
            if (requestSignal.aborted || err?.name === 'AbortError') {
                return { status: 'ERROR', message: 'تم إلغاء العملية.' };
            }
            return { status: 'ERROR', message: err?.message || 'تعذر الاتصال بالخادم للتحقق من الصنف.' };
        }
    };

    let cursor = 0;
    const worker = async () => {
        while (cursor < pending.length) {
            if (requestSignal.aborted) return;
            const [key, query] = pending[cursor];
            cursor += 1;
            results.set(key, await resolveSingle(query));
        }
    };

    const workers = Math.max(1, Math.min(concurrency, pending.length || 1));
    await Promise.all(Array.from({ length: workers }, () => worker()));
    return results;
}
