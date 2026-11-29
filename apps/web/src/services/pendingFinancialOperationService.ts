import { ApiError, NetworkError } from '../lib/api';
import { generateOperationUuid } from '../lib/operationUuid';
import { openOutboxDB, PENDING_OPS_STORE_NAME } from './outboxStore';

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
    payload: Record<string, unknown>;
    payloadFingerprint: string;
    status: FinancialOperationStatus;
    createdAt: string;
    updatedAt: string;
    attemptCount: number;
    result?: unknown;
    errorCode?: string;
    requiresApproval?: boolean;
}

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

const memoryFallbackStore = new Map<string, PendingFinancialOperation>();

async function idbGetAll(): Promise<PendingFinancialOperation[]> {
    if (typeof indexedDB === 'undefined') {
        return Array.from(memoryFallbackStore.values()).map(op => ({ ...op }));
    }
    const db = await openOutboxDB();
    if (!db.objectStoreNames.contains(PENDING_OPS_STORE_NAME)) {
        return Array.from(memoryFallbackStore.values()).map(op => ({ ...op }));
    }
    return new Promise((resolve, reject) => {
        const tx = db.transaction(PENDING_OPS_STORE_NAME, 'readonly');
        const req = tx.objectStore(PENDING_OPS_STORE_NAME).getAll();
        req.onsuccess = () => resolve((req.result || []) as PendingFinancialOperation[]);
        req.onerror = () => reject(req.error);
    });
}

async function idbGet(operationId: string): Promise<PendingFinancialOperation | null> {
    if (typeof indexedDB === 'undefined') {
        return memoryFallbackStore.get(operationId) ? { ...memoryFallbackStore.get(operationId)! } : null;
    }
    const db = await openOutboxDB();
    if (!db.objectStoreNames.contains(PENDING_OPS_STORE_NAME)) {
        return memoryFallbackStore.get(operationId) ?? null;
    }
    return new Promise((resolve, reject) => {
        const tx = db.transaction(PENDING_OPS_STORE_NAME, 'readonly');
        const req = tx.objectStore(PENDING_OPS_STORE_NAME).get(operationId);
        req.onsuccess = () => resolve((req.result as PendingFinancialOperation) || null);
        req.onerror = () => reject(req.error);
    });
}

async function idbPut(op: PendingFinancialOperation): Promise<void> {
    if (typeof indexedDB === 'undefined') {
        memoryFallbackStore.set(op.operationId, { ...op });
        return;
    }
    const db = await openOutboxDB();
    if (!db.objectStoreNames.contains(PENDING_OPS_STORE_NAME)) {
        memoryFallbackStore.set(op.operationId, { ...op });
        return;
    }
    return new Promise((resolve, reject) => {
        const tx = db.transaction(PENDING_OPS_STORE_NAME, 'readwrite');
        tx.objectStore(PENDING_OPS_STORE_NAME).put(op);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
    });
}

const UNRESOLVED_STATUSES = new Set<FinancialOperationStatus>(['DRAFT', 'SUBMITTING', 'UNCERTAIN', 'NEEDS_ATTENTION']);

