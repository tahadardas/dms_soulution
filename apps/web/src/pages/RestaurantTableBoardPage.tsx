import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Button, Card, CardContent, CardHeader, CardTitle, PageHeader, StatusBadge } from '@dms/ui';
import { BackButton } from '../components/BackButton';
import { useApi } from '../hooks/useApi';
import { useRealtimeEvents, RealtimeEvent } from '../hooks/useRealtimeEvents';
import '../styles/InventoryPage.css';
import '../styles/RestaurantTableBoardPage.css';

type TableStatus = 'FREE' | 'OCCUPIED' | 'RESERVED' | 'CLEANING' | 'DISABLED';

type BoardTable = {
    id: number;
    table_number: string;
    display_name?: string | null;
    seats: number;
    status: TableStatus;
    session?: {
        id: string;
        order_id?: string | null;
        order_number?: string | null;
        opened_at?: string;
        total_amount?: number | null;
    } | null;
};

type BoardArea = {
    id: number;
    name: string;
    tables: BoardTable[];
};

type BoardResponse = {
    areas: BoardArea[];
    unassignedTables: BoardTable[];
};

const statusLabels: Record<TableStatus, string> = {
    FREE: 'متاحة',
    OCCUPIED: 'مشغولة',
    RESERVED: 'محجوزة',
    CLEANING: 'تنظيف',
    DISABLED: 'معطلة'
};

const statusVariant = (status: TableStatus) => {
    if (status === 'FREE') return 'success';
    if (status === 'OCCUPIED') return 'danger';
    if (status === 'RESERVED' || status === 'CLEANING') return 'warning';
    return 'info';
};

export const RestaurantTableBoardPage: React.FC = () => {
    const api = useApi();
    const [board, setBoard] = useState<BoardResponse>({ areas: [], unassignedTables: [] });
    const [isLoading, setIsLoading] = useState(true);
    const [error, setError] = useState('');

    const loadBoard = useCallback(async () => {
        setIsLoading(true);
        setError('');
        try {
            const data = await api<BoardResponse>('/restaurant/tables/board');
            setBoard({ areas: data.areas || [], unassignedTables: data.unassignedTables || [] });
        } catch (err: any) {
            setError(err?.message || 'تعذر تحميل لوحة الطاولات.');
        } finally {
            setIsLoading(false);
        }
    }, [api]);

    useEffect(() => {
        loadBoard();
    }, [loadBoard]);

    const handleRealtimeEvent = useCallback((event: RealtimeEvent) => {
        if (event.type === 'table.status.changed' || event.type === 'order.updated' || event.type === 'order.voided') {
            loadBoard();
        }
    }, [loadBoard]);

    useRealtimeEvents('/events', ['table.status.changed', 'order.updated', 'order.voided'], handleRealtimeEvent);

    const allTables = useMemo(
        () => [...board.areas.flatMap(area => area.tables), ...board.unassignedTables],
        [board]
    );

    const summary = useMemo(() => ({
        free: allTables.filter(table => table.status === 'FREE').length,
        occupied: allTables.filter(table => table.status === 'OCCUPIED').length,
        reserved: allTables.filter(table => table.status === 'RESERVED').length
    }), [allTables]);

    const openTable = async (table: BoardTable) => {
        if (table.status === 'OCCUPIED' || table.status === 'DISABLED') return;
        await api(`/restaurant/tables/${table.id}/open`, { method: 'POST', body: JSON.stringify({}) });
        loadBoard();
    };

    const closeTable = async (table: BoardTable) => {
        if (!table.session?.id) return;
        await api(`/restaurant/table-sessions/${table.session.id}/close`, {
            method: 'POST',
            body: JSON.stringify({ notes: 'إغلاق من لوحة الطاولات' })
        });
        loadBoard();
    };

    const renderTable = (table: BoardTable) => (
        <div key={table.id} className={`table-board-tile table-board-tile--${table.status.toLowerCase()}`}>
            <div className="table-board-tile__header">
                <div>
                    <div className="table-board-tile__number">{table.display_name || table.table_number}</div>
                    <div className="table-board-tile__meta">{table.seats} مقاعد</div>
                </div>
                <StatusBadge variant={statusVariant(table.status)} size="sm">
                    {statusLabels[table.status]}
                </StatusBadge>
            </div>
            {table.session?.order_number && (
                <div className="table-board-tile__order">
                    الطلب: {table.session.order_number}
                </div>
            )}
            <div className="table-board-tile__actions">
                {table.status === 'FREE' || table.status === 'RESERVED' || table.status === 'CLEANING' ? (
                    <Button variant="primary" size="sm" onClick={() => openTable(table)}>
                        فتح جلسة
                    </Button>
                ) : table.status === 'OCCUPIED' && table.session?.id ? (
                    <Button variant="secondary" size="sm" onClick={() => closeTable(table)}>
                        إغلاق الجلسة
                    </Button>
                ) : (
                    <span className="table-board-tile__disabled">غير متاح</span>
                )}
            </div>
        </div>
    );

    return (
        <div className="inventory-page table-board-page">
            <PageHeader
                title="لوحة طاولات المطعم"
                subtitle="متابعة حالة الصالة وفتح أو إغلاق جلسات الطاولات"
                backButton={<BackButton />}
                actions={<Button variant="secondary" onClick={loadBoard}>تحديث</Button>}
            />

            {error && <div className="inventory-page__error">{error}</div>}

            <div className="inventory-page__summary table-board-summary">
                <div className="inventory-page__summary-item">
                    <span className="inventory-page__summary-label">متاحة</span>
                    <span className="inventory-page__summary-value">{summary.free}</span>
                    <span className="inventory-page__summary-hint">جاهزة لاستقبال طلب جديد</span>
                </div>
                <div className="inventory-page__summary-item">
                    <span className="inventory-page__summary-label">مشغولة</span>
                    <span className="inventory-page__summary-value">{summary.occupied}</span>
                    <span className="inventory-page__summary-hint">لديها جلسة مفتوحة</span>
                </div>
                <div className="inventory-page__summary-item">
                    <span className="inventory-page__summary-label">محجوزة</span>
                    <span className="inventory-page__summary-value">{summary.reserved}</span>
                    <span className="inventory-page__summary-hint">تحتاج قرار تشغيل</span>
                </div>
            </div>

            {isLoading ? (
                <div className="inventory-page__loading">جاري تحميل لوحة الطاولات...</div>
            ) : allTables.length === 0 ? (
                <Card>
                    <CardContent>
                        <div className="inventory-page__empty">
                            <div className="inventory-page__empty-title">لا توجد طاولات معرفة</div>
                            <div className="inventory-page__empty-description">أضف الطاولات من صفحة إدارة الطاولات قبل تشغيل اللوحة.</div>
                        </div>
                    </CardContent>
                </Card>
            ) : (
                <>
                    {board.areas.map(area => (
                        <Card key={area.id}>
                            <CardHeader>
                                <CardTitle>{area.name}</CardTitle>
                            </CardHeader>
                            <CardContent>
                                <div className="table-board-grid">
                                    {area.tables.map(renderTable)}
                                </div>
                            </CardContent>
                        </Card>
                    ))}
                    {board.unassignedTables.length > 0 && (
                        <Card>
                            <CardHeader>
                                <CardTitle>بدون منطقة</CardTitle>
                            </CardHeader>
                            <CardContent>
                                <div className="table-board-grid">
                                    {board.unassignedTables.map(renderTable)}
                                </div>
                            </CardContent>
                        </Card>
                    )}
                </>
            )}
        </div>
    );
};

export default RestaurantTableBoardPage;
