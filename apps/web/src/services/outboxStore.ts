const DB_NAME = 'dms-outbox';
const DB_VERSION = 5;
const STORE_NAME = 'pending-orders';
const LOCK_STORE_NAME = 'sync-locks';
export const PENDING_OPS_STORE_NAME = 'pending-financial-operations';

const SENSITIVE_OUTBOX_KEYS = [
    'managerUsername',
    'managerPassword',
    'password',
    'currentPassword',
    'newPassword',
    'accessToken',
    'refreshToken',
    'token',
    'recoveryCode',
    'authorization'
];

export interface OutboxScope {
    installationId: string;
    databaseEpoch?: string;
    branchId: number | null;
    userId: number;
    stationId: string;
    sessionId?: string | null;
}

export function buildOutboxScopeKey(scope: OutboxScope): string {
    const base = `${scope.installationId}:${scope.branchId ?? 'none'}:${scope.userId}:${scope.stationId}:${scope.sessionId ?? 'none'}`;
    return scope.databaseEpoch ? `${base}:${scope.databaseEpoch}` : base;
}

function stripSensitiveFields(data: unknown): Record<string, unknown> {
    if (!data || typeof data !== 'object') return {};
    const copy: Record<string, unknown> = { ...(data as Record<string, unknown>) };
    for (const key of SENSITIVE_OUTBOX_KEYS) {
        delete copy[key];
    }
    return copy;
}

function hasValidStoredScope(scope: unknown): scope is OutboxScope {
    if (!scope || typeof scope !== 'object') return false;
    const s = scope as Partial<OutboxScope>;
    return Boolean(
        typeof s.installationId === 'string' && s.installationId.trim()
        && Number.isInteger(Number(s.userId)) && Number(s.userId) > 0
        && s.branchId !== null && s.branchId !== undefined && Number.isFinite(Number(s.branchId))
        && typeof s.stationId === 'string' && s.stationId.trim()
        && typeof s.sessionId === 'string' && s.sessionId.trim()
    );
}

export interface OutboxEntry {
    id: string;
    clientOrderUuid: string;
    data: Record<string, unknown>;
    status: 'pending' | 'syncing' | 'synced' | 'needs-attention' | 'failed';
    createdAt: string;
    lastAttemptAt?: string;
    nextRetryAt?: string;
    error?: string;
    errorCode?: string;
    attemptCount: number;
    syncedAt?: string;
    serverResult?: Record<string, unknown>;
    scope?: OutboxScope;
    scopeKey?: string;
    kind?: 'order' | 'add-items';
    orderId?: string;
    requiresApproval?: boolean;
}

