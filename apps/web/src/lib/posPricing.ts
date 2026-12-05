import {
    addMoney,
    compareMoney,
    multiplyMoney,
    percentageOfMoney,
    quantize,
    resolveCurrencyPolicy,
    subtractMoney,
    type CurrencyPolicy
} from '@dms/shared';

export interface POSAddonPriceInput {
    price?: number;
    quantity?: number;
}

export interface POSCartItemPriceInput {
    price?: number;
    quantity?: number;
    addons?: readonly POSAddonPriceInput[];
}

export interface POSDiscountInput {
    amount?: number;
    type?: 'PERCENTAGE' | 'FIXED';
}

export interface CartTotalsInput {
    items: readonly POSCartItemPriceInput[];
    discount?: POSDiscountInput | null;
    serviceCharge?: number;
    tipsAmount?: number;
    currencyCode?: string;
    currencyPolicy?: CurrencyPolicy;
}

export interface CartTotalsResult {
    subtotal: number;
    discountAmount: number;
    serviceCharge: number;
    tipsAmount: number;
    finalTotal: number;
    itemCount: number;
}

const finiteNonNegative = (value: unknown): number => {
    const numeric = Number(value ?? 0);
    if (!Number.isFinite(numeric) || numeric <= 0) return 0;
    return numeric;
};

/**
 * Single authoritative unit price calculation for a POS cart line, including selected add-ons.
 */
export function getCartItemUnitPrice(item: POSCartItemPriceInput): number {
    const basePrice = finiteNonNegative(item.price);
    const addonsTotal = Array.isArray(item.addons)
        ? item.addons.reduce(
            (sum, addon) => sum + finiteNonNegative(addon.price) * finiteNonNegative(addon.quantity),
            0
        )
        : 0;
    return basePrice + addonsTotal;
}

/**
 * Shared POS cart totals calculation used across CartPanel, mobile summary bar, custom widgets,
 * and pre-submit preview checks. Matches server-side clamping and Decimal.js money quantization.
 */
export function calculateCartTotals(input: CartTotalsInput): CartTotalsResult {
    const policy = input.currencyPolicy ?? resolveCurrencyPolicy(input.currencyCode);

    let subtotalStr = quantize(0, policy);
    let itemCount = 0;

    for (const item of input.items) {
        const qty = finiteNonNegative(item.quantity);
        if (qty <= 0) continue;
        itemCount += qty;
        const unitPrice = getCartItemUnitPrice(item);
        const lineTotal = multiplyMoney(unitPrice, qty, policy);
        subtotalStr = addMoney(subtotalStr, lineTotal, policy);
    }

    const rawDiscountAmount = finiteNonNegative(input.discount?.amount);
    const discountType = input.discount?.type === 'FIXED' ? 'FIXED' : 'PERCENTAGE';

    let discountStr = quantize(0, policy);
    if (rawDiscountAmount > 0 && compareMoney(subtotalStr, 0) > 0) {
        discountStr = discountType === 'PERCENTAGE'
            ? percentageOfMoney(subtotalStr, rawDiscountAmount, policy)
            : quantize(rawDiscountAmount, policy);
        if (compareMoney(discountStr, subtotalStr) > 0) {
            discountStr = subtotalStr;
        }
    }

    const serviceStr = quantize(finiteNonNegative(input.serviceCharge), policy);
    const tipsStr = quantize(finiteNonNegative(input.tipsAmount), policy);

    const netAfterDiscount = subtractMoney(subtotalStr, discountStr, policy);
    const withService = addMoney(netAfterDiscount, serviceStr, policy);
    const finalTotalStr = addMoney(withService, tipsStr, policy);

    return {
        subtotal: Number(subtotalStr),
        discountAmount: Number(discountStr),
        serviceCharge: Number(serviceStr),
        tipsAmount: Number(tipsStr),
        finalTotal: Number(finalTotalStr),
        itemCount: Number(itemCount.toFixed(3))
    };
}

export interface ServerTotalComparison {
    status: 'MATCHED' | 'MISMATCHED' | 'UNVERIFIABLE';
    mismatched: boolean;
    previewTotal: number;
    serverTotal: number;
    difference: number;
}

/** One minor unit of the order currency: the largest gap rounding alone can explain. */
export function currencyComparisonTolerance(policy: CurrencyPolicy): number {
    return 10 ** -policy.moneyScale;
}

export function compareServerPreviewTotal(
    previewTotal: number,
    rawServerTotal: unknown,
    policy?: CurrencyPolicy
): ServerTotalComparison {
    const missing = rawServerTotal === null
        || rawServerTotal === undefined
        || (typeof rawServerTotal === 'string' && rawServerTotal.trim() === '');
    const serverTotal = missing ? Number.NaN : Number(rawServerTotal);
    if (!policy || !Number.isFinite(serverTotal) || !Number.isFinite(previewTotal)) {
        return { status: 'UNVERIFIABLE', mismatched: false, previewTotal: Number(previewTotal) || 0, serverTotal: 0, difference: 0 };
    }
    const difference = Math.abs(serverTotal - previewTotal);
    const mismatched = difference - currencyComparisonTolerance(policy) > 1e-9;
    return {
        status: mismatched ? 'MISMATCHED' : 'MATCHED',
        mismatched,
        previewTotal,
        serverTotal,
        difference
    };
}
