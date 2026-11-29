import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { ApiError, NetworkError, apiFetch, setOnUnauthorized, buildApiUrl } from '../lib/api';
import { useAppConfig } from './AppConfigContext';
import i18n from '../i18n';
import { clearAuthSession, readAuthSession, writeAuthSession } from '../lib/authSessionStorage';
import { setOutboxAuthRefreshHandler } from '../services/outboxSyncService';

export interface AuthUser {
    id: number;
    username: string;
    role: string;
    branch_id?: number | null;
    settings?: {
        language?: string;
    };
    mustChangePassword?: boolean;
}

interface AuthContextValue {
    user: AuthUser | null;
    accessToken: string | null;
    refreshToken: string | null;
    permissions: string[];
    isLoading: boolean;
    sessionMessage: string | null;
    login: (username: string, password: string) => Promise<AuthUser>;
    changePassword: (currentPassword: string, newPassword: string) => Promise<void>;
    forgotPassword: (username: string, recoveryCode: string) => Promise<void>;
    resetPassword: (username: string, recoveryCode: string, newPassword: string) => Promise<void>;
    refreshSession: () => Promise<string | null>;
    logout: (message?: string) => void;
    clearSessionMessage: () => void;
    hasPermission: (permission: string) => boolean;
    updateUserSettings: (settings: Partial<AuthUser['settings']>) => Promise<AuthUser['settings'] | null>;
}

const AuthContext = createContext<AuthContextValue | undefined>(undefined);

const SESSION_MESSAGE_KEY = 'dms-session-message';

