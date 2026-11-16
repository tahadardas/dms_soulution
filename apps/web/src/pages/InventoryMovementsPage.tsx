import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Card, CardContent, CardHeader, CardTitle, DateRangePicker, DMSColumnDef, DMSDataTable, PageHeader, Select, StatusBadge } from '@dms/ui';
import { BackButton } from '../components/BackButton';
import { Branch, InventoryMovement } from '../types/inventory';
import { useTranslation } from 'react-i18next';
import { toLocalDateInputValue } from '../utils/format';
import { dmsQueryKeys } from '../query/queryKeys';
import { useDmsQuery, useDmsQueryScope } from '../query/useDmsQuery';
import '../styles/InventoryMovementsPage.css';

const TYPE_OPTIONS = [
    'IN',
    'OUT',
    'ADJUST',
    'TRANSFER_IN',
    'TRANSFER_OUT',
    'SALE',
    'RETURN'
];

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

export const InventoryMovementsPage: React.FC = () => {
    const { t, i18n } = useTranslation();
    const scope = useDmsQueryScope();
    const [typeFilter, setTypeFilter] = useState('');
    const [branchId, setBranchId] = useState('');
    const [sorting, setSorting] = useState<Array<{ id: string; desc: boolean }>>([{ id: 'date', desc: true }]);
    const [pagination, setPagination] = useState({ pageIndex: 0, pageSize: 25 });
    const [range, setRange] = useState(() => {
        const now = new Date();
        const start = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 7);
        return {
            startDate: toLocalDateInputValue(start),
            endDate: toLocalDateInputValue(now)
        };
    });
    const filters = useMemo(() => ({
        startDate: toRangeIso(range.startDate, false),
        endDate: toRangeIso(range.endDate, true),
        type: typeFilter || null,
        branchId: branchId || null,
        page: pagination.pageIndex + 1,
        pageSize: pagination.pageSize,
        sortBy: sorting[0]?.id || 'date',
        sortDir: sorting[0]?.desc ? 'desc' : 'asc'
    }), [branchId, pagination.pageIndex, pagination.pageSize, range.endDate, range.startDate, sorting, typeFilter]);
    const queryString = useMemo(() => {
        const params = new URLSearchParams({
            startDate: filters.startDate,
            endDate: filters.endDate,
            page: String(filters.page),
            pageSize: String(filters.pageSize),
            sortBy: filters.sortBy,
            sortDir: filters.sortDir
        });
        if (filters.type) params.set('type', filters.type);
        if (filters.branchId) params.set('branchId', filters.branchId);
        return params.toString();
    }, [filters]);
    const branchesQuery = useDmsQuery<{ items: Branch[] }>({
        queryKey: dmsQueryKeys.branches(scope),
        path: '/branches',
        staleTime: 5 * 60_000
    });
    const movementsQuery = useDmsQuery<{
        items: InventoryMovement[];
        total: number;
        page: number;
        pageSize: number;
        pageCount: number;
        summary: { total: number; inbound: number; outbound: number };
    }>({
        queryKey: dmsQueryKeys.inventoryMovements(scope, filters),
        path: `/inventory/movements?${queryString}`,
        staleTime: 10_000
    });
    const branches = branchesQuery.data?.items || [];
    const movements = movementsQuery.data?.items || [];
    const summary = movementsQuery.data?.summary || { total: 0, inbound: 0, outbound: 0 };

    useEffect(() => {
        setPagination((current) => current.pageIndex === 0 ? current : { ...current, pageIndex: 0 });
    }, [branchId, range.endDate, range.startDate, typeFilter]);

    const locale = i18n.language === 'ar' ? 'ar' : 'en-US';
    const formatDateTime = useCallback((value: string) => {
        const date = new Date(value);
        if (Number.isNaN(date.getTime())) return value;
        return new Intl.DateTimeFormat(locale, {
            month: 'short',
            day: 'numeric',
            hour: 'numeric',
            minute: '2-digit'
        }).format(date);
    }, [locale]);

    const columns: DMSColumnDef<InventoryMovement>[] = useMemo(
        () => [
            {
                header: t('inventory.movements.table.date'),
                accessorKey: 'date',
                cell: ({ row }) => formatDateTime(row.original.date)
            },
            {
                header: t('inventory.movements.table.item'),
                accessorKey: 'product_name',
                cell: ({ row }) => row.original.product_name || t('inventory.movements.table.itemFallback', { id: row.original.product_id })
            },
            {
                header: t('inventory.movements.table.type'),
                accessorKey: 'type',
                cell: ({ row }) => (
                    <StatusBadge variant={row.original.type.includes('OUT') || row.original.type === 'SALE' ? 'danger' : 'success'} size="sm">
                        {row.original.type}
                    </StatusBadge>
                )
            },
            {
                header: t('inventory.movements.table.quantity'),
                accessorKey: 'quantity',
                cell: ({ row }) => row.original.quantity
            },
            {
                header: t('inventory.movements.table.branch'),
                accessorKey: 'branch_name',
                cell: ({ row }) => row.original.branch_name || t('common.placeholder')
            },
            {
                header: t('inventory.movements.table.reason'),
                accessorKey: 'reason',
                enableSorting: false,
                cell: ({ row }) => row.original.reason || row.original.description || t('common.placeholder')
            }
        ],
        [formatDateTime, t]
    );

    return (
        <div className="inventory-movements-page">
            <PageHeader
                title={t('inventory.movements.title')}
                subtitle={t('inventory.movements.subtitle')}
                backButton={<BackButton />}
                actions={(
                    <div className="inventory-movements-page__actions">
                        <DateRangePicker
                            value={range}
                            onChange={setRange}
                            startLabel={t('common.startDate')}
                            endLabel={t('common.endDate')}
                            separatorLabel={t('common.to')}
                        />
                    </div>
                )}
            />

            <div className="inventory-movements-page__filters">
                <Select
                    label={t('inventory.movements.filters.type')}
                    value={typeFilter}
                    onChange={(event) => setTypeFilter(event.target.value)}
                >
                    <option value="">{t('inventory.movements.filters.allTypes')}</option>
                    {TYPE_OPTIONS.map((type) => (
                        <option key={type} value={type}>{type}</option>
                    ))}
                </Select>
                <Select
                    label={t('inventory.movements.filters.branch')}
                    value={branchId}
                    onChange={(event) => setBranchId(event.target.value)}
                >
                    <option value="">{t('inventory.movements.filters.allBranches')}</option>
                    {branches.map((branch) => (
                        <option key={branch.id} value={branch.id}>{branch.name}</option>
                    ))}
                </Select>
            </div>

            <div className="inventory-movements-page__summary">
                <Card>
                    <CardHeader>
                        <CardTitle>{t('inventory.movements.summary.title')}</CardTitle>
                    </CardHeader>
                    <CardContent>
                        <div className="inventory-movements-page__summary-grid">
                            <div>
                                <div className="inventory-movements-page__summary-label">{t('inventory.movements.summary.total')}</div>
                                <div className="inventory-movements-page__summary-value">{summary.total}</div>
                            </div>
                            <div>
                                <div className="inventory-movements-page__summary-label">{t('inventory.movements.summary.inbound')}</div>
                                <div className="inventory-movements-page__summary-value">{summary.inbound}</div>
                            </div>
                            <div>
                                <div className="inventory-movements-page__summary-label">{t('inventory.movements.summary.outbound')}</div>
                                <div className="inventory-movements-page__summary-value">{summary.outbound}</div>
                            </div>
                        </div>
                    </CardContent>
                </Card>
            </div>

            <Card>
                <CardHeader>
                    <CardTitle>{t('inventory.movements.table.title')}</CardTitle>
                </CardHeader>
                <CardContent>
                    <DMSDataTable
                        data={movements}
                        columns={columns}
                        getRowId={(row) => String(row.id)}
                        preferenceKey={`inventory-movements:${scope.userId}`}
                        sorting={sorting}
                        onSortingChange={setSorting}
                        pagination={pagination}
                        onPaginationChange={setPagination}
                        manualSorting
                        manualFiltering
                        manualPagination
                        pageCount={movementsQuery.data?.pageCount || 1}
                        totalCount={movementsQuery.data?.total || 0}
                        isLoading={movementsQuery.isPending || movementsQuery.isFetching}
                        errorMessage={movementsQuery.error?.message}
                        emptyMessage={t('inventory.movements.empty')}
                        loadingMessage={t('inventory.movements.loading')}
                        errorTitle={t('errors.inventory.movementsLoadFailed')}
                        previousLabel={t('common.previous')}
                        nextLabel={t('common.next')}
                        pageLabel={(current, total) => t('common.pagination.pageOf', { current, total })}
                        totalLabel={(total) => t('common.pagination.totalRecords', { total })}
                        columnSettingsLabel={t('common.columns')}
                    />
                </CardContent>
            </Card>
        </div>
    );
};

export default InventoryMovementsPage;
