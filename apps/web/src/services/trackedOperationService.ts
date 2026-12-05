/**
 * One-shot money and stock actions on an existing record (payments, returns, journal posting, stock
 * settlement). A lost response is settled by lookup or replayed under the same operation id, so the
 * action is applied at most once.
 */
import {
    pendingFinancialOperationService,
    isUncertainSubmissionError,
    type FinancialOperationType,
    type PendingFinancialOperation
} from './pendingFinancialOperationService';
import {
    lookupTrackedOperation,
    prepareTrackedOperation,
    sendTrackedOperation
} from './financialSubmissionSteps';

const ENDPOINTS = {
    SALES_INVOICE_PAYMENT: payload => `/sales-invoices/${payload.invoiceId}/payments`,
    SALES_INVOICE_RETURN: payload => `/sales-invoices/${payload.invoiceId}/return`,
    PURCHASE_INVOICE_RETURN: payload => `/purchase-invoices/${payload.invoiceId}/return`,
    SUPPLIER_PAYMENT: payload => `/suppliers/${payload.supplier_id}/payments`,
    JOURNAL_POST: payload => `/accounting/entries/${payload.entryId}/post`,
    INVENTORY_SETTLE: () => '/inventory/settle',
    CUSTOMER_RECEIPT: payload => `/customers/${payload.customer_id}/receipts`,
    COURIER_COMMISSION_PAY: payload => `/delivery-couriers/${payload.courierId}/pay-commission`,
    INVENTORY_WASTE: () => '/inventory/waste',
    OPENING_BALANCE_POST: () => '/accounting/opening-balances'
} satisfies Partial<Record<FinancialOperationType, (payload: Record<string, unknown>) => string>>;

export const UNCONFIRMED_MESSAGE = 'لم يتم تأكيد نتيجة العملية. أعد المحاولة للتحقق منها دون تنفيذها مرتين.';
export const PREVIOUS_ATTEMPT_CONFIRMED_MESSAGE = 'تم تأكيد تنفيذ المحاولة السابقة، ولم يُرسل الطلب الجديد. راجع السجل قبل تنفيذ عملية أخرى.';

export interface TrackedSubmission {
    operationType: keyof typeof ENDPOINTS;
    /** The record acted on. Only one action of a type can be unconfirmed per record. */
    resourceId: string;
    /** Branch the server books the action under: null for no branch, undefined for the user's own. */
    branchId: number | null | undefined;
    /** Request body. It also carries whatever the endpoint path is built from. */
    payload: Record<string, unknown>;
}

export type TrackedOutcome =
    /** `result` is the server's answer, whether it arrived directly or through the status lookup. */
    | { status: 'CONFIRMED'; result: unknown }
    /** An earlier unconfirmed attempt turned out to be applied; this submission was not sent. */
    | { status: 'PREVIOUS_CONFIRMED'; message: string };

/** Attempts reported to the user as unconfirmed, which background reconciliation may settle later. */
const reportedUnconfirmed = new Map<string, string>();

const unconfirmed = () => Object.assign(new Error(UNCONFIRMED_MESSAGE), { code: 'OPERATION_UNCERTAIN' });

const previousConfirmed: TrackedOutcome = { status: 'PREVIOUS_CONFIRMED', message: PREVIOUS_ATTEMPT_CONFIRMED_MESSAGE };

/** Returns the result once the server shows the operation as applied, else null. An unreachable server proves nothing. */
async function confirmByLookup(operation: PendingFinancialOperation): Promise<{ result: unknown } | null> {
    try {
        const lookup = await lookupTrackedOperation(operation);
        if (lookup.status !== 'COMMITTED') return null;
        await pendingFinancialOperationService.applyServerLookup(operation.operationId, lookup);
        return { result: lookup.result };
    } catch (error) {
        console.warn('[financial] operation could not be confirmed yet', error);
        return null;
    }
}

async function dispatch(operation: PendingFinancialOperation, payload: Record<string, unknown>, key: string): Promise<unknown> {
    const path = ENDPOINTS[operation.operationType as keyof typeof ENDPOINTS](payload);
    try {
        return await sendTrackedOperation(operation, path, payload);
    } catch (error) {
        if (!isUncertainSubmissionError(error)) throw error;
        const confirmed = await confirmByLookup(operation);
        if (confirmed) return confirmed.result;
        reportedUnconfirmed.set(key, operation.operationId);
        throw unconfirmed();
    }
}

export async function submitFinancialOperation(submission: TrackedSubmission): Promise<TrackedOutcome> {
    const { operationType, resourceId, payload } = submission;
    const key = `${operationType}:${resourceId}`;

    const reportedId = reportedUnconfirmed.get(key);
    if (reportedId) {
        const reported = await pendingFinancialOperationService.getById(reportedId);
        if (reported?.status === 'COMMITTED') {
            reportedUnconfirmed.delete(key);
            return previousConfirmed;
        }
    }

    const { operation, blockedByUnresolved } = await prepareTrackedOperation(
        operationType, payload, submission.branchId === null ? 0 : submission.branchId, { resourceId }
    );
    if (!blockedByUnresolved) {
        const result = await dispatch(operation, payload, key);
        reportedUnconfirmed.delete(key);
        return { status: 'CONFIRMED', result };
    }

    // The submission was edited while an earlier one is unconfirmed: settle that one first.
    if (operation.status !== 'UNCERTAIN') throw unconfirmed();
    if (!(await confirmByLookup(operation))) await dispatch(operation, operation.payload, key);
    reportedUnconfirmed.delete(key);
    return previousConfirmed;
}
