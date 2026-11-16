import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Button, Card, CardContent, CardHeader, CardTitle, Column, DateRangePicker, PageHeader, Select, Table } from '@dms/ui';
import { useNavigate } from 'react-router-dom';
import { BackButton } from '../components/BackButton';
import { useApi } from '../hooks/useApi';
import { withQuery } from '../lib/query';
import { useTranslation } from 'react-i18next';
import { Branch } from '../types/inventory';
import { SessionDetailReport, SessionOrderItem, SessionsReportItem } from '../types/reporting';
import { useCurrency } from '../hooks/useCurrency';
import { formatDateTime, formatMoney, normalizeLocale, toLocalDateInputValue } from '../utils/format';
import { POSSessionDrawerReportModal } from './pos-components/POSSessionDrawerReportModal';
import '../styles/ReportsDetailPage.css';

type SessionGroup = 'none' | 'branch' | 'cashier' | 'status';

const toRangeIso = (value: string, end: boolean) => {
    if (!value) return new Date().toISOString();
    const date = new Date(value);
    if (end) {
        date.setHours(23, 59, 59, 999);
    } else {
        date.setHours(0, 0, 0, 0);
    }
    return date.toISOString();
};

const getInitialRange = () => {
    const now = new Date();
    const start = new Date(now.getFullYear(), now.getMonth(), 1);
    return {
        startDate: toLocalDateInputValue(start),
        endDate: toLocalDateInputValue(now)
    };
};

