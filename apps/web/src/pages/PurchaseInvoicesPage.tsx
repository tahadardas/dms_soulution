import React, { useCallback, useDeferredValue, useEffect, useMemo, useState } from 'react';
import { Button, Card, CardContent, CardHeader, CardTitle, PageHeader, DMSDataTable, DMSColumnDef, StatusBadge, Input, Select } from '@dms/ui';
import { useNavigate } from 'react-router-dom';
import { useApi } from '../hooks/useApi';
import { PurchaseInvoice, Supplier } from '../types/invoices';
import { useTranslation } from 'react-i18next';
import { BackButton } from '../components/BackButton';
import PermissionGate from '../components/PermissionGate';
import { PERMISSIONS } from '../lib/permissions';
import { useCurrencyFormatter } from '../hooks/useCurrencyFormatter';

const payableTotal = (invoice: PurchaseInvoice) => Number(invoice.total_amount || 0) + Number(invoice.tax_amount || 0) + Number(invoice.landed_cost_amount || 0);

interface PurchaseInvoiceListResponse {
    items: PurchaseInvoice[];
    summary: { totalPurchases: number; draftCount: number; cancelledCount: number };
    pagination: { page: number; pageSize: number; total: number; pageCount: number };
}

export const PurchaseInvoicesPage: React.FC = () => {
    const api = useApi();
    const navigate = useNavigate();
    const { t } = useTranslation();
    const { formatCurrency } = useCurrencyFormatter();
    const [invoices, setInvoices] = useState<PurchaseInvoice[]>([]);
    const [suppliers, setSuppliers] = useState<Supplier[]>([]);
    const [isLoading, setIsLoading] = useState(true);
    const [error, setError] = useState('');
    const [search, setSearch] = useState('');
    const deferredSearch = useDeferredValue(search.trim());
    const [supplierFilter, setSupplierFilter] = useState('');
    const [statusFilter, setStatusFilter] = useState('');
    const [pagination, setPagination] = useState({ pageIndex: 0, pageSize: 25 });
    const [pageInfo, setPageInfo] = useState({ page: 1, pageSize: 25, total: 0, pageCount: 1 });
    const [summary, setSummary] = useState({ totalPurchases: 0, draftCount: 0, cancelledCount: 0 });

    const loadInvoices = useCallback(async () => {
        setIsLoading(true);
        setError('');
        try {
            const params = new URLSearchParams({
                page: String(pagination.pageIndex + 1),
                pageSize: String(pagination.pageSize)
            });
            if (deferredSearch) params.set('search', deferredSearch);
            if (supplierFilter) params.set('supplierId', supplierFilter);
            if (statusFilter) params.set('status', statusFilter);
            const invoiceData = await api<PurchaseInvoiceListResponse>(`/purchase-invoices?${params.toString()}`);
            setInvoices(invoiceData.items || []);
            setSummary(invoiceData.summary || { totalPurchases: 0, draftCount: 0, cancelledCount: 0 });
            setPageInfo(invoiceData.pagination || { page: 1, pageSize: pagination.pageSize, total: 0, pageCount: 1 });
        } catch (err: any) {
            setError(err?.message || t('errors.invoices.loadFailed'));
        } finally {
            setIsLoading(false);
        }
    }, [api, deferredSearch, pagination.pageIndex, pagination.pageSize, statusFilter, supplierFilter, t]);

    useEffect(() => {
        loadInvoices();
    }, [loadInvoices]);

    useEffect(() => {
        let active = true;
        api<{ items: Supplier[] }>('/suppliers')
            .then(data => {
                if (active) setSuppliers(data.items || []);
            })
            .catch(() => {
                if (active) setSuppliers([]);
            });
        return () => { active = false; };
    }, [api]);

    useEffect(() => {
        setPagination(current => current.pageIndex === 0 ? current : { ...current, pageIndex: 0 });
    }, [deferredSearch, statusFilter, supplierFilter]);

    const columns = useMemo<DMSColumnDef<PurchaseInvoice>[]>(() => [
        {
            header: t('invoices.table.number'),
            accessorKey: 'invoice_number'
        },
        {
            header: t('invoices.table.date'),
            accessorKey: 'date'
        },
        {
            header: t('invoices.table.supplier'),
            accessorKey: 'supplier_name'
        },
        {
            header: t('invoices.table.amount'),
            accessorKey: 'total_amount',
            cell: ({ row }) => formatCurrency(payableTotal(row.original))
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
            id: 'actions',
            header: t('common.actions'),
            enableSorting: false,
            cell: ({ row }) => (
                <div className="flex gap-2">
                    <Button variant="ghost" size="sm" onClick={(event) => { event.stopPropagation(); navigate(`/purchase-invoices/${row.original.id}`); }}>
                        {t('common.view')}
                    </Button>
                    <Button variant="ghost" size="sm" onClick={(event) => { event.stopPropagation(); navigate(`/suppliers/${row.original.supplier_id}/statement`); }}>
                        {t('suppliers.actions.viewStatement')}
                    </Button>
                </div>
            )
        }
    ], [formatCurrency, navigate, t]);

    return (
        <div className="purchase-invoices-page">
            <PageHeader
                title={t('nav.routes.purchaseInvoices.title')}
                subtitle={t('nav.routes.purchaseInvoices.subtitle')}
                backButton={<BackButton />}
                actions={(
                    <PermissionGate perm={PERMISSIONS.INV_PURCHASE}>
                        <Button variant="primary" onClick={() => navigate('/purchase-invoices/new')}>
                            {t('invoices.actions.newPurchase')}
                        </Button>
                    </PermissionGate>
                )}
            />

            {error && <div className="standard-page__error">{error}</div>}

            <div className="grid grid-cols-1 md:grid-cols-3 gap-4 mb-6">
                <Card>
                    <CardHeader>
                        <CardTitle>{t('invoices.stats.totalPurchases')}</CardTitle>
                    </CardHeader>
                    <CardContent>
                        <div className="text-2xl font-bold">
                            {formatCurrency(summary.totalPurchases)}
                        </div>
                    </CardContent>
                </Card>
                <Card>
                    <CardHeader>
                        <CardTitle>{t('invoices.stats.pendingInvoices')}</CardTitle>
                    </CardHeader>
                    <CardContent>
                        <div className="text-2xl font-bold">
                            {summary.draftCount}
                        </div>
                    </CardContent>
                </Card>
                <Card>
                    <CardHeader>
                        <CardTitle>{t('invoices.purchase.stats.returnedInvoices')}</CardTitle>
                    </CardHeader>
                    <CardContent>
                        <div className="text-2xl font-bold">{summary.cancelledCount}</div>
                    </CardContent>
                </Card>
            </div>

            <Card className="mb-6">
                <CardContent>
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                        <Input label={t('common.search')} value={search} onChange={event => setSearch(event.target.value)} placeholder={t('invoices.purchase.filters.searchPlaceholder')} />
                        <Select label={t('invoices.fields.supplier')} value={supplierFilter} onChange={event => setSupplierFilter(event.target.value)}>
                            <option value="">{t('common.all')}</option>
                            {suppliers.map(supplier => <option key={supplier.id} value={supplier.id}>{supplier.name}</option>)}
                        </Select>
                        <Select label={t('common.status')} value={statusFilter} onChange={event => setStatusFilter(event.target.value)}>
                            <option value="">{t('common.all')}</option>
                            <option value="DRAFT">{t('invoices.status.draft')}</option>
                            <option value="POSTED">{t('invoices.status.posted')}</option>
                            <option value="CANCELLED">{t('invoices.status.cancelled')}</option>
                        </Select>
                    </div>
                </CardContent>
            </Card>

            <Card>
                <CardContent>
                    <DMSDataTable
                        data={invoices}
                        columns={columns}
                        getRowId={(row) => row.id}
                        preferenceKey="purchase-invoices"
                        pagination={pagination}
                        onPaginationChange={setPagination}
                        manualFiltering
                        manualPagination
                        pageCount={pageInfo.pageCount}
                        totalCount={pageInfo.total}
                        isLoading={isLoading}
                        errorMessage={error || undefined}
                        previousLabel={t('common.previous', 'السابق')}
                        nextLabel={t('common.next', 'التالي')}
                        pageLabel={(current, total) => t('common.pagination.pageOf', { current, total, defaultValue: `الصفحة ${current} من ${total}` })}
                        totalLabel={(total) => t('common.pagination.totalRecords', { total, defaultValue: `${total} سجل` })}
                        columnSettingsLabel={t('common.columns')}
                        onRowClick={(row) => navigate(`/purchase-invoices/${row.id}`)}
                    />
                </CardContent>
            </Card>
        </div>
    );
};

export default PurchaseInvoicesPage;
