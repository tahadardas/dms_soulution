import { resolveCurrencyPolicy } from '@dms/shared';
import { describe, expect, it } from 'vitest';
import {
    calculateCartTotals,
    compareServerPreviewTotal,
    getCartItemUnitPrice
} from './posPricing';

describe('posPricing (FIN-01)', () => {
    it('calculates unit price including add-on quantities cleanly', () => {
        expect(getCartItemUnitPrice({
            price: 100,
            addons: [
                { price: 15, quantity: 2 },
                { price: 10, quantity: 1 }
            ]
        })).toBe(140);

        expect(getCartItemUnitPrice({
            price: -50,
            addons: [{ price: 25, quantity: -1 }]
        })).toBe(0);
    });

    it('matches backend decimal calculation across subtotal, percentage discount, service charge, and tips', () => {
        const result = calculateCartTotals({
            items: [
                {
                    price: 19.99,
                    quantity: 2,
                    addons: [{ price: 2.5, quantity: 1 }]
                },
                {
                    price: 5.5,
                    quantity: 3
                }
            ],
            discount: { type: 'PERCENTAGE', amount: 15 },
            serviceCharge: 4.25,
            tipsAmount: 3.1,
            currencyCode: 'USD'
        });

        // (22.49 * 2 = 44.98) + (5.50 * 3 = 16.50) = 61.48 subtotal
        // 15% of 61.48 = 9.222 -> 9.22 USD quantized
        // 61.48 - 9.22 = 52.26 + 4.25 + 3.10 = 59.61
        expect(result.subtotal).toBe(61.48);
        expect(result.discountAmount).toBe(9.22);
        expect(result.serviceCharge).toBe(4.25);
        expect(result.tipsAmount).toBe(3.1);
        expect(result.finalTotal).toBe(59.61);
        expect(result.itemCount).toBe(5);
    });

    it('clamps fixed discount to subtotal and computes SYP policy totals', () => {
        const result = calculateCartTotals({
            items: [{ price: 25000, quantity: 2 }],
            discount: { type: 'FIXED', amount: 80000 },
            serviceCharge: 2000,
            tipsAmount: 500,
            currencyCode: 'SYP'
        });

        expect(result.subtotal).toBe(50000);
        expect(result.discountAmount).toBe(50000);
        expect(result.finalTotal).toBe(2500);
    });

    it('separates matched, mismatched and unverifiable server totals using the currency policy', () => {
        const policy = resolveCurrencyPolicy('SYP');
        expect(compareServerPreviewTotal(59.61, 59.61, policy)).toMatchObject({ status: 'MATCHED', mismatched: false });
        expect(compareServerPreviewTotal(59.61, 59.615, policy).status).toBe('MATCHED');

        const diff = compareServerPreviewTotal(100, 105.5, policy);
        expect(diff).toMatchObject({ status: 'MISMATCHED', serverTotal: 105.5, difference: 5.5 });

        // A coarser currency tolerates a coarser rounding gap, and no wider one.
        const whole = resolveCurrencyPolicy('XXX', { moneyScale: 0 });
        expect(compareServerPreviewTotal(100, 100.5, whole).status).toBe('MATCHED');
        expect(compareServerPreviewTotal(100, 102, whole).status).toBe('MISMATCHED');

        expect(compareServerPreviewTotal(100, null, policy).status).toBe('UNVERIFIABLE');
        expect(compareServerPreviewTotal(100, 'abc', policy).status).toBe('UNVERIFIABLE');
        expect(compareServerPreviewTotal(100, 100).status).toBe('UNVERIFIABLE');
    });
});
