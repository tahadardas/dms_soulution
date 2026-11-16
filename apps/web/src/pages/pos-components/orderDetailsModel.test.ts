import { describe, expect, it } from 'vitest';
import { getOrderFinancialRows, normalizeOrderNotes } from './orderDetailsModel';

describe('orderDetailsModel', () => {
    it('preserves Arabic order notes and ignores invalid empty values', () => {
        expect(normalizeOrderNotes([
            { content: ' بدون ثوم + صوص ' },
            { content: '' },
            null,
            'تغليف منفصل'
        ])).toEqual(['بدون ثوم + صوص', 'تغليف منفصل']);
    });

    it('uses the stored order total and shows only non-zero optional amounts', () => {
        expect(getOrderFinancialRows({
            total_before_discount: 1_500_000,
            discount_amount: 250_000,
            tax_amount: 0,
            service_charge: 50_000,
            tips_amount: 0,
            total_amount: 1_300_000
        })).toEqual([
            { key: 'subtotal', value: 1_500_000 },
            { key: 'discount', value: 250_000 },
            { key: 'service', value: 50_000 },
            { key: 'total', value: 1_300_000 }
        ]);
    });
});
