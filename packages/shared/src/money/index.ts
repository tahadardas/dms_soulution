import Decimal from 'decimal.js';

export type MoneyInput = Decimal.Value;
export type MoneyString = string;
export type MoneyRoundingMode = 'HALF_UP' | 'HALF_EVEN' | 'DOWN' | 'UP';

export interface CurrencyPolicy {
    code: string;
    displaySymbol: string;
    moneyScale: number;
    quantityScale: number;
    rounding: MoneyRoundingMode;
}

const MoneyDecimal = Decimal.clone({
    precision: 40,
    rounding: Decimal.ROUND_HALF_UP,
    toExpNeg: -30,
    toExpPos: 40
});

/**
 * Existing DMS databases store monetary values as SQLite REAL and historically
 * allow fractional values. Two decimal places therefore preserve compatibility;
 * deployments that require another smallest unit must pass an explicit policy.
 */
export const DEFAULT_CURRENCY_POLICY: CurrencyPolicy = Object.freeze({
    code: 'SYP',
    displaySymbol: 'ل.س',
    moneyScale: 2,
    quantityScale: 3,
    rounding: 'HALF_UP'
});

const KNOWN_POLICIES: Readonly<Record<string, CurrencyPolicy>> = Object.freeze({
    SYP: DEFAULT_CURRENCY_POLICY,
    USD: Object.freeze({
        code: 'USD',
        displaySymbol: '$',
        moneyScale: 2,
        quantityScale: 3,
        rounding: 'HALF_UP'
    })
});

const assertScale = (scale: number): number => {
    if (!Number.isInteger(scale) || scale < 0 || scale > 6) {
        throw new RangeError('Money scale must be an integer between 0 and 6.');
    }
    return scale;
};

const roundingMode = (mode: MoneyRoundingMode): Decimal.Rounding => ({
    HALF_UP: Decimal.ROUND_HALF_UP,
    HALF_EVEN: Decimal.ROUND_HALF_EVEN,
    DOWN: Decimal.ROUND_DOWN,
    UP: Decimal.ROUND_UP
})[mode] as Decimal.Rounding;

const decimal = (value: MoneyInput): Decimal => {
    if (typeof value === 'number' && !Number.isFinite(value)) {
        throw new RangeError('Money value must be finite.');
    }
    try {
        const parsed = new MoneyDecimal(typeof value === 'number' ? String(value) : value);
        if (!parsed.isFinite()) throw new RangeError('Money value must be finite.');
        return parsed;
    } catch (error) {
        if (error instanceof RangeError) throw error;
        throw new RangeError('Money value is invalid.');
    }
};

export const resolveCurrencyPolicy = (
    currencyCode = DEFAULT_CURRENCY_POLICY.code,
    overrides: Partial<Omit<CurrencyPolicy, 'code'>> = {}
): CurrencyPolicy => {
    const code = String(currencyCode || DEFAULT_CURRENCY_POLICY.code).trim().toUpperCase();
    const known = KNOWN_POLICIES[code] || { ...DEFAULT_CURRENCY_POLICY, code, displaySymbol: code };
    return {
        ...known,
        ...overrides,
        code,
        moneyScale: assertScale(overrides.moneyScale ?? known.moneyScale),
        quantityScale: assertScale(overrides.quantityScale ?? known.quantityScale)
    };
};

export const parseMoney = (value: MoneyInput): MoneyString => decimal(value).toString();

export const quantize = (
    value: MoneyInput,
    policy: CurrencyPolicy = DEFAULT_CURRENCY_POLICY
): MoneyString => decimal(value).toDecimalPlaces(
    assertScale(policy.moneyScale),
    roundingMode(policy.rounding)
).toFixed(policy.moneyScale);

export const addMoney = (
    left: MoneyInput,
    right: MoneyInput,
    policy: CurrencyPolicy = DEFAULT_CURRENCY_POLICY
): MoneyString => quantize(decimal(left).plus(decimal(right)), policy);

export const subtractMoney = (
    left: MoneyInput,
    right: MoneyInput,
    policy: CurrencyPolicy = DEFAULT_CURRENCY_POLICY
): MoneyString => quantize(decimal(left).minus(decimal(right)), policy);

