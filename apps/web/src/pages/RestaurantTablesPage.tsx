import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Button, Card, CardContent, CardHeader, CardTitle, Input, PageHeader, Select, StatusBadge, Table, Column } from '@dms/ui';
import { BackButton } from '../components/BackButton';
import { useApi } from '../hooks/useApi';
import '../styles/InventoryPage.css';

type RestaurantArea = {
    id: number;
    name: string;
    description?: string | null;
    sort_order?: number;
    is_active?: number;
};

type RestaurantTable = {
    id: number;
    area_id?: number | null;
    area_name?: string | null;
    table_number: string;
    display_name?: string | null;
    seats: number;
    status: 'FREE' | 'OCCUPIED' | 'RESERVED' | 'CLEANING' | 'DISABLED';
    sort_order?: number;
    is_active?: number;
};

const statusLabels: Record<RestaurantTable['status'], string> = {
    FREE: 'متاحة',
    OCCUPIED: 'مشغولة',
    RESERVED: 'محجوزة',
    CLEANING: 'تنظيف',
    DISABLED: 'معطلة'
};

const statusVariant = (status: RestaurantTable['status']) => {
    if (status === 'FREE') return 'success';
    if (status === 'OCCUPIED') return 'danger';
    if (status === 'RESERVED' || status === 'CLEANING') return 'warning';
    return 'info';
};

