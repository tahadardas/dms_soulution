const DB_NAME = 'dms-outbox';
const DB_VERSION = 8;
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

export function buildFinancialContextKey(
    stationId?: string | null,
    sessionId?: string | null,
    resourceId?: string | null
): string {
    return JSON.stringify([
        stationId ?? null,
        sessionId ?? null,
        resourceId ?? null
    ]);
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

export function hasValidStoredScope(scope: unknown): scope is OutboxScope {
    if (!scope || typeof scope !== 'object') return false;
    const s = scope as Partial<OutboxScope>;
    return Boolean(
        typeof s.installationId === 'string' && s.installationId.trim()
        && typeof s.databaseEpoch === 'string' && s.databaseEpoch.trim().length > 0 && s.databaseEpoch !== 'unknown'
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
    intentId?: string;
    requiresApproval?: boolean;
}

let sharedDbPromise: Promise<IDBDatabase> | null = null;
let sharedDbInstance: IDBDatabase | null = null;

export function closeSharedOutboxDB(): void {
    if (sharedDbInstance) {
        try {
            sharedDbInstance.close();
        } catch {
            // Ignore already-closed handles
        }
        sharedDbInstance = null;
    }
    sharedDbPromise = null;
}

export function openOutboxDB(): Promise<IDBDatabase> {
    if (sharedDbInstance) {
        return Promise.resolve(sharedDbInstance);
    }
    if (sharedDbPromise) {
        return sharedDbPromise;
    }
    sharedDbPromise = new Promise<IDBDatabase>((resolve, reject) => {
        if (typeof indexedDB === 'undefined') {
            sharedDbPromise = null;
            reject(new Error('DURABLE_OPERATION_STORAGE_UNAVAILABLE'));
            return;
        }
        const req = indexedDB.open(DB_NAME, DB_VERSION);
        req.onblocked = () => {
            sharedDbPromise = null;
            reject(new Error('يرجى إغلاق النوافذ أو علامات التبويب القديمة لإتمام ترقية قاعدة البيانات المحلية.'));
        };
        req.onupgradeneeded = (event) => {
            const db = req.result;
            const oldVersion = (event as IDBVersionChangeEvent).oldVersion;
            const tx = req.transaction!;
            if (!db.objectStoreNames.contains(LOCK_STORE_NAME)) {
                db.createObjectStore(LOCK_STORE_NAME, { keyPath: 'id' });
            }
            if (!db.objectStoreNames.contains(PENDING_OPS_STORE_NAME)) {
                const opsStore = db.createObjectStore(PENDING_OPS_STORE_NAME, { keyPath: 'operationId' });
                opsStore.createIndex('status', 'status', { unique: false });
                opsStore.createIndex('operationType', 'operationType', { unique: false });
                opsStore.createIndex('updatedAt', 'updatedAt', { unique: false });
                opsStore.createIndex(
                    'operationContext',
                    ['installationId', 'databaseEpoch', 'userId', 'branchId', 'operationType', 'contextKey'],
                    { unique: false }
                );
                opsStore.createIndex(
                    'intentContext',
                    ['installationId', 'databaseEpoch', 'userId', 'branchId', 'operationType', 'intentId'],
                    { unique: false }
                );
            } else {
                const opsStore = tx.objectStore(PENDING_OPS_STORE_NAME);
                if (!opsStore.indexNames.contains('operationContext')) {
                    opsStore.createIndex(
                        'operationContext',
                        ['installationId', 'databaseEpoch', 'userId', 'branchId', 'operationType', 'contextKey'],
                        { unique: false }
                    );
                }
                if (!opsStore.indexNames.contains('intentContext')) {
                    opsStore.createIndex(
                        'intentContext',
                        ['installationId', 'databaseEpoch', 'userId', 'branchId', 'operationType', 'intentId'],
                        { unique: false }
                    );
                }
                if (oldVersion < 8) {
                    const opsCursor = opsStore.openCursor();
                    opsCursor.onsuccess = () => {
                        const cursor = opsCursor.result;
                        if (!cursor) return;
                        const op = cursor.value as Record<string, any>;
                        const cleanedPayload = stripSensitiveFields(op.payload);
                        const contextKey = typeof op.contextKey === 'string' && op.contextKey
                            ? op.contextKey
                            : buildFinancialContextKey(op.stationId, op.sessionId, op.resourceId);
                        const hasValidEpoch = typeof op.databaseEpoch === 'string'
                            && op.databaseEpoch.trim().length > 0
                            && op.databaseEpoch !== 'unknown';
                        let nextStatus = op.status;
                        let nextErrorCode = op.errorCode;
                        const isResolved = nextStatus === 'COMMITTED' || nextStatus === 'REJECTED';
                        if (oldVersion < 6) {
                            if (!isResolved && !hasValidEpoch) {
                                nextStatus = 'NEEDS_ATTENTION';
                                nextErrorCode = nextErrorCode || 'DATABASE_EPOCH_UNVERIFIED';
                            } else if (oldVersion === 5 && nextStatus === 'DRAFT') {
                                nextStatus = 'NEEDS_ATTENTION';
                                nextErrorCode = nextErrorCode || 'IDEMPOTENCY_OWNERSHIP_REVIEW_REQUIRED';
                            }
                        }
                        cursor.update({
                            ...op,
                            intentId: op.intentId || op.operationId,
                            hasUncertainAttempt: Boolean(op.hasUncertainAttempt || op.status === 'UNCERTAIN' || op.status === 'SUBMITTING'),
                            payload: cleanedPayload,
                            contextKey,
                            status: nextStatus,
                            errorCode: nextErrorCode,
                            submissionOwnerId: typeof op.submissionOwnerId === 'string' ? op.submissionOwnerId : undefined,
                            submissionLeaseUntil: typeof op.submissionLeaseUntil === 'number' ? op.submissionLeaseUntil : undefined,
                            submissionAttemptId: typeof op.submissionAttemptId === 'string' ? op.submissionAttemptId : undefined
                        });
                        cursor.continue();
                    };
                }
            }

            if (!db.objectStoreNames.contains(STORE_NAME)) {
                const store = db.createObjectStore(STORE_NAME, { keyPath: 'id' });
                store.createIndex('clientOrderUuid', 'clientOrderUuid', { unique: true });
                store.createIndex('status', 'status', { unique: false });
                store.createIndex('scopeKey', 'scopeKey', { unique: false });
                store.createIndex('intentId', 'intentId', { unique: false });
                return;
            }

            const store = tx.objectStore(STORE_NAME);
            if (!store.indexNames.contains('scopeKey')) {
                store.createIndex('scopeKey', 'scopeKey', { unique: false });
            }
            if (!store.indexNames.contains('intentId')) {
                store.createIndex('intentId', 'intentId', { unique: false });
            }
            if (oldVersion < 6) {
                const cursorRequest = store.openCursor();
                cursorRequest.onsuccess = () => {
                    const cursor = cursorRequest.result;
                    if (!cursor) return;
                    const value = cursor.value as OutboxEntry;
                    const cleanedData = stripSensitiveFields(value.data);
                    const scopeValid = hasValidStoredScope(value.scope);
                    const missingEpoch = !value.scope?.databaseEpoch
                        || !value.scope.databaseEpoch.trim()
                        || value.scope.databaseEpoch === 'unknown';
                    let nextStatus = value.status;
                    let nextErrorCode = value.errorCode;
                    let nextError = value.error;
                    if (nextStatus === 'failed') {
                        nextStatus = 'needs-attention';
                    } else if ((nextStatus === 'pending' || nextStatus === 'syncing') && !scopeValid) {
                        nextStatus = 'needs-attention';
                        const fallbackCode = missingEpoch ? 'DATABASE_EPOCH_UNVERIFIED' : 'OUTBOX_SCOPE_MISMATCH';
                        nextErrorCode = nextErrorCode || fallbackCode;
                        nextError = nextError || fallbackCode;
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
        req.onsuccess = () => {
            const db = req.result;
            sharedDbInstance = db;
            db.onversionchange = () => {
                closeSharedOutboxDB();
            };
            db.onclose = () => {
                if (sharedDbInstance === db) {
                    sharedDbInstance = null;
                    sharedDbPromise = null;
                }
            };
            resolve(db);
        };
        req.onerror = () => {
            sharedDbPromise = null;
            reject(req.error || new Error('DURABLE_OPERATION_STORAGE_UNAVAILABLE'));
        };
    });
    return sharedDbPromise;
}

export const outboxStore = {
    async add(entry: OutboxEntry): Promise<void> {
        const db = await openOutboxDB();
        return new Promise((resolve, reject) => {
            const tx = db.transaction(STORE_NAME, 'readwrite');
            tx.objectStore(STORE_NAME).add(entry);
            tx.oncomplete = () => resolve();
            tx.onerror = () => reject(tx.error || new Error('IndexedDB add failed'));
            tx.onabort = () => reject(tx.error || new Error('IndexedDB add aborted'));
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
                const entry = getReq.result as OutboxEntry | undefined;
                if (entry) {
                    if (entry.status === 'synced' && updates.status && updates.status !== 'synced') {
                        return;
                    }
                    Object.assign(entry, updates);
                    store.put(entry);
                }
            };
            getReq.onerror = () => reject(getReq.error || tx.error);
            tx.oncomplete = () => resolve();
            tx.onerror = () => reject(tx.error || new Error('IndexedDB update failed'));
            tx.onabort = () => reject(tx.error || new Error('IndexedDB update aborted'));
        });
    },

    async finalizeOperationInSingleTransaction(
        outboxId: string,
        operationId: string,
        result: Record<string, unknown>,
        syncedAt: string
    ): Promise<void> {
        const db = await openOutboxDB();
        const stores = db.objectStoreNames.contains(PENDING_OPS_STORE_NAME)
            ? [STORE_NAME, PENDING_OPS_STORE_NAME]
            : [STORE_NAME];
        return new Promise((resolve, reject) => {
            const tx = db.transaction(stores, 'readwrite');
            const outbox = tx.objectStore(STORE_NAME);
            const getEntryReq = outbox.get(outboxId);
            getEntryReq.onsuccess = () => {
                const entry = getEntryReq.result as OutboxEntry | undefined;
                if (entry) {
                    outbox.put({
                        ...entry,
                        status: 'synced',
                        syncedAt,
                        serverResult: result,
                        error: undefined,
                        errorCode: undefined,
                        nextRetryAt: undefined
                    });
                }
            };

            if (stores.includes(PENDING_OPS_STORE_NAME)) {
                const ops = tx.objectStore(PENDING_OPS_STORE_NAME);
                const getOpReq = ops.get(operationId);
                getOpReq.onsuccess = () => {
                    const op = getOpReq.result as Record<string, any> | undefined;
                    if (op && op.status !== 'COMMITTED') {
                        ops.put({
                            ...op,
                            status: 'COMMITTED',
                            result,
                            errorCode: undefined,
                            submissionOwnerId: undefined,
                            submissionLeaseUntil: undefined,
                            submissionAttemptId: undefined,
                            updatedAt: syncedAt
                        });
                    }
                };
            }
            tx.oncomplete = () => resolve();
            tx.onerror = () => reject(tx.error || new Error('IndexedDB finalize failed'));
            tx.onabort = () => reject(tx.error || new Error('IndexedDB finalize aborted'));
        });
    },

    async saveEntryWithUncertainOperation(
        entry: OutboxEntry,
        errorCode = 'OPERATION_UNCERTAIN',
        requiresApproval?: boolean
    ): Promise<void> {
        const db = await openOutboxDB();
        const stores = db.objectStoreNames.contains(PENDING_OPS_STORE_NAME)
            ? [STORE_NAME, PENDING_OPS_STORE_NAME]
            : [STORE_NAME];
        const now = new Date().toISOString();
        return new Promise((resolve, reject) => {
            const tx = db.transaction(stores, 'readwrite');
            const outbox = tx.objectStore(STORE_NAME);
            const ops = stores.includes(PENDING_OPS_STORE_NAME)
                ? tx.objectStore(PENDING_OPS_STORE_NAME)
                : null;

            let existingEntry: OutboxEntry | undefined;
            let existingOp: Record<string, any> | undefined;
            let pendingReads = ops ? 2 : 1;

            const tryApply = () => {
                pendingReads -= 1;
                if (pendingReads > 0) return;

                if (existingEntry?.status === 'synced' || existingOp?.status === 'COMMITTED') {
                    // Never allow a committed or synced entry to revert to pending/uncertain.
                    if (existingEntry && existingEntry.status !== 'synced') {
                        outbox.put({
                            ...existingEntry,
                            status: 'synced',
                            syncedAt: existingEntry.syncedAt || now,
                            serverResult: existingEntry.serverResult || existingOp?.result,
                            error: undefined,
                            errorCode: undefined
                        });
                    }
                    return;
                }

                if (existingOp?.status === 'REJECTED') {
                    outbox.put({
                        ...(existingEntry || entry),
                        status: 'needs-attention',
                        errorCode: existingOp.errorCode || 'REJECTED'
                    });
                    return;
                }

                if (existingOp?.status === 'NEEDS_ATTENTION') {
                    outbox.put({
                        ...(existingEntry || entry),
                        status: 'needs-attention',
                        errorCode: existingOp.errorCode || entry.errorCode || 'OPERATION_UNCERTAIN'
                    });
                    return;
                }

                outbox.put(entry);
                if (ops && existingOp) {
                    ops.put({
                        ...existingOp,
                        status: 'UNCERTAIN',
                        hasUncertainAttempt: true,
                        errorCode,
                        requiresApproval: requiresApproval !== undefined ? requiresApproval : existingOp.requiresApproval,
                        submissionOwnerId: undefined,
                        submissionLeaseUntil: undefined,
                        submissionAttemptId: undefined,
                        updatedAt: now
                    });
                }
            };

            const getEntryReq = outbox.get(entry.id);
            getEntryReq.onsuccess = () => {
                existingEntry = getEntryReq.result as OutboxEntry | undefined;
                tryApply();
            };
            getEntryReq.onerror = () => reject(getEntryReq.error || new Error('IndexedDB save read failed'));

            if (ops) {
                const getOpReq = ops.get(entry.clientOrderUuid);
                getOpReq.onsuccess = () => {
                    existingOp = getOpReq.result as Record<string, any> | undefined;
                    tryApply();
                };
                getOpReq.onerror = () => reject(getOpReq.error || new Error('IndexedDB op read failed'));
            }

            tx.oncomplete = () => resolve();
            tx.onerror = () => reject(tx.error || new Error('IndexedDB save failed'));
            tx.onabort = () => reject(tx.error || new Error('IndexedDB save aborted'));
        });
    },

    async saveEntryAndMarkNeedsAttention(
        entry: OutboxEntry,
        errorCode: string
    ): Promise<void> {
        const db = await openOutboxDB();
        const stores = db.objectStoreNames.contains(PENDING_OPS_STORE_NAME)
            ? [STORE_NAME, PENDING_OPS_STORE_NAME]
            : [STORE_NAME];
        const now = new Date().toISOString();
        return new Promise((resolve, reject) => {
            const tx = db.transaction(stores, 'readwrite');
            const outbox = tx.objectStore(STORE_NAME);
            const ops = stores.includes(PENDING_OPS_STORE_NAME)
                ? tx.objectStore(PENDING_OPS_STORE_NAME)
                : null;

            let existingEntry: OutboxEntry | undefined;
            let existingOp: Record<string, any> | undefined;
            let pendingReads = ops ? 2 : 1;

            const tryApply = () => {
                pendingReads -= 1;
                if (pendingReads > 0) return;

                if (existingEntry?.status === 'synced' || existingOp?.status === 'COMMITTED') {
                    return;
                }

                outbox.put({
                    ...entry,
                    status: 'needs-attention',
                    errorCode
                });

                if (ops && existingOp && existingOp.status !== 'COMMITTED' && existingOp.status !== 'REJECTED') {
                    ops.put({
                        ...existingOp,
                        status: 'NEEDS_ATTENTION',
                        errorCode,
                        submissionOwnerId: undefined,
                        submissionLeaseUntil: undefined,
                        submissionAttemptId: undefined,
                        updatedAt: now
                    });
                }
            };

            const getEntryReq = outbox.get(entry.id);
            getEntryReq.onsuccess = () => {
                existingEntry = getEntryReq.result as OutboxEntry | undefined;
                tryApply();
            };
            getEntryReq.onerror = () => reject(getEntryReq.error || new Error('IndexedDB attention read failed'));

            if (ops) {
                const getOpReq = ops.get(entry.clientOrderUuid);
                getOpReq.onsuccess = () => {
                    existingOp = getOpReq.result as Record<string, any> | undefined;
                    tryApply();
                };
                getOpReq.onerror = () => reject(getOpReq.error || new Error('IndexedDB op read failed'));
            }

            tx.oncomplete = () => resolve();
            tx.onerror = () => reject(tx.error || new Error('IndexedDB save failed'));
            tx.onabort = () => reject(tx.error || new Error('IndexedDB save aborted'));
        });
    },

    async remove(id: string): Promise<void> {
        const db = await openOutboxDB();
        return new Promise((resolve, reject) => {
            const tx = db.transaction(STORE_NAME, 'readwrite');
            tx.objectStore(STORE_NAME).delete(id);
            tx.oncomplete = () => resolve();
            tx.onerror = () => reject(tx.error || new Error('IndexedDB remove failed'));
            tx.onabort = () => reject(tx.error || new Error('IndexedDB remove aborted'));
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
        const db = await openOutboxDB();
        return new Promise((resolve, reject) => {
            const tx = db.transaction(STORE_NAME, 'readonly');
            const idx = tx.objectStore(STORE_NAME).index('status');
            let pending = 0;
            let syncing = 0;
            let needsAttention = 0;
            let failed = 0;
            const r1 = idx.count('pending');
            r1.onsuccess = () => { pending = r1.result; };
            const r2 = idx.count('syncing');
            r2.onsuccess = () => { syncing = r2.result; };
            const r3 = idx.count('needs-attention');
            r3.onsuccess = () => { needsAttention = r3.result; };
            const r4 = idx.count('failed');
            r4.onsuccess = () => { failed = r4.result; };
            tx.oncomplete = () => resolve({ pending, syncing, needsAttention: needsAttention + failed });
            tx.onerror = () => reject(tx.error);
            tx.onabort = () => reject(tx.error);
        });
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
