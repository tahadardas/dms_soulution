/**
 * Single source of truth for financial operation state. Pure: it never touches storage, so both
 * IndexedDB stores can apply the same rules inside their own readwrite transactions.
 */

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
    | 'INVENTORY_TRANSFER'
    | 'SALES_INVOICE_CREATE'
    | 'SALES_INVOICE_POST'
    | 'PURCHASE_INVOICE_CREATE'
    | 'PURCHASE_INVOICE_POST'
    | 'SALES_INVOICE_PAYMENT'
    | 'SALES_INVOICE_RETURN'
    | 'PURCHASE_INVOICE_RETURN'
    | 'SUPPLIER_PAYMENT'
    | 'JOURNAL_POST'
    | 'INVENTORY_SETTLE'
    | 'CUSTOMER_RECEIPT'
    | 'COURIER_COMMISSION_PAY'
    | 'INVENTORY_WASTE'
    | 'OPENING_BALANCE_POST';

export type FinancialOperationStatus =
    | 'DRAFT'
    | 'SUBMITTING'
    | 'UNCERTAIN'
    | 'COMMITTED'
    | 'REJECTED'
    | 'NEEDS_ATTENTION';

export interface OperationIdentity {
    operationId: string;
    operationType: FinancialOperationType;
    installationId: string;
    databaseEpoch: string;
    branchId: number;
}

export interface OperationStateView extends OperationIdentity {
    status: FinancialOperationStatus;
    updatedAt: string;
    hasUncertainAttempt?: boolean;
    submissionOwnerId?: string;
    submissionLeaseUntil?: number;
    submissionAttemptId?: string;
    lastAttemptId?: string;
    errorCode?: string;
}

/** Evidence that the server itself settled an operation. Only the issuers below can create one. */
export interface ServerReconciliationProof extends Readonly<OperationIdentity> {
    readonly outcome: 'COMMITTED' | 'REJECTED';
    readonly result?: unknown;
    readonly errorCode?: string;
    readonly resultIdentity: string | null;
}

export interface ServerOperationLookup {
    status?: string;
    operationId?: string;
    operationType?: string;
    installationId?: string | null;
    databaseEpoch?: string | null;
    branchId?: number | null;
    resourceId?: string;
    result?: unknown;
    errorCode?: string;
}

const issuedProofs = new WeakSet<object>();

const identityOf = (op: OperationIdentity): OperationIdentity => ({
    operationId: op.operationId,
    operationType: op.operationType,
    installationId: op.installationId,
    databaseEpoch: op.databaseEpoch,
    branchId: Number(op.branchId)
});

const resultIdentityOf = (result: unknown, resourceId?: string): string | null => {
    if (resourceId) return String(resourceId);
    const record = (result && typeof result === 'object' ? result : {}) as Record<string, unknown>;
    const id = record.orderId ?? record.id ?? record.invoice_id ?? record.returnId ?? record.movementId;
    return id === undefined || id === null ? null : String(id);
};

function issueProof(fields: ServerReconciliationProof): ServerReconciliationProof {
    const proof = Object.freeze({ ...fields });
    issuedProofs.add(proof);
    return proof;
}

/** For the dispatch gate only: the server answered this very request with success. */
export function buildDispatchResponseProof(op: OperationIdentity, result: unknown): ServerReconciliationProof {
    return issueProof({ ...identityOf(op), outcome: 'COMMITTED', result, resultIdentity: resultIdentityOf(result) });
}

/**
 * Turns a status lookup into evidence. Returns null when the server has not settled the
 * operation, and throws when it answered about a different identity.
 */
export function buildServerLookupProof(
    op: OperationIdentity,
    lookup: ServerOperationLookup | null | undefined
): ServerReconciliationProof | null {
    if (!lookup || (lookup.status !== 'COMMITTED' && lookup.status !== 'REJECTED')) return null;
    const matches = lookup.operationId === op.operationId
        && lookup.operationType === op.operationType
        && lookup.installationId === op.installationId
        && lookup.databaseEpoch === op.databaseEpoch
        && Number(lookup.branchId) === Number(op.branchId);
    if (!matches) throw new Error('RECONCILIATION_EVIDENCE_MISMATCH');
    return issueProof({
        ...identityOf(op),
        outcome: lookup.status,
        result: lookup.result ?? {},
        errorCode: lookup.errorCode,
        resultIdentity: resultIdentityOf(lookup.result, lookup.resourceId)
    });
}

export function hasActiveSubmissionLease(
    op: Pick<OperationStateView, 'status' | 'submissionOwnerId' | 'submissionLeaseUntil'> | null | undefined,
    nowMs = Date.now()
): boolean {
    return Boolean(
        op
        && op.status === 'SUBMITTING'
        && typeof op.submissionOwnerId === 'string'
        && op.submissionOwnerId.trim().length > 0
        && typeof op.submissionLeaseUntil === 'number'
        && Number.isFinite(op.submissionLeaseUntil)
        && op.submissionLeaseUntil > nowMs
    );
}

export function verifyOwnedActiveLease<T extends OperationStateView>(
    op: T | null | undefined,
    ownerId: string,
    attemptId: string,
    nowMs = Date.now()
): op is T {
    return Boolean(
        op
        && typeof ownerId === 'string' && ownerId.trim().length > 0
        && typeof attemptId === 'string' && attemptId.trim().length > 0
        && op.submissionOwnerId === ownerId
        && op.submissionAttemptId === attemptId
        && hasActiveSubmissionLease(op, nowMs)
    );
}

