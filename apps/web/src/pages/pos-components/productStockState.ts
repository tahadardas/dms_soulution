export interface StockAwareProduct {
    type?: string;
    has_recipe?: boolean;
    stock_quantity?: number | null;
    stock_status?: 'IN_STOCK' | 'LOW_STOCK' | 'OUT_OF_STOCK';
    min_stock_warning?: boolean;
    min_stock_level?: number | null;
}

export type ProductStockVisualState = 'neutral' | 'blocked' | 'negative' | 'nonnegative';

export const getProductAvailability = (
    product: StockAwareProduct,
    allowNegativeStock: boolean
) => {
    const isRecipe = product.has_recipe === true;
    const isStockTrackedProduct = !isRecipe && product.type !== 'SERVICE';
    const stockQuantity = Number(product.stock_quantity ?? 0);
    const isOutOfStock = isStockTrackedProduct && (
        product.stock_status === 'OUT_OF_STOCK' || stockQuantity <= 0
    );
    const isLowStock = isStockTrackedProduct && !isOutOfStock && (
        product.min_stock_warning === true ||
        (product.min_stock_level != null && stockQuantity <= product.min_stock_level)
    );
    const isBlocked = isOutOfStock && !allowNegativeStock;

    let stockVisualState: ProductStockVisualState = 'neutral';
    if (isStockTrackedProduct) {
        if (allowNegativeStock) {
            stockVisualState = stockQuantity < 0 ? 'negative' : 'nonnegative';
        } else if (isBlocked) {
            stockVisualState = 'blocked';
        }
    }

    return {
        isRecipe,
        isStockTrackedProduct,
        stockQuantity,
        isOutOfStock,
        isLowStock,
        isBlocked,
        stockVisualState
    };
};
