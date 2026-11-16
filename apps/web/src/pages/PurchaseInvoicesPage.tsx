import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Button, Card, CardContent, CardHeader, CardTitle, PageHeader, Table, StatusBadge, Column, Input, Select } from '@dms/ui';
import { useNavigate } from 'react-router-dom';
import { useApi } from '../hooks/useApi';
import { PurchaseInvoice, Supplier } from '../types/invoices';
import { useTranslation } from 'react-i18next';
import { BackButton } from '../components/BackButton';
import PermissionGate from '../components/PermissionGate';
import { PERMISSIONS } from '../lib/permissions';
import { useCurrencyFormatter } from '../hooks/useCurrencyFormatter';

const payableTotal = (invoice: PurchaseInvoice) => Number(invoice.total_amount || 0) + Number(invoice.tax_amount || 0) + Number(invoice.landed_cost_amount || 0);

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
    const [supplierFilter, setSupplierFilter] = useState('');
    const [statusFilter, setStatusFilter] = useState('');

    const loadInvoices = useCallback(async () => {
        setIsLoading(true);
        setError('');
        try {
            const [invoiceData, supplierData] = await Promise.all([
                api<{ items: PurchaseInvoice[] }>('/purchase-invoices'),
                api<{ items: Supplier[] }>('/suppliers')
            ]);
            setInvoices(invoiceData.items || []);
            setSuppliers(supplierData.items || []);
        } catch (err: any) {
            setError(err?.message || t('errors.invoices.loadFailed'));
        } finally {
            setIsLoading(false);
        }
    }, [api, t]);

    useEffect(() => {
        loadInvoices();
    }, [loadInvoices]);

    const filteredInvoices = useMemo(() => invoices.filter(invoice => {
        const normalizedSearch = search.trim().toLowerCase();
        const matchesSearch = !normalizedSearch
            || invoice.invoice_number.toLowerCase().includes(normalizedSearch)
            || (invoice.supplier_name || '').toLowerCase().includes(normalizedSearch);
        const matchesSupplier = !supplierFilter || String(invoice.supplier_id) === supplierFilter;
        const matchesStatus = !statusFilter || invoice.status === statusFilter;
        return matchesSearch && matchesSupplier && matchesStatus;
    }), [invoices, search, statusFilter, supplierFilter]);

    const columns: Column<PurchaseInvoice>[] = [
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
            cell: (row) => formatCurrency(payableTotal(row))
        },
        {
            header: t('common.status'),
            accessorKey: 'status',
            cell: (row) => (
                <StatusBadge 
                    variant={row.status === 'POSTED' ? 'success' : row.status === 'DRAFT' ? 'warning' : 'danger'}
                >
                    {t(`invoices.status.${row.status.toLowerCase()}`)}
                </StatusBadge>
            )
        },
        {
            header: t('common.actions'),
            cell: (row) => (
                <div className="flex gap-2">
                    <Button variant="ghost" size="sm" onClick={(event) => { event.stopPropagation(); navigate(`/purchase-invoices/${row.id}`); }}>
                        {t('common.view')}
                    </Button>
                    <Button variant="ghost" size="sm" onClick={(event) => { event.stopPropagation(); navigate(`/suppliers/${row.supplier_id}/statement`); }}>
                        {t('suppliers.actions.viewStatement')}
                    </Button>
                </div>
            )
        }
    ];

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
                            {formatCurrency(invoices.reduce((sum, inv) => sum + (inv.status === 'POSTED' ? payableTotal(inv) : 0), 0))}
                        </div>
                    </CardContent>
                </Card>
                <Card>
                    <CardHeader>
                        <CardTitle>{t('invoices.stats.pendingInvoices')}</CardTitle>
                    </CardHeader>
                    <CardContent>
                        <div className="text-2xl font-bold">
                            {invoices.filter(inv => inv.status === 'DRAFT').length}
                        </div>
                    </CardContent>
                </Card>
                <Card>
                    <CardHeader>
                        <CardTitle>{t('invoices.purchase.stats.returnedInvoices')}</CardTitle>
                    </CardHeader>
                    <CardContent>
                        <div className="text-2xl font-bold">{invoices.filter(inv => inv.status === 'CANCELLED').length}</div>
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
                    <Table 
          data={filteredInvoices}
                        columns={columns} 
                        isLoading={isLoading} 
                        onRowClick={(row) => navigate(`/purchase-invoices/${row.id}`)}
                    />
                </CardContent>
            </Card>
        </div>
    );
};

export default PurchaseInvoicesPage;
