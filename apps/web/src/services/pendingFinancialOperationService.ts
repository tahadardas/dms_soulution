import { ApiError, NetworkError } from '../lib/api';
import { generateOperationUuid } from '../lib/operationUuid';
import {
    buildFinancialContextKey,
    openOutboxDB,
    PENDING_OPS_STORE_NAME
} from './outboxStore';
import { canonicalizeFinancialPayload, fingerprintFinancialPayload, sanitizeFinancialOperationPayload } from './financialPayload';
import {
    applyFinancialTransition,
    buildServerLookupProof,
    hasActiveSubmissionLease,
    verifyOwnedActiveLease,
    type FinancialOperationStatus,
    type FinancialOperationType,
    type ServerOperationLookup,
    type ServerReconciliationProof,
    type TransitionRequest
} from './financialStateEngine';

export { canonicalizeFinancialPayload, fingerprintFinancialPayload, sanitizeFinancialOperationPayload };
export { hasActiveSubmissionLease, verifyOwnedActiveLease };
export type { FinancialOperationStatus, FinancialOperationType, ServerOperationLookup, ServerReconciliationProof };

export interface FinancialOperationContext {
    operationType: FinancialOperationType;
    installationId: string;
    databaseEpoch: string;
    userId: number;
    branchId: number;
    stationId?: string;
    sessionId?: string;
    resourceId?: string;
    intentId?: string;
}

export const DEFAULT_SUBMISSION_LEASE_TTL_MS = 45_000;

let runtimeSubmissionOwnerId: string | null = null;
export function getSubmissionRuntimeOwnerId(): string {
    if (!runtimeSubmissionOwnerId) {
        runtimeSubmissionOwnerId = generateOperationUuid();
    }
    return runtimeSubmissionOwnerId;
}

export interface PendingFinancialOperation {
    operationId: string;
    operationType: FinancialOperationType;
    installationId: string;
    databaseEpoch: string;
    userId: number;
    branchId: number;
    stationId?: string;
    sessionId?: string;
    resourceId?: string;
    intentId?: string;
    contextKey?: string;
    payload: Record<string, unknown>;
    payloadFingerprint: string;
    status: FinancialOperationStatus;
    createdAt: string;
    updatedAt: string;
    attemptCount: number;
    hasUncertainAttempt?: boolean;
    submissionOwnerId?: string;
    submissionLeaseUntil?: number;
    submissionAttemptId?: string;
    /** Attempt that last held the lease; a different attempt can no longer record a failure. */
    lastAttemptId?: string;
    result?: unknown;
    errorCode?: string;
    requiresApproval?: boolean;
}

export interface PendingCenterScope {
    installationId: string;
    databaseEpoch: string;
    userId: number;
    branchId: number;
    stationId?: string;
    sessionId?: string | null;
}

export function isUncertainSubmissionError(err: unknown): boolean {
    if (!err) return false;
    if (err instanceof NetworkError) return true;
    if (err instanceof Error && err.name === 'NetworkError') return true;
    const anyErr = err as { code?: string; status?: number };
    const code = String(anyErr.code || '').toUpperCase();
    if (['NETWORK_ERROR', 'TIMEOUT', 'NETWORK_UNAVAILABLE', 'SERVER_UNREACHABLE', 'OPERATION_UNCERTAIN', 'DISPATCH_REFUSED'].includes(code)) {
        return true;
    }
    const status = err instanceof ApiError ? err.status : Number(anyErr.status || 0);
    return status === 500 || status === 502 || status === 503 || status === 504 || status === 408;
}

