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

    constructor(input: {
        status: number;
        code?: string;
        message: string;
        path: string;
        method: string;
        details?: unknown;
        data?: unknown;
    }) {
        super(input.message);
        this.name = 'ApiError';
        this.status = input.status;
        this.code = input.code || `HTTP_${input.status}`;
        this.path = input.path;
        this.method = input.method;
        this.details = input.details;
        this.data = input.data;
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

const resolveErrorMessage = (body: unknown, fallback: string): string => {
    if (body && typeof body === 'object') {
        const record = body as Record<string, unknown>;
        const message = record.message || record.error;
        if (typeof message === 'string' && message.trim()) return message;
    }
    if (typeof body === 'string' && body.trim()) return body;
    return fallback;
};

const resolveErrorDetails = (body: unknown): unknown => {
    if (body && typeof body === 'object') {
        return (body as Record<string, unknown>).details;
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
    const timeout = globalThis.setTimeout(() => controller.abort(), options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
    const url = buildApiUrl(baseUrl, path);

    try {
        const response = await fetch(url, createFetchOptions(options, method, token, controller.signal));
        const body = response.status === 204 ? {} : await parseResponseBody(response);

        if (!response.ok) {
            throw new ApiError({
                status: response.status,
                code: resolveErrorCode(body, response.status),
                message: resolveErrorMessage(body, response.statusText || 'Request failed'),
                path,
                method,
                details: resolveErrorDetails(body),
                data: body
            });
        }

        return body as T;
    } catch (error: unknown) {
        if (error instanceof ApiError) {
            throw error;
        }

        const isTimeout = error instanceof DOMException && error.name === 'AbortError';
        throw new NetworkError({
            message: isTimeout
                ? 'انتهت مهلة الاتصال بالخادم. يرجى المحاولة مجدداً.'
                : 'تعذر الاتصال بالخادم. تحقق من الشبكة أو عنوان API.',
            path,
            method,
            isTimeout
        });
    } finally {
        globalThis.clearTimeout(timeout);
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
