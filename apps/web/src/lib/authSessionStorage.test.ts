import { describe, expect, it } from 'vitest';
import { AUTH_SESSION_KEY, clearAuthSession, readAuthSession, writeAuthSession } from './authSessionStorage';

const memoryStorage = () => {
    const data = new Map<string, string>();
    return {
        getItem: (key: string) => data.get(key) ?? null,
        setItem: (key: string, value: string) => { data.set(key, value); },
        removeItem: (key: string) => { data.delete(key); }
    };
};

describe('auth session storage', () => {
    it('keeps authentication only in the current window session and removes legacy persistence', () => {
        const session = memoryStorage();
        const legacy = memoryStorage();
        legacy.setItem(AUTH_SESSION_KEY, JSON.stringify({ user: { id: 1 }, accessToken: 'old' }));

        expect(readAuthSession(session, legacy).user).toBeNull();
        expect(legacy.getItem(AUTH_SESSION_KEY)).toBeNull();

        writeAuthSession(session, {
            user: { id: 2 },
            accessToken: 'access',
            refreshToken: 'refresh',
            permissions: ['POS.Sale']
        });
        expect(readAuthSession<{ id: number }>(session).user?.id).toBe(2);

        clearAuthSession(session, legacy);
        expect(readAuthSession(session).accessToken).toBeNull();
    });
});
