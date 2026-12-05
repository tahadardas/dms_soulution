import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { pendingFinancialOperationService } from './pendingFinancialOperationService';
import {
    PREVIOUS_ATTEMPT_CONFIRMED_MESSAGE,
    submitFinancialOperation,
    type TrackedSubmission
} from './trackedOperationService';

const BASE = 'http://127.0.0.1:4780/api';

/**
 * A server that applies each operation id once, like the API does, and a network that can drop the
 * answer after the effect is already committed, or drop the request before it arrives.
 */
function fakeServer() {
    const committed = new Map<string, { type: string; branchId: number; body: Record<string, unknown> }>();
    const posts: Array<{ path: string; body: Record<string, unknown> }> = [];
    const network = { loseResponses: 0, dropRequests: 0, lookupDown: false, branchId: 1 };
    let nextType = '';
    const json = (status: number, data: unknown) => new Response(JSON.stringify(data), {
        status,
        headers: { 'Content-Type': 'application/json' }
    });
    const fetchStub = vi.fn(async (input: unknown, init?: RequestInit) => {
        const url = new URL(String(input));
        const path = url.pathname.replace(/^\/api/, '');
        if ((init?.method || 'GET') === 'GET') {
            if (network.lookupDown) throw new TypeError('Failed to fetch');
            const [, , type, id] = path.split('/');
            const hit = committed.get(id);
            if (!hit) return json(200, { status: 'NOT_FOUND' });
            return json(200, {
                status: 'COMMITTED', operationId: id, operationType: type,
                installationId: 'inst-1', databaseEpoch: 'epoch-1', branchId: hit.branchId, result: { success: true, id: `record-${id}` }
            });
        }
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        posts.push({ path, body });
        if (network.dropRequests > 0) {
            network.dropRequests -= 1;
            throw new TypeError('Failed to fetch');
        }
        const id = String(body.clientOperationUuid);
        if (!committed.has(id)) committed.set(id, { type: nextType, branchId: network.branchId, body });
        if (network.loseResponses > 0) {
            network.loseResponses -= 1;
            throw new TypeError('Failed to fetch');
        }
        return json(200, { success: true, id: `record-${id}` });
    });
    return {
        committed, posts, network, fetchStub,
        expect(type: string) { nextType = type; }
    };
}

const storage = (entries: Record<string, string>) => {
    const map = new Map(Object.entries(entries));
    return {
        getItem: (k: string) => map.get(k) ?? null,
        setItem: (k: string, v: string) => { map.set(k, v); },
        removeItem: (k: string) => { map.delete(k); }
    };
};

const money = { account_id: 3, amount: 50, date: '2026-12-05', payment_method: 'CASH' };

const CASES: Array<{ path: string; submission: TrackedSubmission; changed: Record<string, unknown> }> = [
    {
        path: '/sales-invoices/inv-1/payments',
        submission: { operationType: 'SALES_INVOICE_PAYMENT', resourceId: 'inv-1', branchId: 1, payload: { invoiceId: 'inv-1', ...money } },
        changed: { amount: 60 }
    },
    {
        path: '/sales-invoices/inv-2/return',
        submission: { operationType: 'SALES_INVOICE_RETURN', resourceId: 'inv-2', branchId: 1, payload: { invoiceId: 'inv-2', reason: 'تالف' } },
        changed: { reason: 'سبب آخر' }
    },
    {
        path: '/purchase-invoices/inv-3/return',
        submission: { operationType: 'PURCHASE_INVOICE_RETURN', resourceId: 'inv-3', branchId: 1, payload: { invoiceId: 'inv-3', reason: 'تالف' } },
        changed: { reason: 'سبب آخر' }
    },
    {
        path: '/suppliers/7/payments',
        submission: { operationType: 'SUPPLIER_PAYMENT', resourceId: '7', branchId: 1, payload: { supplier_id: 7, branch_id: 1, ...money } },
        changed: { amount: 60 }
    },
    {
        path: '/accounting/entries/je-1/post',
        submission: { operationType: 'JOURNAL_POST', resourceId: 'je-1', branchId: 1, payload: { entryId: 'je-1' } },
        changed: {}
    },
    {
        path: '/inventory/settle',
        submission: { operationType: 'INVENTORY_SETTLE', resourceId: '9', branchId: 1, payload: { product_id: 9, branch_id: 1, actualQuantity: 4, reason: 'جرد' } },
        changed: { actualQuantity: 5 }
    },
    {
        path: '/customers/5/receipts',
        submission: { operationType: 'CUSTOMER_RECEIPT', resourceId: '5', branchId: 1, payload: { customer_id: 5, branch_id: 1, ...money } },
        changed: { amount: 60 }
    },
    {
        path: '/delivery-couriers/4/pay-commission',
        submission: { operationType: 'COURIER_COMMISSION_PAY', resourceId: '4', branchId: undefined, payload: { courierId: 4 } },
        changed: {}
    },
    {
        path: '/inventory/waste',
        submission: { operationType: 'INVENTORY_WASTE', resourceId: '9', branchId: undefined, payload: { productId: 9, quantity: 2, reasonCode: 'DAMAGED', reason: 'تلف' } },
        changed: { quantity: 3 }
    },
    {
        path: '/accounting/opening-balances',
        submission: { operationType: 'OPENING_BALANCE_POST', resourceId: 'opening-balances', branchId: undefined, payload: { date: '2026-01-01T00:00:00.000Z', lines: [{ account_id: 3, debit: 500, credit: 0 }] } },
        changed: { date: '2026-01-02T00:00:00.000Z' }
    }
];

