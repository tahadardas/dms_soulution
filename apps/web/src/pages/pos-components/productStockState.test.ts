import { describe, expect, it } from 'vitest';
import { getProductAvailability } from './productStockState';

describe('getProductAvailability', () => {
    it('marks negative inventory red and keeps it sellable when negative stock is allowed', () => {
        const state = getProductAvailability({
            type: 'FINISHED_GOOD',
            stock_quantity: -2,
            stock_status: 'OUT_OF_STOCK'
        }, true);

        expect(state.stockVisualState).toBe('negative');
        expect(state.isBlocked).toBe(false);
    });

    it.each([0, 8])('marks a non-negative balance of %s green', (stockQuantity) => {
        const state = getProductAvailability({
            type: 'FINISHED_GOOD',
            stock_quantity: stockQuantity
        }, true);

        expect(state.stockVisualState).toBe('nonnegative');
        expect(state.isBlocked).toBe(false);
    });

    it('blocks an unavailable tracked product when negative stock is disabled', () => {
        const state = getProductAvailability({
            type: 'FINISHED_GOOD',
            stock_quantity: 0
        }, false);

        expect(state.stockVisualState).toBe('blocked');
        expect(state.isBlocked).toBe(true);
    });

    it.each([
        { type: 'SERVICE', stock_quantity: -4 },
        { type: 'FINISHED_GOOD', has_recipe: true, stock_quantity: -4 }
    ])('does not show misleading stock states for services or recipe products', (product) => {
        expect(getProductAvailability(product, true).stockVisualState).toBe('neutral');
    });
});
