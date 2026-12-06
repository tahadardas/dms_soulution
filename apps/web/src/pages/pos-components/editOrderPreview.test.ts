import { describe, expect, it } from 'vitest';
import { computeEditPreview } from './editOrderPreview';

const base = { serviceCharge: 0, tipsAmount: 0, currencyCode: 'USD' };

describe('edit order preview', () => {
    it('uses the stored unit price as is (add-ons are already inside it)', () => {
        const preview = computeEditPreview({ ...base, lines: [{ unitPrice: 12, quantity: 2 }], discount: { kind: 'NONE' }, originalTotal: 24 });
        expect(preview.subtotal).toBe(24);
        expect(preview.total).toBe(24);
        expect(preview.difference).toBe(0);
    });
    it('re-applies a percentage discount to the new subtotal and reports the difference', () => {
        const preview = computeEditPreview({ ...base, lines: [{ unitPrice: 50, quantity: 3 }], discount: { kind: 'PERCENTAGE', value: 10 }, originalTotal: 90 });
        expect(preview.discount).toBe(15);
        expect(preview.total).toBe(135);
        expect(preview.difference).toBe(45);
    });
    it('keeps a fixed discount but never above the subtotal', () => {
        const preview = computeEditPreview({ ...base, lines: [{ unitPrice: 5, quantity: 1 }], discount: { kind: 'FIXED', value: 20 }, originalTotal: 80 });
        expect(preview.discount).toBe(5);
        expect(preview.total).toBe(0);
    });
    it('flags rule and coupon discounts as estimates and adds service charge and tips', () => {
        const preview = computeEditPreview({ lines: [{ unitPrice: 10, quantity: 10 }], discount: { kind: 'ESTIMATE', originalAmount: 5 }, serviceCharge: 2, tipsAmount: 1, originalTotal: 50, currencyCode: 'USD' });
        expect(preview.discountEstimated).toBe(true);
        expect(preview.total).toBe(98);
    });
});
