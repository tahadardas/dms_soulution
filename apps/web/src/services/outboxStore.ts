import {
    applyFinancialTransition,
    hasActiveSubmissionLease,
    type ServerReconciliationProof,
    type TransitionRequest
} from './financialStateEngine';
import { fingerprintFinancialPayload } from './financialPayload';
import type { PendingFinancialOperation } from './pendingFinancialOperationService';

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

export type OutboxBookkeeping = Partial<Omit<OutboxEntry, 'id' | 'clientOrderUuid' | 'data' | 'scope' | 'scopeKey' | 'kind' | 'orderId'>>;

export interface AttemptLease {
    ownerId?: string;
    attemptId?: string;
}

export type DurableQueueResult =
    | { status: 'QUEUED'; operationId: string }
    | { status: 'ALREADY_COMMITTED'; operationId: string; result: unknown }
    | { status: 'NEEDS_ATTENTION'; operationId: string; reason: string }
    | { status: 'REJECTED'; operationId: string; reason: string };

/** True when another attempt owns the operation (or has since settled it). */
function isForeignAttempt(op: PendingFinancialOperation | undefined, lease?: AttemptLease): boolean {
    if (!op) return false;
    if (hasActiveSubmissionLease(op)) {
        return op.submissionOwnerId !== lease?.ownerId || op.submissionAttemptId !== lease?.attemptId;
    }
    const lastAttempt = op.submissionAttemptId ?? op.lastAttemptId;
    return Boolean(lease?.attemptId && lastAttempt && lease.attemptId !== lastAttempt);
}

function describeEntryMismatch(entry: OutboxEntry, op: PendingFinancialOperation): string | null {
    const expectedType = entry.kind === 'add-items' ? 'POS_ADD_ITEMS' : 'POS_ORDER';
    if (op.operationId !== entry.clientOrderUuid || op.operationType !== expectedType) return 'OPERATION_IDENTITY_MISMATCH';
    const scope = entry.scope;
    if (
        !scope
        || scope.installationId !== op.installationId
        || scope.databaseEpoch !== op.databaseEpoch
        || Number(scope.userId) !== Number(op.userId)
        || Number(scope.branchId) !== Number(op.branchId)
    ) {
        return 'OUTBOX_SCOPE_MISMATCH';
    }
    const intent = entry.kind === 'add-items' ? { ...entry.data, orderId: entry.orderId } : entry.data;
    return fingerprintFinancialPayload(op.operationType, intent) === op.payloadFingerprint
        ? null
        : 'PAYLOAD_FINGERPRINT_MISMATCH';
}

const asSynced = (entry: OutboxEntry, result: Record<string, unknown>, syncedAt: string): OutboxEntry => ({
    ...entry,
    status: 'synced',
    syncedAt: entry.syncedAt || syncedAt,
    serverResult: entry.serverResult || result,
    error: undefined,
    errorCode: undefined,
    nextRetryAt: undefined
});

interface PairDecision<R> {
    result: R;
    putEntry?: OutboxEntry;
    deleteEntry?: boolean;
    putOp?: PendingFinancialOperation;
}

/**
 * Reads an outbox entry and its financial operation, decides, and writes inside one readwrite
 * transaction. Resolves only after the transaction has committed.
 */
