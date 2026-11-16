import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
    Button,
    Card,
    CardContent,
    CardHeader,
    CardTitle,
    Column,
    DateRangePicker,
    PageHeader,
    Select,
    Table
} from '@dms/ui';
import { BackButton } from '../components/BackButton';
import { useApi } from '../hooks/useApi';
import { useCurrency } from '../hooks/useCurrency';
import { withQuery } from '../lib/query';
import { Branch } from '../types/inventory';
import { formatMoney, normalizeLocale, toLocalDateInputValue } from '../utils/format';
import { useTranslation } from 'react-i18next';
import '../styles/ReportsDetailPage.css';

type WasteSummary = {
    id?: string;
    reason_code: string;
    count: number;
    quantity: number;
    total_cost: number;
};

type WasteReportResponse = {
    total: { count: number; total_cost: number };
    byReason: WasteSummary[];
};

const getInitialRange = () => {
    const now = new Date();
    const start = new Date(now.getFullYear(), now.getMonth(), 1);
    return {
        startDate: toLocalDateInputValue(start),
        endDate: toLocalDateInputValue(now)
    };
};

const ReportsWastePage: React.FC = () => {
    const api = useApi();
    const { t, i18n } = useTranslation();
    const currency = useCurrency();
    const locale = useMemo(() => normalizeLocale(i18n.language), [i18n.language]);
    const [range, setRange] = useState(getInitialRange);
    const [branchId, setBranchId] = useState('');
    const [branches, setBranches] = useState<Branch[]>([]);
    const [rows, setRows] = useState<WasteSummary[]>([]);
    const [total, setTotal] = useState({ count: 0, total_cost: 0 });
    const [isLoading, setIsLoading] = useState(true);
    const [error, setError] = useState('');

    const formatMoneyValue = useCallback(
        (value: number) => formatMoney(value, currency, locale),
        [currency, locale]
    );

    const reasonLabel = useCallback(
        (reasonCode: string) => t(`reports.waste.reasons.${reasonCode}`, { defaultValue: reasonCode }),
        [t]
    );

    const loadBranches = useCallback(async () => {
        try {
            const data = await api<{ items: Branch[] }>('/branches');
            setBranches(data.items || []);
        } catch {
            setBranches([]);
        }
    }, [api]);

    const load = useCallback(async () => {
        setIsLoading(true);
        setError('');
        try {
            const params = new URLSearchParams({
                startDate: range.startDate,
                endDate: range.endDate
            });
            if (branchId) params.set('branchId', branchId);
            const data = await api<WasteReportResponse>(withQuery('/reports/waste', params));
            setRows(data.byReason || []);
            setTotal({
                count: Number(data.total?.count || 0),
                total_cost: Number(data.total?.total_cost || 0)
            });
        } catch (err: any) {
            setError(err?.message || t('errors.reports.wasteLoadFailed'));
            setRows([]);
            setTotal({ count: 0, total_cost: 0 });
        } finally {
            setIsLoading(false);
        }
    }, [api, branchId, range, t]);

    useEffect(() => {
        void loadBranches();
    }, [loadBranches]);

    useEffect(() => {
        void load();
    }, [load]);

    const columns = useMemo<Column<WasteSummary>[]>(() => [
        {
            header: t('reports.waste.table.reason'),
            accessorKey: 'reason_code',
            cell: (row) => reasonLabel(row.reason_code)
        },
        {
            header: t('reports.waste.table.events'),
            accessorKey: 'count',
            cell: (row) => Number(row.count || 0)
        },
        {
            header: t('reports.waste.table.quantity'),
            accessorKey: 'quantity',
            cell: (row) => Number(row.quantity || 0)
        },
        {
            header: t('reports.waste.table.cost'),
            accessorKey: 'total_cost',
            cell: (row) => formatMoneyValue(Number(row.total_cost || 0))
        }
    ], [formatMoneyValue, reasonLabel, t]);

    const handleExport = () => {
        if (rows.length === 0) return;
        const header = [
            t('reports.waste.table.reason'),
            t('reports.waste.table.events'),
            t('reports.waste.table.quantity'),
            t('reports.waste.table.cost')
        ];
        const dataRows = rows.map((row) => [
            reasonLabel(row.reason_code),
            String(row.count || 0),
            String(row.quantity || 0),
            formatMoneyValue(Number(row.total_cost || 0))
        ]);
        const csv = [header, ...dataRows]
            .map((line) => line.map((cell) => `"${String(cell).replace(/"/g, '""')}"`).join(','))
            .join('\n');
        const blob = new Blob(['\uFEFF', csv], { type: 'text/csv;charset=utf-8;' });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = `waste-report-${range.startDate}-${range.endDate}.csv`;
        link.click();
        URL.revokeObjectURL(url);
    };

    return (
        <div className="report-page">
            <PageHeader
                title={t('reports.waste.title')}
                subtitle={t('reports.waste.subtitle')}
                backButton={<BackButton />}
                actions={(
                    <div className="report-page__actions">
                        <Button variant="secondary" onClick={handleExport} disabled={rows.length === 0}>
                            {t('common.exportCsv')}
                        </Button>
                        <Button variant="ghost" onClick={() => window.print()} disabled={rows.length === 0}>
                            {t('common.print')}
                        </Button>
                    </div>
                )}
            />

            {error && <div className="report-page__error">{error}</div>}

            <div className="report-page__filters">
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
                    <CardTitle>{t('reports.waste.summary.title')}</CardTitle>
                </CardHeader>
                <CardContent>
                    <div className="report-page__summary-grid">
                        <div>
                            <div className="report-page__summary-label">{t('reports.waste.summary.totalCost')}</div>
                            <div className="report-page__summary-value">{formatMoneyValue(total.total_cost)}</div>
                        </div>
                        <div>
                            <div className="report-page__summary-label">{t('reports.waste.summary.events')}</div>
                            <div className="report-page__summary-value">{total.count}</div>
                        </div>
                        <div>
                            <div className="report-page__summary-label">{t('reports.waste.summary.reasons')}</div>
                            <div className="report-page__summary-value">{rows.length}</div>
                        </div>
                    </div>
                </CardContent>
            </Card>

            <Card>
                <CardHeader className="report-page__table-header">
                    <CardTitle>{t('reports.waste.resultsTitle')}</CardTitle>
                    <span className="report-page__table-meta">{t('common.rowsCount', { count: rows.length })}</span>
                </CardHeader>
                <CardContent>
                    {(isLoading || rows.length > 0) && (
                        <Table data={rows} columns={columns} isLoading={isLoading} />
                    )}
                    {!isLoading && rows.length === 0 && !error && (
                        <div className="report-page__empty">{t('reports.waste.empty')}</div>
                    )}
                </CardContent>
            </Card>
        </div>
    );
};

export default ReportsWastePage;
