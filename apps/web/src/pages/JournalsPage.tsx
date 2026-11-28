import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Button, Card, CardContent, CardHeader, CardTitle, DateRangePicker, Input, PageHeader, Select, StatusBadge, Table, Column } from '@dms/ui';
import { useNavigate } from 'react-router-dom';
import { BackButton } from '../components/BackButton';
import PermissionGate from '../components/PermissionGate';
import { useApi } from '../hooks/useApi';
import { PERMISSIONS } from '../lib/permissions';
import { JournalEntry } from '../types/journal';
import { useTranslation } from 'react-i18next';
import { toLocalDateInputValue } from '../utils/format';
import '../styles/JournalsPage.css';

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

const sourceDocumentTypes = new Set([
    'POS_SALES', 'POS_RETURNS', 'PURCHASE_INVOICE', 'PURCHASE_RETURN',
    'SALES_INVOICE', 'SALES_RETURN', 'SUPPLIER_PAYMENT', 'CUSTOMER_RECEIPT'
]);

export const JournalsPage: React.FC = () => {
    const api = useApi();
    const navigate = useNavigate();
    const { t, i18n } = useTranslation();
    const [entries, setEntries] = useState<JournalEntry[]>([]);
    const [statusFilter, setStatusFilter] = useState<'all' | 'draft' | 'posted'>('all');
    const [search, setSearch] = useState('');
    const [debouncedSearch, setDebouncedSearch] = useState('');
    const [range, setRange] = useState(() => {
        const now = new Date();
        const start = new Date(now.getFullYear(), now.getMonth(), 1);
        return {
            startDate: toLocalDateInputValue(start),
            endDate: toLocalDateInputValue(now)
        };
    });
    const [isLoading, setIsLoading] = useState(true);
    const [error, setError] = useState('');
    const [page, setPage] = useState(1);
    const [pageSize, setPageSize] = useState(25);
    const [pageInfo, setPageInfo] = useState({ page: 1, pageSize: 25, total: 0, pageCount: 1 });
    const [summary, setSummary] = useState({ drafts: 0, posted: 0, unbalanced: 0, totalDebit: 0, totalCredit: 0 });

    useEffect(() => {
        const handler = setTimeout(() => {
            const trimmed = search.trim();
            setDebouncedSearch(trimmed.length >= 2 ? trimmed : '');
        }, 300);
        return () => clearTimeout(handler);
    }, [search]);

    const loadEntries = useCallback(async () => {
        setIsLoading(true);
        setError('');
        try {
            const params = new URLSearchParams();
            params.set('startDate', toRangeIso(range.startDate, false));
            params.set('endDate', toRangeIso(range.endDate, true));
            if (statusFilter !== 'all') params.set('status', statusFilter);
            if (debouncedSearch) params.set('search', debouncedSearch);
            params.set('page', String(page));
            params.set('pageSize', String(pageSize));
            const data = await api<{
                items: JournalEntry[];
                summary: typeof summary;
                pagination: typeof pageInfo;
            }>(`/accounting/entries?${params.toString()}`);
            setEntries(data.items || []);
            setSummary(data.summary || { drafts: 0, posted: 0, unbalanced: 0, totalDebit: 0, totalCredit: 0 });
            setPageInfo(data.pagination || { page, pageSize, total: 0, pageCount: 1 });
        } catch (err: any) {
            setError(err?.message || t('errors.journals.loadFailed'));
        } finally {
            setIsLoading(false);
        }
    }, [api, debouncedSearch, page, pageSize, range, statusFilter, t]);

    useEffect(() => {
        loadEntries();
    }, [loadEntries]);

    useEffect(() => {
        setPage(1);
    }, [debouncedSearch, range.startDate, range.endDate, statusFilter]);

    const locale = i18n.language === 'ar' ? 'ar' : 'en-US';
    const formatDate = useCallback((value: string) => {
        const date = new Date(value);
        if (Number.isNaN(date.getTime())) return value;
        return new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric', year: 'numeric' }).format(date);
    }, [locale]);

    const columns: Column<JournalEntry>[] = useMemo(
        () => [
            {
                header: t('journals.table.date'),
                accessorKey: 'date',
                cell: (row: JournalEntry) => formatDate(row.date)
            },
            {
                header: t('journals.table.description'),
                accessorKey: 'description',
                cell: (row: JournalEntry) => (
                    <div className="journals-table__desc">
                        <div className="journals-table__title">{row.description}</div>
                        {row.source_type && (
                            <div className="journals-table__meta">
                                {t('journals.table.source', { type: row.source_type, id: row.source_id })}
                            </div>
                        )}
                    </div>
                )
            },
            {
                header: t('common.status'),
                accessorKey: 'posted',
                cell: (row: JournalEntry) => (
                    <StatusBadge variant={row.posted ? 'success' : 'warning'} size="sm">
                        {row.posted ? t('journals.status.posted') : t('journals.status.draft')}
                    </StatusBadge>
                )
            },
            {
                header: t('journals.table.debit'),
                accessorKey: 'total_debit',
                type: 'numeric',
                cell: (row: JournalEntry) => (
                    <span className="financial-amount financial-debit">
                        {(row.total_debit ?? 0).toLocaleString(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                    </span>
                )
            },
            {
                header: t('journals.table.credit'),
                accessorKey: 'total_credit',
                type: 'numeric',
                cell: (row: JournalEntry) => (
                    <span className="financial-amount financial-credit">
                        {(row.total_credit ?? 0).toLocaleString(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                    </span>
                )
            },
            {
                header: 'المستند الأصلي',
                accessorKey: 'source_id',
                cell: (row: JournalEntry) => sourceDocumentTypes.has(String(row.source_type || '')) ? (
                    <Button
                        variant="ghost"
                        size="sm"
                        onClick={(event) => {
                            event.stopPropagation();
                            navigate(`/journals/${row.id}?source=1`);
                        }}
                    >
                        عرض الأصل
                    </Button>
                ) : '—'
            }
        ],
        [formatDate, locale, navigate, t]
    );

    const tableFooter = useMemo(() => {
        if (!entries.length) return null;
        return (
            <tr>
                <td colSpan={3}>{t('common.total', 'المجموع العام')}</td>
                <td className="numeric font-financial">
                    {summary.totalDebit.toLocaleString(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                </td>
                <td className="numeric font-financial">
                    {summary.totalCredit.toLocaleString(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                </td>
                <td></td>
            </tr>
        );
    }, [entries.length, locale, summary.totalCredit, summary.totalDebit, t]);

    return (
        <div className="journals-page">
            <PageHeader
                title={t('nav.routes.journals.title')}
                subtitle={t('nav.routes.journals.subtitle')}
                backButton={<BackButton />}
                actions={(
                    <div className="journals-page__header-actions">
                        <PermissionGate perm={PERMISSIONS.ACC_CREATE_JOURNAL} tooltip={t('errors.journals.createDenied')}>
                            <Button variant="secondary" onClick={() => navigate('/opening-balances')}>
                                الأرصدة الافتتاحية
                            </Button>
                        </PermissionGate>
                        <PermissionGate perm={PERMISSIONS.ACC_CREATE_JOURNAL} tooltip={t('errors.journals.createDenied')}>
                            <Button variant="primary" onClick={() => navigate('/journals/new')}>
                                {t('journals.actions.new')}
                            </Button>
                        </PermissionGate>
                    </div>
                )}
            />

            {error && <div className="journals-page__error">{error}</div>}
            {isLoading && <div className="journals-page__loading">{t('journals.loading')}</div>}

            <div className="journals-page__filters">
                <Input
                    label={t('common.search')}
                    value={search}
                    onChange={(event) => setSearch(event.target.value)}
                    placeholder={t('journals.searchPlaceholder')}
                />
                <Select
                    label={t('common.status')}
                    value={statusFilter}
                    onChange={(event) => setStatusFilter(event.target.value as 'all' | 'draft' | 'posted')}
                >
                    <option value="all">{t('common.all')}</option>
                    <option value="draft">{t('journals.status.draft')}</option>
                    <option value="posted">{t('journals.status.posted')}</option>
                </Select>
                <div className="journals-page__range">
                    <DateRangePicker
                        value={range}
                        onChange={setRange}
                        startLabel={t('common.startDate')}
                        endLabel={t('common.endDate')}
                        separatorLabel={t('common.to')}
                    />
                </div>
            </div>

            <div className="journals-page__summary">
                <Card>
                    <CardHeader>
                        <CardTitle>{t('journals.summary.title')}</CardTitle>
                    </CardHeader>
                    <CardContent>
                        <div className="journals-page__summary-grid">
                            <div>
                                <div className="journals-page__summary-label">{t('journals.summary.drafts')}</div>
                                <div className="journals-page__summary-value">{summary.drafts}</div>
                            </div>
                            <div>
                                <div className="journals-page__summary-label">{t('journals.summary.posted')}</div>
                                <div className="journals-page__summary-value">{summary.posted}</div>
                            </div>
                            <div>
                                <div className="journals-page__summary-label">{t('journals.summary.unbalanced')}</div>
                                <div className="journals-page__summary-value">{summary.unbalanced}</div>
                            </div>
                        </div>
                    </CardContent>
                </Card>
            </div>

            <Card>
                <CardHeader>
                    <CardTitle>{t('journals.table.title')}</CardTitle>
                </CardHeader>
                <CardContent>
                    <Table
                        data={entries}
                        columns={columns}
                        isLoading={isLoading}
                        onRowClick={(row) => navigate(`/journals/${row.id}`)}
                        footer={tableFooter}
                        density="compact"
                    />
                    <div className="journals-page__pagination" aria-label={t('common.pagination.label', 'ترقيم الصفحات')}>
                        <Select
                            aria-label={t('common.pagination.pageSize', 'عدد السجلات في الصفحة')}
                            value={String(pageSize)}
                            onChange={(event) => {
                                setPageSize(Number(event.target.value));
                                setPage(1);
                            }}
                        >
                            <option value="25">25</option>
                            <option value="50">50</option>
                            <option value="100">100</option>
                        </Select>
                        <span>
                            {t('common.pagination.pageOf', {
                                current: pageInfo.page,
                                total: pageInfo.pageCount,
                                defaultValue: `الصفحة ${pageInfo.page} من ${pageInfo.pageCount}`
                            })}
                            {' · '}
                            {t('common.pagination.totalRecords', { total: pageInfo.total, defaultValue: `${pageInfo.total} سجل` })}
                        </span>
                        <Button variant="secondary" size="sm" disabled={page <= 1} onClick={() => setPage(current => Math.max(1, current - 1))}>
                            {t('common.previous', 'السابق')}
                        </Button>
                        <Button variant="secondary" size="sm" disabled={page >= pageInfo.pageCount} onClick={() => setPage(current => Math.min(pageInfo.pageCount, current + 1))}>
                            {t('common.next', 'التالي')}
                        </Button>
                    </div>
                    {!isLoading && entries.length === 0 && (
                        <div className="journals-page__empty">{t('journals.empty')}</div>
                    )}
                </CardContent>
            </Card>
        </div>
    );
};

export default JournalsPage;