export const pendingFinancialOperationService = {
    async listAll(): Promise<PendingFinancialOperation[]> {
        return idbGetAll();
    },

    async getById(operationId: string): Promise<PendingFinancialOperation | null> {
        return idbGet(operationId);
    },

    async findActiveForContext(criteria: {
        operationType: FinancialOperationType;
        userId: number;
        branchId: number;
        sessionId?: string;
        stationId?: string;
        resourceId?: string;
    }): Promise<PendingFinancialOperation | null> {
        const all = await idbGetAll();
        const matches = all.filter(op =>
            UNRESOLVED_STATUSES.has(op.status)
            && op.operationType === criteria.operationType
            && Number(op.userId) === Number(criteria.userId)
            && Number(op.branchId) === Number(criteria.branchId)
            && (criteria.sessionId === undefined || op.sessionId === criteria.sessionId)
            && (criteria.resourceId === undefined || op.resourceId === criteria.resourceId)
        );
        if (matches.length === 0) return null;
        matches.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
        return matches[0];
    },

    async prepareOperation(input: {
        operationType: FinancialOperationType;
        installationId: string;
        databaseEpoch: string;
        userId: number;
        branchId: number;
        stationId?: string;
        sessionId?: string;
        resourceId?: string;
        payload: Record<string, unknown>;
        requiresApproval?: boolean;
        existingOperationId?: string;
    }): Promise<{ operation: PendingFinancialOperation; blockedByUnresolved: boolean }> {
        const sanitizedPayload = sanitizeFinancialOperationPayload(input.operationType, input.payload);
        const fingerprint = fingerprintFinancialPayload(input.operationType, sanitizedPayload);

        let existing = input.existingOperationId ? await idbGet(input.existingOperationId) : null;
        if (!existing) {
            existing = await this.findActiveForContext({
                operationType: input.operationType,
                userId: input.userId,
                branchId: input.branchId,
                sessionId: input.sessionId,
                stationId: input.stationId,
                resourceId: input.resourceId
            });
        }

        if (existing && UNRESOLVED_STATUSES.has(existing.status)) {
            if (existing.status === 'UNCERTAIN' && existing.payloadFingerprint !== fingerprint) {
                return { operation: existing, blockedByUnresolved: true };
            }
            if (existing.status === 'DRAFT' && existing.payloadFingerprint !== fingerprint) {
                const updatedDraft: PendingFinancialOperation = {
                    ...existing,
                    payload: sanitizedPayload,
                    payloadFingerprint: fingerprint,
                    updatedAt: new Date().toISOString(),
                    requiresApproval: Boolean(input.requiresApproval ?? existing.requiresApproval)
                };
                await idbPut(updatedDraft);
                return { operation: updatedDraft, blockedByUnresolved: false };
            }
            return { operation: existing, blockedByUnresolved: false };
        }

        const now = new Date().toISOString();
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
            payload: sanitizedPayload,
            payloadFingerprint: fingerprint,
            status: 'DRAFT',
            createdAt: now,
            updatedAt: now,
            attemptCount: 0,
            requiresApproval: Boolean(input.requiresApproval)
        };
        await idbPut(created);
        return { operation: created, blockedByUnresolved: false };
    },

    async markSubmitting(operationId: string): Promise<PendingFinancialOperation | null> {
        const current = await idbGet(operationId);
        if (!current) return null;
        const next: PendingFinancialOperation = {
            ...current,
            status: 'SUBMITTING',
            attemptCount: current.attemptCount + 1,
            updatedAt: new Date().toISOString()
        };
        await idbPut(next);
        return next;
    },

    async markCommitted(operationId: string, result: unknown): Promise<PendingFinancialOperation | null> {
        const current = await idbGet(operationId);
        if (!current) return null;
        const next: PendingFinancialOperation = {
            ...current,
            status: 'COMMITTED',
            result,
            errorCode: undefined,
            updatedAt: new Date().toISOString()
        };
        await idbPut(next);
        return next;
    },

    async markUncertain(
        operationId: string,
        errorCode = 'OPERATION_UNCERTAIN',
        requiresApproval?: boolean
    ): Promise<PendingFinancialOperation | null> {
        const current = await idbGet(operationId);
        if (!current) return null;
        const next: PendingFinancialOperation = {
            ...current,
            status: 'UNCERTAIN',
            errorCode,
            requiresApproval: requiresApproval !== undefined ? requiresApproval : current.requiresApproval,
            updatedAt: new Date().toISOString()
        };
        await idbPut(next);
        return next;
    },

    async markRejected(operationId: string, errorCode?: string): Promise<PendingFinancialOperation | null> {
        const current = await idbGet(operationId);
        if (!current) return null;
        const next: PendingFinancialOperation = {
            ...current,
            status: 'REJECTED',
            errorCode,
            updatedAt: new Date().toISOString()
        };
        await idbPut(next);
        return next;
    },

    async markNeedsAttention(operationId: string, errorCode: string): Promise<PendingFinancialOperation | null> {
        const current = await idbGet(operationId);
        if (!current) return null;
        const next: PendingFinancialOperation = {
            ...current,
            status: 'NEEDS_ATTENTION',
            errorCode,
            updatedAt: new Date().toISOString()
        };
        await idbPut(next);
        return next;
    },

    async recoverInterruptedOnStartup(): Promise<PendingFinancialOperation[]> {
        const all = await idbGetAll();
        const recovered: PendingFinancialOperation[] = [];
        for (const op of all) {
            if (op.status === 'SUBMITTING') {
                const updated: PendingFinancialOperation = {
                    ...op,
                    status: 'UNCERTAIN',
                    errorCode: op.errorCode || 'OPERATION_UNCERTAIN',
                    updatedAt: new Date().toISOString()
                };
                await idbPut(updated);
                recovered.push(updated);
            } else if (op.status === 'UNCERTAIN' || op.status === 'NEEDS_ATTENTION') {
                recovered.push(op);
            }
        }
        return recovered;
    },

    async reconcileDatabaseEpoch(currentEpoch: string): Promise<PendingFinancialOperation[]> {
        if (!currentEpoch) return [];
        const all = await idbGetAll();
        const mismatched: PendingFinancialOperation[] = [];
        for (const op of all) {
            if (UNRESOLVED_STATUSES.has(op.status) && op.databaseEpoch && op.databaseEpoch !== currentEpoch) {
                const updated: PendingFinancialOperation = {
                    ...op,
                    status: 'NEEDS_ATTENTION',
                    errorCode: 'DATABASE_EPOCH_MISMATCH',
                    updatedAt: new Date().toISOString()
                };
                await idbPut(updated);
                mismatched.push(updated);
            }
        }
        return mismatched;
    },

    clearMemoryStoreForTest(): void {
        memoryFallbackStore.clear();
    }
};
