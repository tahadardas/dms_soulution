import React, { useEffect, useMemo, useState } from 'react';
import { Button, Modal, useConfirmDialog, useToast } from '@dms/ui';
import { Pencil, Plus, Search, Trash2 } from 'lucide-react';
import { useApi } from '../../hooks/useApi';
import { useCurrencyFormatter } from '../../hooks/useCurrencyFormatter';
import type { CartAddon, Product, ProductAddon } from '../../context/POSContext';

type ManagedProduct = { id: number; name: string; sku: string; price: number };
type ManagedAddon = ProductAddon & {
    is_active: boolean;
    products: Array<{ id: number; name: string; sku: string }>;
};

export const ProductAddonPickerModal: React.FC<{
    product: Product | null;
    addons: ProductAddon[];
    isOpen: boolean;
    onClose: () => void;
    onConfirm: (addons: CartAddon[]) => void;
}> = ({ product, addons, isOpen, onClose, onConfirm }) => {
    const { formatCurrency } = useCurrencyFormatter();
    const [quantities, setQuantities] = useState<Record<number, number>>({});

    useEffect(() => {
        if (isOpen) setQuantities({});
    }, [isOpen, product?.id]);

    const selected = addons
        .filter(addon => Number(quantities[addon.id] || 0) > 0)
        .map(addon => ({ ...addon, quantity: Number(quantities[addon.id]) }));
    const additionsTotal = selected.reduce((sum, addon) => sum + addon.price * addon.quantity, 0);

    return (
        <Modal
            isOpen={isOpen}
            onClose={onClose}
            title={`إضافات ${product?.name || ''}`}
            subtitle="اختر الإضافات المطلوبة لهذا الصنف فقط. يمكنك متابعة الطلب من دون إضافة."
            size="md"
            footer={(
                <div className="pos-addon-picker__footer">
                    <div>
                        <span>سعر الصنف بعد الإضافات</span>
                        <strong>{formatCurrency(Number(product?.price || 0) + additionsTotal)}</strong>
                    </div>
                    <Button variant="secondary" onClick={onClose}>إلغاء</Button>
                    <Button variant="primary" onClick={() => onConfirm(selected)}>
                        {selected.length ? 'إضافة الصنف مع الإضافات' : 'إضافة من دون إضافات'}
                    </Button>
                </div>
            )}
        >
            <div className="pos-addon-picker">
                {addons.map(addon => {
                    const quantity = Number(quantities[addon.id] || 0);
                    return (
                        <article key={addon.id} className={`pos-addon-choice ${quantity > 0 ? 'pos-addon-choice--selected' : ''}`}>
                            <button
                                type="button"
                                className="pos-addon-choice__main"
                                onClick={() => setQuantities(current => ({ ...current, [addon.id]: quantity > 0 ? 0 : 1 }))}
                            >
                                <span>
                                    <strong>{addon.name}</strong>
                                    {addon.description && <small>{addon.description}</small>}
                                </span>
                                <b>+ {formatCurrency(addon.price)}</b>
                            </button>
                            {quantity > 0 && (
                                <div className="pos-addon-choice__quantity">
                                    <button type="button" onClick={() => setQuantities(current => ({ ...current, [addon.id]: Math.max(0, quantity - 1) }))}>−</button>
                                    <span>{quantity}</span>
                                    <button type="button" onClick={() => setQuantities(current => ({ ...current, [addon.id]: Math.min(100, quantity + 1) }))}>+</button>
                                </div>
                            )}
                        </article>
                    );
                })}
            </div>
        </Modal>
    );
};

const emptyForm = {
    name: '',
    description: '',
    price: '',
    isActive: true,
    productIds: [] as number[]
};

