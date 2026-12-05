/**
 * The invoice contract on the client: CREATE_DRAFT, UPDATE_DRAFT and POST_INVOICE are separate
 * actions. Creation and posting are tracked financial operations, so a lost response is replayed
 * under the same operation id, and "posted" is only reported once the server shows POSTED.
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

export type InvoiceKind = 'SALES' | 'PURCHASE';

export type InvoiceSaveOutcome =
    | { status: 'DRAFT_SAVED'; invoiceId: string }
    | { status: 'POSTED'; invoiceId: string }
    | { status: 'DRAFT_SAVED_POST_FAILED'; invoiceId: string; message: string }
    | { status: 'POST_UNCERTAIN'; invoiceId: string };

export const POST_FAILED_MESSAGE = 'تم حفظ الفاتورة كمسودة، لكن الترحيل لم يكتمل.';
export const POST_UNCERTAIN_MESSAGE = 'تم حفظ الفاتورة، لكن لم يتم تأكيد نتيجة الترحيل. تحقق من حالتها قبل إعادة المحاولة.';
const CREATE_UNCERTAIN_MESSAGE = 'لم يتم تأكيد نتيجة حفظ الفاتورة. أعد الحفظ للتحقق منها دون إنشاء فاتورة ثانية.';

type Api = <T>(path: string, init?: RequestInit) => Promise<T>;

const basePath = (kind: InvoiceKind) => kind === 'SALES' ? '/sales-invoices' : '/purchase-invoices';

export interface SaveInvoiceRequest {
    kind: InvoiceKind;
    api: Api;
    /** Existing draft being edited, or null for a new document. */
    invoiceId: string | null;
    /** Stable for one new-document editing session. */
    intentId: string;
    payload: Record<string, unknown>;
    post: boolean;
    /** Called as soon as the server id of a new draft is known. */
    onDraftId?: (invoiceId: string) => void;
}

export async function saveInvoice(request: SaveInvoiceRequest): Promise<InvoiceSaveOutcome> {
    const { kind, api, payload } = request;
    let invoiceId = request.invoiceId;
    let upToDate = false;

    if (!invoiceId) {
        const created = await createDraft(request);
        invoiceId = created.invoiceId;
        upToDate = created.matchesPayload;
        request.onDraftId?.(invoiceId);
    }
    if (!upToDate) {
        await api(`${basePath(kind)}/${invoiceId}`, { method: 'PUT', body: JSON.stringify(payload) });
    }
    if (!request.post) return { status: 'DRAFT_SAVED', invoiceId };
    return postInvoice(request, invoiceId);
}

async function prepare(
    request: SaveInvoiceRequest,
    operationType: FinancialOperationType,
    payload: Record<string, unknown>,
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
        branchId: Number(request.payload.branch_id ?? user?.branch_id),
        payload,
        ...context
    });
}

async function send<T>(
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

async function lookupOperation(operation: PendingFinancialOperation): Promise<ServerOperationLookup & { resourceId?: string }> {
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

const createdId = (result: unknown, resourceId?: string): string => {
    const id = resourceId ?? (result as { id?: string | number } | undefined)?.id;
    if (id === undefined || id === null) throw new Error(CREATE_UNCERTAIN_MESSAGE);
    return String(id);
};

/**
 * Creates the draft exactly once per intent. If an earlier attempt of this intent is unconfirmed
 * and the document has since been edited, that attempt is settled first (by lookup, or by
 * replaying its frozen payload under the same id) and the draft is then updated in place.
 */
async function createDraft(request: SaveInvoiceRequest): Promise<{ invoiceId: string; matchesPayload: boolean }> {
    const operationType: FinancialOperationType = request.kind === 'SALES' ? 'SALES_INVOICE_CREATE' : 'PURCHASE_INVOICE_CREATE';
    const path = basePath(request.kind);
    const prepared = await prepare(request, operationType, request.payload, { intentId: request.intentId });
    const { operation } = prepared;
    try {
        if (!prepared.blockedByUnresolved) {
            const result = await send<{ id: string | number }>(operation, path, request.payload);
            return { invoiceId: createdId(result), matchesPayload: true };
        }
        if (operation.status !== 'UNCERTAIN') throw new Error(CREATE_UNCERTAIN_MESSAGE);
        const lookup = await lookupOperation(operation);
        if (lookup.status === 'COMMITTED') {
            await pendingFinancialOperationService.applyServerLookup(operation.operationId, lookup);
            return { invoiceId: createdId(lookup.result, lookup.resourceId), matchesPayload: false };
        }
        const result = await send<{ id: string | number }>(operation, path, operation.payload);
        return { invoiceId: createdId(result), matchesPayload: false };
    } catch (error) {
        if (isUncertainSubmissionError(error)) {
            throw new Error(CREATE_UNCERTAIN_MESSAGE);
        }
        throw error;
    }
}

async function readStatus(request: SaveInvoiceRequest, invoiceId: string): Promise<string | null> {
    try {
        const invoice = await request.api<{ status?: string }>(`${basePath(request.kind)}/${invoiceId}`);
        return invoice?.status ?? null;
    } catch {
        // Unknown is reported as unknown by the caller, never as a failure to post.
        return null;
    }
}

async function postInvoice(request: SaveInvoiceRequest, invoiceId: string): Promise<InvoiceSaveOutcome> {
    const operationType: FinancialOperationType = request.kind === 'SALES' ? 'SALES_INVOICE_POST' : 'PURCHASE_INVOICE_POST';
    let failure: unknown = null;
    let operation: PendingFinancialOperation | null = null;
    try {
        const prepared = await prepare(request, operationType, { invoiceId }, { resourceId: invoiceId });
        operation = prepared.operation;
        if (prepared.blockedByUnresolved) {
            failure = Object.assign(new Error('OPERATION_UNCERTAIN'), { code: 'OPERATION_UNCERTAIN' });
        } else {
            await send(prepared.operation, `${basePath(request.kind)}/${invoiceId}/post`, {});
        }
    } catch (error) {
        failure = error;
    }
    const status = await readStatus(request, invoiceId);
    if (status === 'POSTED') {
        if (failure && operation) {
            // Settle the ledger from server evidence; the document status already proves the posting.
            await lookupOperation(operation)
                .then(lookup => pendingFinancialOperationService.applyServerLookup(operation!.operationId, lookup))
                .catch(error => console.warn('[invoice] posting operation left for reconciliation', error));
        }
        return { status: 'POSTED', invoiceId };
    }
    if (failure && !isUncertainSubmissionError(failure) && status === 'DRAFT') {
        return {
            status: 'DRAFT_SAVED_POST_FAILED',
            invoiceId,
            message: (failure as Error).message || POST_FAILED_MESSAGE
        };
    }
    return { status: 'POST_UNCERTAIN', invoiceId };
}
