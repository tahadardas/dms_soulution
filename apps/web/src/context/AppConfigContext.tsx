import React, { createContext, useContext, useEffect, useMemo, useState } from 'react';
import { buildApiUrl, normalizeApiBase } from '../lib/api';
import { getDefaultApiBaseUrl } from '../config/apiConfig';
import { setOutboxSyncBaseUrl } from '../services/outboxSyncService';
import type { RuntimeConfig } from '../types/window';

interface AppConfig {
    apiUrl: string;
    kioskMode: boolean;
    runtimeConfig: RuntimeConfig;
    connectionState: { status: string; message?: string; checkedAt?: string };
}

interface AppConfigContextValue extends AppConfig {
    setApiUrl: (url: string) => void;
    setKioskMode: (enabled: boolean) => void;
    saveConfig: (next: Pick<AppConfig, 'apiUrl' | 'kioskMode'>) => Promise<void>;
    isLoading: boolean;
}

const createDefaultConfig = (): AppConfig => ({
    apiUrl: getDefaultApiBaseUrl(),
    kioskMode: false,
    runtimeConfig: {
        installationMode: typeof window !== 'undefined' && !window.electronAPI ? 'WORKSTATION' : 'SINGLE_PC',
        serverUrl: null,
        serverInstallationId: null,
        stationId: null,
        stationName: null,
        stationType: 'ADMIN',
        branchId: null,
        networkSetupCompleted: typeof window !== 'undefined' && !window.electronAPI
    },
    connectionState: { status: 'UNCONFIGURED' }
});

const DEFAULT_CONFIG: AppConfig = createDefaultConfig();

const AppConfigContext = createContext<AppConfigContextValue | undefined>(undefined);

const STORAGE_KEY = 'dms-app-config';

export const AppConfigProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
    const [config, setConfig] = useState<AppConfig>(DEFAULT_CONFIG);
    const [isLoading, setIsLoading] = useState(true);

    useEffect(() => {
        const loadConfig = async () => {
            try {
                const isElectron = Boolean((window as any).electronAPI);
                const isDev = Boolean((import.meta as any).env?.DEV);
                let resolvedApiUrl = '/api';
                let resolvedKioskMode = false;
                let configSource = 'default';
                let runtimeConfig = createDefaultConfig().runtimeConfig;
                let connectionState = createDefaultConfig().connectionState;

                if (isElectron) {
                    const stored = await (window as any).electronAPI.getConfig();
                    const fallback = getDefaultApiBaseUrl('electron');
                    runtimeConfig = stored?.runtimeConfig || runtimeConfig;
                    connectionState = stored?.connectionState || connectionState;
                    let apiUrl = stored?.apiUrl || fallback;
                    configSource = stored?.apiUrl ? 'electron-store' : 'default';
                    
                    // Override localhost:4780 in electron dev config
                    if (isDev && runtimeConfig.installationMode !== 'WORKSTATION') {
                        const storedStr = String(stored?.apiUrl || '').trim();
                        if (/^(https?:\/\/)?(127\.0\.0\.1|localhost):4780(\/.*)?$/i.test(storedStr)) {
                            apiUrl = fallback; // http://localhost:3000
                            configSource = 'default';
                        }
                    }

                    resolvedApiUrl = normalizeApiBase(apiUrl);
                    resolvedKioskMode = Boolean(stored?.kioskMode);
                } else {
                    // Browser runtime
                    const stored = localStorage.getItem(STORAGE_KEY);
                    let apiUrl = '/api'; // Default in browser is '/api'
                    configSource = stored ? 'storage' : 'default';

                    if (stored) {
                        try {
                            const parsed = JSON.parse(stored) as Partial<AppConfig>;
                            apiUrl = parsed.apiUrl || '/api';
                            const storedStr = String(apiUrl).trim();
                            
                            // Migration for browser localStorage containing localhost:4780 from legacy dev
                            if (/^(https?:\/\/)?(127\.0\.0\.1|localhost):4780(\/.*)?$/i.test(storedStr)) {
                                apiUrl = '/api';
                                configSource = 'storage-migrated';
                                localStorage.setItem(STORAGE_KEY, JSON.stringify({
                                    ...parsed,
                                    apiUrl: '/api'
                                }));
                            }
                            resolvedKioskMode = Boolean(parsed.kioskMode);
                        } catch {
                            // Keep defaults
                        }
                    }
                    resolvedApiUrl = normalizeApiBase(apiUrl);
                }

                const newConfig = {
                    apiUrl: resolvedApiUrl,
                    kioskMode: resolvedKioskMode,
                    runtimeConfig,
                    connectionState
                };
                setOutboxSyncBaseUrl(resolvedApiUrl);
                setConfig(newConfig);

                // Startup Diagnostics
                console.log(`%c[Startup Diagnostics]`, 'color: #3b82f6; font-weight: bold; font-size: 1.1em;', {
                    runtime: isElectron ? 'electron' : 'browser',
                    apiUrl: resolvedApiUrl,
                    healthUrl: buildApiUrl(resolvedApiUrl, '/health'),
                    isPackaged: isElectron ? !isDev : undefined,
                    configSource
                });
            } catch (err) {
                console.error('[AppConfigContext] loadConfig error:', err);
                setConfig(createDefaultConfig());
            } finally {
                setIsLoading(false);
            }
        };

        loadConfig();
    }, []);

    useEffect(() => {
        const api = (window as any).electronAPI;
        if (!api?.onConfigUpdated) return;
        const unsubscribe = api.onConfigUpdated((next: Partial<AppConfig>) => {
            const fallback = getDefaultApiBaseUrl('electron');
            setConfig({
                apiUrl: normalizeApiBase(next?.apiUrl || fallback),
                kioskMode: Boolean(next?.kioskMode),
                runtimeConfig: next?.runtimeConfig || createDefaultConfig().runtimeConfig,
                connectionState: next?.connectionState || { status: 'UNCONFIGURED' }
            });
        });
        return () => {
            if (typeof unsubscribe === 'function') {
                unsubscribe();
            }
        };
    }, []);

    const saveConfig = async (next: Pick<AppConfig, 'apiUrl' | 'kioskMode'>) => {
        const normalizedApiUrl = normalizeApiBase(next.apiUrl);
        const normalized = {
            apiUrl: normalizedApiUrl,
            kioskMode: Boolean(next.kioskMode),
            runtimeConfig: config.runtimeConfig,
            connectionState: config.connectionState
        };
        setOutboxSyncBaseUrl(normalizedApiUrl);
        setConfig(normalized);

        if ((window as any).electronAPI?.saveConfig) {
            await (window as any).electronAPI.saveConfig(normalized);
        } else {
            localStorage.setItem(STORAGE_KEY, JSON.stringify(normalized));
        }
    };

    const value = useMemo(() => ({
        apiUrl: config.apiUrl,
        kioskMode: config.kioskMode,
        runtimeConfig: config.runtimeConfig,
        connectionState: config.connectionState,
        setApiUrl: (url: string) => setConfig(prev => ({ ...prev, apiUrl: normalizeApiBase(url) })),
        setKioskMode: (enabled: boolean) => setConfig(prev => ({ ...prev, kioskMode: enabled })),
        saveConfig,
        isLoading
    }), [config, isLoading]);

    return (
        <AppConfigContext.Provider value={value}>
            {children}
        </AppConfigContext.Provider>
    );
};

export const useAppConfig = () => {
    const context = useContext(AppConfigContext);
    if (!context) {
        throw new Error('useAppConfig must be used within AppConfigProvider');
    }
    return context;
};
