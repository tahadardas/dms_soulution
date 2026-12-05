/**
 * The steps every tracked financial POST goes through: bind it to the verified server and user,
 * dispatch it under an owned lease, and ask the server what happened to it.
 */
import { ApiError, apiFetch } from '../lib/api';
import { readAuthSession } from '../lib/authSessionStorage';
import { generateOperationUuid } from '../lib/operationUuid';
import {
    dispatchOwnedFinancialOperation,
    requireVerifiedServerIdentity,
    resolveActiveApiBaseUrl
} from './outboxSyncService';
import {
    pendingFinancialOperationService,
    getSubmissionRuntimeOwnerId,
    isDefinitePreCommitRejection,
    isUncertainSubmissionError,
    verifyOwnedActiveLease,
    type FinancialOperationType,
    type PendingFinancialOperation
} from './pendingFinancialOperationService';
import type { ServerOperationLookup } from './financialStateEngine';

export async function prepareTrackedOperation(
    operationType: FinancialOperationType,
    payload: Record<string, unknown>,
    branchId: unknown,
    context: { intentId?: string; resourceId?: string }
) {
    const identity = await requireVerifiedServerIdentity(resolveActiveApiBaseUrl(), { preferCached: true });
    const user = readAuthSession<{ id?: number | string; branch_id?: number | null }>(sessionStorage).user;
    if (!user?.id) throw new Error('AUTH_SESSION_MISSING');
    return pendingFinancialOperationService.prepareOperation({
        operationType,
        installationId: identity.installationId,
        databaseEpoch: identity.databaseEpoch,
        userId: Number(user.id),
        branchId: Number(branchId ?? user.branch_id),
        payload,
        ...context
    });
}

export async function sendTrackedOperation<T>(
    operation: PendingFinancialOperation,
    path: string,
    body: Record<string, unknown>
): Promise<T> {
    const lease = { ownerId: getSubmissionRuntimeOwnerId(), attemptId: generateOperationUuid() };
    const leased = await pendingFinancialOperationService.markSubmitting(operation.operationId, lease);
    if (!verifyOwnedActiveLease(leased, lease.ownerId, lease.attemptId)) {
        throw new Error('SUBMISSION_LEASE_MISMATCH');
    }
    try {
        const { result } = await dispatchOwnedFinancialOperation<T>({
            operationId: operation.operationId,
            lease,
            path,
            body: { ...body, clientOperationUuid: operation.operationId }
        });
        return result;
    } catch (error) {
        const status = error instanceof ApiError ? error.status : 0;
        const answeredWithRejection = !isUncertainSubmissionError(error)
            && (isDefinitePreCommitRejection(error) || (status >= 400 && status < 500 && status !== 401));
        if (answeredWithRejection && !leased.hasUncertainAttempt) {
            await pendingFinancialOperationService.markRejected(
                operation.operationId,
                (error as { code?: string }).code,
                { serverConfirmedRejection: true, ...lease }
            );
        } else {
            await pendingFinancialOperationService.markUncertain(
                operation.operationId,
                (error as { code?: string }).code || 'OPERATION_UNCERTAIN',
                undefined,
                lease
            );
        }
        throw error;
    }
}

export async function lookupTrackedOperation(operation: PendingFinancialOperation): Promise<ServerOperationLookup & { resourceId?: string }> {
    const token = readAuthSession(sessionStorage).accessToken;
    try {
        return await apiFetch<ServerOperationLookup>(
            resolveActiveApiBaseUrl(),
            `/operations/${operation.operationType}/${encodeURIComponent(operation.operationId)}`,
            { method: 'GET' },
            token
        );
    } catch (error) {
        if (error instanceof ApiError && error.status === 404) return { status: 'NOT_FOUND' };
        throw error;
    }
}
