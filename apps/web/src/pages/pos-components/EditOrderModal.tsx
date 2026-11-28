import React, { useEffect, useMemo, useState } from 'react';
import { Button, Input, Modal, useToast } from '@dms/ui';
import { useApi } from '../../hooks/useApi';
import { useCurrencyFormatter } from '../../hooks/useCurrencyFormatter';
import type { OrderDetail } from '../../types/orders';

interface EditableLine {
    key: string;
    productId: number;
    name: string;
    unitPrice: number;
    quantity: number;
    note?: string;
    addons: Array<{ addonId: number; quantity: number }>;
}

interface ProductHit {
    id: number;
    name: string;
    price: number;
}

interface EditOrderModalProps {
    order: OrderDetail & { edit?: { editable: boolean; remainingSeconds: number; windowMinutes: number; reason: string | null } };
    onClose: () => void;
    onSaved: (result: any) => void;
}

const formatRemaining = (seconds: number) => {
    const safe = Math.max(0, seconds);
    return `${String(Math.floor(safe / 60)).padStart(2, '0')}:${String(safe % 60).padStart(2, '0')}`;
};

// Corrects an order during the first minutes after it was created (the server enforces the window).
export const EditOrderModal: React.FC<EditOrderModalProps> = ({ order, onClose, onSaved }) => {
    const api = useApi();
    const toast = useToast();
    const { formatCurrency } = useCurrencyFormatter();
    const [lines, setLines] = useState<EditableLine[]>(() => (order.lines || []).map(line => ({
        key: `line-${line.id}`,
        productId: Number(line.product_id),
        name: line.product_name,
        unitPrice: Number(line.unit_price),
        quantity: Number(line.quantity),
        note: line.notes || undefined,
        addons: (line.addons || [])
            .filter(addon => addon.addon_id !== null && addon.addon_id !== undefined)
            .map(addon => ({ addonId: Number(addon.addon_id), quantity: Number(addon.quantity) }))
    })));
    const [remaining, setRemaining] = useState(Number(order.edit?.remainingSeconds || 0));
    const [query, setQuery] = useState('');
    const [hits, setHits] = useState<ProductHit[]>([]);
    const [saving, setSaving] = useState(false);

    useEffect(() => {
        const timer = window.setInterval(() => setRemaining(previous => Math.max(0, previous - 1)), 1000);
        return () => window.clearInterval(timer);
    }, []);

    useEffect(() => {
        const term = query.trim();
        if (term.length < 2) {
            setHits([]);
            return undefined;
        }
        let cancelled = false;
        const handle = window.setTimeout(async () => {
            try {
                const result = await api<{ items: ProductHit[] }>(`/pos/products?search=${encodeURIComponent(term)}&pageSize=8`);
                if (!cancelled) setHits(result.items || []);
            } catch {
                if (!cancelled) setHits([]);
            }
        }, 250);
        return () => {
            cancelled = true;
            window.clearTimeout(handle);
        };
    }, [api, query]);

    const subtotal = useMemo(
        () => lines.reduce((total, line) => total + line.unitPrice * line.quantity, 0),
        [lines]
    );
    const expired = remaining <= 0;

    const changeQuantity = (key: string, delta: number) => setLines(previous => previous
        .map(line => (line.key === key ? { ...line, quantity: Math.max(1, line.quantity + delta) } : line)));
    const removeLine = (key: string) => setLines(previous => previous.filter(line => line.key !== key));
    const addProduct = (product: ProductHit) => {
        setLines(previous => {
            const existing = previous.find(line => line.productId === Number(product.id) && line.addons.length === 0 && !line.note);
            if (existing) {
                return previous.map(line => (line.key === existing.key ? { ...line, quantity: line.quantity + 1 } : line));
            }
            return [...previous, {
                key: `new-${product.id}-${previous.length}`,
                productId: Number(product.id),
                name: product.name,
                unitPrice: Number(product.price),
                quantity: 1,
                addons: []
            }];
        });
        setQuery('');
        setHits([]);
    };

    const save = async () => {
        if (lines.length === 0) {
            toast.error('يجب أن يحتوي الطلب على صنف واحد على الأقل.');
            return;
        }
        setSaving(true);
        try {
            const result = await api<any>(`/pos/orders/${order.id}/edit`, {
                method: 'POST',
                body: JSON.stringify({
                    items: lines.map(line => ({
                        productId: line.productId,
                        quantity: line.quantity,
                        ...(line.note ? { note: line.note } : {}),
                        ...(line.addons.length > 0 ? { addons: line.addons } : {})
                    })),
                    printNow: true,
                    printTypes: ['RECEIPT', 'KOT']
                })
            });
            toast.success(`تم تعديل الطلب. الطلب الجديد: ${result?.orderNumber || ''}`);
            onSaved(result);
        } catch (err: any) {
            toast.error(err?.message || 'تعذر تعديل الطلب.');
        } finally {
            setSaving(false);
        }
    };

    return (
        <Modal
            isOpen
            onClose={() => { if (!saving) onClose(); }}
            title={`تعديل الطلب ${order.order_number}`}
            subtitle="يمكن تعديل الطلب خلال 20 دقيقة فقط من إنشائه. يُلغى الطلب القديم ويُنشأ طلب جديد بالأصناف المعدلة."
            size="lg"
            preventClose={saving}
            footer={(
                <div style={{ display: 'flex', gap: 8, alignItems: 'center', justifyContent: 'flex-end', width: '100%' }}>
                    <span style={{ marginInlineEnd: 'auto' }} dir="ltr">
                        {expired ? 'انتهت المهلة' : `المتبقي ${formatRemaining(remaining)}`}
                    </span>
                    <Button variant="secondary" onClick={onClose} disabled={saving}>إلغاء</Button>
                    <Button onClick={() => void save()} disabled={saving || expired || lines.length === 0}>
                        {saving ? 'جارٍ الحفظ...' : 'حفظ التعديل'}
                    </Button>
                </div>
            )}
        >
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }} dir="rtl">
                {expired && (
                    <div role="alert" style={{ color: 'var(--color-danger)' }}>
                        انتهت مهلة تعديل الطلب (20 دقيقة)، ولا يمكن تعديله بعد الآن.
                    </div>
                )}
                {lines.map(line => (
                    <div key={line.key} style={{ display: 'flex', alignItems: 'center', gap: 8, borderBottom: '1px solid var(--border-color, #ddd)', paddingBottom: 8 }}>
                        <div style={{ flex: 1, minWidth: 0 }}>
                            <strong>{line.name}</strong>
                            <div dir="ltr" style={{ fontSize: 12 }}>{formatCurrency(line.unitPrice)}</div>
                            {line.note && <small>ملاحظة: {line.note}</small>}
                        </div>
                        <Button size="sm" variant="secondary" onClick={() => changeQuantity(line.key, -1)} disabled={saving || expired || line.quantity <= 1}>−</Button>
                        <strong dir="ltr" style={{ minWidth: 28, textAlign: 'center' }}>{line.quantity}</strong>
                        <Button size="sm" variant="secondary" onClick={() => changeQuantity(line.key, 1)} disabled={saving || expired}>+</Button>
                        <Button size="sm" variant="danger" onClick={() => removeLine(line.key)} disabled={saving || expired}>حذف</Button>
                    </div>
                ))}

                <Input
                    label="إضافة صنف"
                    placeholder="ابحث باسم الصنف أو رمزه..."
                    value={query}
                    onChange={(event) => setQuery(event.target.value)}
                    disabled={saving || expired}
                />
                {hits.length > 0 && (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                        {hits.map(hit => (
                            <Button key={hit.id} variant="ghost" onClick={() => addProduct(hit)} disabled={saving || expired}>
                                {hit.name} — <span dir="ltr">{formatCurrency(Number(hit.price))}</span>
                            </Button>
                        ))}
                    </div>
                )}
                <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                    <span>مجموع الأصناف (قبل الإضافات)</span>
                    <strong dir="ltr">{formatCurrency(subtotal)}</strong>
                </div>
            </div>
        </Modal>
    );
};

export default EditOrderModal;