const ALLOWED_TRANSITIONS: Record<FinancialOperationStatus, FinancialOperationStatus[]> = {
    DRAFT: ['SUBMITTING', 'UNCERTAIN', 'COMMITTED', 'NEEDS_ATTENTION', 'REJECTED'],
    // SUBMITTING -> SUBMITTING is a takeover and is only reachable once the previous lease expired.
    SUBMITTING: ['SUBMITTING', 'COMMITTED', 'UNCERTAIN', 'NEEDS_ATTENTION', 'REJECTED'],
    UNCERTAIN: ['SUBMITTING', 'UNCERTAIN', 'COMMITTED', 'NEEDS_ATTENTION', 'REJECTED'],
    NEEDS_ATTENTION: ['NEEDS_ATTENTION', 'COMMITTED', 'REJECTED'],
    COMMITTED: [],
    REJECTED: []
};

export interface TransitionRequest {
    target: FinancialOperationStatus;
    ownerId?: string;
    attemptId?: string;
    proof?: ServerReconciliationProof;
    /** The lease holder received a definite pre-commit rejection for its own dispatch. */
    serverConfirmedRejection?: boolean;
    nowMs?: number;
}

function assertProofMatches(current: OperationStateView, request: TransitionRequest): void {
    const proof = request.proof!;
    if (
        !issuedProofs.has(proof)
        || proof.outcome !== request.target
        || proof.operationId !== current.operationId
        || proof.operationType !== current.operationType
        || proof.installationId !== current.installationId
        || proof.databaseEpoch !== current.databaseEpoch
        || Number(proof.branchId) !== Number(current.branchId)
    ) {
        throw new Error('RECONCILIATION_EVIDENCE_MISMATCH');
    }
}

/**
 * Returns the next record, or the unchanged `current` when the request must be ignored.
 * Throws when the request is not permitted; callers abort their transaction on that.
 */
export function applyFinancialTransition<T extends OperationStateView>(
    current: T,
    request: TransitionRequest,
    patch: Partial<T>,
    nowIso: string
): T {
    const { target } = request;
    const nowMs = request.nowMs ?? Date.now();

    if (request.proof) assertProofMatches(current, request);

    if (current.status === 'COMMITTED') {
        if (target === 'SUBMITTING') throw new Error('INVALID_OPERATION_TRANSITION:COMMITTED->SUBMITTING');
        // Late failures and differing late successes never overwrite the committed result.
        return current;
    }
    if (current.status === 'REJECTED') {
        if (target === 'REJECTED' && (request.proof || request.serverConfirmedRejection)) return current;
        throw new Error(`INVALID_OPERATION_TRANSITION:REJECTED->${target}`);
    }

    if (!ALLOWED_TRANSITIONS[current.status]?.includes(target)) {
        if (current.status === 'NEEDS_ATTENTION' && current.errorCode === 'DATABASE_EPOCH_MISMATCH') {
            throw new Error('DATABASE_EPOCH_MISMATCH');
        }
        throw new Error(`INVALID_OPERATION_TRANSITION:${current.status}->${target}`);
    }

    if (target === 'SUBMITTING') {
        if (!request.ownerId || !request.attemptId) throw new Error('SUBMISSION_LEASE_MISMATCH');
        if (hasActiveSubmissionLease(current, nowMs)) throw new Error('OPERATION_ALREADY_SUBMITTING');
    } else if (!request.proof) {
        // Without server evidence only the current (or, once settled locally, the last) attempt may speak.
        if (current.status === 'SUBMITTING' && (current.submissionOwnerId || current.submissionAttemptId)) {
            if (request.ownerId !== current.submissionOwnerId || request.attemptId !== current.submissionAttemptId) {
                throw new Error('SUBMISSION_LEASE_MISMATCH');
            }
        } else if (request.attemptId && current.lastAttemptId && request.attemptId !== current.lastAttemptId) {
            throw new Error('SUBMISSION_LEASE_MISMATCH');
        }
        if (target === 'COMMITTED' && current.status !== 'SUBMITTING') {
            throw new Error(`INVALID_OPERATION_TRANSITION:${current.status}->COMMITTED_REQUIRES_SERVER_EVIDENCE`);
        }
        if (target === 'REJECTED') {
            if (current.status === 'NEEDS_ATTENTION') {
                throw new Error('INVALID_OPERATION_TRANSITION:NEEDS_ATTENTION->REJECTED_REQUIRES_SERVER_CONFIRMATION');
            }
            if (
                (current.status === 'UNCERTAIN' || current.hasUncertainAttempt)
                && !(current.status === 'SUBMITTING' && request.serverConfirmedRejection)
            ) {
                throw new Error('INVALID_OPERATION_TRANSITION:UNCERTAIN->REJECTED_REQUIRES_SERVER_CONFIRMATION');
            }
        }
    }

    const next: T = { ...current, ...patch, status: target, updatedAt: nowIso };
    if (target === 'SUBMITTING') {
        // Taking over an expired lease means the previous attempt's outcome is unknown.
        if (current.status === 'SUBMITTING') next.hasUncertainAttempt = true;
        next.lastAttemptId = request.attemptId;
    } else {
        next.lastAttemptId = current.submissionAttemptId ?? current.lastAttemptId;
        next.submissionOwnerId = undefined;
        next.submissionAttemptId = undefined;
        next.submissionLeaseUntil = undefined;
    }
    return next;
}
