import React, { useDeferredValue, useEffect, useMemo, useState } from 'react';
import { Button, Card, CardContent, CardHeader, CardTitle, DMSColumnDef, DMSDataTable, Input, PageHeader, Select, StatusBadge } from '@dms/ui';
import { useNavigate } from 'react-router-dom';
import { SalesInvoice, SalesInvoiceSummary } from '../types/invoices';
import { useTranslation } from 'react-i18next';
import { BackButton } from '../components/BackButton';
import PermissionGate from '../components/PermissionGate';
import { PERMISSIONS } from '../lib/permissions';
import { useCurrencyFormatter } from '../hooks/useCurrencyFormatter';
import { dmsQueryKeys } from '../query/queryKeys';
import { useDmsQuery, useDmsQueryScope } from '../query/useDmsQuery';
import '../styles/SalesInvoicesPage.css';

interface SalesInvoiceListResponse {
    items: SalesInvoice[];
    summary: SalesInvoiceSummary;
    pagination: {
        page: number;
        pageSize: number;
        total: number;
        pageCount: number;
    };
}

export const SalesInvoicesPage: React.FC = () => {
    const navigate = useNavigate();
    const { t } = useTranslation();
    const { formatCurrency } = useCurrencyFormatter();
    const scope = useDmsQueryScope();
    const [search, setSearch] = useState('');
    const deferredSearch = useDeferredValue(search.trim());
    const [status, setStatus] = useState('');
    const [sorting, setSorting] = useState<Array<{ id: string; desc: boolean }>>([{ id: 'date', desc: true }]);
    const [pagination, setPagination] = useState({ pageIndex: 0, pageSize: 25 });
    const filters = useMemo(() => ({
        search: deferredSearch || null,
        status: status || null,
        page: pagination.pageIndex + 1,
        pageSize: pagination.pageSize,
        sortBy: sorting[0]?.id || 'date',
        sortDir: sorting[0]?.desc ? 'desc' : 'asc'
    }), [deferredSearch, pagination.pageIndex, pagination.pageSize, sorting, status]);
    const queryString = useMemo(() => {
        const params = new URLSearchParams({
            page: String(filters.page),
            pageSize: String(filters.pageSize),
            sortBy: filters.sortBy,
            sortDir: filters.sortDir
        });
        if (filters.search) params.set('search', filters.search);
        if (filters.status) params.set('status', filters.status);
        return params.toString();
    }, [filters]);
    const invoicesQuery = useDmsQuery<SalesInvoiceListResponse>({
        queryKey: dmsQueryKeys.salesInvoices(scope, filters),
        path: `/sales-invoices?${queryString}`,
        staleTime: 15_000
    });
    const invoices = invoicesQuery.data?.items || [];
    const summary = invoicesQuery.data?.summary || { posted_count: 0, total_sales: 0, outstanding_amount: 0 };
    const pageInfo = invoicesQuery.data?.pagination || {
        page: pagination.pageIndex + 1,
        pageSize: pagination.pageSize,
        total: 0,
        pageCount: 1
    };

    useEffect(() => {
        setPagination((current) => current.pageIndex === 0 ? current : { ...current, pageIndex: 0 });
    }, [deferredSearch, status]);

    const columns = useMemo<DMSColumnDef<SalesInvoice>[]>(() => [
        {
            header: t('invoices.table.number'),
            accessorKey: 'invoice_number'
        },
        {
            header: t('invoices.table.date'),
            accessorKey: 'date'
        },
        {
            header: t('invoices.table.customer'),
            accessorKey: 'customer_name'
        },
        {
            header: t('invoices.table.amount'),
            accessorKey: 'invoice_total',
            cell: ({ row }) => formatCurrency(Number(row.original.invoice_total || 0))
        },
        {
            header: t('common.status'),
            accessorKey: 'status',
            cell: ({ row }) => (
                <StatusBadge 
                    variant={row.original.status === 'POSTED' ? 'success' : row.original.status === 'DRAFT' ? 'warning' : 'danger'}
                >
                    {t(`invoices.status.${row.original.status.toLowerCase()}`)}
                </StatusBadge>
            )
        },
        {
            header: t('invoices.table.payment'),
            accessorKey: 'payment_status',
            cell: ({ row }) => (
                <StatusBadge 
                    variant={row.original.payment_status === 'PAID' ? 'success' : row.original.payment_status === 'PARTIAL' ? 'warning' : 'danger'}
                >
                    {t(`invoices.payment.${row.original.payment_status.toLowerCase()}`)}
                </StatusBadge>
            )
        },
        {
            id: 'actions',
            header: t('common.actions'),
            enableSorting: false,
            cell: ({ row }) => (
                <Button variant="ghost" size="sm" onClick={(event) => {
                    event.stopPropagation();
                    navigate(`/sales-invoices/${row.original.id}`);
                }}>
                    {t('common.view')}
                </Button>
            )
        }
    ], [formatCurrency, navigate, t]);

    return (
        <div className="sales-invoices-page">
            <PageHeader
                title={t('nav.routes.salesInvoices.title')}
                subtitle={t('nav.routes.salesInvoices.subtitle')}
                backButton={<BackButton />}
                actions={(
                    <PermissionGate perm={PERMISSIONS.INV_SALES_INV}>
                        <Button variant="primary" onClick={() => navigate('/sales-invoices/new')}>
                            {t('invoices.actions.newSale')}
                        </Button>
                    </PermissionGate>
                )}
            />

            <div className="grid grid-cols-1 md:grid-cols-3 gap-4 mb-6">
                <Card>
                    <CardHeader>
                        <CardTitle>{t('invoices.stats.totalSales')}</CardTitle>
                    </CardHeader>
                    <CardContent>
                        <div className="text-2xl font-bold">
                            {formatCurrency(Number(summary.total_sales || 0))}
                        </div>
                    </CardContent>
                </Card>
                <Card>
                    <CardHeader>
                        <CardTitle>{t('invoices.stats.unpaidAmount')}</CardTitle>
                    </CardHeader>
                    <CardContent>
                        <div className="text-2xl font-bold text-red-500">
                            {formatCurrency(Number(summary.outstanding_amount || 0))}
                        </div>
                    </CardContent>
                </Card>
            </div>

            <Card>
                <CardContent>
                    <div className="sales-invoices-page__filters">
                        <Input
                            label={t('common.search', 'بحث')}
                            value={search}
                            onChange={(event) => setSearch(event.target.value)}
                            placeholder={t('invoices.searchPlaceholder', 'رقم الفاتورة أو اسم الزبون أو الفرع')}
                        />
                        <Select
                            label={t('common.status')}
                            value={status}
                            onChange={(event) => setStatus(event.target.value)}
                        >
                            <option value="">{t('common.all', 'الكل')}</option>
                            <option value="DRAFT">{t('invoices.status.draft')}</option>
                            <option value="POSTED">{t('invoices.status.posted')}</option>
                            <option value="CANCELLED">{t('invoices.status.cancelled')}</option>
                        </Select>
                    </div>
                    <DMSDataTable
                        data={invoices}
                        columns={columns}
                        getRowId={(row) => row.id}
                        preferenceKey={`sales-invoices:${scope.userId}`}
                        sorting={sorting}
                        onSortingChange={setSorting}
                        pagination={pagination}
                        onPaginationChange={setPagination}
                        manualSorting
                        manualFiltering
                        manualPagination
                        pageCount={pageInfo.pageCount}
                        totalCount={pageInfo.total}
                        isLoading={invoicesQuery.isPending || invoicesQuery.isFetching}
                        errorMessage={invoicesQuery.error?.message}
                        emptyMessage={t('invoices.empty', 'لا توجد فواتير مبيعات مطابقة.')}
                        loadingMessage={t('common.loading', 'جاري التحميل...')}
                        errorTitle={t('errors.invoices.loadFailed')}
                        previousLabel={t('common.previous', 'السابق')}
                        nextLabel={t('common.next', 'التالي')}
                        pageLabel={(current, total) => t('common.pagination.pageOf', { current, total, defaultValue: `الصفحة ${current} من ${total}` })}
                        totalLabel={(total) => t('common.pagination.totalRecords', { total, defaultValue: `${total} سجل` })}
                        columnSettingsLabel={t('common.columns')}
                        onRowClick={(row) => navigate(`/sales-invoices/${row.id}`)}
                    />
                </CardContent>
            </Card>
        </div>
    );
};

export default SalesInvoicesPage;