export const RestaurantTablesPage: React.FC = () => {
    const api = useApi();
    const [areas, setAreas] = useState<RestaurantArea[]>([]);
    const [tables, setTables] = useState<RestaurantTable[]>([]);
    const [error, setError] = useState('');
    const [isLoading, setIsLoading] = useState(true);
    const [areaForm, setAreaForm] = useState({ name: '', description: '', sortOrder: '0' });
    const [tableForm, setTableForm] = useState({
        areaId: '',
        tableNumber: '',
        displayName: '',
        seats: '4',
        status: 'FREE' as RestaurantTable['status'],
        sortOrder: '0'
    });
    const [editingAreaId, setEditingAreaId] = useState<number | null>(null);
    const [editingTableId, setEditingTableId] = useState<number | null>(null);

    const loadData = useCallback(async () => {
        setIsLoading(true);
        setError('');
        try {
            const [areasData, tablesData] = await Promise.all([
                api<{ items: RestaurantArea[] }>('/restaurant/areas'),
                api<{ items: RestaurantTable[] }>('/restaurant/tables')
            ]);
            setAreas(areasData.items || []);
            setTables(tablesData.items || []);
        } catch (err: any) {
            setError(err?.message || 'تعذر تحميل بيانات الطاولات.');
        } finally {
            setIsLoading(false);
        }
    }, [api]);

    useEffect(() => {
        loadData();
    }, [loadData]);

    const resetAreaForm = () => {
        setAreaForm({ name: '', description: '', sortOrder: '0' });
        setEditingAreaId(null);
    };

    const resetTableForm = () => {
        setTableForm({ areaId: '', tableNumber: '', displayName: '', seats: '4', status: 'FREE', sortOrder: '0' });
        setEditingTableId(null);
    };

    const saveArea = async () => {
        if (!areaForm.name.trim()) {
            setError('اسم المنطقة مطلوب.');
            return;
        }
        const payload = {
            name: areaForm.name.trim(),
            description: areaForm.description.trim() || undefined,
            sortOrder: Number(areaForm.sortOrder || 0)
        };
        if (editingAreaId) {
            await api(`/restaurant/areas/${editingAreaId}`, { method: 'PUT', body: JSON.stringify(payload) });
        } else {
            await api('/restaurant/areas', { method: 'POST', body: JSON.stringify(payload) });
        }
        resetAreaForm();
        loadData();
    };

    const saveTable = async () => {
        if (!tableForm.tableNumber.trim()) {
            setError('رقم الطاولة مطلوب.');
            return;
        }
        const payload = {
            areaId: tableForm.areaId ? Number(tableForm.areaId) : null,
            tableNumber: tableForm.tableNumber.trim(),
            displayName: tableForm.displayName.trim() || undefined,
            seats: Number(tableForm.seats || 4),
            status: tableForm.status,
            sortOrder: Number(tableForm.sortOrder || 0)
        };
        if (editingTableId) {
            await api(`/restaurant/tables/${editingTableId}`, { method: 'PUT', body: JSON.stringify(payload) });
        } else {
            await api('/restaurant/tables', { method: 'POST', body: JSON.stringify(payload) });
        }
        resetTableForm();
        loadData();
    };

    const areaColumns: Column<RestaurantArea>[] = useMemo(() => [
        { header: 'المنطقة', accessorKey: 'name' },
        { header: 'الوصف', accessorKey: 'description', cell: (row) => row.description || '-' },
        { header: 'الترتيب', accessorKey: 'sort_order' },
        {
            header: 'إجراءات',
            cell: (row) => (
                <div className="inventory-page__actions">
                    <Button variant="ghost" size="sm" onClick={() => {
                        setEditingAreaId(row.id);
                        setAreaForm({
                            name: row.name,
                            description: row.description || '',
                            sortOrder: String(row.sort_order || 0)
                        });
                    }}>
                        تعديل
                    </Button>
                    <Button variant="ghost" size="sm" onClick={() => api(`/restaurant/areas/${row.id}`, { method: 'DELETE' }).then(loadData)}>
                        أرشفة
                    </Button>
                </div>
            )
        }
    ], [api, loadData]);

    const tableColumns: Column<RestaurantTable>[] = useMemo(() => [
        { header: 'الطاولة', accessorKey: 'table_number' },
        { header: 'الاسم الظاهر', accessorKey: 'display_name', cell: (row) => row.display_name || '-' },
        { header: 'المنطقة', accessorKey: 'area_name', cell: (row) => row.area_name || 'بدون منطقة' },
        { header: 'المقاعد', accessorKey: 'seats' },
        {
            header: 'الحالة',
            cell: (row) => (
                <StatusBadge variant={statusVariant(row.status)} size="sm">
                    {statusLabels[row.status]}
                </StatusBadge>
            )
        },
        {
            header: 'إجراءات',
            cell: (row) => (
                <div className="inventory-page__actions">
                    <Button variant="ghost" size="sm" onClick={() => {
                        setEditingTableId(row.id);
                        setTableForm({
                            areaId: row.area_id ? String(row.area_id) : '',
                            tableNumber: row.table_number,
                            displayName: row.display_name || '',
                            seats: String(row.seats || 4),
                            status: row.status,
                            sortOrder: String(row.sort_order || 0)
                        });
                    }}>
                        تعديل
                    </Button>
                    <Button variant="ghost" size="sm" onClick={() => api(`/restaurant/tables/${row.id}`, { method: 'DELETE' }).then(loadData)}>
                        أرشفة
                    </Button>
                </div>
            )
        }
    ], [api, loadData]);

    return (
        <div className="inventory-page">
            <PageHeader
                title="إدارة طاولات المطعم"
                subtitle="تعريف المناطق والطاولات وحالتها التشغيلية"
                backButton={<BackButton />}
                actions={<Button variant="secondary" onClick={loadData}>تحديث</Button>}
            />

            {error && <div className="inventory-page__error">{error}</div>}

            <div className="inventory-page__grid">
                <Card>
                    <CardHeader>
                        <CardTitle>{editingAreaId ? 'تعديل منطقة' : 'إضافة منطقة'}</CardTitle>
                    </CardHeader>
                    <CardContent>
                        <div className="inventory-page__filters">
                            <Input label="اسم المنطقة" value={areaForm.name} onChange={(event) => setAreaForm(prev => ({ ...prev, name: event.target.value }))} />
                            <Input label="الوصف" value={areaForm.description} onChange={(event) => setAreaForm(prev => ({ ...prev, description: event.target.value }))} />
                            <Input type="number" label="الترتيب" value={areaForm.sortOrder} onChange={(event) => setAreaForm(prev => ({ ...prev, sortOrder: event.target.value }))} />
                        </div>
                        <div className="inventory-page__actions">
                            <Button variant="primary" onClick={saveArea}>{editingAreaId ? 'حفظ التعديل' : 'إضافة المنطقة'}</Button>
                            {editingAreaId && <Button variant="ghost" onClick={resetAreaForm}>إلغاء</Button>}
                        </div>
                    </CardContent>
                </Card>

                <Card>
                    <CardHeader>
                        <CardTitle>{editingTableId ? 'تعديل طاولة' : 'إضافة طاولة'}</CardTitle>
                    </CardHeader>
                    <CardContent>
                        <div className="inventory-page__filters">
                            <Select label="المنطقة" value={tableForm.areaId} onChange={(event) => setTableForm(prev => ({ ...prev, areaId: event.target.value }))}>
                                <option value="">بدون منطقة</option>
                                {areas.map(area => <option key={area.id} value={area.id}>{area.name}</option>)}
                            </Select>
                            <Input label="رقم الطاولة" value={tableForm.tableNumber} onChange={(event) => setTableForm(prev => ({ ...prev, tableNumber: event.target.value }))} />
                            <Input label="الاسم الظاهر" value={tableForm.displayName} onChange={(event) => setTableForm(prev => ({ ...prev, displayName: event.target.value }))} />
                            <Input type="number" min="1" label="عدد المقاعد" value={tableForm.seats} onChange={(event) => setTableForm(prev => ({ ...prev, seats: event.target.value }))} />
                            <Select label="الحالة" value={tableForm.status} onChange={(event) => setTableForm(prev => ({ ...prev, status: event.target.value as RestaurantTable['status'] }))}>
                                {Object.entries(statusLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                            </Select>
                            <Input type="number" label="الترتيب" value={tableForm.sortOrder} onChange={(event) => setTableForm(prev => ({ ...prev, sortOrder: event.target.value }))} />
                        </div>
                        <div className="inventory-page__actions">
                            <Button variant="primary" onClick={saveTable}>{editingTableId ? 'حفظ التعديل' : 'إضافة الطاولة'}</Button>
                            {editingTableId && <Button variant="ghost" onClick={resetTableForm}>إلغاء</Button>}
                        </div>
                    </CardContent>
                </Card>
            </div>

            <Card>
                <CardHeader>
                    <CardTitle>المناطق</CardTitle>
                </CardHeader>
                <CardContent>
                    {isLoading ? (
                        <div className="inventory-page__loading">جاري التحميل...</div>
                    ) : areas.length > 0 ? (
                        <Table data={areas} columns={areaColumns} />
                    ) : (
                        <div className="inventory-page__empty">
                            <div className="inventory-page__empty-title">لا توجد مناطق</div>
                            <div className="inventory-page__empty-description">أضف أول منطقة لتنظيم صالة المطعم.</div>
                        </div>
                    )}
                </CardContent>
            </Card>

            <Card>
                <CardHeader>
                    <CardTitle>الطاولات</CardTitle>
                </CardHeader>
                <CardContent>
                    {isLoading ? (
                        <div className="inventory-page__loading">جاري التحميل...</div>
                    ) : tables.length > 0 ? (
                        <Table data={tables} columns={tableColumns} />
                    ) : (
                        <div className="inventory-page__empty">
                            <div className="inventory-page__empty-title">لا توجد طاولات</div>
                            <div className="inventory-page__empty-description">أضف الطاولات قبل تشغيل لوحة الصالة.</div>
                        </div>
                    )}
                </CardContent>
            </Card>
        </div>
    );
};

export default RestaurantTablesPage;