const translateAuthError = (error: unknown, fallbackKey = 'errors.auth.loginFailed') => {
    if (error instanceof NetworkError) {
        return error.isTimeout
            ? i18n.t('errors.api.timeout', 'انتهت مهلة طلب API. يرجى المحاولة مجدداً.')
            : i18n.t('errors.api.network', 'تعذر الاتصال بخادم API. تحقق من الشبكة أو عنوان API.');
    }

    if (error instanceof ApiError) {
        if (error.status === 401) return i18n.t('errors.api.invalidCredentials', 'اسم المستخدم أو كلمة المرور غير صحيحة.');
        if (error.status === 403) return i18n.t('errors.api.forbidden', 'لا تملك صلاحية تنفيذ هذا الإجراء.');
        if (error.status >= 500) return i18n.t('errors.api.serverError', 'حدث خطأ في الخادم. يرجى المحاولة لاحقاً.');
        return error.message || i18n.t(fallbackKey);
    }

    if (error instanceof Error && error.message) {
        return error.message;
    }

    return i18n.t(fallbackKey);
};

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
    const { apiUrl } = useAppConfig();
    const initialAuth = useMemo(
        () => readAuthSession<AuthUser>(sessionStorage, localStorage),
        []
    );
    const [user, setUser] = useState<AuthUser | null>(initialAuth.user);
    const [accessToken, setAccessToken] = useState<string | null>(initialAuth.accessToken);
    const [refreshToken, setRefreshToken] = useState<string | null>(initialAuth.refreshToken);
    const [permissions, setPermissions] = useState<string[]>(initialAuth.permissions);
    const [isLoading, setIsLoading] = useState(false);
    const refreshInFlightRef = React.useRef<Promise<string | null> | null>(null);
    const authGenerationRef = React.useRef<number>(0);
    const currentUserIdRef = React.useRef<number | null>(initialAuth.user?.id ?? null);
    const apiUrlRef = React.useRef<string>(apiUrl);
    apiUrlRef.current = apiUrl;
    const [sessionMessage, setSessionMessage] = useState<string | null>(() => {
        return sessionStorage.getItem(SESSION_MESSAGE_KEY);
    });

    useEffect(() => {
        authGenerationRef.current += 1;
    }, [apiUrl]);

    const persistAuth = (payload: { user: AuthUser; accessToken: string; refreshToken: string; permissions: string[] }) => {
        writeAuthSession(sessionStorage, payload);
        currentUserIdRef.current = payload.user?.id ?? null;
        setUser(payload.user);
        setAccessToken(payload.accessToken);
        setRefreshToken(payload.refreshToken);
        setPermissions(payload.permissions || []);
    };

    const updateStoredUser = useCallback((nextUser: AuthUser | null) => {
        const payload = {
            user: nextUser,
            accessToken,
            refreshToken,
            permissions
        };
        writeAuthSession(sessionStorage, payload);
        setUser(nextUser);
    }, [accessToken, permissions, refreshToken]);

    const clearSessionMessage = useCallback(() => {
        sessionStorage.removeItem(SESSION_MESSAGE_KEY);
        setSessionMessage(null);
    }, []);

    const logout = useCallback((message?: string) => {
        authGenerationRef.current += 1;
        currentUserIdRef.current = null;
        if (accessToken) {
            void apiFetch(apiUrl, '/auth/logout', {
                method: 'POST',
                keepalive: true,
                skipAuthRefresh: true
            }, accessToken).catch(() => undefined);
        }
        window.dispatchEvent(new CustomEvent('dms:auth-logout'));
        clearAuthSession(sessionStorage, localStorage);
        setUser(null);
        setAccessToken(null);
        setRefreshToken(null);
        setPermissions([]);

        if (message) {
            sessionStorage.setItem(SESSION_MESSAGE_KEY, message);
            setSessionMessage(message);
        } else {
            clearSessionMessage();
        }
    }, [accessToken, apiUrl, clearSessionMessage]);

    const login = async (username: string, password: string) => {
        setIsLoading(true);
        try {
            const data = await apiFetch<{
                user: AuthUser;
                accessToken: string;
                refreshToken: string;
                permissions: string[];
            }>(apiUrl, '/auth/login', {
                method: 'POST',
                body: JSON.stringify({ username, password })
            });
            authGenerationRef.current += 1;
            persistAuth({
                user: data.user,
                accessToken: data.accessToken,
                refreshToken: data.refreshToken,
                permissions: data.permissions || []
            });
            clearSessionMessage();
            return data.user;
        } catch (error) {
            throw new Error(translateAuthError(error), { cause: error });
        } finally {
            setIsLoading(false);
        }
    };

    const changePassword = async (currentPassword: string, newPassword: string) => {
        setIsLoading(true);
        try {
            const data = await apiFetch<{
                user: AuthUser;
                accessToken: string;
                refreshToken: string;
                permissions: string[];
            }>(apiUrl, '/auth/change-password', {
                method: 'POST',
                body: JSON.stringify({ currentPassword, newPassword })
            }, accessToken);
            persistAuth({
                user: data.user,
                accessToken: data.accessToken,
                refreshToken: data.refreshToken,
                permissions: data.permissions || []
            });
            clearSessionMessage();
        } catch (error) {
            // eslint-disable-next-line preserve-caught-error
            throw new Error(translateAuthError(error));
        } finally {
            setIsLoading(false);
        }
    };

    const forgotPassword = async (username: string, recoveryCode: string) => {
        setIsLoading(true);
        try {
            await apiFetch<{ message: string }>(apiUrl, '/auth/forgot-password', {
                method: 'POST',
                body: JSON.stringify({ username, recoveryCode })
            });
        } catch (error) {
            throw new Error(translateAuthError(error), { cause: error });
        } finally {
            setIsLoading(false);
        }
    };

    const resetPassword = async (username: string, recoveryCode: string, newPassword: string) => {
        setIsLoading(true);
        try {
            const data = await apiFetch<{
                user: AuthUser;
                accessToken: string;
                refreshToken: string;
                permissions: string[];
            }>(apiUrl, '/auth/reset-password', {
                method: 'POST',
                body: JSON.stringify({ username, recoveryCode, newPassword })
            });
            persistAuth({
                user: data.user,
                accessToken: data.accessToken,
                refreshToken: data.refreshToken,
                permissions: data.permissions || []
            });
        } catch (error) {
            throw new Error(translateAuthError(error), { cause: error });
        } finally {
            setIsLoading(false);
        }
    };

    const refreshSession = useCallback(async (originalBaseUrl?: string) => {
        if (refreshInFlightRef.current) {
            return refreshInFlightRef.current;
        }
        const capturedGeneration = authGenerationRef.current;
        const capturedUserId = currentUserIdRef.current;
        const refreshBaseUrl = originalBaseUrl || apiUrlRef.current;

        const executeRefreshUnderLock = async (): Promise<string | null> => {
            const latestStored = readAuthSession<AuthUser>(sessionStorage, localStorage);
            const activeRefreshToken = latestStored.refreshToken || refreshToken;
            if (!activeRefreshToken) {
                if (authGenerationRef.current === capturedGeneration) {
                    logout(i18n.t('errors.api.sessionExpired', 'انتهت الجلسة، الرجاء تسجيل الدخول مجدداً.'));
                }
                return null;
            }
            if (
                authGenerationRef.current !== capturedGeneration
                || (latestStored.user?.id ?? null) !== capturedUserId
                || apiUrlRef.current !== refreshBaseUrl
            ) {
                return null;
            }

            try {
                const healthUrl = buildApiUrl(refreshBaseUrl, '/health');
                const res = await fetch(healthUrl, { method: 'GET', signal: AbortSignal.timeout(5000) });
                if (!res.ok) {
                    return null;
                }
            } catch {
                return null;
            }

            setIsLoading(true);
            try {
                const data = await apiFetch<{
                    user: AuthUser;
                    accessToken: string;
                    refreshToken: string;
                    permissions: string[];
                }>(refreshBaseUrl, '/auth/refresh', {
                    method: 'POST',
                    body: JSON.stringify({ refreshToken: activeRefreshToken }),
                    skipAuthRefresh: true
                });

                // Ignore stale refresh response if user logged out, switched user, or changed server.
                if (
                    authGenerationRef.current !== capturedGeneration
                    || Number(data.user?.id) !== Number(capturedUserId)
                    || apiUrlRef.current !== refreshBaseUrl
                ) {
                    return null;
                }

                persistAuth({
                    user: data.user,
                    accessToken: data.accessToken,
                    refreshToken: data.refreshToken,
                    permissions: data.permissions || []
                });
                clearSessionMessage();
                return data.accessToken;
            } catch (error) {
                if (error instanceof NetworkError) {
                    throw error;
                }
                if (authGenerationRef.current === capturedGeneration && apiUrlRef.current === refreshBaseUrl) {
                    logout(i18n.t('errors.api.sessionExpired', 'انتهت الجلسة، الرجاء تسجيل الدخول مجدداً.'));
                }
                return null;
            } finally {
                setIsLoading(false);
            }
        };

        const runRefresh = (async (): Promise<string | null> => {
            const navLocks = typeof navigator !== 'undefined' ? navigator.locks : undefined;
            if (navLocks?.request) {
                return navLocks.request('dms-auth-token-refresh', async () => executeRefreshUnderLock());
            }
            return executeRefreshUnderLock();
        })();

        const tracked = runRefresh.finally(() => {
            if (refreshInFlightRef.current === tracked) {
                refreshInFlightRef.current = null;
            }
        });
        refreshInFlightRef.current = tracked;
        return tracked;
    }, [clearSessionMessage, logout, refreshToken]);

    const updateUserSettings = async (settings: Partial<AuthUser['settings']>) => {
        if (!accessToken || !user) return null;
        const nextSettings = await apiFetch<AuthUser['settings']>(
            apiUrl,
            '/users/me/settings',
            {
                method: 'PUT',
                body: JSON.stringify(settings || {})
            },
            accessToken
        );
        updateStoredUser({
            ...user,
            settings: {
                ...(user.settings || {}),
                ...(nextSettings || {})
            }
        });
        return nextSettings || null;
    };

    const hasPermission = useCallback((permission: string) => {
        if (!permission) return true;
        if (user?.role === 'admin') return true;
        return permissions.includes(permission);
    }, [permissions, user?.role]);

    useEffect(() => {
        setOnUnauthorized(async ({ baseUrl, path }) => {
            if (path.startsWith('/auth/')) return null;
            return refreshSession(baseUrl);
        });
        setOutboxAuthRefreshHandler(async (baseUrl) => refreshSession(baseUrl));

        return () => {
            setOnUnauthorized(null);
            setOutboxAuthRefreshHandler(null);
        };
    }, [refreshSession]);

    useEffect(() => {
        const desiredLanguage = user?.settings?.language;
        if (desiredLanguage && desiredLanguage !== i18n.language) {
            i18n.changeLanguage(desiredLanguage);
        }
    }, [user?.settings?.language]);

    useEffect(() => {
        if (!window.electronAPI?.startPrintJobPolling) return;

        if (!accessToken || !user) {
            window.electronAPI.stopPrintJobPolling?.();
            return;
        }

        window.electronAPI.startPrintJobPolling({
            apiUrl,
            accessToken,
            intervalMs: 3000,
            branchId: user.branch_id ?? null,
            deviceName: `DMS ${user.username}`
        }).catch((error) => {
            console.error('Failed to start desktop print polling:', error);
        });

        return () => {
            window.electronAPI?.stopPrintJobPolling?.();
        };
    }, [accessToken, apiUrl, user?.branch_id, user?.id, user?.username]);

    const value = useMemo(() => ({
        user,
        accessToken,
        refreshToken,
        permissions,
        isLoading,
        sessionMessage,
        login,
        changePassword,
        forgotPassword,
        resetPassword,
        refreshSession,
        logout,
        clearSessionMessage,
        hasPermission,
        updateUserSettings
    }), [user, accessToken, refreshToken, permissions, isLoading, sessionMessage, refreshSession, login, changePassword, forgotPassword, resetPassword, logout, clearSessionMessage, hasPermission, updateUserSettings]);

    return (
        <AuthContext.Provider value={value}>
            {children}
        </AuthContext.Provider>
    );
};

export const useAuth = () => {
    const context = useContext(AuthContext);
    if (!context) {
        throw new Error('useAuth must be used within AuthProvider');
    }
    return context;
};
