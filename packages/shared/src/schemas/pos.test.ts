import { describe, expect, it } from 'vitest';
import { CreatePOSOrderSchema, MergePOSOrdersBodySchema, SplitPOSOrderBodySchema } from './pos';

const baseOrder = {
    sessionId: 'session-1',
    orderType: 'TAKEAWAY',
    paymentMode: 'PAY_NOW',
    paymentMethod: 'CASH',
    items: [{ productId: 1, quantity: 2 }]
};

describe('CreatePOSOrderSchema', () => {
    it('accepts a valid takeaway cash order', () => {
        const result = CreatePOSOrderSchema.safeParse(baseOrder);
        expect(result.success).toBe(true);
    });

    it('accepts deferring POS printing until the cashier answers the print prompt', () => {
        const result = CreatePOSOrderSchema.safeParse({
            ...baseOrder,
            printNow: false,
            printTypes: ['RECEIPT', 'KOT']
        });

        expect(result.success).toBe(true);
    });

    it('rejects credit payment without customerId', () => {
        const result = CreatePOSOrderSchema.safeParse({
            ...baseOrder,
            paymentMethod: 'CREDIT'
        });

        expect(result.success).toBe(false);
        expect(result.success === false ? result.error.issues[0].path : []).toContain('customerId');
    });

    it('rejects delivery orders without required delivery details', () => {
        const result = CreatePOSOrderSchema.safeParse({
            ...baseOrder,
            orderType: 'DELIVERY'
        });

        expect(result.success).toBe(false);
        const fields = result.success === false ? result.error.issues.map(issue => issue.path.join('.')) : [];
        expect(fields).toContain('deliveryAddress');
        expect(fields).toContain('deliveryPhone');
        expect(fields).toContain('deliveryPersonName');
    });

    it('rejects negative discount, service charge, and tips', () => {
        const result = CreatePOSOrderSchema.safeParse({
            ...baseOrder,
            discountAmount: -1,
            serviceCharge: -1,
            tipsAmount: -1
        });

        expect(result.success).toBe(false);
    });

    it('rejects oversized carts before they reach SQLite or the LAN', () => {
        const result = CreatePOSOrderSchema.safeParse({
            ...baseOrder,
            items: Array.from({ length: 201 }, (_, index) => ({ productId: index + 1, quantity: 1 }))
        });

        expect(result.success).toBe(false);
        expect(result.success === false ? result.error.issues[0].path : []).toContain('items');
    });
});

describe('POS bill operation schemas', () => {
    it('accepts a fractional item split and rejects non-positive quantities', () => {
        expect(SplitPOSOrderBodySchema.safeParse({
            lines: [{ orderLineId: 12, quantity: 0.5 }],
            reason: 'تقسيم بين الضيوف'
        }).success).toBe(true);
        expect(SplitPOSOrderBodySchema.safeParse({
            lines: [{ orderLineId: 12, quantity: 0 }]
        }).success).toBe(false);
    });

    it('rejects duplicated merge sources and merging a bill into itself', () => {
        expect(MergePOSOrdersBodySchema.safeParse({
            targetOrderId: 'order-a',
            sourceOrderIds: ['order-b']
        }).success).toBe(true);
        expect(MergePOSOrdersBodySchema.safeParse({
            targetOrderId: 'order-a',
            sourceOrderIds: ['order-b', 'order-b']
        }).success).toBe(false);
        expect(MergePOSOrdersBodySchema.safeParse({
            targetOrderId: 'order-a',
            sourceOrderIds: ['order-a']
        }).success).toBe(false);
    });
});