export const multiplyMoney = (
    left: MoneyInput,
    right: MoneyInput,
    policy: CurrencyPolicy = DEFAULT_CURRENCY_POLICY
): MoneyString => quantize(decimal(left).times(decimal(right)), policy);

export const percentageOfMoney = (
    value: MoneyInput,
    percentage: MoneyInput,
    policy: CurrencyPolicy = DEFAULT_CURRENCY_POLICY
): MoneyString => quantize(decimal(value).times(decimal(percentage)).dividedBy(100), policy);

export const divideMoney = (
    dividend: MoneyInput,
    divisor: MoneyInput,
    policy: CurrencyPolicy = DEFAULT_CURRENCY_POLICY
): MoneyString => {
    const denominator = decimal(divisor);
    if (denominator.isZero()) throw new RangeError('Cannot divide money by zero.');
    return quantize(decimal(dividend).dividedBy(denominator), policy);
};

export const compareMoney = (left: MoneyInput, right: MoneyInput): -1 | 0 | 1 => {
    const compared = decimal(left).comparedTo(decimal(right));
    return compared < 0 ? -1 : compared > 0 ? 1 : 0;
};

export const sumMoney = (
    values: readonly MoneyInput[],
    policy: CurrencyPolicy = DEFAULT_CURRENCY_POLICY
): MoneyString => quantize(values.reduce<Decimal>((sum, value) => sum.plus(decimal(value)), new MoneyDecimal(0)), policy);

/**
 * Deterministic largest-remainder allocation. The returned values always add
 * up to the quantized input total; equal remainders are resolved by line order.
 */
export const allocateProportionally = (
    total: MoneyInput,
    weights: readonly MoneyInput[],
    policy: CurrencyPolicy = DEFAULT_CURRENCY_POLICY
): MoneyString[] => {
    if (weights.length === 0) return [];
    const scale = assertScale(policy.moneyScale);
    const factor = new MoneyDecimal(10).pow(scale);
    const totalUnits = decimal(quantize(total, policy)).times(factor).toDecimalPlaces(0, Decimal.ROUND_HALF_UP);
    const sign = totalUnits.isNegative() ? -1 : 1;
    const targetUnits = totalUnits.abs();
    const normalizedWeights = weights.map((value) => {
        const parsed = decimal(value);
        if (parsed.isNegative()) throw new RangeError('Allocation weights cannot be negative.');
        return parsed;
    });
    const weightTotal = normalizedWeights.reduce<Decimal>((sum, value) => sum.plus(value), new MoneyDecimal(0));

    if (weightTotal.isZero()) {
        if (!targetUnits.isZero()) throw new RangeError('A non-zero amount requires at least one positive allocation weight.');
        return normalizedWeights.map(() => quantize(0, policy));
    }

    const allocations = normalizedWeights.map((weight, index) => {
        const exact = targetUnits.times(weight).dividedBy(weightTotal);
        const units = exact.floor();
        return { index, units, remainder: exact.minus(units) };
    });
    const distributed = allocations.reduce<Decimal>((sum, item) => sum.plus(item.units), new MoneyDecimal(0));
    const leftover = targetUnits.minus(distributed).toNumber();
    const ranked = [...allocations].sort((left, right) => {
        const remainderOrder = right.remainder.comparedTo(left.remainder);
        return remainderOrder !== 0 ? remainderOrder : left.index - right.index;
    });
    for (let index = 0; index < leftover; index += 1) {
        ranked[index].units = ranked[index].units.plus(1);
    }

    return allocations.map((item) => item.units
        .times(sign)
        .dividedBy(factor)
        .toFixed(scale));
};

export interface FormatMoneyOptions {
    locale?: string;
    showCurrency?: boolean;
    useCurrencyCode?: boolean;
}

export const formatMoney = (
    value: MoneyInput,
    policy: CurrencyPolicy = DEFAULT_CURRENCY_POLICY,
    options: FormatMoneyOptions = {}
): string => {
    const amount = Number(quantize(value, policy));
    const locale = options.locale || 'ar-SY';
    const formatted = new Intl.NumberFormat(locale, {
        minimumFractionDigits: policy.moneyScale,
        maximumFractionDigits: policy.moneyScale,
        useGrouping: true
    }).format(amount);
    if (options.showCurrency === false) return formatted;
    const label = options.useCurrencyCode ? policy.code : policy.displaySymbol;
    return `${formatted} ${label}`.trim();
};