const DEFINITE_PRE_COMMIT_REJECTION_CODES = new Set([
    'VALIDATION_ERROR',
    'INSUFFICIENT_STOCK',
    'STOCK_INSUFFICIENT',
    'PRODUCT_INACTIVE',
    'COURIER_NOT_FOUND',
    'CUSTOMER_NOT_FOUND',
    'ORDER_NOT_FOUND',
    // The server re-checked every order before touching any and rolled the whole batch back.
    'BULK_COLLECTION_STALE',
    'COUPON_INVALID_OR_EXPIRED',
    'COUPON_LIMIT_EXCEEDED',
    'DISCOUNT_LIMIT_EXCEEDED',
    'AMOUNT_INVALID',
    'CASH_AMOUNT_INVALID',
    'CASH_MOVEMENT_REASON_REQUIRED',
    'CASH_DIFFERENCE_REASON_REQUIRED',
    'STOCK_TRANSFER_SAME_BRANCH',
    'WASTE_QUANTITY_INVALID',
    'WASTE_REASON_REQUIRED',
    'ORDER_HAS_EXISTING_RETURNS',
    'RETURN_PAYMENT_RECONCILIATION_REQUIRED',
    'INVENTORY_LINEAGE_REVIEW_REQUIRED'
]);

export function isDefinitePreCommitRejection(err: unknown): boolean {
    if (!err || isUncertainSubmissionError(err)) return false;
    const anyErr = err as { code?: string; status?: number; data?: { code?: string } };
    const status = err instanceof ApiError ? err.status : Number(anyErr.status || 0);
    const code = String(anyErr.code || anyErr.data?.code || '').toUpperCase();
    if (status === 422) return true;
    return Boolean(code && DEFINITE_PRE_COMMIT_REJECTION_CODES.has(code));
}

export function matchesFinancialOperationContext(
    operation: PendingFinancialOperation,
    context: FinancialOperationContext
): boolean {
    if (context.intentId && (operation.intentId ?? null) !== context.intentId) {
        return false;
    }
    return (
        operation.operationType === context.operationType
        && operation.installationId === context.installationId
        && operation.databaseEpoch === context.databaseEpoch
        && Number(operation.userId) === Number(context.userId)
        && Number(operation.branchId) === Number(context.branchId)
        && (operation.stationId ?? null) === (context.stationId ?? null)
        && (operation.sessionId ?? null) === (context.sessionId ?? null)
        && (operation.resourceId ?? null) === (context.resourceId ?? null)
    );
}

const UNRESOLVED_STATUSES = new Set<FinancialOperationStatus>(['DRAFT', 'SUBMITTING', 'UNCERTAIN', 'NEEDS_ATTENTION']);

const memoryTestStore = new Map<string, PendingFinancialOperation>();
let memoryTestStoreEnabled = false;

let inProcessQueue: Promise<unknown> = Promise.resolve();

async function withPrepareLock<T>(fn: () => Promise<T>): Promise<T> {
    const execute = async (): Promise<T> => {
        if (typeof navigator !== 'undefined' && navigator.locks?.request) {
            return await navigator.locks.request('dms-pending-financial-operation-prepare', () => fn());
        }
        return await fn();
    };
    const next = inProcessQueue.then(execute, execute);
    inProcessQueue = next.catch(() => undefined);
    return next;
}

function createDurableOpError(code: string): Error & { code: string } {
    const err = new Error(code) as Error & { code: string };
    err.code = code;
    return err;
}

function assertDurableStorageAvailable(): void {
    if (typeof indexedDB !== 'undefined') return;
    if (memoryTestStoreEnabled) return;
    throw createDurableOpError('DURABLE_OPERATION_STORAGE_UNAVAILABLE');
}

async function openOpsDatabaseOrThrow(): Promise<IDBDatabase | null> {
    assertDurableStorageAvailable();
    if (typeof indexedDB === 'undefined') {
        return null;
    }
    try {
        const db = await openOutboxDB();
        if (!db.objectStoreNames.contains(PENDING_OPS_STORE_NAME)) {
            throw createDurableOpError('DURABLE_OPERATION_STORAGE_UNAVAILABLE');
        }
        return db;
    } catch (err) {
        if (err instanceof Error && err.message === 'DURABLE_OPERATION_STORAGE_UNAVAILABLE') {
            throw err;
        }
        throw createDurableOpError('DURABLE_OPERATION_STORAGE_UNAVAILABLE');
    }
}

