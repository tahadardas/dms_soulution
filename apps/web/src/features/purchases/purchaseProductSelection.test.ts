import { describe, expect, it } from 'vitest';
import { filterPurchasableProducts } from './purchaseProductSelection';

describe('purchase product selection', () => {
    it('keeps raw materials and excludes finished goods and services', () => {
        const products = [
            { id: 1, name: 'طحين', sku: 'RAW-1', type: 'RAW_MATERIAL', price: 0 },
            { id: 2, name: 'شاورما', sku: 'FIN-1', type: 'FINISHED_GOOD', price: 10 },
            { id: 3, name: 'توصيل', sku: 'SRV-1', type: 'SERVICE', price: 2 }
        ];

        expect(filterPurchasableProducts(products).map(product => product.id)).toEqual([1]);
    });
});
