import { describe, expect, it } from 'vitest';
import { CreatePOSOrderSchema } from './pos';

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
});
