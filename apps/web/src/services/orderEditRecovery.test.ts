import { beforeEach, describe, expect, it, vi } from 'vitest';
import { checkOrderEditResult } from './orderEditRecovery';
import { pendingFinancialOperationService } from './pendingFinancialOperationService';
import { resolvePrintPolicy, toPrintIntents } from './printPolicy';

describe('checkOrderEditResult', () => {
    beforeEach(() => vi.restoreAllMocks());

    it('never settles on NOT_FOUND or a network failure', async () => {
        const apply = vi.spyOn(pendingFinancialOperationService, 'applyServerLookup');
        const notFound = await checkOrderEditResult((async () => { throw Object.assign(new Error('x'), { status: 404 }); }) as any, 'op-1');
        expect(notFound).toEqual({ outcome: 'UNRESOLVED', reason: 'NOT_FOUND' });
        const down = await checkOrderEditResult((async () => { throw new Error('network'); }) as any, 'op-1');
        expect(down).toEqual({ outcome: 'UNRESOLVED', reason: 'UNAVAILABLE' });
        expect(apply).not.toHaveBeenCalled();
    });

    it('returns the committed replacement from the original operation id', async () => {
        const apply = vi.spyOn(pendingFinancialOperationService, 'applyServerLookup').mockResolvedValue(null);
        const api = vi.fn(async () => ({ status: 'COMMITTED', result: { replacementOrderId: 'r1' } })) as any;
        const outcome = await checkOrderEditResult(api, 'op-9');
        expect(api).toHaveBeenCalledWith('/operations/POS_ORDER_EDIT/op-9');
        expect(outcome).toEqual({ outcome: 'COMMITTED', result: { replacementOrderId: 'r1' } });
        expect(apply).toHaveBeenCalledOnce();
    });

    it('reports a rejection without re-running anything', async () => {
        vi.spyOn(pendingFinancialOperationService, 'applyServerLookup').mockResolvedValue(null);
        const outcome = await checkOrderEditResult((async () => ({ status: 'REJECTED', errorCode: 'CONFLICT' })) as any, 'op-2');
        expect(outcome).toEqual({ outcome: 'REJECTED', errorCode: 'CONFLICT' });
    });
});

describe('print policy', () => {
    it('keeps receipt and kitchen independent', () => {
        const policy = resolvePrintPolicy({ receiptAfterSale: 'ASK', kitchenPrintMode: 'AUTO' });
        expect(toPrintIntents(policy, false)).toEqual({ receiptIntent: 'NONE', kitchenIntent: 'PRINT' });
        expect(toPrintIntents(policy, true)).toEqual({ receiptIntent: 'PRINT', kitchenIntent: 'PRINT' });
        expect(toPrintIntents(resolvePrintPolicy({ receiptAfterSale: 'NONE', kitchenPrintMode: 'NONE' }), true))
            .toEqual({ receiptIntent: 'NONE', kitchenIntent: 'NONE' });
        expect(resolvePrintPolicy({ autoPrintReceipt: true, autoPrintKOT: true })).toEqual({ receipt: 'AUTO', kitchen: 'AUTO' });
    });
});