async function withEntryAndOperation<R>(
    entryId: string,
    operationId: string | null,
    decide: (entry: OutboxEntry | undefined, op: PendingFinancialOperation | undefined) => PairDecision<R>
): Promise<R> {
    const db = await openOutboxDB();
    return new Promise<R>((resolve, reject) => {
        const tx = db.transaction([STORE_NAME, PENDING_OPS_STORE_NAME], 'readwrite');
        const outbox = tx.objectStore(STORE_NAME);
        const ops = tx.objectStore(PENDING_OPS_STORE_NAME);
        let outcome: { result: R } | null = null;
        let failure: Error | null = null;
        const abortWith = (error: unknown) => {
            failure = error instanceof Error ? error : new Error(String(error));
            tx.abort();
        };

        const entryReq = outbox.get(entryId);
        entryReq.onsuccess = () => {
            const entry = entryReq.result as OutboxEntry | undefined;
            const linkedId = operationId ?? entry?.clientOrderUuid;
            const apply = (op: PendingFinancialOperation | undefined) => {
                try {
                    const decision = decide(entry, op);
                    outcome = { result: decision.result };
                    if (decision.deleteEntry) outbox.delete(entryId);
                    else if (decision.putEntry) outbox.put(decision.putEntry);
                    if (decision.putOp) ops.put(decision.putOp);
                } catch (error) {
                    abortWith(error);
                }
            };
            if (!linkedId) {
                apply(undefined);
                return;
            }
            const opReq = ops.get(linkedId);
            opReq.onsuccess = () => apply(opReq.result as PendingFinancialOperation | undefined);
        };

        tx.oncomplete = () => {
            if (outcome) resolve(outcome.result);
            else reject(new Error('IndexedDB transaction completed without a decision'));
        };
        tx.onerror = () => reject(failure || tx.error || new Error('IndexedDB transaction failed'));
        tx.onabort = () => reject(failure || tx.error || new Error('IndexedDB transaction aborted'));
    });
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

    async get(id: string): Promise<OutboxEntry | null> {
        const db = await openOutboxDB();
        return new Promise((resolve, reject) => {
            const tx = db.transaction(STORE_NAME, 'readonly');
            const req = tx.objectStore(STORE_NAME).get(id);
            req.onsuccess = () => resolve((req.result as OutboxEntry) || null);
            req.onerror = () => reject(req.error || new Error('IndexedDB read failed'));
        });
    },

    /**
     * Updates delivery bookkeeping of an entry. The frozen payload and scope cannot be changed, a
     * synced entry never regresses, and an attempt that no longer owns the operation changes nothing.
     */
    async update(id: string, updates: OutboxBookkeeping, lease?: AttemptLease): Promise<boolean> {
        return withEntryAndOperation<boolean>(id, null, (entry, op) => {
            if (!entry) return { result: false };
            if (updates.status && updates.status !== 'synced') {
                if (entry.status === 'synced' || op?.status === 'COMMITTED') return { result: false };
                if (isForeignAttempt(op, lease)) return { result: false };
            }
            return { result: true, putEntry: { ...entry, ...updates } };
        });
    },

    /** Records server evidence on both records in one transaction. */
    async finalizeOperationInSingleTransaction(
        outboxId: string,
        proof: ServerReconciliationProof,
        syncedAt: string
    ): Promise<void> {
        await withEntryAndOperation<void>(outboxId, proof.operationId, (entry, op) => {
            if (entry && (
                entry.clientOrderUuid !== proof.operationId
                || entry.scope?.installationId !== proof.installationId
                || entry.scope?.databaseEpoch !== proof.databaseEpoch
                || Number(entry.scope?.branchId) !== Number(proof.branchId)
            )) {
                throw new Error('RECONCILIATION_EVIDENCE_MISMATCH');
            }
            const nextOp = op
                ? applyFinancialTransition(op, { target: 'COMMITTED', proof }, { result: proof.result, errorCode: undefined }, syncedAt)
                : undefined;
            return {
                result: undefined,
                putOp: nextOp !== op ? nextOp : undefined,
                putEntry: entry ? asSynced(entry, (nextOp?.result ?? proof.result) as Record<string, unknown>, syncedAt) : undefined
            };
        });
    },

    /** Durably records an unconfirmed submission. Only QUEUED means this call stored a local request. */
    async saveEntryWithUncertainOperation(
        entry: OutboxEntry,
        errorCode = 'OPERATION_UNCERTAIN',
        requiresApproval?: boolean,
        lease?: AttemptLease
    ): Promise<DurableQueueResult> {
        const operationId = entry.clientOrderUuid;
        const now = new Date().toISOString();
        return withEntryAndOperation<DurableQueueResult>(entry.id, operationId, (existing, op) => {
            if (!op) return { result: { status: 'REJECTED', operationId, reason: 'OPERATION_RECORD_MISSING' } };
            const mismatch = describeEntryMismatch(entry, op);
            if (mismatch) return { result: { status: 'REJECTED', operationId, reason: mismatch } };
            if (op.status === 'COMMITTED' || existing?.status === 'synced') {
                const result = op.result ?? existing?.serverResult;
                return {
                    result: { status: 'ALREADY_COMMITTED', operationId, result },
                    putEntry: existing && existing.status !== 'synced'
                        ? asSynced(existing, result as Record<string, unknown>, now)
                        : undefined
                };
            }
            if (op.status === 'REJECTED') {
                const reason = op.errorCode || 'REJECTED';
                return {
                    result: { status: 'REJECTED', operationId, reason },
                    putEntry: existing ? { ...existing, status: 'needs-attention', errorCode: reason } : undefined
                };
            }
            if (op.status === 'NEEDS_ATTENTION') {
                const reason = op.errorCode || 'OPERATION_UNCERTAIN';
                return {
                    result: { status: 'NEEDS_ATTENTION', operationId, reason },
                    putEntry: { ...(existing || entry), status: 'needs-attention', errorCode: reason }
                };
            }
            if (isForeignAttempt(op, lease)) {
                return { result: { status: 'REJECTED', operationId, reason: 'SUBMISSION_LEASE_MISMATCH' } };
            }
            const nextOp = applyFinancialTransition(
                op,
                { target: 'UNCERTAIN', ...lease },
                {
                    hasUncertainAttempt: true,
                    errorCode,
                    requiresApproval: requiresApproval !== undefined ? requiresApproval : op.requiresApproval
                },
                now
            );
            return { result: { status: 'QUEUED', operationId }, putEntry: entry, putOp: nextOp };
        });
    },

    /** Parks an operation for review. Used for recovered records whose scope cannot be verified. */
    async saveEntryAndMarkNeedsAttention(
        entry: OutboxEntry,
        errorCode: string,
        lease?: AttemptLease
    ): Promise<DurableQueueResult> {
        const operationId = entry.clientOrderUuid;
        const now = new Date().toISOString();
        return withEntryAndOperation<DurableQueueResult>(entry.id, operationId, (existing, op) => {
            if (op?.status === 'COMMITTED' || existing?.status === 'synced') {
                return { result: { status: 'ALREADY_COMMITTED', operationId, result: op?.result ?? existing?.serverResult } };
            }
            if (isForeignAttempt(op, lease)) {
                return { result: { status: 'REJECTED', operationId, reason: 'SUBMISSION_LEASE_MISMATCH' } };
            }
            const nextOp = op && op.status !== 'REJECTED'
                ? applyFinancialTransition(op, { target: 'NEEDS_ATTENTION', ...lease }, { errorCode }, now)
                : undefined;
            return {
                result: { status: 'NEEDS_ATTENTION', operationId, reason: errorCode },
                // The originally stored payload is kept; only its status changes.
                putEntry: { ...(existing || entry), status: 'needs-attention', errorCode },
                putOp: nextOp !== op ? nextOp : undefined
            };
        });
    },

    /** Writes the outcome of one delivery attempt to both records, or to neither. */
    async recordAttemptOutcome(
        entryId: string,
        transition: TransitionRequest,
        entryUpdates: OutboxBookkeeping,
        errorCode?: string
    ): Promise<boolean> {
        const now = new Date().toISOString();
        return withEntryAndOperation<boolean>(entryId, null, (entry, op) => {
            if (!entry || entry.status === 'synced' || op?.status === 'COMMITTED') return { result: false };
            if (!transition.proof && isForeignAttempt(op, transition)) return { result: false };
            const nextOp = op
                ? applyFinancialTransition(
                    op,
                    transition,
                    transition.target === 'UNCERTAIN' ? { hasUncertainAttempt: true, errorCode } : { errorCode },
                    now
                )
                : undefined;
            return {
                result: true,
                putEntry: { ...entry, ...entryUpdates },
                putOp: nextOp !== op ? nextOp : undefined
            };
        });
    },

    /**
     * Runs a user action (retry or discard) with its authorization evaluated against the records
     * read in the same transaction that writes. `decide` throws to refuse.
     */
    async mutateEntryAtomically(
        entryId: string,
        decide: (entry: OutboxEntry, op: PendingFinancialOperation | undefined) => { update?: OutboxBookkeeping; remove?: boolean }
    ): Promise<boolean> {
        return withEntryAndOperation<boolean>(entryId, null, (entry, op) => {
            if (!entry) return { result: false };
            const decision = decide(entry, op);
            return {
                result: true,
                deleteEntry: decision.remove,
                putEntry: !decision.remove && decision.update ? { ...entry, ...decision.update } : undefined
            };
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
