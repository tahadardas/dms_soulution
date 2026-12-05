import React, { useEffect, useState } from 'react';
import { Button, Input, useToast } from '@dms/ui';
import { useApi } from '../hooks/useApi';
import { useFinancialSubmission } from '../hooks/useFinancialSubmission';
import '../styles/InventoryPage.css';

type WasteRow = {
    id: string;
    product_id: number;
    product_name: string;
    quantity: number;
    reason: string;
    reason_code: string;
    total_cost: number;
    created_at: string;
};

const reasonOptions = [
    ['EXPIRED', 'منتهي الصلاحية'],
    ['DAMAGED', 'تالف'],
    ['KITCHEN_WASTE', 'هدر مطبخ'],
    ['STAFF_MEAL', 'وجبة موظفين'],
    ['OTHER', 'أخرى']
];

const InventoryWastePage: React.FC = () => {
    const api = useApi();
    const toast = useToast();
    const submitFinancial = useFinancialSubmission();
    const [items, setItems] = useState<WasteRow[]>([]);
    const [form, setForm] = useState({ productId: '', quantity: '', reasonCode: 'KITCHEN_WASTE', reason: '', notes: '' });

    const load = async () => {
        const data = await api<{ items: WasteRow[] }>('/inventory/waste');
        setItems(data.items || []);
    };

    useEffect(() => {
        load().catch(() => undefined);
    }, []);

    const submit = async () => {
        try {
            const outcome = await submitFinancial({
                operationType: 'INVENTORY_WASTE',
                resourceId: form.productId,
                branchId: undefined,
                payload: {
                    productId: Number(form.productId),
                    quantity: Number(form.quantity),
                    reasonCode: form.reasonCode,
                    reason: form.reason,
                    notes: form.notes || undefined
                }
            });
            if (outcome.status === 'PREVIOUS_CONFIRMED') {
                // This entry was not sent, so it stays in the form.
                toast.info(outcome.message);
            } else {
                toast.success('تم تسجيل الهدر وخصم المخزون.');
                setForm({ productId: '', quantity: '', reasonCode: 'KITCHEN_WASTE', reason: '', notes: '' });
            }
            await load();
        } catch (err: any) {
            toast.error(err?.message || 'تعذر تسجيل الهدر.');
        }
    };

    return (
        <div className="inventory-page" dir="rtl">
            <div className="inventory-page__header">
                <div>
                    <h1>الهدر والتالف</h1>
                    <p>تسجيل هدر المطعم كحركة مخزون مستقلة عن المبيعات.</p>
                </div>
            </div>
            <div className="inventory-page__grid">
                <section className="inventory-page__panel">
                    <div className="inventory-page__filters">
                        <Input label="رقم الصنف" value={form.productId} onChange={(event) => setForm(prev => ({ ...prev, productId: event.target.value }))} />
                        <Input label="الكمية" type="number" value={form.quantity} onChange={(event) => setForm(prev => ({ ...prev, quantity: event.target.value }))} />
                        <label>
                            السبب
                            <select value={form.reasonCode} onChange={(event) => setForm(prev => ({ ...prev, reasonCode: event.target.value }))}>
                                {reasonOptions.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                            </select>
                        </label>
                        <Input label="الوصف" value={form.reason} onChange={(event) => setForm(prev => ({ ...prev, reason: event.target.value }))} />
                    </div>
                    <div className="inventory-page__actions">
                        <Button onClick={submit}>تسجيل الهدر</Button>
                    </div>
                </section>
                <section className="inventory-page__panel">
                    {items.length === 0 ? (
                        <div className="inventory-page__empty">لا توجد عمليات هدر مسجلة.</div>
                    ) : items.map(item => (
                        <div key={item.id} className="inventory-page__summary-item">
                            <span className="inventory-page__summary-label">{item.product_name}</span>
                            <span className="inventory-page__summary-value">{item.quantity}</span>
                            <span className="inventory-page__summary-hint">{item.reason} - {item.total_cost}</span>
                        </div>
                    ))}
                </section>
            </div>
        </div>
    );
};

export default InventoryWastePage;
