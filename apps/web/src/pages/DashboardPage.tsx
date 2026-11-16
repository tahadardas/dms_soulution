import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Button, Card, CardContent, CardHeader, CardTitle, DateRangePicker, StatusBadge, Table, Column, Skeleton } from '@dms/ui';
import { useNavigate } from 'react-router-dom';
import { useApi } from '../hooks/useApi';
import { useAuth } from '../context/AuthContext';
import { withQuery } from '../lib/query';
import { useTranslation } from 'react-i18next';
import { useCurrency } from '../hooks/useCurrency';
import { formatDate, formatMoney, normalizeLocale, toLocalDateInputValue } from '../utils/format';
import { 
    TrendingUp, 
    ShoppingCart, 
    ArrowUpRight, 
    Wallet, 
    AlertTriangle, 
    Calendar,
    ChevronRight,
    Zap
} from 'lucide-react';
import '../styles/DashboardPage.css';

interface DashboardStats {
    totalSales: number;
    totalCOGS: number;
    grossMargin: number;
    totalOrders: number;
    averageOrderValue: number;
    lowStockCount: number;
    cashOnHand: number;
    lowStockItems?: Array<{ id: number; name: string; stock_quantity: number; min_stock_level: number }>;
}

interface DailySale {
    date: string;
    revenue: number;
    id?: string;
}

type ExceptionMetric = { count: number; amount?: number };
interface DailyExceptions {
    returns: ExceptionMetric;
    voids: ExceptionMetric;
    highDiscounts: ExceptionMetric;
    cashVariance: ExceptionMetric;
    negativeStock: ExceptionMetric;
    waste: ExceptionMetric;
    failedPrinting: ExceptionMetric;
}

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

const KPICard: React.FC<{
    title: string;
    value: React.ReactNode;
    hint?: string;
    badgeText?: React.ReactNode;
    badgeVariant?: 'success' | 'warning' | 'danger' | 'info';
    actionLabel?: string;
    onAction?: () => void;
    icon: React.ReactNode;
    trend?: 'up' | 'down' | 'neutral';
}> = ({ title, value, hint, badgeText, badgeVariant = 'info', actionLabel, onAction, icon, trend }) => (
    <Card padding="lg" className={`dashboard-kpi dashboard-kpi--${badgeVariant}`}>
        <div className="dashboard-kpi__header">
            <div className="dashboard-kpi__icon-box">
                {icon}
            </div>
            {badgeText && (
                <StatusBadge variant={badgeVariant} size="sm" className="dashboard-kpi__badge">
                    {badgeText}
                </StatusBadge>
            )}
        </div>
        <div className="dashboard-kpi__content">
            <span className="dashboard-kpi__label">{title}</span>
            <span className="dashboard-kpi__value">{value}</span>
            {hint && (
                <div className="dashboard-kpi__footer">
                    <span className={`dashboard-kpi__trend dashboard-kpi__trend--${trend || 'neutral'}`}>
                        {trend === 'up' && <ArrowUpRight size={14} />}
                        {hint}
                    </span>
                </div>
            )}
        </div>
        {actionLabel && onAction && (
            <button className="dashboard-kpi__action" onClick={onAction}>
                {actionLabel}
                <ChevronRight size={14} className="flip-rtl" />
            </button>
        )}
    </Card>
);

