import { pendingFinancialOperationService, type PendingFinancialOperation } from './pendingFinancialOperationService';
import type { ServerOperationLookup } from './financialStateEngine';

export type OrderEditCheckOutcome =
    | { outcome: 'COMMITTED'; result: any }
    | { outcome: 'REJECTED'; errorCode?: string }
    // The server has no answer yet (or could not be reached): the operation stays unresolved.
    | { outcome: 'UNRESOLVED'; reason: 'NOT_FOUND' | 'UNAVAILABLE' | 'PENDING' };

type ApiCaller = <T>(path: string, options?: RequestInit) => Promise<T>;

/**
 * Asks the server what happened to an earlier edit attempt, using the ORIGINAL operation id.
 * Never sends the edit again, so it can never create a second replacement order. NOT_FOUND alone is
 * not proof that nothing was executed, so it leaves the operation untouched.
 */
export async function checkOrderEditResult(api: ApiCaller, operationId: string): Promise<OrderEditCheckOutcome> {
    let lookup: ServerOperationLookup | null = null;
    try {
        lookup = await api<ServerOperationLookup>(`/operations/POS_ORDER_EDIT/${encodeURIComponent(operationId)}`);
    } catch (err: any) {
        return { outcome: 'UNRESOLVED', reason: Number(err?.status) === 404 ? 'NOT_FOUND' : 'UNAVAILABLE' };
    }
    if (lookup?.status === 'COMMITTED' && lookup.result) {
        try {
            await pendingFinancialOperationService.applyServerLookup(operationId, lookup);
        } catch {
            return { outcome: 'UNRESOLVED', reason: 'UNAVAILABLE' };
        }
        return { outcome: 'COMMITTED', result: lookup.result };
    }
    if (lookup?.status === 'REJECTED') {
        try {
            await pendingFinancialOperationService.applyServerLookup(operationId, lookup);
        } catch {
            return { outcome: 'UNRESOLVED', reason: 'UNAVAILABLE' };
        }
        return { outcome: 'REJECTED', errorCode: lookup.errorCode };
    }
    return { outcome: 'UNRESOLVED', reason: lookup?.status === 'NOT_FOUND' ? 'NOT_FOUND' : 'PENDING' };
}

/** The unresolved edit attempt (if any) of this order, found again after the app was restarted. */
export async function findUnresolvedOrderEdit(orderId: string): Promise<PendingFinancialOperation | null> {
    const unresolved = await pendingFinancialOperationService.listUnresolved();
    const matches = unresolved
        .filter(op => op.operationType === 'POS_ORDER_EDIT' && op.status === 'UNCERTAIN'
            && String((op.payload as any)?.orderId || '') === orderId)
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    return matches[0] ?? null;
}