async function idbGetAll(): Promise<PendingFinancialOperation[]> {
    const db = await openOpsDatabaseOrThrow();
    if (!db) {
        return Array.from(memoryTestStore.values()).map(op => ({ ...op }));
    }
    return new Promise((resolve, reject) => {
        const tx = db.transaction(PENDING_OPS_STORE_NAME, 'readonly');
        const req = tx.objectStore(PENDING_OPS_STORE_NAME).getAll();
        req.onsuccess = () => resolve((req.result || []) as PendingFinancialOperation[]);
        req.onerror = () => reject(req.error || new Error('DURABLE_OPERATION_STORAGE_UNAVAILABLE'));
        tx.onabort = () => reject(tx.error || new Error('DURABLE_OPERATION_STORAGE_UNAVAILABLE'));
    });
}

async function idbGet(operationId: string): Promise<PendingFinancialOperation | null> {
    const db = await openOpsDatabaseOrThrow();
    if (!db) {
        const found = memoryTestStore.get(operationId);
        return found ? { ...found } : null;
    }
    return new Promise((resolve, reject) => {
        const tx = db.transaction(PENDING_OPS_STORE_NAME, 'readonly');
        const req = tx.objectStore(PENDING_OPS_STORE_NAME).get(operationId);
        req.onsuccess = () => resolve((req.result as PendingFinancialOperation) || null);
        req.onerror = () => reject(req.error || new Error('DURABLE_OPERATION_STORAGE_UNAVAILABLE'));
        tx.onabort = () => reject(tx.error || new Error('DURABLE_OPERATION_STORAGE_UNAVAILABLE'));
    });
}

async function runAtomicStateTransition(
    operationId: string,
    request: TransitionRequest,
    buildPatch: (current: PendingFinancialOperation) => Partial<PendingFinancialOperation>
): Promise<PendingFinancialOperation | null> {
    const db = await openOpsDatabaseOrThrow();
    const now = new Date().toISOString();

    const applyOnRecord = (current: PendingFinancialOperation | undefined): PendingFinancialOperation | null => {
        if (!current) return null;
        return applyFinancialTransition(current, request, buildPatch(current), now);
    };
    if (!db) {
        const current = memoryTestStore.get(operationId);
        const next = applyOnRecord(current);
        if (next && next !== current) {
            memoryTestStore.set(operationId, { ...next });
        }
        return next ? { ...next } : null;
    }

    return new Promise((resolve, reject) => {
        const tx = db.transaction(PENDING_OPS_STORE_NAME, 'readwrite');
        const store = tx.objectStore(PENDING_OPS_STORE_NAME);
        let finalResult: PendingFinancialOperation | null = null;
        let validationError: Error | null = null;

        const getReq = store.get(operationId);
        getReq.onsuccess = () => {
            try {
                const current = getReq.result as PendingFinancialOperation | undefined;
                const next = applyOnRecord(current);
                finalResult = next;
                if (next && next !== current) {
                    store.put(next);
                }
            } catch (err) {
                validationError = err instanceof Error ? err : new Error(String(err));
                try {
                    tx.abort();
                } catch {
                    // Transaction may already be inactive
                }
            }
        };
        getReq.onerror = () => {
            validationError = getReq.error || new Error('DURABLE_OPERATION_STORAGE_UNAVAILABLE');
        };
        tx.oncomplete = () => resolve(finalResult);
        tx.onerror = () => reject(validationError || tx.error || new Error('DURABLE_OPERATION_STORAGE_UNAVAILABLE'));
        tx.onabort = () => reject(validationError || tx.error || new Error('DURABLE_OPERATION_STORAGE_UNAVAILABLE'));
    });
}

/** An expired lease means the outcome is unknown; it never proves the request did not execute. */
function expireInterruptedSubmission(op: PendingFinancialOperation, nowIso: string, nowMs: number): PendingFinancialOperation {
    return applyFinancialTransition(
        op,
        { target: 'UNCERTAIN', ownerId: op.submissionOwnerId, attemptId: op.submissionAttemptId, nowMs },
        { hasUncertainAttempt: true, errorCode: op.errorCode || 'OPERATION_UNCERTAIN' },
        nowIso
    );
}

function assertValidEpochContext(input: { installationId: string; databaseEpoch: string }): void {
    if (!input.installationId || !input.installationId.trim() || input.installationId === 'local') {
        throw new Error('DATABASE_EPOCH_UNVERIFIED');
    }
    if (!input.databaseEpoch || !input.databaseEpoch.trim() || input.databaseEpoch === 'unknown') {
        throw new Error('DATABASE_EPOCH_UNVERIFIED');
    }
}