export const ReportsSessionsZPage: React.FC = () => {
    const api = useApi();
    const navigate = useNavigate();
    const { t, i18n } = useTranslation();
    const locale = useMemo(() => normalizeLocale(i18n.language), [i18n.language]);
    const currency = useCurrency();
    const [branches, setBranches] = useState<Branch[]>([]);
    const [branchId, setBranchId] = useState('');
    const [groupBy, setGroupBy] = useState<SessionGroup>('none');
    const [range, setRange] = useState(getInitialRange);
    const [items, setItems] = useState<SessionsReportItem[]>([]);
    const [selected, setSelected] = useState<SessionsReportItem | null>(null);
    const [orders, setOrders] = useState<SessionOrderItem[]>([]);
    const [sessionReport, setSessionReport] = useState<SessionDetailReport | null>(null);
    const [isLoading, setIsLoading] = useState(true);
    const [isLoadingOrders, setIsLoadingOrders] = useState(false);
    const [error, setError] = useState('');
    const [ordersError, setOrdersError] = useState('');
    const [drawerReportOpen, setDrawerReportOpen] = useState(false);

    const formatMoneyValue = useCallback(
        (value: number) => formatMoney(value, currency, locale),
        [currency, locale]
    );

    const formatDateTimeValue = useCallback(
        (value: string | null | undefined) => {
            if (!value) return t('common.placeholder');
            return formatDateTime(value, locale, {
                month: 'short',
                day: 'numeric',
                year: 'numeric',
                hour: 'numeric',
                minute: '2-digit'
            });
        },
        [locale, t]
    );

    const loadBranches = useCallback(async () => {
        try {
            const data = await api<{ items: Branch[] }>('/branches');
            setBranches(data.items || []);
        } catch {
            setBranches([]);
        }
    }, [api]);

    const loadReport = useCallback(async () => {
        setIsLoading(true);
        setError('');
        try {
            const params = new URLSearchParams();
            params.set('startDate', toRangeIso(range.startDate, false));
            params.set('endDate', toRangeIso(range.endDate, true));
            if (branchId) params.set('branchId', branchId);
            const data = await api<{ items: SessionsReportItem[] }>(withQuery('/reports/sessions-z', params));
            setItems(data.items || []);
        } catch (err: any) {
            setError(err?.message || t('errors.reports.sessionsLoadFailed'));
            setItems([]);
        } finally {
            setIsLoading(false);
        }
    }, [api, branchId, range, t]);

    const loadOrders = useCallback(async (session: SessionsReportItem) => {
        setIsLoadingOrders(true);
        setOrdersError('');
        try {
            const data = await api<SessionDetailReport>(`/reports/sessions-z/${encodeURIComponent(session.session_id)}`);
            setSessionReport(data);
            setOrders(data.orders || []);
        } catch (err: any) {
            setOrdersError(err?.message || t('errors.reports.sessionsOrdersLoadFailed'));
            setOrders([]);
            setSessionReport(null);
        } finally {
            setIsLoadingOrders(false);
        }
    }, [api, t]);

    useEffect(() => {
        loadBranches();
    }, [loadBranches]);

    useEffect(() => {
        loadReport();
    }, [loadReport]);

    useEffect(() => {
        setSelected(null);
        setOrders([]);
        setSessionReport(null);
        setOrdersError('');
    }, [branchId, range, groupBy]);

    const totals = useMemo(() => {
        const summary = items.reduce(
            (acc, item) => {
                acc.sessions += 1;
                acc.sales += item.total_sales || 0;
                acc.orders += item.orders_count || 0;
                acc.cash += item.actual_cash ?? item.closing_cash ?? 0;
                return acc;
            },
            { sessions: 0, sales: 0, orders: 0, cash: 0 }
        );
        return {
            ...summary,
            avgSales: summary.sessions ? summary.sales / summary.sessions : 0,
            avgOrders: summary.sessions ? summary.orders / summary.sessions : 0
        };
    }, [items]);

    const groupedItems = useMemo(() => {
        if (groupBy === 'none') {
            return [{ label: t('reports.sessionsZ.groupLabels.all'), items }];
        }
        const map = new Map<string, SessionsReportItem[]>();
        items.forEach((item) => {
            const key = groupBy === 'branch'
                ? item.branch_name || t('common.unassigned')
                : groupBy === 'cashier'
                    ? item.user_name || t('common.unknown')
                    : item.status || t('common.unknown');
            const list = map.get(key) || [];
            list.push(item);
            map.set(key, list);
        });
        return Array.from(map.entries()).map(([label, groupItems]) => ({ label, items: groupItems }));
    }, [groupBy, items, t]);

    const columns: Column<any>[] = useMemo(() => ([
        {
            header: t('reports.sessionsZ.table.session'),
            accessorKey: 'session_id',
            cell: (row: SessionsReportItem) => row.session_id
        },
        {
            header: t('reports.sessionsZ.table.cashier'),
            accessorKey: 'user_name',
            cell: (row: SessionsReportItem) => row.user_name || t('common.unknown')
        },
        {
            header: t('reports.sessionsZ.table.branch'),
            accessorKey: 'branch_name',
            cell: (row: SessionsReportItem) => row.branch_name || t('common.unassigned')
        },
        {
            header: t('reports.sessionsZ.table.start'),
            accessorKey: 'start_time',
            cell: (row: SessionsReportItem) => formatDateTimeValue(row.start_time)
        },
        {
            header: t('reports.sessionsZ.table.end'),
            accessorKey: 'end_time',
            cell: (row: SessionsReportItem) => formatDateTimeValue(row.end_time)
        },
        {
            header: t('reports.sessionsZ.table.orders'),
            accessorKey: 'orders_count',
            cell: (row: SessionsReportItem) => row.orders_count || 0
        },
        {
            header: t('reports.sessionsZ.table.cashSales'),
            accessorKey: 'cash_sales',
            cell: (row: SessionsReportItem) => formatMoneyValue(row.cash_sales || 0)
        },
        {
            header: t('reports.sessionsZ.table.cardSales'),
            accessorKey: 'card_sales',
            cell: (row: SessionsReportItem) => formatMoneyValue(row.card_sales || 0)
        },
        {
            header: t('reports.sessionsZ.table.transferSales'),
            accessorKey: 'transfer_sales',
            cell: (row: SessionsReportItem) => formatMoneyValue(row.transfer_sales || 0)
        },
        {
            header: t('reports.sessionsZ.table.deliveryPending'),
            accessorKey: 'delivery_pending',
            cell: (row: SessionsReportItem) => formatMoneyValue(row.delivery_pending || 0)
        },
        {
            header: t('reports.sessionsZ.table.deliveryCollected'),
            accessorKey: 'delivery_collected',
            cell: (row: SessionsReportItem) => formatMoneyValue(row.delivery_collected || 0)
        },
        {
            header: t('reports.sessionsZ.table.cashRefunds'),
            accessorKey: 'cash_refunds',
            cell: (row: SessionsReportItem) => formatMoneyValue(row.cash_refunds || 0)
        },
        {
            header: t('reports.sessionsZ.table.cashIn'),
            accessorKey: 'cash_in',
            cell: (row: SessionsReportItem) => formatMoneyValue(row.cash_in || 0)
        },
        {
            header: t('reports.sessionsZ.table.cashOut'),
            accessorKey: 'cash_out',
            cell: (row: SessionsReportItem) => formatMoneyValue(row.cash_out || 0)
        },
        {
            header: t('reports.sessionsZ.table.expectedCash'),
            accessorKey: 'expected_cash',
            cell: (row: SessionsReportItem) => formatMoneyValue(row.expected_cash || 0)
        },
        {
            header: t('reports.sessionsZ.table.actualCash'),
            accessorKey: 'actual_cash',
            cell: (row: SessionsReportItem) => row.actual_cash === null || row.actual_cash === undefined ? t('common.placeholder') : formatMoneyValue(row.actual_cash)
        },
        {
            header: t('reports.sessionsZ.table.cashDifference'),
            accessorKey: 'cash_difference',
            cell: (row: SessionsReportItem) => formatMoneyValue(row.cash_difference || 0)
        },
        {
            header: t('reports.sessionsZ.table.status'),
            accessorKey: 'status',
            cell: (row: SessionsReportItem) => row.status
        }
    ]), [formatDateTimeValue, formatMoneyValue, t]);

    const orderColumns: Column<any>[] = useMemo(() => ([
        {
            header: t('reports.sessionsZ.table.order'),
            accessorKey: 'order_number',
            cell: (row: SessionOrderItem) => row.order_number || row.order_id
        },
        {
            header: t('reports.sessionsZ.table.date'),
            accessorKey: 'created_at',
            cell: (row: SessionOrderItem) => formatDateTimeValue(row.created_at)
        },
        {
            header: t('reports.sessionsZ.table.total'),
            accessorKey: 'total_amount',
            cell: (row: SessionOrderItem) => formatMoneyValue(row.total_amount || 0)
        },
        {
            header: t('reports.sessionsZ.table.payment'),
            accessorKey: 'payment_method',
            cell: (row: SessionOrderItem) => row.payment_method || t('common.placeholder')
        },
        {
            header: 'الزبون',
            accessorKey: 'customer_name',
            cell: (row: SessionOrderItem) => row.customer_name || t('common.placeholder')
        },
        {
            header: 'الحالة',
            accessorKey: 'status',
            cell: (row: SessionOrderItem) => row.status || t('common.placeholder')
        },
        {
            header: t('reports.sessionsZ.table.journal'),
            accessorKey: 'journal_entry_id',
            cell: (row: SessionOrderItem) => row.journal_entry_id ? (
                <Button variant="ghost" size="sm" onClick={() => navigate(`/journals/${row.journal_entry_id}`)}>
                    {t('common.viewEntry')}
                </Button>
            ) : t('common.placeholder')
        }
    ]), [formatDateTimeValue, formatMoneyValue, navigate, t]);

    const productColumns: Column<any>[] = useMemo(() => ([
        { header: 'الصنف', accessorKey: 'product_name' },
        { header: 'المباع', accessorKey: 'sold_quantity' },
        { header: 'المرتجع', accessorKey: 'returned_quantity' },
        { header: 'الصافي', accessorKey: 'net_quantity' },
        { header: 'صافي المبيعات', accessorKey: 'net_sales', cell: (row: any) => formatMoneyValue(row.net_sales || 0) }
    ]), [formatMoneyValue]);

    const paymentColumns: Column<any>[] = useMemo(() => ([
        { header: 'الطلب', accessorKey: 'order_number', cell: (row: any) => row.order_number || '—' },
        { header: 'النوع', accessorKey: 'type' },
        { header: 'الطريقة', accessorKey: 'method' },
        { header: 'المبلغ', accessorKey: 'amount', cell: (row: any) => formatMoneyValue(row.amount || 0) },
        { header: 'الحالة', accessorKey: 'status' },
        { header: 'الوقت', accessorKey: 'created_at', cell: (row: any) => formatDateTimeValue(row.created_at) }
    ]), [formatDateTimeValue, formatMoneyValue]);

    const cashMovementColumns: Column<any>[] = useMemo(() => ([
        { header: 'الحركة', accessorKey: 'type', cell: (row: any) => row.type === 'CASH_IN' ? 'إدخال نقد' : 'صرف نقد' },
        { header: 'المبلغ', accessorKey: 'amount', cell: (row: any) => formatMoneyValue(row.amount || 0) },
        { header: 'السبب', accessorKey: 'reason' },
        { header: 'المستخدم', accessorKey: 'created_by_name' },
        { header: 'الوقت', accessorKey: 'created_at', cell: (row: any) => formatDateTimeValue(row.created_at) }
    ]), [formatDateTimeValue, formatMoneyValue]);

    const returnColumns: Column<any>[] = useMemo(() => ([
        { header: 'الطلب', accessorKey: 'order_number' },
        { header: 'قيمة المرتجع', accessorKey: 'total_refund', cell: (row: any) => formatMoneyValue(row.total_refund || 0) },
        { header: 'السبب', accessorKey: 'reason' },
        { header: 'المستخدم', accessorKey: 'created_by_name' },
        { header: 'الوقت', accessorKey: 'created_at', cell: (row: any) => formatDateTimeValue(row.created_at) }
    ]), [formatDateTimeValue, formatMoneyValue]);

    const handleExportSelectedSession = () => {
        if (!sessionReport) return;
        const summary = sessionReport.summary;
        const rows: Array<Array<string | number>> = [
            ['تقرير جلسة نقطة البيع', summary.session_id],
            ['المستخدم', summary.user_name || ''],
            ['الفرع', summary.branch_name || ''],
            ['البداية', formatDateTimeValue(summary.start_time)],
            ['النهاية', formatDateTimeValue(summary.end_time)],
            ['إجمالي المبيعات', formatMoneyValue(summary.total_sales || 0)],
            ['النقد المتوقع', formatMoneyValue(summary.expected_cash || 0)],
            ['النقد الفعلي', summary.actual_cash == null ? '' : formatMoneyValue(summary.actual_cash)],
            ['فرق الصندوق', formatMoneyValue(summary.cash_difference || 0)],
            [],
            ['الأصناف'],
            ['الصنف', 'المباع', 'المرتجع', 'الصافي', 'صافي المبيعات'],
            ...sessionReport.products.map(item => [item.product_name, item.sold_quantity, item.returned_quantity, item.net_quantity, formatMoneyValue(item.net_sales)]),
            [],
            ['الطلبات'],
            ['رقم الطلب', 'الوقت', 'الحالة', 'طريقة الدفع', 'الإجمالي'],
            ...sessionReport.orders.map(order => [order.order_number || order.order_id, formatDateTimeValue(order.created_at), order.status || '', order.payment_method || '', formatMoneyValue(order.total_amount)])
        ];
        const csv = rows.map(line => line.map(cell => `"${String(cell).replace(/"/g, '""')}"`).join(',')).join('\n');
        const url = URL.createObjectURL(new Blob(['\uFEFF', csv], { type: 'text/csv;charset=utf-8;' }));
        const link = document.createElement('a');
        link.href = url;
        link.download = `session-${summary.session_id}.csv`;
        link.click();
        URL.revokeObjectURL(url);
    };

    const handleExport = () => {
        if (items.length === 0) return;
        const header = [
            t('reports.sessionsZ.table.session'),
            t('reports.sessionsZ.table.cashier'),
            t('reports.sessionsZ.table.branch'),
            t('reports.sessionsZ.table.start'),
            t('reports.sessionsZ.table.end'),
            t('reports.sessionsZ.table.orders'),
            t('reports.sessionsZ.table.cashSales'),
            t('reports.sessionsZ.table.cardSales'),
            t('reports.sessionsZ.table.transferSales'),
            t('reports.sessionsZ.table.deliveryPending'),
            t('reports.sessionsZ.table.deliveryCollected'),
            t('reports.sessionsZ.table.cashRefunds'),
            t('reports.sessionsZ.table.cashIn'),
            t('reports.sessionsZ.table.cashOut'),
            t('reports.sessionsZ.table.openingCash'),
            t('reports.sessionsZ.table.expectedCash'),
            t('reports.sessionsZ.table.actualCash'),
            t('reports.sessionsZ.table.cashDifference'),
            t('reports.sessionsZ.table.status')
        ];
        const rows = items.map((row) => [
            row.session_id,
            row.user_name || '',
            row.branch_name || '',
            formatDateTimeValue(row.start_time),
            formatDateTimeValue(row.end_time),
            String(row.orders_count || 0),
            formatMoneyValue(row.cash_sales || 0),
            formatMoneyValue(row.card_sales || 0),
            formatMoneyValue(row.transfer_sales || 0),
            formatMoneyValue(row.delivery_pending || 0),
            formatMoneyValue(row.delivery_collected || 0),
            formatMoneyValue(row.cash_refunds || 0),
            formatMoneyValue(row.cash_in || 0),
            formatMoneyValue(row.cash_out || 0),
            formatMoneyValue(row.opening_cash || 0),
            formatMoneyValue(row.expected_cash || 0),
            row.actual_cash === null || row.actual_cash === undefined ? '' : formatMoneyValue(row.actual_cash),
            formatMoneyValue(row.cash_difference || 0),
            row.status
        ]);
        const csv = [header, ...rows]
            .map((line) => line.map((cell) => `"${String(cell).replace(/"/g, '""')}"`).join(','))
            .join('\n');
        const blob = new Blob(['\uFEFF', csv], { type: 'text/csv;charset=utf-8;' });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = `sessions-z-${range.startDate}-${range.endDate}.csv`;
        link.click();
        URL.revokeObjectURL(url);
    };

    return (
        <div className="report-page">
            <PageHeader
                title={t('reports.sessionsZ.title')}
                subtitle={t('reports.sessionsZ.subtitle')}
                backButton={<BackButton />}
                actions={(
                    <div className="report-page__actions">
                        <Button variant="secondary" onClick={handleExport} disabled={items.length === 0}>
                            {t('common.exportCsv')}
                        </Button>
                        <Button variant="secondary" onClick={handleExportSelectedSession} disabled={!sessionReport}>
                            تصدير الجلسة المحددة
                        </Button>
                        <Button variant="ghost" onClick={() => window.print()} disabled={items.length === 0}>
                            {t('common.print')}
                        </Button>
                    </div>
                )}
            />

            {error && <div className="report-page__error">{error}</div>}
            {isLoading && <div className="report-page__loading">{t('reports.sessionsZ.loading')}</div>}

            <div className="report-page__filters">
                <Select
                    label={t('common.groupBy')}
                    value={groupBy}
                    onChange={(event) => setGroupBy(event.target.value as SessionGroup)}
                >
                    <option value="none">{t('reports.sessionsZ.groupBy.none')}</option>
                    <option value="branch">{t('reports.sessionsZ.groupBy.branch')}</option>
                    <option value="cashier">{t('reports.sessionsZ.groupBy.cashier')}</option>
                    <option value="status">{t('reports.sessionsZ.groupBy.status')}</option>
                </Select>
                <Select
                    label={t('common.branch')}
                    value={branchId}
                    onChange={(event) => setBranchId(event.target.value)}
                >
                    <option value="">{t('common.allBranches')}</option>
                    {branches.map((branch) => (
                        <option key={branch.id} value={branch.id}>{branch.name}</option>
                    ))}
                </Select>
                <div className="report-page__range">
                    <DateRangePicker
                        value={range}
                        onChange={setRange}
                        startLabel={t('common.startDate')}
                        endLabel={t('common.endDate')}
                        separatorLabel={t('common.to')}
                    />
                </div>
            </div>

            <Card>
                <CardHeader>
                    <CardTitle>{t('reports.sessionsZ.summary.title')}</CardTitle>
                </CardHeader>
                <CardContent>
                    <div className="report-page__summary-grid">
                        <div>
                            <div className="report-page__summary-label">{t('reports.sessionsZ.summary.sessionsLabel')}</div>
                            <div className="report-page__summary-value">{totals.sessions}</div>
                            <div className="report-page__summary-hint">{t('reports.sessionsZ.summary.sessionsHint')}</div>
                        </div>
                        <div>
                            <div className="report-page__summary-label">{t('reports.sessionsZ.summary.salesLabel')}</div>
                            <div className="report-page__summary-value">{formatMoneyValue(totals.sales)}</div>
                            <div className="report-page__summary-hint">{t('reports.sessionsZ.summary.salesHint')}</div>
                        </div>
                        <div>
                            <div className="report-page__summary-label">{t('reports.sessionsZ.summary.avgSalesLabel')}</div>
                            <div className="report-page__summary-value">{formatMoneyValue(totals.avgSales)}</div>
                            <div className="report-page__summary-hint">{t('reports.sessionsZ.summary.avgSalesHint')}</div>
                        </div>
                        <div>
                            <div className="report-page__summary-label">{t('reports.sessionsZ.summary.ordersLabel')}</div>
                            <div className="report-page__summary-value">{totals.orders}</div>
                            <div className="report-page__summary-hint">{t('reports.sessionsZ.summary.ordersHint', { value: totals.avgOrders.toFixed(1) })}</div>
                        </div>
                        <div>
                            <div className="report-page__summary-label">{t('reports.sessionsZ.summary.closingLabel')}</div>
                            <div className="report-page__summary-value">{formatMoneyValue(totals.cash)}</div>
                            <div className="report-page__summary-hint">{t('reports.sessionsZ.summary.closingHint')}</div>
                        </div>
                    </div>
                </CardContent>
            </Card>

            <Card>
                <CardHeader className="report-page__table-header">
                    <CardTitle>{t('reports.sessionsZ.results.title')}</CardTitle>
                    <span className="report-page__table-meta">{t('reports.sessionsZ.results.count', { count: items.length })}</span>
                </CardHeader>
                <CardContent>
                    {groupedItems.map((group) => (
                        <div key={group.label} className="report-page__section">
                            {groupBy !== 'none' && <div className="report-page__transactions-title">{group.label}</div>}
                            <Table
                                data={group.items.map(item => ({ ...item, id: item.session_id }))}
                                columns={columns}
                                isLoading={isLoading}
                                stickyFirstColumn
                                onRowClick={(row) => {
                                    setSelected(row);
                                    loadOrders(row);
                                }}
                            />
                        </div>
                    ))}
                    {!isLoading && !error && items.length === 0 && (
                        <div className="report-page__empty">
                            <div className="report-page__empty-title">{t('reports.sessionsZ.emptyTitle')}</div>
                            <div>{t('reports.sessionsZ.emptyDescription')}</div>
                        </div>
                    )}
                </CardContent>
            </Card>

            <Card>
                <CardHeader>
                    <CardTitle>تقرير الجلسة المحددة</CardTitle>
                </CardHeader>
                <CardContent>
                    {!selected && (
                        <div className="report-page__empty">
                            <div className="report-page__empty-title">اختر جلسة من الجدول</div>
                            <div>سيظهر تقريرها الكامل: الصندوق، الأصناف، الطلبات، المدفوعات والمرتجعات.</div>
                        </div>
                    )}
                    {selected && (
                        <div className="report-page__section">
                            <div className="session-report__heading">
                                <div className="report-page__transactions-title">
                                    {t('reports.sessionsZ.orders.sessionTitle', { id: selected.session_id })}
                                </div>
                                <div className="report-page__transactions-subtitle">
                                    {selected.user_name || t('common.unknown')} · {selected.branch_name || t('common.unassigned')} · {formatDateTimeValue(selected.start_time)}
                                </div>
                                <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
                                    <Button variant="primary" size="sm" onClick={() => setDrawerReportOpen(true)}>
                                        📊 تقرير الصندوق الكامل
                                    </Button>
                                    <Button variant="secondary" size="sm" onClick={handleExportSelectedSession} disabled={!sessionReport}>
                                        تصدير هذا التقرير
                                    </Button>
                                </div>
                            </div>
                            {ordersError && <div className="report-page__error">{ordersError}</div>}
                            {isLoadingOrders && <div className="report-page__loading">{t('reports.sessionsZ.orders.loading')}</div>}
                            {sessionReport && (
                                <>
                                    <div className="session-report__summary">
                                        <div><span>إجمالي المبيعات</span><strong>{formatMoneyValue(sessionReport.summary.total_sales || 0)}</strong></div>
                                        <div><span>عدد الطلبات</span><strong>{sessionReport.summary.orders_count || 0}</strong></div>
                                        <div><span>النقد المتوقع</span><strong>{formatMoneyValue(sessionReport.summary.expected_cash || 0)}</strong></div>
                                        <div><span>النقد الفعلي</span><strong>{sessionReport.summary.actual_cash == null ? '—' : formatMoneyValue(sessionReport.summary.actual_cash)}</strong></div>
                                        <div className={Number(sessionReport.summary.cash_difference || 0) !== 0 ? 'is-warning' : ''}><span>فرق الصندوق</span><strong>{formatMoneyValue(sessionReport.summary.cash_difference || 0)}</strong></div>
                                        <div><span>المرتجعات</span><strong>{formatMoneyValue(sessionReport.summary.returns || 0)}</strong></div>
                                    </div>
                                    <div className="session-report__block"><h3>ملخص الأصناف</h3><Table data={sessionReport.products.map(item => ({ ...item, id: item.product_id }))} columns={productColumns} /></div>
                                    <div className="session-report__block"><h3>الطلبات</h3><Table data={orders.map(order => ({ ...order, id: order.order_id }))} columns={orderColumns} /></div>
                                    <div className="session-report__block"><h3>المدفوعات</h3><Table data={sessionReport.payments} columns={paymentColumns} /></div>
                                    <div className="session-report__block"><h3>حركات الصندوق</h3>{sessionReport.cashMovements.length ? <Table data={sessionReport.cashMovements} columns={cashMovementColumns} /> : <div className="report-page__empty">لا توجد حركات إدخال أو صرف نقد في هذه الجلسة.</div>}</div>
                                    <div className="session-report__block"><h3>المرتجعات</h3>{sessionReport.returns.length ? <Table data={sessionReport.returns} columns={returnColumns} /> : <div className="report-page__empty">لا توجد مرتجعات في هذه الجلسة.</div>}</div>
                                </>
                            )}
                        </div>
                    )}
                </CardContent>
            </Card>
            <POSSessionDrawerReportModal
                isOpen={drawerReportOpen}
                onClose={() => setDrawerReportOpen(false)}
                sessionId={selected?.session_id || null}
            />
        </div>
    );
};

export default ReportsSessionsZPage;
