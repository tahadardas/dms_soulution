import { quantize, resolveCurrencyPolicy } from '@dms/shared';

/**
 * Preview of a corrected order's total. A line's `unitPrice` is the stored order-line price, which
 * already includes its add-ons (per unit), so add-ons are never added a second time here.
 * The server recalculates and its result is the one that is booked.
 */
export interface EditPreviewInput {
    lines: Array<{ unitPrice: number; quantity: number }>;
    discount:
        | { kind: 'NONE' }
        | { kind: 'FIXED'; value: number }
        | { kind: 'PERCENTAGE'; value: number }
        /** Rule or coupon discounts are decided by the server; the original amount is shown as an estimate. */
        | { kind: 'ESTIMATE'; originalAmount: number };
    serviceCharge: number;
    tipsAmount: number;
    originalTotal: number;
    currencyCode?: string;
}

export interface EditPreview {
    subtotal: number;
    discount: number;
    total: number;
    difference: number;
    discountEstimated: boolean;
}

export function computeEditPreview(input: EditPreviewInput): EditPreview {
    const policy = resolveCurrencyPolicy(input.currencyCode || 'USD');
    const money = (value: number) => Number(quantize(Number.isFinite(value) ? value : 0, policy));
    const subtotal = money(input.lines.reduce((sum, line) => sum + Number(line.unitPrice) * Number(line.quantity), 0));
    let discount = 0;
    switch (input.discount.kind) {
        case 'FIXED': discount = input.discount.value; break;
        case 'PERCENTAGE': discount = subtotal * (input.discount.value / 100); break;
        case 'ESTIMATE': discount = input.discount.originalAmount; break;
        default: discount = 0;
    }
    discount = money(Math.min(Math.max(0, discount), subtotal));
    const total = money(subtotal - discount + Number(input.serviceCharge || 0) + Number(input.tipsAmount || 0));
    return {
        subtotal,
        discount,
        total,
        difference: money(total - Number(input.originalTotal || 0)),
        discountEstimated: input.discount.kind === 'ESTIMATE'
    };
}