export const pendingFinancialOperationService = {
    enableMemoryStoreForTest(enabled = true): void {
        memoryTestStoreEnabled = enabled;
        if (!enabled) {
            memoryTestStore.clear();
        }
    },

    clearMemoryStoreForTest(): void {
        memoryTestStore.clear();
    },

    async listAll(): Promise<PendingFinancialOperation[]> {
        return idbGetAll();
    },

    async listByStatuses(statuses: FinancialOperationStatus[]): Promise<PendingFinancialOperation[]> {
        const db = await openOpsDatabaseOrThrow();
        if (!db) {
            const allowed = new Set(statuses);
            return Array.from(memoryTestStore.values())
                .filter(op => allowed.has(op.status))
                .map(op => ({ ...op }));
        }
        return new Promise((resolve, reject) => {
            const tx = db.transaction(PENDING_OPS_STORE_NAME, 'readonly');
            const store = tx.objectStore(PENDING_OPS_STORE_NAME);
            const results: PendingFinancialOperation[] = [];
            if (!store.indexNames.contains('status')) {
                const req = store.getAll();
                const allowed = new Set(statuses);
                req.onsuccess = () => {
                    for (const op of (req.result || []) as PendingFinancialOperation[]) {
                        if (allowed.has(op.status)) results.push(op);
                    }
                };
                req.onerror = () => reject(req.error || new Error('DURABLE_OPERATION_STORAGE_UNAVAILABLE'));
            } else {
                const idx = store.index('status');
                for (const status of statuses) {
                    const req = idx.getAll(status);
                    req.onsuccess = () => {
                        results.push(...((req.result || []) as PendingFinancialOperation[]));
                    };
                    req.onerror = () => reject(req.error || new Error('DURABLE_OPERATION_STORAGE_UNAVAILABLE'));
                }
            }
            tx.oncomplete = () => resolve(results);
            tx.onerror = () => reject(tx.error || new Error('DURABLE_OPERATION_STORAGE_UNAVAILABLE'));
            tx.onabort = () => reject(tx.error || new Error('DURABLE_OPERATION_STORAGE_UNAVAILABLE'));
        });
    },

    async getById(operationId: string): Promise<PendingFinancialOperation | null> {
        return idbGet(operationId);
    },

    async findActiveForContext(criteria: FinancialOperationContext): Promise<PendingFinancialOperation | null> {
        const unresolved = await this.listByStatuses(['DRAFT', 'SUBMITTING', 'UNCERTAIN', 'NEEDS_ATTENTION']);
        const matches = unresolved.filter(op =>
            UNRESOLVED_STATUSES.has(op.status)
            && matchesFinancialOperationContext(op, criteria)
        );
        if (matches.length === 0) return null;
        matches.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
        return matches[0];
    },

    async prepareOperation(input: FinancialOperationContext & {
        payload: Record<string, unknown>;
        requiresApproval?: boolean;
        existingOperationId?: string;
    }): Promise<{ operation: PendingFinancialOperation; blockedByUnresolved: boolean }> {
        assertValidEpochContext(input);
        const sanitizedPayload = sanitizeFinancialOperationPayload(input.operationType, input.payload);
        const fingerprint = fingerprintFinancialPayload(input.operationType, sanitizedPayload);
        const contextKey = buildFinancialContextKey(input.stationId, input.sessionId, input.resourceId);

        return withPrepareLock(async () => {
            const db = await openOpsDatabaseOrThrow();
            const now = new Date().toISOString();

            const evaluateOrCreate = (
                byId: PendingFinancialOperation | null,
                contextCandidates: PendingFinancialOperation[]
            ): { operation: PendingFinancialOperation; blockedByUnresolved: boolean; mutated: boolean } => {
                let existing = byId && UNRESOLVED_STATUSES.has(byId.status) ? byId : null;
                if (!existing) {
                    const active = contextCandidates
                        .filter(op => UNRESOLVED_STATUSES.has(op.status) && matchesFinancialOperationContext(op, input))
                        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
                    existing = active[0] || null;
                }

                if (existing) {
                    if (!matchesFinancialOperationContext(existing, input)) {
                        return { operation: existing, blockedByUnresolved: true, mutated: false };
                    }
                    if (existing.status === 'NEEDS_ATTENTION' || existing.status === 'SUBMITTING') {
                        return { operation: existing, blockedByUnresolved: true, mutated: false };
                    }
                    if (existing.status === 'UNCERTAIN') {
                        return {
                            operation: existing,
                            blockedByUnresolved: existing.payloadFingerprint !== fingerprint,
                            mutated: false
                        };
                    }
                    if (existing.status === 'DRAFT') {
                        const updatedDraft: PendingFinancialOperation = {
                            ...existing,
                            intentId: existing.intentId ?? input.intentId,
                            contextKey,
                            payload: sanitizedPayload,
                            payloadFingerprint: fingerprint,
                            updatedAt: now,
                            requiresApproval: existing.requiresApproval || Boolean(input.requiresApproval)
                        };
                        return { operation: updatedDraft, blockedByUnresolved: false, mutated: true };
                    }
                }

                const created: PendingFinancialOperation = {
                    operationId: generateOperationUuid(),
                    operationType: input.operationType,
                    installationId: input.installationId,
                    databaseEpoch: input.databaseEpoch,
                    userId: input.userId,
                    branchId: input.branchId,
                    stationId: input.stationId,
                    sessionId: input.sessionId,
                    resourceId: input.resourceId,
                    intentId: input.intentId,
                    contextKey,
                    payload: sanitizedPayload,
                    payloadFingerprint: fingerprint,
                    status: 'DRAFT',
                    createdAt: now,
                    updatedAt: now,
                    attemptCount: 0,
                    hasUncertainAttempt: false,
                    requiresApproval: Boolean(input.requiresApproval)
                };
                return { operation: created, blockedByUnresolved: false, mutated: true };
            };

            if (!db) {
                const byId = input.existingOperationId ? (memoryTestStore.get(input.existingOperationId) || null) : null;
                const candidates = Array.from(memoryTestStore.values());
                const outcome = evaluateOrCreate(byId ? { ...byId } : null, candidates.map(c => ({ ...c })));
                if (outcome.mutated) {
                    memoryTestStore.set(outcome.operation.operationId, { ...outcome.operation });
                }
                return { operation: { ...outcome.operation }, blockedByUnresolved: outcome.blockedByUnresolved };
            }

            return new Promise((resolve, reject) => {
                const tx = db.transaction(PENDING_OPS_STORE_NAME, 'readwrite');
                const store = tx.objectStore(PENDING_OPS_STORE_NAME);
                let finalResponse: { operation: PendingFinancialOperation; blockedByUnresolved: boolean } | null = null;

                const finishLookup = (byId: PendingFinancialOperation | null) => {
                    const useIntentIndex = Boolean(input.intentId && store.indexNames.contains('intentContext'));
                    const contextIndex = useIntentIndex
                        ? store.index('intentContext')
                        : (store.indexNames.contains('operationContext') ? store.index('operationContext') : null);
                    const candidatesReq = contextIndex
                        ? contextIndex.getAll([
                            input.installationId,
                            input.databaseEpoch,
                            input.userId,
                            input.branchId,
                            input.operationType,
                            useIntentIndex ? input.intentId! : contextKey
                        ])
                        : store.getAll();
                    candidatesReq.onsuccess = () => {
                        const candidates = (candidatesReq.result || []) as PendingFinancialOperation[];
                        const outcome = evaluateOrCreate(byId, candidates);
                        if (outcome.mutated) {
                            store.put(outcome.operation);
                        }
                        finalResponse = {
                            operation: outcome.operation,
                            blockedByUnresolved: outcome.blockedByUnresolved
                        };
                    };
                    candidatesReq.onerror = () => reject(candidatesReq.error || new Error('DURABLE_OPERATION_STORAGE_UNAVAILABLE'));
                };

                if (input.existingOperationId) {
                    const byIdReq = store.get(input.existingOperationId);
                    byIdReq.onsuccess = () => finishLookup((byIdReq.result as PendingFinancialOperation) || null);
                    byIdReq.onerror = () => reject(byIdReq.error || new Error('DURABLE_OPERATION_STORAGE_UNAVAILABLE'));
                } else {
                    finishLookup(null);
                }

                tx.oncomplete = () => {
                    if (finalResponse) resolve(finalResponse);
                    else reject(new Error('DURABLE_OPERATION_STORAGE_UNAVAILABLE'));
                };
                tx.onerror = () => reject(tx.error || new Error('DURABLE_OPERATION_STORAGE_UNAVAILABLE'));
                tx.onabort = () => reject(tx.error || new Error('DURABLE_OPERATION_STORAGE_UNAVAILABLE'));
            });
        });
    },

    async markSubmitting(
        operationId: string,
        options: { ownerId?: string; leaseTtlMs?: number; attemptId?: string } = {}
    ): Promise<PendingFinancialOperation | null> {
        const ownerId = options.ownerId?.trim() || getSubmissionRuntimeOwnerId();
        const attemptId = options.attemptId?.trim() || generateOperationUuid();
        const leaseTtlMs = options.leaseTtlMs ?? DEFAULT_SUBMISSION_LEASE_TTL_MS;
        return runAtomicStateTransition(operationId, { target: 'SUBMITTING', ownerId, attemptId }, (current) => ({
            attemptCount: current.attemptCount + 1,
            submissionOwnerId: ownerId,
            submissionAttemptId: attemptId,
            submissionLeaseUntil: Date.now() + leaseTtlMs
        }));
    },

    async renewSubmissionLease(
        operationId: string,
        options: { ownerId: string; attemptId: string; leaseTtlMs?: number }
    ): Promise<PendingFinancialOperation | null> {
        const db = await openOpsDatabaseOrThrow();
        const now = new Date().toISOString();
        const nextLeaseUntil = Date.now() + (options.leaseTtlMs ?? DEFAULT_SUBMISSION_LEASE_TTL_MS);

        const applyRenew = (current: PendingFinancialOperation | undefined): PendingFinancialOperation | null => {
            if (!current || current.status !== 'SUBMITTING') return null;
            if (current.submissionOwnerId !== options.ownerId || current.submissionAttemptId !== options.attemptId) {
                return null;
            }
            return {
                ...current,
                submissionLeaseUntil: nextLeaseUntil,
                updatedAt: now
            };
        };

        if (!db) {
            const current = memoryTestStore.get(operationId);
            const next = applyRenew(current);
            if (!next) return null;
            memoryTestStore.set(operationId, { ...next });
            return { ...next };
        }

        return new Promise((resolve, reject) => {
            const tx = db.transaction(PENDING_OPS_STORE_NAME, 'readwrite');
            const store = tx.objectStore(PENDING_OPS_STORE_NAME);
            let renewed: PendingFinancialOperation | null = null;
            const req = store.get(operationId);
            req.onsuccess = () => {
                const next = applyRenew(req.result as PendingFinancialOperation | undefined);
                if (next) {
                    renewed = next;
                    store.put(next);
                }
            };
            req.onerror = () => reject(req.error || new Error('DURABLE_OPERATION_STORAGE_UNAVAILABLE'));
            tx.oncomplete = () => resolve(renewed);
            tx.onerror = () => reject(tx.error || new Error('DURABLE_OPERATION_STORAGE_UNAVAILABLE'));
            tx.onabort = () => reject(tx.error || new Error('DURABLE_OPERATION_STORAGE_UNAVAILABLE'));
        });
    },

    async markCommitted(
        operationId: string,
        result: unknown,
        lease?: { ownerId?: string; attemptId?: string; proof?: ServerReconciliationProof }
    ): Promise<PendingFinancialOperation | null> {
        return runAtomicStateTransition(operationId, { ...lease, target: 'COMMITTED' }, () => ({
            result,
            errorCode: undefined
        }));
    },

    async markUncertain(
        operationId: string,
        errorCode = 'OPERATION_UNCERTAIN',
        requiresApproval?: boolean,
        lease?: { ownerId?: string; attemptId?: string }
    ): Promise<PendingFinancialOperation | null> {
        return runAtomicStateTransition(operationId, { ...lease, target: 'UNCERTAIN' }, (current) => ({
            hasUncertainAttempt: true,
            errorCode,
            requiresApproval: requiresApproval !== undefined ? requiresApproval : current.requiresApproval
        }));
    },

    async markRejected(
        operationId: string,
        errorCode?: string,
        options: { serverConfirmedRejection?: boolean; ownerId?: string; attemptId?: string; proof?: ServerReconciliationProof } = {}
    ): Promise<PendingFinancialOperation | null> {
        return runAtomicStateTransition(operationId, { ...options, target: 'REJECTED' }, () => ({ errorCode }));
    },

    async markNeedsAttention(
        operationId: string,
        errorCode: string,
        lease?: { ownerId?: string; attemptId?: string }
    ): Promise<PendingFinancialOperation | null> {
        return runAtomicStateTransition(operationId, { ...lease, target: 'NEEDS_ATTENTION' }, () => ({ errorCode }));
    },

    /**
     * Applies the answer of GET /operations/:type/:id. Only an answer that identifies this exact
     * operation, installation, epoch and branch can settle it; anything else changes nothing.
     */
    async applyServerLookup(
        operationId: string,
        lookup: ServerOperationLookup
    ): Promise<PendingFinancialOperation | null> {
        const current = await idbGet(operationId);
        if (!current) return null;
        const proof = buildServerLookupProof(current, lookup);
        if (!proof) return current;
        return proof.outcome === 'COMMITTED'
            ? this.markCommitted(operationId, proof.result, { proof })
            : this.markRejected(operationId, proof.errorCode, { proof });
    },

    async recoverInterruptedOnStartup(options: { nowMs?: number } = {}): Promise<PendingFinancialOperation[]> {
        const db = await openOpsDatabaseOrThrow();
        const nowMs = options.nowMs ?? Date.now();
        const now = new Date(nowMs).toISOString();

        if (!db) {
            const recovered: PendingFinancialOperation[] = [];
            for (const op of memoryTestStore.values()) {
                if (op.status === 'SUBMITTING') {
                    if (hasActiveSubmissionLease(op, nowMs)) {
                        continue;
                    }
                    const updated = expireInterruptedSubmission(op, now, nowMs);
                    memoryTestStore.set(op.operationId, updated);
                    recovered.push({ ...updated });
                } else if (op.status === 'UNCERTAIN' || op.status === 'NEEDS_ATTENTION') {
                    recovered.push({ ...op });
                }
            }
            return recovered;
        }

        return new Promise((resolve, reject) => {
            const tx = db.transaction(PENDING_OPS_STORE_NAME, 'readwrite');
            const store = tx.objectStore(PENDING_OPS_STORE_NAME);
            const recovered: PendingFinancialOperation[] = [];
            const req = store.getAll();
            req.onsuccess = () => {
                const all = (req.result || []) as PendingFinancialOperation[];
                for (const op of all) {
                    if (op.status === 'SUBMITTING') {
                        if (hasActiveSubmissionLease(op, nowMs)) {
                            continue;
                        }
                        const updated = expireInterruptedSubmission(op, now, nowMs);
                        store.put(updated);
                        recovered.push(updated);
                    } else if (op.status === 'UNCERTAIN' || op.status === 'NEEDS_ATTENTION') {
                        recovered.push(op);
                    }
                }
            };
            req.onerror = () => reject(req.error || new Error('DURABLE_OPERATION_STORAGE_UNAVAILABLE'));
            tx.oncomplete = () => resolve(recovered);
            tx.onerror = () => reject(tx.error || new Error('DURABLE_OPERATION_STORAGE_UNAVAILABLE'));
            tx.onabort = () => reject(tx.error || new Error('DURABLE_OPERATION_STORAGE_UNAVAILABLE'));
        });
    },

    async reconcileDatabaseEpoch(
        installationId: string,
        currentEpoch: string
    ): Promise<PendingFinancialOperation[]> {
        if (!installationId || !currentEpoch || currentEpoch === 'unknown') return [];
        const db = await openOpsDatabaseOrThrow();
        const now = new Date().toISOString();

        const shouldMark = (op: PendingFinancialOperation) =>
            op.installationId === installationId
            && UNRESOLVED_STATUSES.has(op.status)
            && op.databaseEpoch !== currentEpoch;

        if (!db) {
            const mismatched: PendingFinancialOperation[] = [];
            for (const op of memoryTestStore.values()) {
                if (shouldMark(op)) {
                    const updated: PendingFinancialOperation = {
                        ...op,
                        status: 'NEEDS_ATTENTION',
                        errorCode: 'DATABASE_EPOCH_MISMATCH',
                        submissionOwnerId: undefined,
                        submissionAttemptId: undefined,
                        submissionLeaseUntil: undefined,
                        updatedAt: now
                    };
                    memoryTestStore.set(op.operationId, updated);
                    mismatched.push({ ...updated });
                }
            }
            return mismatched;
        }

        return new Promise((resolve, reject) => {
            const tx = db.transaction(PENDING_OPS_STORE_NAME, 'readwrite');
            const store = tx.objectStore(PENDING_OPS_STORE_NAME);
            const mismatched: PendingFinancialOperation[] = [];
            const req = store.getAll();
            req.onsuccess = () => {
                const all = (req.result || []) as PendingFinancialOperation[];
                for (const op of all) {
                    if (shouldMark(op)) {
                        const updated: PendingFinancialOperation = {
                            ...op,
                            status: 'NEEDS_ATTENTION',
                            errorCode: 'DATABASE_EPOCH_MISMATCH',
                        submissionOwnerId: undefined,
                        submissionAttemptId: undefined,
                        submissionLeaseUntil: undefined,
                            updatedAt: now
                        };
                        store.put(updated);
                        mismatched.push(updated);
                    }
                }
            };
            req.onerror = () => reject(req.error || new Error('DURABLE_OPERATION_STORAGE_UNAVAILABLE'));
            tx.oncomplete = () => resolve(mismatched);
            tx.onerror = () => reject(tx.error || new Error('DURABLE_OPERATION_STORAGE_UNAVAILABLE'));
            tx.onabort = () => reject(tx.error || new Error('DURABLE_OPERATION_STORAGE_UNAVAILABLE'));
        });
    },

    async listUnresolved(): Promise<PendingFinancialOperation[]> {
        return this.listByStatuses(['DRAFT', 'SUBMITTING', 'UNCERTAIN', 'NEEDS_ATTENTION']);
    },

    /**
     * Unresolved operations of this installation that belong to another database epoch (left over
     * from a restore). They are for display only and can never be replayed.
     */
    async listRestoreBlockedScoped(
        scope: PendingCenterScope,
        options: { includeBranchOperations?: boolean } = {}
    ): Promise<PendingFinancialOperation[]> {
        const unresolved = await this.listByStatuses(['DRAFT', 'SUBMITTING', 'UNCERTAIN', 'NEEDS_ATTENTION']);
        return unresolved.filter((op) =>
            op.installationId === scope.installationId
            && op.databaseEpoch !== scope.databaseEpoch
            && Number(op.branchId) === Number(scope.branchId)
            && (options.includeBranchOperations || Number(op.userId) === Number(scope.userId))
        );
    },

    async listUnresolvedScoped(
        scope: PendingCenterScope | null | undefined,
        options: { includeBranchOperations?: boolean } = {}
    ): Promise<PendingFinancialOperation[]> {
        if (
            !scope
            || !scope.installationId?.trim()
            || !scope.databaseEpoch?.trim()
            || scope.databaseEpoch === 'unknown'
            || !Number.isInteger(Number(scope.userId))
            || Number(scope.userId) <= 0
            || !Number.isInteger(Number(scope.branchId))
            || Number(scope.branchId) <= 0
        ) {
            return [];
        }
        const unresolved = await this.listByStatuses(['DRAFT', 'SUBMITTING', 'UNCERTAIN', 'NEEDS_ATTENTION']);
        return unresolved.filter((op) => {
            if (op.installationId !== scope.installationId) return false;
            if (op.databaseEpoch !== scope.databaseEpoch) return false;
            if (Number(op.branchId) !== Number(scope.branchId)) return false;
            if (!options.includeBranchOperations && Number(op.userId) !== Number(scope.userId)) {
                return false;
            }
            return true;
        });
    }
};
