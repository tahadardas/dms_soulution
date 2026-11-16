import type { Product } from '../../types/products';

export const PURCHASE_PRODUCT_TYPE = 'RAW_MATERIAL' as const;

export const filterPurchasableProducts = (products: Product[]): Product[] => (
    products.filter(product => String(product.type).toUpperCase() === PURCHASE_PRODUCT_TYPE)
);
