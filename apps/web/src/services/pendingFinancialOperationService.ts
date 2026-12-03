import { ApiError, NetworkError } from '../lib/api';
import { generateOperationUuid } from '../lib/operationUuid';
import {
    buildFinancialContextKey,
    openOutboxDB,
    PENDING_OPS_STORE_NAME
} from './outboxStore';

export type FinancialOperationType =
    | 'POS_ORDER'
    | 'POS_ADD_ITEMS'
    | 'POS_CASH_IN'
    | 'POS_CASH_OUT'
    | 'POS_RETURN'
    | 'POS_TABLE_SETTLEMENT'
    | 'POS_DELIVERY_COLLECTION'
    | 'POS_VOID'
    | 'INVENTORY_ADJUST'
    | 'INVENTORY_TRANSFER';

export type FinancialOperationStatus =
    | 'DRAFT'
    | 'SUBMITTING'
    | 'UNCERTAIN'
    | 'COMMITTED'
    | 'REJECTED'
    | 'NEEDS_ATTENTION';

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

export function hasActiveSubmissionLease(
    op: Pick<PendingFinancialOperation, 'status' | 'submissionOwnerId' | 'submissionLeaseUntil'>,
    nowMs = Date.now()
): boolean {
    return (
        op.status === 'SUBMITTING'
        && typeof op.submissionOwnerId === 'string'
        && op.submissionOwnerId.trim().length > 0
        && typeof op.submissionLeaseUntil === 'number'
        && Number.isFinite(op.submissionLeaseUntil)
        && op.submissionLeaseUntil > nowMs
    );
}

export function verifyOwnedActiveLease(
    op: PendingFinancialOperation | null | undefined,
    ownerId: string,
    attemptId: string,
    nowMs = Date.now()
): op is PendingFinancialOperation {
    if (!op) return false;
    return (
        op.status === 'SUBMITTING'
        && typeof ownerId === 'string' && ownerId.trim().length > 0
        && typeof attemptId === 'string' && attemptId.trim().length > 0
        && op.submissionOwnerId === ownerId
        && op.submissionAttemptId === attemptId
        && typeof op.submissionLeaseUntil === 'number'
        && Number.isFinite(op.submissionLeaseUntil)
        && op.submissionLeaseUntil > nowMs
    );
}

const ALLOWED_TRANSITIONS: Record<FinancialOperationStatus, FinancialOperationStatus[]> = {
    DRAFT: ['SUBMITTING', 'NEEDS_ATTENTION', 'REJECTED'],
    SUBMITTING: ['COMMITTED', 'UNCERTAIN', 'NEEDS_ATTENTION', 'REJECTED'],
    UNCERTAIN: ['SUBMITTING', 'COMMITTED', 'NEEDS_ATTENTION', 'REJECTED'],
    NEEDS_ATTENTION: ['COMMITTED', 'REJECTED'],
    COMMITTED: [],
    REJECTED: []
};

const FORBIDDEN_CREDENTIAL_KEYS = new Set([
    'managerpassword',
    'managerusername',
    'password',
    'currentpassword',
    'newpassword',
    'accesstoken',
    'refreshtoken',
    'token',
    'authorization',
    'recoverycode',
    'clientsubmittedat',
    'clientorderuuid',
    'clientoperationuuid'
]);

const OPERATION_ALLOWLIST: Record<FinancialOperationType, readonly string[]> = {
    POS_ORDER: [
        'sessionId', 'items', 'tableId', 'tableNumber', 'notes', 'orderType',
        'paymentMode', 'paymentMethod', 'customerId', 'customerName', 'customerPhone',
        'deliveryPersonName', 'deliveryPhone', 'deliveryCourierPhone', 'deliveryAddress',
        'deliveryNotes', 'deliveryCourierId', 'deliveryCourierOneTime',
        'deliveryCommissionAmount', 'deliveryCommissionType',
        'discountAmount', 'discountType', 'discountRuleId', 'couponCode',
        'discountReason', 'serviceCharge', 'tipsAmount',
        'receiptIntent', 'kitchenIntent', 'printNow', 'printTypes'
    ],
    POS_ADD_ITEMS: ['orderId', 'items', 'notes', 'sessionId'],
    POS_CASH_IN: ['sessionId', 'amount', 'reason', 'method'],
    POS_CASH_OUT: ['sessionId', 'amount', 'reason', 'method'],
    POS_RETURN: ['orderId', 'sessionId', 'reason', 'items'],
    POS_TABLE_SETTLEMENT: ['orderId', 'sessionId', 'paymentMethod', 'amount', 'customerId', 'notes'],
    POS_DELIVERY_COLLECTION: ['orderId', 'sessionId', 'paymentMethod', 'amount', 'notes'],
    POS_VOID: ['orderId', 'sessionId', 'reason'],
    INVENTORY_ADJUST: ['type', 'branch_id', 'branchId', 'product_id', 'productId', 'quantity', 'quantityDelta', 'unit_cost', 'unitCost', 'reason', 'reference_id', 'referenceId', 'description'],
    INVENTORY_TRANSFER: ['from_branch_id', 'fromBranchId', 'to_branch_id', 'toBranchId', 'product_id', 'productId', 'quantity', 'items', 'reason', 'reference_id', 'referenceId', 'description']
};

