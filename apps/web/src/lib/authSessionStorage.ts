export const AUTH_SESSION_KEY = 'dms-auth';

export interface StoredAuthSession<TUser = unknown> {
    user: TUser | null;
    accessToken: string | null;
    refreshToken: string | null;
    permissions: string[];
}

type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

const EMPTY_SESSION: StoredAuthSession = {
    user: null,
    accessToken: null,
    refreshToken: null,
    permissions: []
};

const safeGetItem = (storage: StorageLike | undefined, key: string): string | null => {
    try {
        return storage?.getItem(key) ?? null;
    } catch {
        return null;
    }
};
const safeSetItem = (storage: StorageLike | undefined, key: string, value: string): void => {
    try {
        storage?.setItem(key, value);
    } catch {
        // Browsers can deny storage access; authentication remains in memory.
    }
};
const safeRemoveItem = (storage: StorageLike | undefined, key: string): void => {
    try {
        storage?.removeItem(key);
    } catch {
        // Best-effort cleanup when storage is unavailable.
    }
};

export const readAuthSession = <TUser>(session: StorageLike | undefined, legacy?: StorageLike | undefined): StoredAuthSession<TUser> => {
    // Versions prior to this one persisted credentials across application restarts.
    // Remove that legacy record so opening the desktop app always requires a password.
    safeRemoveItem(legacy, AUTH_SESSION_KEY);
    const stored = safeGetItem(session, AUTH_SESSION_KEY);
    if (!stored) return { ...EMPTY_SESSION } as StoredAuthSession<TUser>;
    try {
        const parsed = JSON.parse(stored) as Partial<StoredAuthSession<TUser>>;
        return {
            user: parsed.user || null,
            accessToken: parsed.accessToken || null,
            refreshToken: parsed.refreshToken || null,
            permissions: Array.isArray(parsed.permissions) ? parsed.permissions : []
        };
    } catch {
        safeRemoveItem(session, AUTH_SESSION_KEY);
        return { ...EMPTY_SESSION } as StoredAuthSession<TUser>;
    }
};

export const writeAuthSession = <TUser>(session: StorageLike | undefined, payload: StoredAuthSession<TUser>): void => {
    safeSetItem(session, AUTH_SESSION_KEY, JSON.stringify(payload));
};

export const clearAuthSession = (session: StorageLike | undefined, legacy?: StorageLike | undefined): void => {
    safeRemoveItem(session, AUTH_SESSION_KEY);
    safeRemoveItem(legacy, AUTH_SESSION_KEY);
};