export function openOutboxDB(): Promise<IDBDatabase> {
    return new Promise((resolve, reject) => {
        const req = indexedDB.open(DB_NAME, DB_VERSION);
        req.onupgradeneeded = (event) => {
            const db = req.result;
            const oldVersion = (event as IDBVersionChangeEvent).oldVersion;
            if (!db.objectStoreNames.contains(LOCK_STORE_NAME)) {
                db.createObjectStore(LOCK_STORE_NAME, { keyPath: 'id' });
            }
            if (!db.objectStoreNames.contains(PENDING_OPS_STORE_NAME)) {
                const opsStore = db.createObjectStore(PENDING_OPS_STORE_NAME, { keyPath: 'operationId' });
                opsStore.createIndex('status', 'status', { unique: false });
                opsStore.createIndex('operationType', 'operationType', { unique: false });
                opsStore.createIndex('updatedAt', 'updatedAt', { unique: false });
            }
            if (!db.objectStoreNames.contains(STORE_NAME)) {
                const store = db.createObjectStore(STORE_NAME, { keyPath: 'id' });
                store.createIndex('clientOrderUuid', 'clientOrderUuid', { unique: true });
                store.createIndex('status', 'status', { unique: false });
                store.createIndex('scopeKey', 'scopeKey', { unique: false });
                return;
            }

            const store = req.transaction!.objectStore(STORE_NAME);
            if (!store.indexNames.contains('scopeKey')) {
                store.createIndex('scopeKey', 'scopeKey', { unique: false });
            }
            if (oldVersion < 4) {
                const cursorRequest = store.openCursor();
                cursorRequest.onsuccess = () => {
                    const cursor = cursorRequest.result;
                    if (!cursor) return;
                    const value = cursor.value as OutboxEntry;
                    const cleanedData = stripSensitiveFields(value.data);
                    const scopeValid = hasValidStoredScope(value.scope);
                    let nextStatus = value.status;
                    let nextErrorCode = value.errorCode;
                    let nextError = value.error;
                    if (nextStatus === 'failed') {
                        nextStatus = 'needs-attention';
                    } else if ((nextStatus === 'pending' || nextStatus === 'syncing') && !scopeValid) {
                        nextStatus = 'needs-attention';
                        nextErrorCode = nextErrorCode || 'OUTBOX_SCOPE_MISMATCH';
                        nextError = nextError || 'OUTBOX_SCOPE_MISMATCH:missing_scope';
                    }
                    cursor.update({
                        ...value,
                        data: cleanedData,
                        status: nextStatus,
                        errorCode: nextErrorCode,
                        error: nextError,
                        scopeKey: value.scope ? buildOutboxScopeKey(value.scope) : value.scopeKey
                    });
                    cursor.continue();
                };
            }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
    });
}

export const outboxStore = {
    async add(entry: OutboxEntry): Promise<void> {
        const db = await openOutboxDB();
        return new Promise((resolve, reject) => {
            const tx = db.transaction(STORE_NAME, 'readwrite');
            tx.objectStore(STORE_NAME).add(entry);
            tx.oncomplete = () => resolve();
            tx.onerror = () => reject(tx.error);
        });
    },

    async getAll(status?: OutboxEntry['status']): Promise<OutboxEntry[]> {
        const db = await openOutboxDB();
        return new Promise((resolve, reject) => {
            const tx = db.transaction(STORE_NAME, 'readonly');
            const store = tx.objectStore(STORE_NAME);
            const req = status ? store.index('status').getAll(status) : store.getAll();
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => reject(req.error);
        });
    },

    async update(id: string, updates: Partial<OutboxEntry>): Promise<void> {
        const db = await openOutboxDB();
        return new Promise((resolve, reject) => {
            const tx = db.transaction(STORE_NAME, 'readwrite');
            const store = tx.objectStore(STORE_NAME);
            const getReq = store.get(id);
            getReq.onsuccess = () => {
                const entry = getReq.result;
                if (entry) {
                    Object.assign(entry, updates);
                    store.put(entry);
                }
            };
            getReq.onerror = () => reject(tx.error);
            tx.oncomplete = () => resolve();
            tx.onerror = () => reject(tx.error);
        });
    },

    async remove(id: string): Promise<void> {
        const db = await openOutboxDB();
        return new Promise((resolve, reject) => {
            const tx = db.transaction(STORE_NAME, 'readwrite');
            tx.objectStore(STORE_NAME).delete(id);
            tx.oncomplete = () => resolve();
            tx.onerror = () => reject(tx.error);
        });
    },

    async count(status?: OutboxEntry['status']): Promise<number> {
        const db = await openOutboxDB();
        return new Promise((resolve, reject) => {
            const tx = db.transaction(STORE_NAME, 'readonly');
            const store = tx.objectStore(STORE_NAME);
            const req = status ? store.index('status').count(status) : store.count();
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => reject(req.error);
        });
    },

    async countAllPendingAndAttention(): Promise<{ pending: number; syncing: number; needsAttention: number }> {
        const entries = await this.getAll();
        return {
            pending: entries.filter(e => e.status === 'pending').length,
            syncing: entries.filter(e => e.status === 'syncing').length,
            needsAttention: entries.filter(e => e.status === 'needs-attention' || e.status === 'failed').length
        };
    },

    async acquireSyncLease(holderId: string, ttlMs: number, ownerToken?: string): Promise<boolean> {
        if (typeof indexedDB === 'undefined') return true;
        const db = await openOutboxDB();
        if (!db.objectStoreNames.contains(LOCK_STORE_NAME)) return true;
        const resolvedToken = ownerToken || holderId;
        return new Promise((resolve) => {
            const tx = db.transaction(LOCK_STORE_NAME, 'readwrite');
            const store = tx.objectStore(LOCK_STORE_NAME);
            const now = Date.now();
            let acquired = false;
            const getReq = store.get('pos-outbox-sync');
            getReq.onsuccess = () => {
                const current = getReq.result as { id: string; holderId: string; ownerToken?: string; expiresAt: number } | undefined;
                const sameOwner = current && current.holderId === holderId && (!current.ownerToken || current.ownerToken === resolvedToken);
                if (!current || current.expiresAt <= now || sameOwner) {
                    store.put({ id: 'pos-outbox-sync', holderId, ownerToken: resolvedToken, expiresAt: now + ttlMs });
                    acquired = true;
                }
            };
            tx.oncomplete = () => resolve(acquired);
            tx.onerror = () => resolve(false);
        });
    },

    async renewSyncLease(holderId: string, ttlMs: number, ownerToken?: string): Promise<boolean> {
        if (typeof indexedDB === 'undefined') return true;
        const db = await openOutboxDB();
        if (!db.objectStoreNames.contains(LOCK_STORE_NAME)) return true;
        const resolvedToken = ownerToken || holderId;
        return new Promise((resolve) => {
            const tx = db.transaction(LOCK_STORE_NAME, 'readwrite');
            const store = tx.objectStore(LOCK_STORE_NAME);
            const now = Date.now();
            let renewed = false;
            const getReq = store.get('pos-outbox-sync');
            getReq.onsuccess = () => {
                const current = getReq.result as { id: string; holderId: string; ownerToken?: string; expiresAt: number } | undefined;
                const matches = current && current.holderId === holderId && (!current.ownerToken || current.ownerToken === resolvedToken);
                if (matches && current.expiresAt > now) {
                    store.put({ id: 'pos-outbox-sync', holderId, ownerToken: resolvedToken, expiresAt: now + ttlMs });
                    renewed = true;
                }
            };
            tx.oncomplete = () => resolve(renewed);
            tx.onerror = () => resolve(false);
        });
    },

    async isSyncLeaseHeldBy(holderId: string, ownerToken?: string): Promise<boolean> {
        if (typeof indexedDB === 'undefined') return true;
        const db = await openOutboxDB();
        if (!db.objectStoreNames.contains(LOCK_STORE_NAME)) return true;
        const resolvedToken = ownerToken || holderId;
        return new Promise((resolve) => {
            const tx = db.transaction(LOCK_STORE_NAME, 'readonly');
            const store = tx.objectStore(LOCK_STORE_NAME);
            const getReq = store.get('pos-outbox-sync');
            getReq.onsuccess = () => {
                const current = getReq.result as { holderId?: string; ownerToken?: string; expiresAt?: number } | undefined;
                resolve(Boolean(
                    current
                    && current.holderId === holderId
                    && (!current.ownerToken || current.ownerToken === resolvedToken)
                    && Number(current.expiresAt || 0) > Date.now()
                ));
            };
            getReq.onerror = () => resolve(false);
        });
    },

    async releaseSyncLease(holderId: string, ownerToken?: string): Promise<void> {
        if (typeof indexedDB === 'undefined') return;
        const db = await openOutboxDB();
        if (!db.objectStoreNames.contains(LOCK_STORE_NAME)) return;
        const resolvedToken = ownerToken || holderId;
        return new Promise((resolve) => {
            const tx = db.transaction(LOCK_STORE_NAME, 'readwrite');
            const store = tx.objectStore(LOCK_STORE_NAME);
            const getReq = store.get('pos-outbox-sync');
            getReq.onsuccess = () => {
                const current = getReq.result as { holderId?: string; ownerToken?: string } | undefined;
                if (current?.holderId === holderId && (!current.ownerToken || current.ownerToken === resolvedToken)) {
                    store.delete('pos-outbox-sync');
                }
            };
            tx.oncomplete = () => resolve();
            tx.onerror = () => resolve();
        });
    }
};