export function sanitizeFinancialOperationPayload(
    operationType: FinancialOperationType,
    rawPayload: Record<string, unknown>
): Record<string, unknown> {
    const allowed = new Set(OPERATION_ALLOWLIST[operationType] || []);
    const clean: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(rawPayload || {})) {
        if (value === undefined) continue;
        if (FORBIDDEN_CREDENTIAL_KEYS.has(key.toLowerCase())) continue;
        if (allowed.size > 0 && !allowed.has(key)) continue;
        clean[key] = stripNestedSecrets(value);
    }
    return clean;
}

function stripNestedSecrets(value: unknown): unknown {
    if (value === null || value === undefined || typeof value !== 'object') return value;
    if (Array.isArray(value)) return value.map(item => stripNestedSecrets(item));
    const result: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
        if (val === undefined) continue;
        if (FORBIDDEN_CREDENTIAL_KEYS.has(key.toLowerCase())) continue;
        result[key] = stripNestedSecrets(val);
    }
    return result;
}

export function canonicalizeFinancialPayload(value: unknown): string {
    if (value === null || value === undefined || typeof value !== 'object') {
        return JSON.stringify(value ?? null);
    }
    if (Array.isArray(value)) {
        return '[' + value.map(v => canonicalizeFinancialPayload(v)).join(',') + ']';
    }
    const entries = Object.entries(value as Record<string, unknown>)
        .filter(([, v]) => v !== undefined)
        .sort(([a], [b]) => a.localeCompare(b));
    return '{' + entries.map(([k, v]) => JSON.stringify(k) + ':' + canonicalizeFinancialPayload(v)).join(',') + '}';
}

export function fingerprintFinancialPayload(
    operationType: FinancialOperationType,
    rawPayload: Record<string, unknown>
): string {
    return canonicalizeFinancialPayload(sanitizeFinancialOperationPayload(operationType, rawPayload));
}

