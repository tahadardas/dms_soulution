import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useApi } from '../../hooks/useApi';
import { ProductCategoryTabs } from './ProductCategoryTabs';
import { Product } from '../../context/POSContext';
import { useKey } from 'react-use';
import { useRef } from 'react';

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

const getImageUrl = (product: Product): string | null => {
    const img = (product as any).image_url;
    if (!img) return null;
    if (img.startsWith('http') || img.startsWith('/')) return img;
    return `/uploads/products/${img}`;
};

export const OrderPad = ({
    onAdd,
    formatCurrency
}: {
    onAdd: (p: Product) => void;
    formatCurrency: (value: number) => string;
}) => {
    const api = useApi();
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
    const [cartProductIds] = useState<Set<number>>(new Set());
    const searchRef = useRef<HTMLInputElement>(null);

    useKey('/', (e) => {
        if (document.activeElement?.tagName !== 'INPUT' && document.activeElement?.tagName !== 'TEXTAREA') {
            e.preventDefault();
            searchRef.current?.focus();
        }
    });

    useKey((e) => e.altKey && e.key >= '1' && e.key <= '9', (e) => {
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
    }, [debouncedSearch, selectedCategoryId]);

    useEffect(() => {
        const loadCategories = async () => {
            setCategoriesLoading(true);
            try {
                const data = await api<{ items: ProductCategory[] }>('/inventory/categories');
                const activeCategories = (data.items || []).filter(category => category.is_active !== false && category.is_active !== 0);
                setCategories(activeCategories);
                setSelectedCategoryId(currentCategoryId => {
                    if (currentCategoryId && activeCategories.some(category => category.id === currentCategoryId)) {
                        return currentCategoryId;
                    }
                    return activeCategories[0]?.id ?? null;
                });
            } catch (err: any) {
                console.error('Failed to load categories:', err);
                setCategories([]);
                setSelectedCategoryId(null);
            } finally {
                setCategoriesLoading(false);
            }
        };
        loadCategories();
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
        const loadProducts = async () => {
            if (categoriesLoading) return;
            if (categories.length > 0 && selectedCategoryId === null) {
                setProducts([]);
                setTotal(0);
                return;
            }
            if (debouncedSearch.length === 1) {
                setProducts([]);
                setTotal(0);
                return;
            }
            setLoading(true);
            setError('');
            try {
                const categoryParam = selectedCategoryId !== null ? `&categoryId=${selectedCategoryId}` : '';
                const sanitizedSearch = debouncedSearch.replace(/[*\-"'()]/g, ' ').trim();
                const data = await api<{ items: Product[]; total: number }>(
                    `/pos/products?search=${encodeURIComponent(sanitizedSearch)}&page=${page}&pageSize=${PAGE_SIZE}${categoryParam}`
                );
                setProducts(prev => (page === 1 ? data.items : [...prev, ...data.items]));
                setTotal(data.total || 0);
            } catch (err: any) {
                setError(err?.message || t('errors.pos.loadProductsFailed'));
            } finally {
                setLoading(false);
            }
        };
        loadProducts();
    }, [api, categories.length, categoriesLoading, debouncedSearch, page, selectedCategoryId, t]);

    const canLoadMore = products.length < total;

    return (
        <div className="pos-products">
            <div className="pos-products__search">
                <svg className="pos-products__search-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                    <circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/>
                </svg>
                <input
                    ref={searchRef}
                    className="pos-products__search-input"
                    placeholder={t('pos.productSearchPlaceholder') + ' (/)'}
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                />
                {search && (
                    <button className="pos-products__search-clear" onClick={() => setSearch('')}>
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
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
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>
                    <span className="pos-products__error-text">{error}</span>
                    <button className="pos-products__retry-btn" onClick={() => setPage(p => p + (p > 1 ? 0 : 1))}>
                        {t('common.retry', 'Retry')}
                    </button>
                </div>
            )}

            <div className={`pos-products__grid ${loading && products.length === 0 ? 'pos-products__grid--loading' : ''}`}>
                {loading && products.length === 0 && (
                    <>
                        {Array.from({ length: 8 }).map((_, i) => (
                            <div key={`skeleton-${i}`} className="pos-product-skeleton">
                                <div className="pos-product-skeleton__img" />
                                <div className="pos-product-skeleton__name" />
                                <div className="pos-product-skeleton__price" />
                            </div>
                        ))}
                    </>
                )}

                {!loading && products.length === 0 && !error && (
                    <div className="pos-products__empty">
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
                        <span className="pos-products__empty-title">
                            {debouncedSearch.length >= 2
                                ? t('pos.noProductsMatch', 'No products match')
                                : t('pos.noProductsInCategory', 'No products in this category')}
                        </span>
                        <span className="pos-products__empty-text">
                            {debouncedSearch.length >= 2
                                ? t('pos.noProductsMatchHint', 'Try a different search term')
                                : t('pos.noProductsInCategoryHint', 'Select a different category or add products')}
                        </span>
                    </div>
                )}

                {products.map((product) => {
                    const isOutOfStock = product.stock_status === 'OUT_OF_STOCK' || (product.stock_quantity != null && product.stock_quantity <= 0);
                    const isLowStock = !isOutOfStock && (
                        product.min_stock_warning === true ||
                        (product.stock_quantity != null && product.min_stock_level != null && product.stock_quantity <= product.min_stock_level)
                    );
                    const isRecipe = product.type === 'RECIPE' || product.type === 'COMBO';
                    const imageUrl = getImageUrl(product);
                    const inCart = cartProductIds.has(product.id);

                    return (
                        <button
                            key={product.id}
                            className={`pos-product-tile ${isOutOfStock ? 'pos-product-tile--disabled' : ''} ${inCart ? 'pos-product-tile--in-cart' : ''}`}
                            onClick={() => onAdd(product)}
                            disabled={isOutOfStock && !inventorySettings.allowNegativeStock}
                        >
                            <div className="pos-product-tile__image">
                                {imageUrl ? (
                                    <img
                                        src={imageUrl}
                                        alt={product.name}
                                        loading="lazy"
                                        onError={(e) => {
                                            (e.target as HTMLImageElement).style.display = 'none';
                                            (e.target as HTMLImageElement).nextElementSibling?.classList.remove('pos-product-tile__img-fallback--hidden');
                                        }}
                                    />
                                ) : null}
                                <div className={`pos-product-tile__img-fallback ${imageUrl ? 'pos-product-tile__img-fallback--hidden' : ''}`}>
                                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><path d="M21 15l-5-5L5 21"/></svg>
                                </div>
                            </div>
                            <div className="pos-product-tile__body">
                                <span className="pos-product-tile__name">{highlightMatch(product.name, debouncedSearch)}</span>
                                {product.description && (
                                    <span className="pos-product-tile__description">{highlightMatch(product.description, debouncedSearch)}</span>
                                )}
                                <span className="pos-product-tile__price">{formatCurrency(product.price)}</span>
                            </div>
                            {isRecipe && (
                                <span className="pos-product-tile__badge">
                                    {product.type === 'COMBO' ? t('pos.type.combo', 'Combo') : t('pos.type.recipe', 'Recipe')}
                                </span>
                            )}
                            {isOutOfStock && (
                                <span className="pos-product-tile__badge" style={{ background: 'var(--pos-danger-light)', color: 'var(--pos-danger)' }}>
                                    {t('inventory.outOfStock', 'غير متوفر')}
                                </span>
                            )}
                            {isLowStock && (
                                <span className="pos-product-tile__badge" style={{ background: 'var(--pos-warning-light)', color: 'var(--pos-warning)' }}>
                                    {t('inventory.lowStockBadge', 'مخزون منخفض')}
                                </span>
                            )}
                            {inCart && (
                                <span className="pos-product-tile__in-cart-badge" />
                            )}
                        </button>
                    );
                })}

                {canLoadMore && (
                    <div className="pos-products__empty" style={{ gridColumn: '1 / -1', padding: '16px' }}>
                        <button className="pos-products__retry-btn" onClick={() => setPage(p => p + 1)} disabled={loading}>
                            {loading ? t('common.loading', 'Loading...') : t('common.loadMore', 'Load More')}
                        </button>
                    </div>
                )}
            </div>
        </div>
    );
};
