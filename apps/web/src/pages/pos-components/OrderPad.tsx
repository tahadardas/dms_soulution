import { memo, useEffect, useRef, useState } from 'react';
import {
    DragDropProvider,
    DragOverlay,
    type DragEndEvent,
    type DragOverEvent,
    type DragStartEvent
} from '@dnd-kit/react';
import { useSortable } from '@dnd-kit/react/sortable';
import { useToast } from '@dms/ui';
import { useTranslation } from 'react-i18next';
import { useApi } from '../../hooks/useApi';
import { ProductCategoryTabs } from './ProductCategoryTabs';
import { Product } from '../../context/POSContext';
import { useDMSHotkey } from '../../shortcuts/DMSShortcutProvider';
import { AlertCircle, Search, X } from 'lucide-react';
import type { TFunction } from 'i18next';
import { getProductAvailability } from './productStockState';
import { moveProductBefore } from './productReorder';

const PAGE_SIZE = 24;

type ProductCategory = {
    id: number;
    name: string;
    color?: string | null;
    is_active?: boolean | number | null;
};

const highlightMatch = (text: string, query: string) => {
    if (!query) return text;
    const lowerText = text.toLowerCase();
    const lowerQuery = query.toLowerCase();
    const index = lowerText.indexOf(lowerQuery);
    if (index === -1) return text;
    return (
        <>
            {text.slice(0, index)}
            <mark className="pos-highlight">{text.slice(index, index + query.length)}</mark>
            {text.slice(index + query.length)}
        </>
    );
};

const ProductTile = memo(({
    product,
    search,
    inCart,
    allowNegativeStock,
    formatCurrency,
    onAdd,
    canReorder,
    reorderDisabled,
    reorderIndex,
    t
}: {
    product: Product;
    search: string;
    inCart: boolean;
    allowNegativeStock: boolean;
    formatCurrency: (value: number) => string;
    onAdd: (product: Product) => void;
    canReorder: boolean;
    reorderDisabled: boolean;
    reorderIndex: number;
    t: TFunction;
}) => {
    const {
        ref: sortableRef,
        handleRef,
        isDragging,
        isDropTarget
    } = useSortable({
        id: product.id,
        index: reorderIndex,
        group: 'pos-products',
        data: { productId: product.id, productName: product.name },
        disabled: !canReorder || reorderDisabled
    });
    const {
        isStockTrackedProduct,
        stockQuantity,
        isOutOfStock,
        isLowStock,
        isBlocked,
        stockVisualState
    } = getProductAvailability(product, allowNegativeStock);
    const hasStatusBadge = allowNegativeStock
        ? isStockTrackedProduct
        : (isOutOfStock || isLowStock);
    const formattedStockQuantity = new Intl.NumberFormat(undefined, { maximumFractionDigits: 4 })
        .format(stockQuantity);
    const stockStateText = stockVisualState === 'negative'
        ? t('inventory.negativeStockBalance', { quantity: formattedStockQuantity })
        : stockVisualState === 'nonnegative'
            ? t('inventory.availableStockBalance', { quantity: formattedStockQuantity })
            : undefined;

    return (
        <div
            ref={sortableRef}
            data-pos-product-id={product.id}
            className={`pos-product-tile-shell ${isDragging ? 'pos-product-tile-shell--dragging' : ''} ${isDropTarget ? 'pos-product-tile-shell--drop-target' : ''}`}
        >
            {canReorder && (
                <button
                    ref={handleRef}
                    type="button"
                    className="pos-product-tile__drag-handle"
                    disabled={reorderDisabled}
                    onClick={(event) => event.stopPropagation()}
                    aria-pressed={isDragging}
                    aria-label={t('pos.reorderProduct', { name: product.name })}
                    title={t('pos.reorderProduct', { name: product.name })}
                >
                    <span />
                    <span />
                </button>
            )}
            <button
                type="button"
                className={`pos-product-tile ${isBlocked ? 'pos-product-tile--disabled' : ''} ${inCart ? 'pos-product-tile--in-cart' : ''} ${stockVisualState === 'negative' ? 'pos-product-tile--negative-stock' : ''} ${stockVisualState === 'nonnegative' ? 'pos-product-tile--nonnegative-stock' : ''}`}
                onClick={() => onAdd(product)}
                disabled={isBlocked}
                data-stock-state={stockVisualState}
                title={stockStateText}
            >
                {/* Three rows in normal flow: status (stock badge + in-cart marker), name, price. */}
                <div className="pos-product-tile__body">
                    {(hasStatusBadge || inCart) && (
                        <div className="pos-product-tile__status">
                            {isOutOfStock && !allowNegativeStock && (
                                <span className="pos-product-tile__badge pos-product-tile__badge--danger">
                                    {t('inventory.outOfStock', 'غير متوفر')}
                                </span>
                            )}
                            {allowNegativeStock && isStockTrackedProduct && (
                                <span className={`pos-product-tile__badge ${stockVisualState === 'negative' ? 'pos-product-tile__badge--danger' : 'pos-product-tile__badge--success'}`}>
                                    {stockVisualState === 'negative'
                                        ? t('inventory.negativeStockBadge', { quantity: formattedStockQuantity })
                                        : t('inventory.availableStockBadge', { quantity: formattedStockQuantity })}
                                </span>
                            )}
                            {isLowStock && !allowNegativeStock && (
                                <span className="pos-product-tile__badge pos-product-tile__badge--warning">
                                    {t('inventory.lowStockBadge', 'مخزون منخفض')}
                                </span>
                            )}
                            {inCart && <span className="pos-product-tile__in-cart-badge" aria-hidden="true" />}
                        </div>
                    )}
                    <span className="pos-product-tile__name">{highlightMatch(product.name, search)}</span>
                    <span className="pos-product-tile__price">{formatCurrency(product.price)}</span>
                </div>
            </button>
        </div>
    );
});

