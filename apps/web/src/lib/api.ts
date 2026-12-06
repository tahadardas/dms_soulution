import { API_PATH_PREFIX } from '../config/apiConfig';

const DEFAULT_TIMEOUT_MS = 15_000;

export type UnauthorizedHandler = (context: {
    baseUrl: string;
    path: string;
    method: string;
}) => Promise<string | null>;

export interface ApiFetchOptions extends RequestInit {
    timeoutMs?: number;
    skipAuthRefresh?: boolean;
}

export class ApiError extends Error {
    status: number;
    code: string;
    path: string;
    method: string;
    details?: unknown;
    data?: unknown;
    requestId?: string;

    constructor(input: {
        status: number;
        code?: string;
        message: string;
        path: string;
        method: string;
        details?: unknown;
        data?: unknown;
        requestId?: string;
    }) {
        super(input.message);
        this.name = 'ApiError';
        this.status = input.status;
        this.code = input.code || `HTTP_${input.status}`;
        this.path = input.path;
        this.method = input.method;
        this.details = input.details;
        this.data = input.data;
        this.requestId = input.requestId;
    }
}

export class NetworkError extends Error {
    code: string;
    path: string;
    method: string;
    isTimeout: boolean;

    constructor(input: { message: string; path: string; method: string; isTimeout?: boolean }) {
        super(input.message);
        this.name = 'NetworkError';
        this.code = input.isTimeout ? 'TIMEOUT' : 'NETWORK_ERROR';
        this.path = input.path;
        this.method = input.method;
        this.isTimeout = Boolean(input.isTimeout);
    }
}

let unauthorizedHandler: UnauthorizedHandler | null = null;

export const setUnauthorizedHandler = (handler: UnauthorizedHandler | null) => {
    unauthorizedHandler = handler;
};

export const setOnUnauthorized = setUnauthorizedHandler;

export const normalizeApiBase = (baseUrl: string) => {
    const trimmed = String(baseUrl || '').trim();
    if (!trimmed) return API_PATH_PREFIX;
    return trimmed.replace(/\/+$/, '');
};


