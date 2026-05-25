export const API_PATH_PREFIX = '/api';

export const BROWSER_DEV_API_BASE_URL = API_PATH_PREFIX;
export const ELECTRON_DEV_API_BASE_URL = 'http://localhost:3000';
export const ELECTRON_PRODUCTION_API_BASE_URL = 'http://127.0.0.1:4780';

export type ApiRuntime = 'browser' | 'electron';

export const isElectronRuntime = (): boolean => {
    return typeof window !== 'undefined' && Boolean(window.electronAPI);
};

export const getDefaultApiBaseUrl = (runtime: ApiRuntime = isElectronRuntime() ? 'electron' : 'browser'): string => {
    if (runtime === 'electron') {
        const isDev = Boolean((import.meta as unknown as { env?: { DEV?: boolean } }).env?.DEV);
        return isDev ? ELECTRON_DEV_API_BASE_URL : ELECTRON_PRODUCTION_API_BASE_URL;
    }

    return BROWSER_DEV_API_BASE_URL;
};