export function isUncertainSubmissionError(err: unknown): boolean {
    if (!err) return false;
    if (err instanceof NetworkError) return true;
    if (err instanceof Error && err.name === 'NetworkError') return true;
    const anyErr = err as { code?: string; status?: number };
    const code = String(anyErr.code || '').toUpperCase();
    if (['NETWORK_ERROR', 'TIMEOUT', 'NETWORK_UNAVAILABLE', 'SERVER_UNREACHABLE', 'OPERATION_UNCERTAIN'].includes(code)) {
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
    targetStatus: FinancialOperationStatus,
    buildNext: (current: PendingFinancialOperation, now: string) => PendingFinancialOperation,
    options: {
        serverConfirmedRejection?: boolean;
        reconciliationVerified?: boolean;
        ownerId?: string;
        attemptId?: string;
    } = {}
): Promise<PendingFinancialOperation | null> {
    const db = await openOpsDatabaseOrThrow();
    const now = new Date().toISOString();

    const applyOnRecord = (current: PendingFinancialOperation | undefined): PendingFinancialOperation | null => {
        if (!current) return null;
        if (current.status === 'COMMITTED') {
            if (targetStatus === 'SUBMITTING') {
                throw new Error('INVALID_OPERATION_TRANSITION:COMMITTED->SUBMITTING');
            }
            // Never allow late failure/rejection/uncertainty to overwrite a committed operation.
            return current;
        }
        if (current.status === 'REJECTED') {
            if (targetStatus === 'REJECTED' && options.serverConfirmedRejection) {
                return current;
            }
            throw new Error(`INVALID_OPERATION_TRANSITION:REJECTED->${targetStatus}`);
        }
        if (targetStatus === 'SUBMITTING' && current.status === 'SUBMITTING' && hasActiveSubmissionLease(current)) {
            throw new Error('OPERATION_ALREADY_SUBMITTING');
        }
        if (current.status === 'SUBMITTING' && targetStatus !== 'SUBMITTING') {
            const allowReconciliation = targetStatus === 'COMMITTED' && options.reconciliationVerified === true;
            if (!allowReconciliation && (current.submissionOwnerId || current.submissionAttemptId)) {
                if (
                    !options.ownerId
                    || !options.attemptId
                    || options.ownerId !== current.submissionOwnerId
                    || options.attemptId !== current.submissionAttemptId
                ) {
                    throw new Error('SUBMISSION_LEASE_MISMATCH');
                }
            }
        }
        if (
            targetStatus === 'REJECTED'
            && (current.status === 'UNCERTAIN' || current.hasUncertainAttempt)
            && !options.serverConfirmedRejection
        ) {
            throw new Error('INVALID_OPERATION_TRANSITION:UNCERTAIN->REJECTED_REQUIRES_SERVER_CONFIRMATION');
        }
        const allowed = ALLOWED_TRANSITIONS[current.status] || [];
        if (!allowed.includes(targetStatus)) {
            if (current.status === 'NEEDS_ATTENTION' && current.errorCode === 'DATABASE_EPOCH_MISMATCH') {
                throw new Error('DATABASE_EPOCH_MISMATCH');
            }
            throw new Error(`INVALID_OPERATION_TRANSITION:${current.status}->${targetStatus}`);
        }
        return buildNext(current, now);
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
        return runAtomicStateTransition(operationId, 'SUBMITTING', (current, now) => ({
            ...current,
            status: 'SUBMITTING',
            attemptCount: current.attemptCount + 1,
            submissionOwnerId: ownerId,
            submissionAttemptId: attemptId,
            submissionLeaseUntil: Date.now() + leaseTtlMs,
            updatedAt: now
        }), { ownerId, attemptId });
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
        lease?: { ownerId?: string; attemptId?: string; reconciliationVerified?: boolean }
    ): Promise<PendingFinancialOperation | null> {
        return runAtomicStateTransition(operationId, 'COMMITTED', (current, now) => ({
            ...current,
            status: 'COMMITTED',
            result,
            errorCode: undefined,
            submissionOwnerId: undefined,
            submissionLeaseUntil: undefined,
            submissionAttemptId: undefined,
            updatedAt: now
        }), lease);
    },

    async markUncertain(
        operationId: string,
        errorCode = 'OPERATION_UNCERTAIN',
        requiresApproval?: boolean,
        lease?: { ownerId?: string; attemptId?: string }
    ): Promise<PendingFinancialOperation | null> {
        return runAtomicStateTransition(operationId, 'UNCERTAIN', (current, now) => ({
            ...current,
            status: 'UNCERTAIN',
            hasUncertainAttempt: true,
            errorCode,
            requiresApproval: requiresApproval !== undefined ? requiresApproval : current.requiresApproval,
            submissionOwnerId: undefined,
            submissionLeaseUntil: undefined,
            submissionAttemptId: undefined,
            updatedAt: now
        }), lease);
    },

    async markRejected(
        operationId: string,
        errorCode?: string,
        options: { serverConfirmedRejection?: boolean; ownerId?: string; attemptId?: string } = {}
    ): Promise<PendingFinancialOperation | null> {
        return runAtomicStateTransition(operationId, 'REJECTED', (current, now) => ({
            ...current,
            status: 'REJECTED',
            errorCode,
            submissionOwnerId: undefined,
            submissionLeaseUntil: undefined,
            submissionAttemptId: undefined,
            updatedAt: now
        }), options);
    },

    async markNeedsAttention(
        operationId: string,
        errorCode: string,
        lease?: { ownerId?: string; attemptId?: string }
    ): Promise<PendingFinancialOperation | null> {
        return runAtomicStateTransition(operationId, 'NEEDS_ATTENTION', (current, now) => ({
            ...current,
            status: 'NEEDS_ATTENTION',
            errorCode,
            submissionOwnerId: undefined,
            submissionLeaseUntil: undefined,
            submissionAttemptId: undefined,
            updatedAt: now
        }), lease);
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
                    const updated: PendingFinancialOperation = {
                        ...op,
                        status: 'UNCERTAIN',
                        hasUncertainAttempt: true,
                        errorCode: op.errorCode || 'OPERATION_UNCERTAIN',
                        submissionOwnerId: undefined,
                        submissionLeaseUntil: undefined,
                        submissionAttemptId: undefined,
                        updatedAt: now
                    };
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
                        const updated: PendingFinancialOperation = {
                            ...op,
                            status: 'UNCERTAIN',
                            hasUncertainAttempt: true,
                            errorCode: op.errorCode || 'OPERATION_UNCERTAIN',
                            submissionOwnerId: undefined,
                            submissionLeaseUntil: undefined,
                            submissionAttemptId: undefined,
                            updatedAt: now
                        };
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