export const buildApiUrl = (baseUrl: string, path: string) => {
    // 1. Separate path and query string exactly as they are
    const qIdx = path.indexOf('?');
    const routePath = qIdx !== -1 ? path.slice(0, qIdx) : path;
    const queryString = qIdx !== -1 ? path.slice(qIdx) : '';

    // 2. Normalize and clean the routePath (collapsing duplicates, removing outer slashes)
    let cleanRoute = routePath.replace(/\/+/g, '/').replace(/^\/*/, '').replace(/\/*$/, '');

    // Strip 'api' prefix if route starts with 'api/' or is 'api' to prevent /api/api
    if (cleanRoute.startsWith('api/')) {
        cleanRoute = cleanRoute.slice(4);
    } else if (cleanRoute === 'api') {
        cleanRoute = '';
    }

    // 3. Normalize the base URL
    const normalizedBase = String(baseUrl || '').trim().replace(/\/+$/, '');
    const isAbsolute = normalizedBase.startsWith('http://') || normalizedBase.startsWith('https://');

    if (isAbsolute) {
        try {
            const url = new URL(normalizedBase);
            let basePath = url.pathname.replace(/\/+$/, '');
            if (!basePath.endsWith('/api') && basePath !== '/api') {
                basePath = basePath ? `${basePath}/api` : '/api';
            }
            url.pathname = cleanRoute ? `${basePath}/${cleanRoute}` : basePath;
            url.search = '';
            url.hash = '';
            // Re-append query string as-is without any URI encoding
            return `${url.toString()}${queryString}`;
        } catch {
            let basePath = normalizedBase;
            if (!basePath.endsWith('/api') && basePath !== '/api') {
                basePath = basePath ? `${basePath}/api` : '/api';
            }
            const finalPath = cleanRoute ? `${basePath}/${cleanRoute}` : basePath;
            return `${finalPath}${queryString}`;
        }
    } else {
        // Relative path base
        let basePath = normalizedBase;
        if (!basePath.endsWith('/api') && basePath !== '/api') {
            basePath = basePath ? `${basePath}/api` : '/api';
        }
        const finalPath = cleanRoute ? `${basePath}/${cleanRoute}` : basePath;
        return `${finalPath}${queryString}`;
    }
};

export const buildAssetUrl = (baseUrl: string, assetPath?: string | null): string | null => {
    const value = String(assetPath || '').trim();
    if (!value) return null;
    if (/^(?:https?:|data:|blob:)/i.test(value)) return value;

    const normalizedPath = `/${value.replace(/^\/+/, '')}`;
    const normalizedBase = String(baseUrl || '').trim();
    if (!/^https?:\/\//i.test(normalizedBase)) {
        return normalizedPath;
    }

    try {
        return new URL(normalizedPath, normalizedBase).toString();
    } catch {
        return normalizedPath;
    }
};

const parseResponseBody = async (response: Response): Promise<unknown> => {
    const text = await response.text();
    if (!text) return {};

    const contentType = response.headers.get('content-type') || '';
    if (contentType.includes('application/json')) {
        try {
            return JSON.parse(text);
        } catch {
            return { message: text };
        }
    }

    try {
        return JSON.parse(text);
    } catch {
        return text;
    }
};

const resolveErrorDetails = (body: unknown): unknown => {
    if (body && typeof body === 'object') {
        return (body as Record<string, unknown>).details;
    }
    return undefined;
};

const resolveRequestId = (body: unknown): string | undefined => {
    if (body && typeof body === 'object') {
        const value = (body as Record<string, unknown>).requestId;
        if (typeof value === 'string' && value.trim()) return value;
    }
    return undefined;
};

const resolveErrorCode = (body: unknown, status: number): string => {
    if (body && typeof body === 'object') {
        const record = body as Record<string, unknown>;
        if (typeof record.code === 'string' && record.code.trim()) return record.code;
        if (Array.isArray(record.details)) return 'VALIDATION_ERROR';
    }
    if (status === 401) return 'UNAUTHORIZED';
    if (status === 403) return 'FORBIDDEN';
    if (status >= 500) return 'SERVER_ERROR';
    if (status === 400) return 'VALIDATION_ERROR';
    return `HTTP_${status}`;
};

const createFetchOptions = (
    options: ApiFetchOptions,
    method: string,
    token?: string | null,
    signal?: AbortSignal
): RequestInit => {
    const { timeoutMs: _timeoutMs, skipAuthRefresh: _skipAuthRefresh, ...requestOptions } = options;
    const isMutation = ['POST', 'PUT', 'PATCH'].includes(method);
    const headers = new Headers(requestOptions.headers || {});

    if (!headers.has('Content-Type') && (requestOptions.body || isMutation)) {
        const body = requestOptions.body;
        if (!(body instanceof FormData)) {
            headers.set('Content-Type', 'application/json');
        }
    }
    if (token) {
        headers.set('Authorization', `Bearer ${token}`);
    }

    const fetchOptions: RequestInit = {
        ...requestOptions,
        method,
        headers,
        signal
    };

    if (isMutation && !fetchOptions.body) {
        fetchOptions.body = '{}';
    }

    return fetchOptions;
};

const sendRequest = async <T>(
    baseUrl: string,
    path: string,
    method: string,
    options: ApiFetchOptions,
    token?: string | null
): Promise<T> => {
    const controller = new AbortController();
    const forwardAbort = () => controller.abort();
    if (options.signal?.aborted) controller.abort();
    else options.signal?.addEventListener('abort', forwardAbort, { once: true });
    const timeout = globalThis.setTimeout(() => controller.abort(), options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
    const url = buildApiUrl(baseUrl, path);

    try {
        const requestHeaders = new Headers(options.headers || {});
        const normalizedMethod = method.toUpperCase();
        if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(normalizedMethod) && typeof localStorage !== 'undefined') {
            try {
                if (!requestHeaders.has('X-DMS-Database-Epoch')) {
                    const rawEpoch = localStorage.getItem('dms-outbox-epoch-map');
                    const epoch = rawEpoch ? (JSON.parse(rawEpoch) as Record<string, string>)?.[baseUrl] : null;
                    if (typeof epoch === 'string' && epoch.trim() && epoch !== 'unknown') {
                        requestHeaders.set('X-DMS-Database-Epoch', epoch.trim());
                    }
                }
                if (!requestHeaders.has('X-DMS-Installation-Id')) {
                    const rawInst = localStorage.getItem('dms-outbox-installation-map');
                    const inst = rawInst ? (JSON.parse(rawInst) as Record<string, string>)?.[baseUrl] : null;
                    if (typeof inst === 'string' && inst.trim() && inst !== 'local') {
                        requestHeaders.set('X-DMS-Installation-Id', inst.trim());
                    }
                }
            } catch {
                // Ignore malformed localStorage cache
            }
        }
        const enrichedOptions: ApiFetchOptions = { ...options, headers: requestHeaders };
        const response = await fetch(url, createFetchOptions(enrichedOptions, method, token, controller.signal));
        const body = response.status === 204 ? {} : await parseResponseBody(response);

        if (!response.ok) {
            throw new ApiError({
                status: response.status,
                code: resolveErrorCode(body, response.status),
                message: resolveErrorCode(body, response.status),
                path,
                method,
                details: resolveErrorDetails(body),
                data: body,
                requestId: resolveRequestId(body)
            });
        }

        return body as T;
    } catch (error: unknown) {
        if (error instanceof ApiError) {
            throw error;
        }

        const isTimeout = error instanceof DOMException && error.name === 'AbortError';
        throw new NetworkError({
            message: isTimeout ? 'TIMEOUT' : 'NETWORK_ERROR',
            path,
            method,
            isTimeout
        });
    } finally {
        globalThis.clearTimeout(timeout);
        options.signal?.removeEventListener('abort', forwardAbort);
    }
};

export const apiFetch = async <T>(
    baseUrl: string,
    path: string,
    options: ApiFetchOptions = {},
    token?: string | null
): Promise<T> => {
    const method = options.method?.toUpperCase() || 'GET';

    try {
        return await sendRequest<T>(baseUrl, path, method, options, token);
    } catch (error: unknown) {
        if (
            error instanceof ApiError &&
            error.status === 401 &&
            token &&
            !options.skipAuthRefresh &&
            unauthorizedHandler
        ) {
            const refreshedToken = await unauthorizedHandler({ baseUrl, path, method });
            if (refreshedToken) {
                return sendRequest<T>(
                    baseUrl,
                    path,
                    method,
                    { ...options, skipAuthRefresh: true },
                    refreshedToken
                );
            }
        }
        throw error;
    }
};
