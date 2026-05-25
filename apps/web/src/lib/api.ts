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

const normalizePath = (path: string) => {
    const rawPath = String(path || '').trim();
    if (!rawPath) return '';
    return rawPath.startsWith('/') ? rawPath : `/${rawPath}`;
};

const stripApiPrefix = (path: string) => {
    if (path === API_PATH_PREFIX) return '';
    if (path.startsWith(`${API_PATH_PREFIX}/`)) {
        return path.slice(API_PATH_PREFIX.length);
    }
    return path;
};

const joinPath = (left: string, right: string) => {
    const normalizedLeft = left.replace(/\/+$/, '');
    const normalizedRight = right.startsWith('/') ? right : `/${right}`;
    return `${normalizedLeft}${normalizedRight}`;
};

export const buildApiUrl = (baseUrl: string, path: string) => {
    const base = normalizeApiBase(baseUrl);
    const normalizedPath = normalizePath(path);

    if (base === API_PATH_PREFIX) {
        const pathWithoutApiPrefix = stripApiPrefix(normalizedPath);
        return `${API_PATH_PREFIX}${pathWithoutApiPrefix}`;
    }

    if (base.startsWith('/')) {
        const baseHasApiPrefix = base === API_PATH_PREFIX || base.endsWith(API_PATH_PREFIX);
        const pathToJoin = baseHasApiPrefix ? stripApiPrefix(normalizedPath) : normalizedPath;
        return baseHasApiPrefix
            ? joinPath(base, pathToJoin)
            : joinPath(base, pathToJoin);
    }

    try {
        const url = new URL(base);
        const basePath = url.pathname.replace(/\/+$/, '');
        const baseHasApiPrefix = basePath === API_PATH_PREFIX || basePath.endsWith(API_PATH_PREFIX);
        const pathToJoin = baseHasApiPrefix ? stripApiPrefix(normalizedPath) : normalizedPath;
        url.pathname = baseHasApiPrefix
            ? joinPath(basePath || '', pathToJoin)
            : joinPath(basePath || '', pathToJoin);
        url.search = '';
        url.hash = '';
        return url.toString();
    } catch {
        const baseHasApiPrefix = base === API_PATH_PREFIX || base.endsWith(API_PATH_PREFIX);
        const pathToJoin = baseHasApiPrefix ? stripApiPrefix(normalizedPath) : normalizedPath;
        return baseHasApiPrefix
            ? joinPath(base, pathToJoin)
            : joinPath(base, pathToJoin);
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
        headers.set('Content-Type', 'application/json');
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
