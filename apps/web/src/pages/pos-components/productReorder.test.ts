import { describe, expect, it } from 'vitest';
import { moveProductBefore } from './productReorder';

describe('moveProductBefore', () => {
    const products = [{ id: 1 }, { id: 2 }, { id: 3 }, { id: 4 }];

    it('moves a later product before an earlier target', () => {
        expect(moveProductBefore(products, 4, 2).map(product => product.id)).toEqual([1, 4, 2, 3]);
    });

    it('moves an earlier product before a later target', () => {
        expect(moveProductBefore(products, 1, 4).map(product => product.id)).toEqual([2, 3, 1, 4]);
    });

    it('does not mutate the source list and ignores invalid targets', () => {
        expect(moveProductBefore(products, 1, 99)).toEqual(products);
        expect(products.map(product => product.id)).toEqual([1, 2, 3, 4]);
    });
});
