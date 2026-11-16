import { describe, expect, it } from 'vitest';
import {
    addMoney,
    allocateProportionally,
    compareMoney,
    divideMoney,
    formatMoney,
    multiplyMoney,
    percentageOfMoney,
    quantize,
    resolveCurrencyPolicy,
    subtractMoney,
    sumMoney
} from './index';

const twoDecimals = resolveCurrencyPolicy('SYP', { moneyScale: 2 });

describe('money arithmetic', () => {
    it('does not inherit IEEE-754 addition errors', () => {
        expect(addMoney('0.1', '0.2', twoDecimals)).toBe('0.30');
        expect(subtractMoney('0.3', '0.1', twoDecimals)).toBe('0.20');
    });

    it('handles percentage discounts and large totals deterministically', () => {
        expect(multiplyMoney('1250000', '0.10', twoDecimals)).toBe('125000.00');
        expect(multiplyMoney('1250000', '0.125', twoDecimals)).toBe('156250.00');
        expect(divideMoney('1', '3', twoDecimals)).toBe('0.33');
        expect(compareMoney('1250000.00', '1249999.99')).toBe(1);
        expect(formatMoney('1250000', twoDecimals, { locale: 'en-US' })).toBe('1,250,000.00 ل.س');
    });

    it('calculates fractional percentages before money quantization', () => {
        expect(percentageOfMoney('1000', '12.5', twoDecimals)).toBe('125.00');
        expect(percentageOfMoney('0.30', '10', twoDecimals)).toBe('0.03');
    });

    it('rejects invalid values and division by zero', () => {
        expect(() => quantize(Number.NaN, twoDecimals)).toThrow(RangeError);
        expect(() => divideMoney('1', '0', twoDecimals)).toThrow(RangeError);
    });
});

describe('proportional allocation', () => {
    it('uses stable largest remainders and preserves the exact total', () => {
        const allocated = allocateProportionally('0.05', ['1', '1', '1'], twoDecimals);
        expect(allocated).toEqual(['0.02', '0.02', '0.01']);
        expect(sumMoney(allocated, twoDecimals)).toBe('0.05');
    });

    it('preserves negative totals and zero allocations', () => {
        const allocated = allocateProportionally('-10.00', ['2', '1'], twoDecimals);
        expect(allocated).toEqual(['-6.67', '-3.33']);
        expect(sumMoney(allocated, twoDecimals)).toBe('-10.00');
        expect(allocateProportionally('0', ['0', '0'], twoDecimals)).toEqual(['0.00', '0.00']);
    });
});