export const POSAddonManagementModal: React.FC<{
    isOpen: boolean;
    onClose: () => void;
}> = ({ isOpen, onClose }) => {
    const api = useApi();
    const toast = useToast();
    const { confirm, confirmationDialog } = useConfirmDialog();
    const { formatCurrency } = useCurrencyFormatter();
    const [addons, setAddons] = useState<ManagedAddon[]>([]);
    const [products, setProducts] = useState<ManagedProduct[]>([]);
    const [loading, setLoading] = useState(false);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState('');
    const [editingId, setEditingId] = useState<number | null>(null);
    const [form, setForm] = useState(emptyForm);
    const [productSearch, setProductSearch] = useState('');

    const load = async () => {
        setLoading(true);
        setError('');
        try {
            const [addonData, productData] = await Promise.all([
                api<{ items: ManagedAddon[] }>('/pos/addons?includeInactive=true'),
                api<{ items: ManagedProduct[] }>('/pos/addons/products')
            ]);
            setAddons(addonData.items || []);
            setProducts(productData.items || []);
        } catch (loadError: any) {
            setError(loadError?.message || 'تعذر تحميل الإضافات.');
        } finally {
            setLoading(false);
        }
    };

    useEffect(() => {
        if (isOpen) void load();
    }, [isOpen]);

    const filteredProducts = useMemo(() => {
        const query = productSearch.trim().toLocaleLowerCase('ar');
        if (!query) return products;
        return products.filter(product => `${product.name} ${product.sku}`.toLocaleLowerCase('ar').includes(query));
    }, [productSearch, products]);

    const resetForm = () => {
        setEditingId(null);
        setForm(emptyForm);
        setProductSearch('');
        setError('');
    };

    const editAddon = (addon: ManagedAddon) => {
        setEditingId(addon.id);
        setForm({
            name: addon.name,
            description: addon.description || '',
            price: String(addon.price),
            isActive: addon.is_active,
            productIds: addon.products.map(product => product.id)
        });
        setProductSearch('');
        setError('');
    };

    const toggleProduct = (productId: number) => {
        setForm(current => ({
            ...current,
            productIds: current.productIds.includes(productId)
                ? current.productIds.filter(id => id !== productId)
                : [...current.productIds, productId]
        }));
    };

    const save = async () => {
        const price = Number(form.price);
        if (!form.name.trim()) {
            setError('اسم الإضافة مطلوب.');
            return;
        }
        if (!Number.isFinite(price) || price < 0) {
            setError('أدخل سعراً صحيحاً غير سالب.');
            return;
        }
        if (!form.productIds.length) {
            setError('اختر منتجاً واحداً على الأقل لتظهر الإضافة عند بيعه.');
            return;
        }
        setSaving(true);
        setError('');
        try {
            await api(editingId ? `/pos/addons/${editingId}` : '/pos/addons', {
                method: editingId ? 'PUT' : 'POST',
                body: JSON.stringify({
                    name: form.name.trim(),
                    description: form.description.trim() || null,
                    price,
                    isActive: form.isActive,
                    productIds: form.productIds
                })
            });
            toast.success(editingId ? 'تم تعديل الإضافة.' : 'تمت إضافة الإضافة السعرية.');
            resetForm();
            await load();
        } catch (saveError: any) {
            setError(saveError?.message || 'تعذر حفظ الإضافة.');
        } finally {
            setSaving(false);
        }
    };

    const remove = async (addon: ManagedAddon) => {
        if (!await confirm({
            title: 'حذف الإضافة',
            message: `هل تريد حذف الإضافة «${addon.name}»؟`,
            destructive: true
        })) return;
        try {
            const result = await api<{ archived?: boolean }>(`/pos/addons/${addon.id}`, { method: 'DELETE' });
            toast.success(result.archived ? 'تمت أرشفة الإضافة لأنها مستخدمة في طلبات سابقة.' : 'تم حذف الإضافة.');
            if (editingId === addon.id) resetForm();
            await load();
        } catch (removeError: any) {
            toast.error(removeError?.message || 'تعذر حذف الإضافة.');
        }
    };

    return (
        <>
        <Modal
            isOpen={isOpen}
            onClose={onClose}
            title="إدارة الإضافات السعرية"
            subtitle="الإضافة الواحدة يمكن ربطها بعدة منتجات، ويُحفظ سعرها داخل الطلب وقت البيع."
            size="xl"
        >
            <div className="pos-addon-manager">
                <section className="pos-addon-manager__form">
                    <div className="pos-addon-manager__form-title">
                        <Plus aria-hidden="true" />
                        <strong>{editingId ? 'تعديل الإضافة' : 'إضافة جديدة'}</strong>
                    </div>
                    <label><span>اسم الإضافة</span><input value={form.name} onChange={event => setForm(current => ({ ...current, name: event.target.value }))} placeholder="مثال: تشيدر 40 غ" /></label>
                    <label><span>السعر</span><input type="number" min="0" step="0.01" value={form.price} onChange={event => setForm(current => ({ ...current, price: event.target.value }))} placeholder="50" /></label>
                    <label className="pos-addon-manager__wide"><span>الوصف (اختياري)</span><input value={form.description} onChange={event => setForm(current => ({ ...current, description: event.target.value }))} /></label>
                    <label className="pos-addon-manager__active"><input type="checkbox" checked={form.isActive} onChange={event => setForm(current => ({ ...current, isActive: event.target.checked }))} /><span>الإضافة فعالة</span></label>
                    <div className="pos-addon-manager__products pos-addon-manager__wide">
                        <div className="pos-addon-manager__products-head">
                            <strong>المنتجات المرتبطة ({form.productIds.length})</strong>
                            <label><Search aria-hidden="true" /><input value={productSearch} onChange={event => setProductSearch(event.target.value)} placeholder="ابحث باسم المنتج أو SKU" /></label>
                        </div>
                        <div className="pos-addon-manager__product-grid">
                            {filteredProducts.map(product => (
                                <label key={product.id} className={form.productIds.includes(product.id) ? 'is-selected' : ''}>
                                    <input type="checkbox" checked={form.productIds.includes(product.id)} onChange={() => toggleProduct(product.id)} />
                                    <span><strong>{product.name}</strong><small>{product.sku}</small></span>
                                </label>
                            ))}
                        </div>
                    </div>
                    {error && <div className="pos-addon-manager__error pos-addon-manager__wide">{error}</div>}
                    <div className="pos-addon-manager__form-actions pos-addon-manager__wide">
                        {editingId && <Button variant="ghost" onClick={resetForm}>إلغاء التعديل</Button>}
                        <Button variant="primary" isLoading={saving} onClick={() => void save()}>{editingId ? 'حفظ التعديل' : 'إضافة'}</Button>
                    </div>
                </section>

                <section className="pos-addon-manager__list">
                    <table>
                        <thead><tr><th>الإضافة</th><th>السعر</th><th>المنتجات</th><th>الحالة</th><th>إجراءات</th></tr></thead>
                        <tbody>
                            {addons.map(addon => (
                                <tr key={addon.id} className={!addon.is_active ? 'is-inactive' : ''}>
                                    <td><strong>{addon.name}</strong>{addon.description && <small>{addon.description}</small>}</td>
                                    <td>{formatCurrency(addon.price)}</td>
                                    <td><span className="pos-addon-manager__product-count">{addon.products.length}</span>{addon.products.slice(0, 3).map(product => product.name).join('، ')}{addon.products.length > 3 ? '…' : ''}</td>
                                    <td>{addon.is_active ? 'فعالة' : 'مؤرشفة'}</td>
                                    <td><button type="button" onClick={() => editAddon(addon)} title="تعديل"><Pencil aria-hidden="true" /></button><button type="button" className="is-danger" onClick={() => void remove(addon)} title="حذف"><Trash2 aria-hidden="true" /></button></td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                    {!loading && !addons.length && <div className="pos-addon-manager__empty">لا توجد إضافات بعد.</div>}
                    {loading && <div className="pos-addon-manager__empty">جارٍ تحميل الإضافات…</div>}
                </section>
            </div>
        </Modal>
        {confirmationDialog}
        </>
    );
};
