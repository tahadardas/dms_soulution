import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { ApiError, NetworkError, apiFetch, setOnUnauthorized } from '../lib/api';
import { useAppConfig } from './AppConfigContext';
import i18n from '../i18n';

export interface AuthUser {
    id: number;
    username: string;
    role: string;
    branch_id?: number | null;
    settings?: {
        language?: string;
    };
}

interface AuthContextValue {
    user: AuthUser | null;
    accessToken: string | null;
    refreshToken: string | null;
    permissions: string[];
    isLoading: boolean;
    sessionMessage: string | null;
    login: (username: string, password: string) => Promise<void>;
    refreshSession: () => Promise<string | null>;
    logout: (message?: string) => void;
    clearSessionMessage: () => void;
    hasPermission: (permission: string) => boolean;
    updateUserSettings: (settings: Partial<AuthUser['settings']>) => Promise<AuthUser['settings'] | null>;
}

const AuthContext = createContext<AuthContextValue | undefined>(undefined);

const STORAGE_KEY = 'dms-auth';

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
    const [user, setUser] = useState<AuthUser | null>(() => {
        const stored = localStorage.getItem(STORAGE_KEY);
        if (!stored) return null;
        try {
            const parsed = JSON.parse(stored);
            return parsed.user || null;
        } catch {
            return null;
        }
    });
    const [accessToken, setAccessToken] = useState<string | null>(() => {
        const stored = localStorage.getItem(STORAGE_KEY);
        if (!stored) return null;
        try {
            const parsed = JSON.parse(stored);
            return parsed.accessToken || null;
        } catch {
            return null;
        }
    });
    const [refreshToken, setRefreshToken] = useState<string | null>(() => {
        const stored = localStorage.getItem(STORAGE_KEY);
        if (!stored) return null;
        try {
            const parsed = JSON.parse(stored);
            return parsed.refreshToken || null;
        } catch {
            return null;
        }
    });
    const [permissions, setPermissions] = useState<string[]>(() => {
        const stored = localStorage.getItem(STORAGE_KEY);
        if (!stored) return [];
        try {
            const parsed = JSON.parse(stored);
            return parsed.permissions || [];
        } catch {
            return [];
        }
    });
    const [isLoading, setIsLoading] = useState(false);
    const [sessionMessage, setSessionMessage] = useState<string | null>(() => {
        return sessionStorage.getItem(SESSION_MESSAGE_KEY);
    });

    const persistAuth = (payload: { user: AuthUser; accessToken: string; refreshToken: string; permissions: string[] }) => {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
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
        localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
        setUser(nextUser);
    }, [accessToken, permissions, refreshToken]);

    const clearSessionMessage = useCallback(() => {
        sessionStorage.removeItem(SESSION_MESSAGE_KEY);
        setSessionMessage(null);
    }, []);

    const logout = useCallback((message?: string) => {
        localStorage.removeItem(STORAGE_KEY);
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
    }, [clearSessionMessage]);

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
            persistAuth({
                user: data.user,
                accessToken: data.accessToken,
                refreshToken: data.refreshToken,
                permissions: data.permissions || []
            });
            clearSessionMessage();
        } catch (error) {
            throw new Error(translateAuthError(error));
        } finally {
            setIsLoading(false);
        }
    };

    const refreshSession = useCallback(async () => {
        if (!refreshToken) {
            logout(i18n.t('errors.api.sessionExpired', 'انتهت الجلسة، الرجاء تسجيل الدخول مجدداً.'));
            return null;
        }
        setIsLoading(true);
        try {
            const data = await apiFetch<{
                user: AuthUser;
                accessToken: string;
                refreshToken: string;
                permissions: string[];
            }>(apiUrl, '/auth/refresh', {
                method: 'POST',
                body: JSON.stringify({ refreshToken }),
                skipAuthRefresh: true
            });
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
            logout(i18n.t('errors.api.sessionExpired', 'انتهت الجلسة، الرجاء تسجيل الدخول مجدداً.'));
            return null;
        } finally {
            setIsLoading(false);
        }
    }, [apiUrl, clearSessionMessage, logout, refreshToken]);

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
        setOnUnauthorized(async ({ path }) => {
            if (path.startsWith('/auth/')) return null;
            return refreshSession();
        });

        return () => setOnUnauthorized(null);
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
        refreshSession,
        logout,
        clearSessionMessage,
        hasPermission,
        updateUserSettings
    }), [user, accessToken, refreshToken, permissions, isLoading, sessionMessage, refreshSession, login, logout, clearSessionMessage, hasPermission, updateUserSettings]);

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
