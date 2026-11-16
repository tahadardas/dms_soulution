import React, { useEffect, useState } from 'react';
import { Button, Input, Table, useToast } from '@dms/ui';
import { useApi } from '../hooks/useApi';
import '../styles/InventoryPage.css';

type Station = {
    id: number;
    name: string;
    code?: string | null;
    is_active: number;
    sort_order: number;
};

const KitchenStationsPage: React.FC = () => {
    const api = useApi();
    const toast = useToast();
    const [stations, setStations] = useState<Station[]>([]);
    const [editingId, setEditingId] = useState<number | null>(null);
    const [form, setForm] = useState({ name: '', code: '', sortOrder: '0', isActive: true });

    const loadStations = async () => {
        const data = await api<{ items: Station[] }>('/kds/stations?includeInactive=true');
        setStations(data.items || []);
    };

    useEffect(() => {
        loadStations().catch(() => undefined);
    }, []);

    const resetForm = () => {
        setEditingId(null);
        setForm({ name: '', code: '', sortOrder: '0', isActive: true });
    };

    const submit = async () => {
        if (!form.name.trim()) {
            toast.error('اسم محطة المطبخ مطلوب.');
            return;
        }
        const payload = {
            name: form.name.trim(),
            code: form.code.trim() || undefined,
            sortOrder: Number(form.sortOrder || 0),
            isActive: form.isActive
        };
        try {
            if (editingId) {
                await api(`/kds/stations/${editingId}`, { method: 'PUT', body: JSON.stringify(payload) });
                toast.success('تم تحديث محطة المطبخ.');
            } else {
                await api('/kds/stations', { method: 'POST', body: JSON.stringify(payload) });
                toast.success('تم إنشاء محطة المطبخ.');
            }
            resetForm();
            await loadStations();
        } catch (err: any) {
            toast.error(err?.message || 'تعذر حفظ محطة المطبخ.');
        }
    };

    const editStation = (station: Station) => {
        setEditingId(station.id);
        setForm({
            name: station.name,
            code: station.code || '',
            sortOrder: String(station.sort_order || 0),
            isActive: Number(station.is_active) === 1
        });
    };

    const archiveStation = async (station: Station) => {
        try {
            await api(`/kds/stations/${station.id}`, { method: 'DELETE' });
            toast.success('تم تعطيل محطة المطبخ.');
            await loadStations();
        } catch (err: any) {
            toast.error(err?.message || 'تعذر تعطيل محطة المطبخ.');
        }
    };

    return (
        <div className="inventory-page" dir="rtl">
            <div className="inventory-page__header">
                <div>
                    <h1>محطات المطبخ</h1>
                    <p>محطات تحضير الطلبات في شاشة المطبخ. اربط كل محطة بقسم من شاشة الأقسام لتظهر تذاكر القسم فيها.</p>
                </div>
            </div>

            <div className="inventory-page__content">
                <section className="inventory-page__panel">
                    <div className="inventory-page__form-grid">
                        <Input label="اسم المحطة" value={form.name} onChange={(event) => setForm(prev => ({ ...prev, name: event.target.value }))} />
                        <Input label="الكود" value={form.code} onChange={(event) => setForm(prev => ({ ...prev, code: event.target.value }))} />
                        <Input label="الترتيب" type="number" value={form.sortOrder} onChange={(event) => setForm(prev => ({ ...prev, sortOrder: event.target.value }))} />
                        <label className="inventory-page__checkbox">
                            <input type="checkbox" checked={form.isActive} onChange={(event) => setForm(prev => ({ ...prev, isActive: event.target.checked }))} />
                            نشطة
                        </label>
                    </div>
                    <div className="inventory-page__actions">
                        <Button onClick={submit}>{editingId ? 'تحديث المحطة' : 'إضافة محطة'}</Button>
                        {editingId && <Button variant="ghost" onClick={resetForm}>إلغاء التعديل</Button>}
                    </div>
                </section>

                <section className="inventory-page__panel">
                    {stations.length === 0 ? (
                        <div className="inventory-page__empty">لا توجد محطات مطبخ مسجلة.</div>
                    ) : (
                        <Table<Station>
                            columns={[
                                { header: 'المحطة', accessorKey: 'name' },
                                { header: 'الكود', cell: (row) => row.code || '-' },
                                { header: 'الترتيب', accessorKey: 'sort_order' },
                                { header: 'الحالة', cell: (row) => Number(row.is_active) === 1 ? 'نشطة' : 'معطلة' },
                                {
                                    header: 'الإجراءات',
                                    cell: (row) => (
                                        <div className="inventory-page__table-actions">
                                            <Button size="sm" variant="ghost" onClick={() => editStation(row)}>تعديل</Button>
                                            {Number(row.is_active) === 1 && (
                                                <Button size="sm" variant="danger" onClick={() => archiveStation(row)}>تعطيل</Button>
                                            )}
                                        </div>
                                    )
                                }
                            ]}
                            data={stations}
                        />
                    )}
                </section>
            </div>
        </div>
    );
};

export default KitchenStationsPage;
