import { describe, expect, it } from 'vitest';
import {
    parseStockSettlement,
    requiresLargeStockSettlementConfirmation
} from './stockSettlementModel';

describe('stock settlement model', () => {
    it('keeps an empty actual quantity invalid instead of coercing it to zero', () => {
        expect(parseStockSettlement(15, '')).toBeNull();
        expect(parseStockSettlement(15, '   ')).toBeNull();
    });

    it('calculates the actual difference without changing the registered quantity', () => {
        expect(parseStockSettlement(15, '12.5')).toEqual({
            registeredQuantity: 15,
            actualQuantity: 12.5,
            difference: -2.5
        });
    });

    it('requires confirmation for materially large adjustments', () => {
        expect(requiresLargeStockSettlementConfirmation(parseStockSettlement(20, '9')!)).toBe(true);
        expect(requiresLargeStockSettlementConfirmation(parseStockSettlement(20, '19')!)).toBe(false);
    });
});
