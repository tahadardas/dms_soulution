export interface PaginationInput {
    page?: unknown;
    pageSize?: unknown;
}

export interface PaginationOptions {
    defaultPageSize?: number;
    maxPageSize?: number;
}

export interface NormalizedPagination {
    page: number;
    pageSize: number;
    offset: number;
}

function positiveInteger(value: unknown, fallback: number): number {
    const numeric = typeof value === 'number' ? value : Number(value);
    if (!Number.isFinite(numeric)) return fallback;
    const integer = Math.trunc(numeric);
    return integer > 0 ? integer : fallback;
}

/**
 * Normalizes all list pagination at the service boundary. SQLite treats
 * LIMIT -1 as unlimited, so accepting raw query values can accidentally turn
 * a paged endpoint into an unbounded database and network request.
 */
export function normalizePagination(
    input: PaginationInput = {},
    options: PaginationOptions = {}
): NormalizedPagination {
    const defaultPageSize = positiveInteger(options.defaultPageSize, 20);
    const maxPageSize = Math.max(defaultPageSize, positiveInteger(options.maxPageSize, 200));
    const page = positiveInteger(input.page, 1);
    const requestedPageSize = positiveInteger(input.pageSize, defaultPageSize);
    const pageSize = Math.min(requestedPageSize, maxPageSize);

    return {
        page,
        pageSize,
        offset: (page - 1) * pageSize
    };
}

export function paginationMeta(total: number, pagination: NormalizedPagination) {
    const safeTotal = Math.max(0, Number(total) || 0);
    return {
        page: pagination.page,
        pageSize: pagination.pageSize,
        total: safeTotal,
        pageCount: Math.max(1, Math.ceil(safeTotal / pagination.pageSize))
    };
}