describe('lost responses on tracked money and stock posts', () => {
    let server: ReturnType<typeof fakeServer>;

    beforeEach(() => {
        pendingFinancialOperationService.enableMemoryStoreForTest(true);
        server = fakeServer();
        vi.stubGlobal('fetch', server.fetchStub);
        vi.stubGlobal('localStorage', storage({
            'dms-app-config': JSON.stringify({ apiUrl: BASE }),
            'dms-outbox-installation-map': JSON.stringify({ [BASE]: 'inst-1' }),
            'dms-outbox-epoch-map': JSON.stringify({ [BASE]: 'epoch-1' })
        }));
        vi.stubGlobal('sessionStorage', storage({
            'dms-auth': JSON.stringify({ user: { id: 1, branch_id: 1 }, accessToken: 'token' })
        }));
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    });

    afterEach(() => {
        pendingFinancialOperationService.enableMemoryStoreForTest(false);
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    });

    it.each([0, 1])('hands back the created record when %i responses were lost', async loseResponses => {
        server.expect('OPENING_BALANCE_POST');
        server.network.loseResponses = loseResponses;
        const outcome = await submitFinancialOperation(CASES[CASES.length - 1].submission);
        const [id] = [...server.committed.keys()];
        expect(outcome).toEqual({ status: 'CONFIRMED', result: { success: true, id: `record-${id}` } });
    });

    describe.each(CASES)('$submission.operationType', ({ path, submission, changed }) => {
        beforeEach(() => server.expect(submission.operationType));

        it('confirms by lookup when only the response was lost', async () => {
            server.network.loseResponses = 1;
            await expect(submitFinancialOperation(submission)).resolves.toMatchObject({ status: 'CONFIRMED' });
            expect(server.posts.map(p => p.path)).toEqual([path]);
            expect(server.committed.size).toBe(1);
        });

        it('replays under the same operation id when the retry follows an unconfirmed attempt', async () => {
            server.network.loseResponses = 1;
            server.network.lookupDown = true;
            await expect(submitFinancialOperation(submission)).rejects.toMatchObject({ code: 'OPERATION_UNCERTAIN' });
            server.network.lookupDown = false;

            await expect(submitFinancialOperation(submission)).resolves.toMatchObject({ status: 'CONFIRMED' });
            expect(server.posts).toHaveLength(2);
            expect(server.posts[1].body.clientOperationUuid).toBe(server.posts[0].body.clientOperationUuid);
            expect(server.committed.size).toBe(1);
        });

        it('does not send again when background reconciliation already confirmed the unconfirmed attempt', async () => {
            server.network.loseResponses = 1;
            server.network.lookupDown = true;
            await expect(submitFinancialOperation(submission)).rejects.toMatchObject({ code: 'OPERATION_UNCERTAIN' });
            const [id] = [...server.committed.keys()];
            await pendingFinancialOperationService.applyServerLookup(id, {
                status: 'COMMITTED', operationId: id, operationType: submission.operationType,
                installationId: 'inst-1', databaseEpoch: 'epoch-1', branchId: 1
            });

            await expect(submitFinancialOperation(submission))
                .resolves.toEqual({ status: 'PREVIOUS_CONFIRMED', message: PREVIOUS_ATTEMPT_CONFIRMED_MESSAGE });
            expect(server.posts).toHaveLength(1);
        });

        it.runIf(Object.keys(changed).length > 0)('settles an unconfirmed attempt before accepting an edited one', async () => {
            server.network.dropRequests = 1;
            server.network.lookupDown = true;
            await expect(submitFinancialOperation(submission)).rejects.toMatchObject({ code: 'OPERATION_UNCERTAIN' });
            server.network.lookupDown = false;

            const edited = { ...submission, payload: { ...submission.payload, ...changed } };
            await expect(submitFinancialOperation(edited)).resolves.toMatchObject({ status: 'PREVIOUS_CONFIRMED' });
            // The original request is what reaches the server, under its own id; the edit is not sent.
            expect(server.posts[1].body).toEqual(server.posts[0].body);
            expect(server.committed.size).toBe(1);
        });
    });
});