export const OrderPad = ({
    onAdd,
    formatCurrency,
    cartProductIds,
    inventoryRevision = 0,
    canReorderProducts = false
}: {
    onAdd: (p: Product) => void;
    formatCurrency: (value: number) => string;
    cartProductIds?: Set<number>;
    inventoryRevision?: number;
    canReorderProducts?: boolean;
}) => {
    const api = useApi();
    const toast = useToast();
    const { t } = useTranslation();
    const [products, setProducts] = useState<Product[]>([]);
    const [search, setSearch] = useState('');
    const [debouncedSearch, setDebouncedSearch] = useState('');
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState('');
    const [page, setPage] = useState(1);
    const [total, setTotal] = useState(0);
    const [categories, setCategories] = useState<ProductCategory[]>([]);
    const [selectedCategoryId, setSelectedCategoryId] = useState<number | null>(null);
    const [categoriesLoading, setCategoriesLoading] = useState(true);
    const [retryKey, setRetryKey] = useState(0);
    const [draggingProductId, setDraggingProductId] = useState<number | null>(null);
    const [dropTargetProductId, setDropTargetProductId] = useState<number | null>(null);
    const [reorderSaving, setReorderSaving] = useState(false);
    const reorderInFlightRef = useRef(false);
    const searchRef = useRef<HTMLInputElement>(null);
    const gridRef = useRef<HTMLDivElement>(null);
    const loadMoreRef = useRef<HTMLDivElement>(null);
    const loadedInventoryRevisionRef = useRef(inventoryRevision);

    useDMSHotkey('pos.focusSearch', () => searchRef.current?.focus(), {}, []);

    useDMSHotkey('pos.category', (e) => {
        const index = parseInt(e.key) - 1;
        if (categories[index]) {
            setSelectedCategoryId(categories[index].id);
        }
    }, {}, [categories]);

    useEffect(() => {
        const timer = setTimeout(() => setDebouncedSearch(search.trim()), 300);
        return () => clearTimeout(timer);
    }, [search]);

    useEffect(() => {
        setPage(1);
        setProducts([]);
        setTotal(0);
    }, [debouncedSearch, selectedCategoryId]);

    useEffect(() => {
        const controller = new AbortController();
        const loadCategories = async () => {
            setCategoriesLoading(true);
            try {
                const data = await api<{ items: ProductCategory[] }>('/pos/categories', { signal: controller.signal });
                if (controller.signal.aborted) return;
                const activeCategories = (data.items || []).filter(category => category.is_active !== false && category.is_active !== 0);
                setCategories(activeCategories);
                setSelectedCategoryId(currentCategoryId => {
                    if (currentCategoryId && activeCategories.some(category => category.id === currentCategoryId)) {
                        return currentCategoryId;
                    }
                    return null;
                });
            } catch (err: any) {
                if (controller.signal.aborted || err?.name === 'AbortError') return;
                console.error('Failed to load categories:', err);
                setCategories([]);
                setSelectedCategoryId(null);
            } finally {
                if (!controller.signal.aborted) setCategoriesLoading(false);
            }
        };
        void loadCategories();
        return () => controller.abort();
    }, [api]);

    const [inventorySettings, setInventorySettings] = useState<any>({});

    useEffect(() => {
        let mounted = true;
        api<any>('/settings/inventory')
            .then(data => { if (mounted && data) setInventorySettings(data); })
            .catch(() => {});
        return () => { mounted = false; };
    }, [api]);

    useEffect(() => {
        const controller = new AbortController();

        const loadProducts = async () => {
            if (categoriesLoading) return;
            setLoading(true);
            setError('');
            try {
                const isInventoryRefresh = loadedInventoryRevisionRef.current !== inventoryRevision;
                const requestedPage = isInventoryRefresh ? 1 : page;
                const requestedPageSize = isInventoryRefresh ? Math.max(PAGE_SIZE, page * PAGE_SIZE) : PAGE_SIZE;
                const categoryParam = selectedCategoryId !== null ? `&categoryId=${selectedCategoryId}` : '';
                const effectiveSearch = debouncedSearch.length >= 2 ? debouncedSearch : '';
                const sanitizedSearch = effectiveSearch.replace(/[*\-"'()]/g, ' ').trim();
                const data = await api<{ items: Product[]; total: number }>(
                    `/pos/products?search=${encodeURIComponent(sanitizedSearch)}&page=${requestedPage}&pageSize=${requestedPageSize}${categoryParam}`, { signal: controller.signal }
                );
                if (controller.signal.aborted) return;
                setProducts(previousProducts => {
                    if (isInventoryRefresh || page === 1) return data.items || [];
                    const productsById = new Map(previousProducts.map(product => [product.id, product]));
                    (data.items || []).forEach(product => productsById.set(product.id, product));
                    return Array.from(productsById.values());
                });
                setTotal(data.total || 0);
                loadedInventoryRevisionRef.current = inventoryRevision;
            } catch (err: any) {
                if (controller.signal.aborted || err?.name === 'AbortError') return;
                if (!controller.signal.aborted && err?.name !== 'AbortError') setError(err?.message || t('errors.pos.loadProductsFailed'));
            } finally {
                if (!controller.signal.aborted) setLoading(false);
            }
        };
        loadProducts();
        return () => {
            controller.abort();
        };
    }, [api, categoriesLoading, debouncedSearch, inventoryRevision, page, selectedCategoryId, t, retryKey]);

    const canLoadMore = products.length < total;

    const resetReorderGesture = () => {
        setDraggingProductId(null);
        setDropTargetProductId(null);
    };

    const commitReorder = async (productId: number, targetProductId: number) => {
        if (!canReorderProducts || reorderInFlightRef.current) return;
        if (!Number.isInteger(productId) || productId === targetProductId) return;

        const previousProducts = products;
        const nextProducts = moveProductBefore(previousProducts, productId, targetProductId);
        if (nextProducts.every((product, index) => product.id === previousProducts[index]?.id)) return;
        reorderInFlightRef.current = true;
        setProducts(nextProducts);
        setReorderSaving(true);
        try {
            await api('/pos/products/order', {
                method: 'PUT',
                body: JSON.stringify({ productId, targetProductId })
            });
        } catch {
            setProducts(previousProducts);
            toast.error(t('errors.pos.reorderFailed', 'تعذر حفظ ترتيب المنتجات. تحقق من صلاحية تعديل المنتجات ثم أعد المحاولة.'));
        } finally {
            reorderInFlightRef.current = false;
            setReorderSaving(false);
        }
    };

    const handleReorderStart = (event: DragStartEvent) => {
        const productId = Number(event.operation.source?.id);
        if (!canReorderProducts || reorderSaving || !Number.isInteger(productId)) return;
        setDraggingProductId(productId);
        setDropTargetProductId(productId);
    };

    const handleReorderOver = (event: DragOverEvent) => {
        const targetProductId = Number(event.operation.target?.id);
        if (!Number.isInteger(targetProductId)) return;
        setDropTargetProductId(targetProductId);
    };

    const handleReorderEnd = (event: DragEndEvent) => {
        const sourceProductId = Number(event.operation.source?.id);
        const targetProductId = Number(event.operation.target?.id);
        resetReorderGesture();
        if (!event.canceled && Number.isInteger(sourceProductId) && Number.isInteger(targetProductId) && sourceProductId !== targetProductId) {
            void commitReorder(sourceProductId, targetProductId);
        }
    };

    useEffect(() => {
        const target = loadMoreRef.current;
        if (!target || !canLoadMore || loading) return;
        const observer = new IntersectionObserver((entries) => {
            if (entries.some(entry => entry.isIntersecting)) {
                observer.disconnect();
                setPage(previousPage => previousPage + 1);
            }
        }, {
            root: gridRef.current,
            rootMargin: '160px 0px'
        });
        observer.observe(target);
        return () => observer.disconnect();
    }, [canLoadMore, loading]);

    return (
        <div className="pos-products">
            <div className="pos-products__search">
                <Search className="pos-products__search-icon" aria-hidden="true" />
                <input
                    ref={searchRef}
                    className="pos-products__search-input"
                    aria-label={t('pos.productSearchLabel')}
                    placeholder={t('pos.productSearchPlaceholder') + ' (/)'}
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                />
                {search && (
                    <button type="button" className="pos-products__search-clear" aria-label={t('common.clear')} onClick={() => setSearch('')}>
                        <X aria-hidden="true" />
                    </button>
                )}
            </div>

            <ProductCategoryTabs
                categories={categories}
                selectedCategoryId={selectedCategoryId}
                onChange={setSelectedCategoryId}
                isLoading={categoriesLoading}
            />

            {debouncedSearch.length > 0 && debouncedSearch.length < 2 && (
                <div className="pos-products__hint">{t('pos.searchMinHint')}</div>
            )}

            {error && (
                <div className="pos-products__error">
                    <AlertCircle aria-hidden="true" />
                    <span className="pos-products__error-text">{error}</span>
                    <button type="button" className="pos-products__retry-btn" onClick={() => setRetryKey(k => k + 1)}>
                        {t('common.retry', 'Retry')}
                    </button>
                </div>
            )}

            <DragDropProvider
                onDragStart={handleReorderStart}
                onDragOver={handleReorderOver}
                onDragEnd={handleReorderEnd}
            >
            <div ref={gridRef} className={`pos-products__grid ${loading && products.length === 0 ? 'pos-products__grid--loading' : ''}`}>
                {loading && products.length === 0 && (
                    <>
                        {Array.from({ length: 8 }).map((_, i) => (
                            <div key={`skeleton-${i}`} className="pos-product-skeleton">
                                <div className="pos-product-skeleton__name" />
                                <div className="pos-product-skeleton__price" />
                            </div>
                        ))}
                    </>
                )}

                {!loading && products.length === 0 && !error && (
                    <div className="pos-products__empty">
                        <Search aria-hidden="true" />
                        <span className="pos-products__empty-title">
                            {debouncedSearch.length >= 2
                                ? t('pos.noProductsMatch', 'No products match')
                                : selectedCategoryId === null
                                    ? t('pos.noProductsAvailable', 'No products available')
                                    : t('pos.noProductsInCategory', 'No products in this category')}
                        </span>
                        <span className="pos-products__empty-text">
                            {debouncedSearch.length >= 2
                                ? t('pos.noProductsMatchHint', 'Try a different search term')
                                : selectedCategoryId === null
                                    ? t('pos.noProductsAvailableHint', 'Add or activate a product to show it here')
                                    : t('pos.noProductsInCategoryHint', 'Select a different category or add products')}
                        </span>
                    </div>
                )}

                {products.map((product, index) => (
                    <ProductTile
                        key={product.id}
                        product={product}
                        search={debouncedSearch}
                        inCart={cartProductIds?.has(product.id) ?? false}
                        allowNegativeStock={inventorySettings.allowNegativeStock === true}
                        formatCurrency={formatCurrency}
                        onAdd={onAdd}
                        canReorder={canReorderProducts}
                        reorderDisabled={reorderSaving}
                        reorderIndex={index}
                        t={t}
                    />
                ))}

                {canLoadMore && (
                    <div ref={loadMoreRef} className="pos-products__load-more">
                        <span>{t('pos.productsVisible', { shown: products.length, total })}</span>
                        <button type="button" className="pos-products__retry-btn" onClick={() => setPage(p => p + 1)} disabled={loading}>
                            {loading ? t('pos.loadingMore') : t('common.loadMore', 'Load More')}
                        </button>
                    </div>
                )}
            </div>
            <DragOverlay className="pos-product-drag-overlay" dropAnimation={{ duration: 180, easing: 'ease-out' }}>
                {draggingProductId !== null
                    ? (() => {
                        const product = products.find(item => item.id === draggingProductId);
                        return product ? (
                            <div className="pos-product-drag-preview" dir="auto">
                                <span>{product.name}</span>
                                <strong dir="ltr">{formatCurrency(product.price)}</strong>
                            </div>
                        ) : null;
                    })()
                    : null}
            </DragOverlay>
            <span className="pos-products__reorder-status" role="status" aria-live="polite">
                {draggingProductId !== null && dropTargetProductId !== null
                    ? t('pos.reorderStatus', {
                        product: products.find(item => item.id === draggingProductId)?.name ?? '',
                        target: products.find(item => item.id === dropTargetProductId)?.name ?? ''
                    })
                    : ''}
            </span>
            </DragDropProvider>
        </div>
    );
};
