import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Button, Card, CardContent, CardHeader, CardTitle, Input, PageHeader, Select, StatusBadge, Table, Column } from '@dms/ui';
import { AlertTriangle, RefreshCw } from 'lucide-react';
import { BackButton } from '../components/BackButton';
import { useApi } from '../hooks/useApi';
import { useTranslation } from 'react-i18next';
import { Branch, InventoryAlert } from '../types/inventory';
import '../styles/InventoryPage.css';

export const InventoryLowStockAlertsPage: React.FC = () => {
    const api = useApi();
    const { t } = useTranslation();
    const [alerts, setAlerts] = useState<InventoryAlert[]>([]);
    const [branches, setBranches] = useState<Branch[]>([]);
    const [branchId, setBranchId] = useState('');
    const [threshold, setThreshold] = useState('');
    const [isLoading, setIsLoading] = useState(true);
    const [error, setError] = useState('');

    const loadBranches = useCallback(async () => {
        try {
            const data = await api<{ items: Branch[] }>('/branches');
            setBranches(data.items || []);
        } catch {
            setBranches([]);
        }
    }, [api]);

    const loadAlerts = useCallback(async () => {
        setIsLoading(true);
        setError('');
        try {
            const params = new URLSearchParams();
            if (branchId) params.set('branchId', branchId);
            if (threshold) params.set('threshold', threshold);
            const data = await api<{ items: InventoryAlert[] }>(`/inventory/alerts/low-stock?${params.toString()}`);
            setAlerts(data.items || []);
        } catch (err: any) {
            setError(err?.message || t('errors.inventory.loadFailed'));
        } finally {
            setIsLoading(false);
        }
    }, [api, branchId, threshold, t]);

    useEffect(() => {
        loadBranches();
    }, [loadBranches]);

    useEffect(() => {
        loadAlerts();
    }, [loadAlerts]);

    const criticalCount = useMemo(
        () => alerts.filter((item) => Number(item.on_hand || 0) <= 0).length,
        [alerts]
    );

    const columns: Column<InventoryAlert>[] = useMemo(() => [
        {
            header: t('inventory.alerts.item'),
            accessorKey: 'name',
            cell: (row) => (
                <div className="inventory-table__title">
                    <div className="inventory-table__name">{row.name}</div>
                    <div className="inventory-table__sku">{t('inventory.table.sku', { sku: row.sku })}</div>
                </div>
            )
        },
        {
            header: t('inventory.table.category'),
            accessorKey: 'category_name',
            cell: (row) => row.category_name || t('inventory.table.uncategorized')
        },
        { header: t('inventory.alerts.onHand'), accessorKey: 'on_hand' },
        { header: t('inventory.alerts.threshold'), accessorKey: 'threshold' },
        {
            header: t('common.status'),
            cell: (row) => (
                <StatusBadge variant={Number(row.on_hand || 0) <= 0 ? 'danger' : 'warning'} size="sm">
                    {Number(row.on_hand || 0) <= 0
                        ? t('inventory.alerts.outOfStock')
                        : t('inventory.alerts.lowStock')}
                </StatusBadge>
            )
        }
    ], [t]);

    return (
        <div className="inventory-page">
            <PageHeader
                title={t('inventory.lowStockPage.title')}
                subtitle={t('inventory.lowStockPage.subtitle')}
                backButton={<BackButton />}
                actions={(
                    <Button variant="secondary" onClick={loadAlerts} disabled={isLoading}>
                        <RefreshCw size={16} />
                        {t('common.refresh')}
                    </Button>
                )}
            />

            {error && <div className="inventory-page__error">{error}</div>}

            <div className="inventory-page__grid">
                <Card>
                    <CardHeader>
                        <CardTitle>{t('common.filters')}</CardTitle>
                    </CardHeader>
                    <CardContent>
                        <div className="inventory-page__filters">
                            <Select
                                label={t('inventory.filters.branch')}
                                value={branchId}
                                onChange={(event) => setBranchId(event.target.value)}
                            >
                                <option value="">{t('inventory.filters.allBranches')}</option>
                                {branches.map((branch) => (
                                    <option key={branch.id} value={branch.id}>{branch.name}</option>
                                ))}
                            </Select>
                            <Input
                                type="number"
                                min="0"
                                label={t('inventory.lowStockPage.thresholdOverride')}
                                value={threshold}
                                onChange={(event) => setThreshold(event.target.value)}
                                placeholder={t('inventory.lowStockPage.thresholdPlaceholder')}
                            />
                        </div>
                    </CardContent>
                </Card>

                <Card>
                    <CardHeader>
                        <CardTitle>{t('inventory.lowStockPage.summaryTitle')}</CardTitle>
                    </CardHeader>
                    <CardContent>
                        <div className="inventory-page__summary">
                            <div className="inventory-page__summary-item">
                                <span className="inventory-page__summary-label">{t('inventory.summary.lowStock')}</span>
                                <span className="inventory-page__summary-value">{alerts.length}</span>
                                <span className="inventory-page__summary-hint">{t('inventory.lowStockPage.lowStockHint')}</span>
                            </div>
                            <div className="inventory-page__summary-item">
                                <span className="inventory-page__summary-label">{t('inventory.alerts.outOfStock')}</span>
                                <span className="inventory-page__summary-value">{criticalCount}</span>
                                <span className="inventory-page__summary-hint">{t('inventory.lowStockPage.outOfStockHint')}</span>
                            </div>
                        </div>
                    </CardContent>
                </Card>
            </div>

            <Card>
                <CardHeader className="inventory-page__table-header">
                    <CardTitle>
                        <AlertTriangle size={18} />
                        {t('inventory.lowStockPage.tableTitle')}
                    </CardTitle>
                </CardHeader>
                <CardContent>
                    {isLoading ? (
                        <div className="inventory-page__loading">{t('inventory.loading')}</div>
                    ) : alerts.length > 0 ? (
                        <Table data={alerts} columns={columns} />
                    ) : (
                        <div className="inventory-page__empty">
                            <div className="inventory-page__empty-title">{t('inventory.alerts.emptyTitle')}</div>
                            <div className="inventory-page__empty-description">
                                {t('inventory.alerts.emptyDescription')}
                            </div>
                        </div>
                    )}
                </CardContent>
            </Card>
        </div>
    );
};

export default InventoryLowStockAlertsPage;