export const DashboardPage: React.FC = () => {
    const api = useApi();
    const { user } = useAuth();
    const navigate = useNavigate();
    const { t, i18n } = useTranslation();
    const [stats, setStats] = useState<DashboardStats | null>(null);
    const [sales, setSales] = useState<DailySale[]>([]);
    const [exceptions, setExceptions] = useState<DailyExceptions | null>(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState('');
    const [quickRange, setQuickRange] = useState<'today' | 'week' | 'month' | 'custom'>('today');
    const [range, setRange] = useState(() => {
        const now = new Date();
        const start = new Date(now.getFullYear(), now.getMonth(), now.getDate());
        return {
            startDate: toLocalDateInputValue(start),
            endDate: toLocalDateInputValue(now)
        };
    });

    const locale = useMemo(() => normalizeLocale(i18n.language), [i18n.language]);
    const currency = useCurrency();
    const formatCurrency = useCallback(
        (value: number) => formatMoney(value, currency, locale),
        [currency, locale]
    );
    const formatDateLabel = useCallback(
        (value: string) => formatDate(value, locale, { month: 'short', day: 'numeric' }),
        [locale]
    );

    const setRangeForQuick = (value: 'today' | 'week' | 'month') => {
        const now = new Date();
        if (value === 'today') {
            const today = toLocalDateInputValue(now);
            setRange({ startDate: today, endDate: today });
        } else if (value === 'week') {
            const start = new Date(now);
            start.setDate(now.getDate() - 6);
            setRange({ startDate: toLocalDateInputValue(start), endDate: toLocalDateInputValue(now) });
        } else {
            const start = new Date(now.getFullYear(), now.getMonth(), 1);
            setRange({ startDate: toLocalDateInputValue(start), endDate: toLocalDateInputValue(now) });
        }
        setQuickRange(value);
    };

    useEffect(() => {
        if (!user || user.mustChangePassword) return;
        const load = async () => {
            setLoading(true);
            setError('');
            try {
                const [statsData, dailySales, dailyExceptions] = await Promise.all([
                    api<DashboardStats>(
                        withQuery('/reports/dashboard', {
                            startDate: toRangeIso(range.startDate, false),
                            endDate: toRangeIso(range.endDate, true)
                        })
                    ),
                    api<DailySale[]>(
                        withQuery('/reports/daily-sales', {
                            startDate: toRangeIso(range.startDate, false),
                            endDate: toRangeIso(range.endDate, true)
                        })
                    ),
                    api<DailyExceptions>('/reports/daily-exceptions')
                ]);
                setStats(statsData);
                setSales(dailySales);
                setExceptions(dailyExceptions);
            } catch (err: any) {
                setError(err?.message || t('errors.dashboard.loadFailed'));
            } finally {
                setLoading(false);
            }
        };
        load();
    }, [api, range, t, user]);

    const salesColumns: Column<DailySale>[] = useMemo(
        () => [
            { header: t('reports.dashboard.table.date'), accessorKey: 'date', cell: (row: DailySale) => formatDateLabel(row.date) },
            { header: t('reports.dashboard.table.revenue'), accessorKey: 'revenue', cell: (row: DailySale) => formatCurrency(row.revenue || 0) }
        ],
        [formatCurrency, formatDateLabel, t]
    );

    const attentionItems = useMemo(() => {
        if (!exceptions) return [];
        const pendingOffline = Number(localStorage.getItem('dms_pending_sync') || 0);
        const items: Array<ExceptionMetric & { key: string; path?: string }> = [
            // These aggregate metrics do not yet include entity identifiers. Keep
            // them visible, but do not imply that a generic report is a drill-down.
            { key: 'returns', ...exceptions.returns },
            { key: 'voids', ...exceptions.voids },
            { key: 'highDiscounts', ...exceptions.highDiscounts },
            { key: 'cashVariance', ...exceptions.cashVariance, path: '/reports/sessions-z' },
            { key: 'negativeStock', ...exceptions.negativeStock, path: '/inventory/low-stock-alerts' },
            { key: 'waste', ...exceptions.waste, path: '/reports/waste' },
            { key: 'failedPrinting', ...exceptions.failedPrinting, path: '/printers/jobs?status=FAILED' },
            // POS is not an outbox inspector. Until that screen exists, show the
            // condition without a misleading action.
            { key: 'pendingSync', count: pendingOffline }
        ];
        return items.filter(item => Number(item.count || 0) > 0);
    }, [exceptions]);

    return (
        <div className="dashboard-v2" data-tour="dashboard-page">
            <div className="dashboard-hero">
                <div className="dashboard-hero__content">
                    <div className="hero-badge">{t('common.welcomeBack')}</div>
                    <h1>{t('nav.routes.dashboard.title')}</h1>
                    <p>{t('nav.routes.dashboard.subtitle')}</p>
                </div>
                <div className="dashboard-hero__actions" data-tour="dashboard-filters">
                    <div className="premium-filter-group">
                        <Button
                            variant={quickRange === 'today' ? 'primary' : 'ghost'}
                            size="sm"
                            onClick={() => setRangeForQuick('today')}
                        >
                            {t('reports.dashboard.quick.today')}
                        </Button>
                        <Button
                            variant={quickRange === 'week' ? 'primary' : 'ghost'}
                            size="sm"
                            onClick={() => setRangeForQuick('week')}
                        >
                            {t('reports.dashboard.quick.week')}
                        </Button>
                        <Button
                            variant={quickRange === 'month' ? 'primary' : 'ghost'}
                            size="sm"
                            onClick={() => setRangeForQuick('month')}
                        >
                            {t('reports.dashboard.quick.month')}
                        </Button>
                    </div>
                    <div className="premium-datepicker-wrapper">
                        <Calendar size={16} className="datepicker-icon" />
                        <DateRangePicker
                            value={range}
                            onChange={(next) => {
                                setRange(next);
                                setQuickRange('custom');
                            }}
                            startLabel={t('common.startDate')}
                            endLabel={t('common.endDate')}
                            separatorLabel="-"
                        />
                    </div>
                </div>
            </div>

            {error && <div className="dashboard-error-v2"><AlertTriangle /> {error}</div>}

            <div className="dashboard-grid-v2">
                <KPICard
                    title={t('reports.dashboard.kpis.sales')}
                    value={stats ? formatCurrency(stats.totalSales) : <Skeleton width="120px" height="30px" />}
                    hint={t('reports.dashboard.kpiHints.postedRevenue')}
                    icon={<TrendingUp size={24} />}
                    badgeText={stats ? t(`reports.dashboard.kpiBadges.${quickRange}`) : <Skeleton width="50px" height="18px" />}
                    badgeVariant="info"
                    trend="up"
                    actionLabel={t('reports.dashboard.actions.viewSales')}
                    onAction={() => navigate('/reports/sales')}
                />
                <KPICard
                    title={t('reports.dashboard.kpis.grossMargin')}
                    value={stats ? formatCurrency(stats.grossMargin) : <Skeleton width="120px" height="30px" />}
                    hint={stats ? t('reports.dashboard.kpiHints.marginRate', { value: ((stats.grossMargin / (stats.totalSales || 1)) * 100).toFixed(1) }) : undefined}
                    icon={<ArrowUpRight size={24} />}
                    badgeText={stats ? `${((stats.grossMargin / (stats.totalSales || 1)) * 100).toFixed(1)}%` : <Skeleton width="50px" height="18px" />}
                    badgeVariant={stats && stats.grossMargin >= 0 ? 'success' : 'danger'}
                    trend={stats && stats.grossMargin >= 0 ? 'up' : 'down'}
                    actionLabel={t('reports.dashboard.actions.viewMargins')}
                    onAction={() => navigate('/reports/margins')}
                />
                <KPICard
                    title={t('reports.dashboard.kpis.orders')}
                    value={stats ? stats.totalOrders.toString() : <Skeleton width="120px" height="30px" />}
                    hint={stats ? t('reports.dashboard.kpiHints.avgOrderValue', { value: formatCurrency(stats.averageOrderValue) }) : undefined}
                    icon={<ShoppingCart size={24} />}
                    badgeText={stats ? t('reports.dashboard.kpiBadges.tickets') : <Skeleton width="50px" height="18px" />}
                    badgeVariant="info"
                    actionLabel={t('reports.dashboard.actions.viewSessions')}
                    onAction={() => navigate('/reports/sessions-z')}
                />
                <KPICard
                    title={t('reports.dashboard.kpis.cashOnHand')}
                    value={stats ? formatCurrency(stats.cashOnHand) : <Skeleton width="120px" height="30px" />}
                    hint={t('reports.dashboard.kpiHints.openSessionsCash')}
                    icon={<Wallet size={24} />}
                    badgeText={stats ? t('reports.dashboard.kpiBadges.live') : <Skeleton width="50px" height="18px" />}
                    badgeVariant="success"
                    actionLabel={t('reports.dashboard.actions.viewSessions')}
                    onAction={() => navigate('/reports/sessions-z')}
                />
                <KPICard
                    title={t('reports.dashboard.kpis.lowStock')}
                    value={stats ? stats.lowStockCount.toString() : <Skeleton width="120px" height="30px" />}
                    hint={t('reports.dashboard.kpiHints.itemsNeedingRestock')}
                    icon={<AlertTriangle size={24} />}
                    badgeText={stats ? (stats.lowStockCount ? t('reports.dashboard.kpiBadges.critical') : t('reports.dashboard.kpiBadges.healthy')) : <Skeleton width="50px" height="18px" />}
                    badgeVariant={stats?.lowStockCount ? 'danger' : 'success'}
                    actionLabel={t('reports.dashboard.actions.viewInventory')}
                    onAction={() => navigate('/inventory/low-stock-alerts')}
                />
            </div>

            <div className="dashboard-lower-grid">
                <Card className="glass-card main-chart-card">
                    <CardHeader>
                        <CardTitle className="with-icon">
                            <TrendingUp size={18} /> {t('reports.dashboard.dailySales')}
                        </CardTitle>
                    </CardHeader>
                    <CardContent>
                        <Table data={sales} columns={salesColumns} isLoading={loading} />
                    </CardContent>
                </Card>

                <div className="side-cards">
                    <Card className="glass-card status-card dashboard-attention">
                        <CardHeader><CardTitle className="with-icon"><AlertTriangle size={18} />{t('reports.dashboard.attention.title', 'يحتاج انتباهك اليوم')}</CardTitle></CardHeader>
                        <CardContent>
                            {attentionItems.length === 0 ? <div className="premium-alert-item success"><div className="alert-dot" /><p className="alert-title">{t('reports.dashboard.attention.clear', 'لا توجد استثناءات مهمة اليوم')}</p></div> : <div className="dashboard-attention__list">{attentionItems.map(item => {
                                const actionPath = item.path;
                                const content = <>
                                    <span>{t(`reports.dashboard.attention.${item.key}`)}</span>
                                    <strong>{item.count}{item.amount !== undefined ? ` · ${formatCurrency(Number(item.amount || 0))}` : ''}</strong>
                                    {actionPath ? <ChevronRight size={16} className="flip-rtl" /> : <span className="dashboard-attention__no-link" aria-hidden="true">—</span>}
                                </>;
                                return actionPath
                                    ? <button type="button" key={item.key} onClick={() => navigate(actionPath)}>{content}</button>
                                    : <div className="dashboard-attention__item" key={item.key}>{content}</div>;
                            })}</div>}
                        </CardContent>
                    </Card>
                    <Card className="glass-card status-card">
                        <CardHeader>
                            <CardTitle className="with-icon">
                                <AlertTriangle size={18} /> {t('reports.dashboard.alerts.title')}
                            </CardTitle>
                        </CardHeader>
                        <CardContent>
                            <div className="premium-alerts">
                                {stats?.lowStockCount ? (
                                    stats.lowStockItems?.slice(0, 10).map((item) => (
                                        <div key={item.id} className="premium-alert-item warning">
                                            <div className="alert-dot" />
                                            <div className="alert-content">
                                                <p className="alert-title">{item.name}</p>
                                                <p className="alert-desc">{t('reports.dashboard.alerts.lowStockItemShort', { current: item.stock_quantity, min: item.min_stock_level })}</p>
                                            </div>
                                        </div>
                                    ))
                                ) : (
                                    <div className="premium-alert-item success">
                                        <div className="alert-dot" />
                                        <p className="alert-title">{t('reports.dashboard.alerts.noCritical')}</p>
                                    </div>
                                )}
                            </div>
                            <Button variant="ghost" size="sm" className="full-width-btn" onClick={() => navigate('/inventory/low-stock-alerts')}>
                                {t('reports.dashboard.actions.viewInventory')}
                            </Button>
                        </CardContent>
                    </Card>

                    <Card className="premium-quick-actions">
                        <div className="quick-actions-grid">
                            <button className="qa-btn" onClick={() => navigate('/pos')}>
                                <Zap size={20} />
                                <span>{t('nav.routes.pos.title')}</span>
                            </button>
                            <button className="qa-btn" onClick={() => navigate('/products/new')}>
                                <ShoppingCart size={20} />
                                <span>{t('nav.routes.products.title')}</span>
                            </button>
                        </div>
                    </Card>
                </div>
            </div>
        </div>
    );
};

export default DashboardPage;
