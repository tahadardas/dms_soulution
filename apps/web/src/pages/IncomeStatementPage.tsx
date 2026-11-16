import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Button, Card, CardContent, CardHeader, CardTitle, DateRangePicker, PageHeader, Select } from '@dms/ui';
import { useNavigate } from 'react-router-dom';
import { BackButton } from '../components/BackButton';
import { useApi } from '../hooks/useApi';
import { useTranslation } from 'react-i18next';
import { Branch } from '../types/inventory';
import { IncomeStatementReport, StatementGroup } from '../types/accountingReports';
import { useCurrency } from '../hooks/useCurrency';
import { formatMoney, normalizeLocale, toLocalDateInputValue } from '../utils/format';
import '../styles/FinancialStatements.css';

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

const getPeriodRange = (period: 'month' | 'quarter' | 'year') => {
    const now = new Date();
    if (period === 'month') {
        const start = new Date(now.getFullYear(), now.getMonth(), 1);
        return {
            startDate: toLocalDateInputValue(start),
            endDate: toLocalDateInputValue(now)
        };
    }
    if (period === 'quarter') {
        const quarterMonth = Math.floor(now.getMonth() / 3) * 3;
        const start = new Date(now.getFullYear(), quarterMonth, 1);
        return {
            startDate: toLocalDateInputValue(start),
            endDate: toLocalDateInputValue(now)
        };
    }
    const start = new Date(now.getFullYear(), 0, 1);
    return {
        startDate: toLocalDateInputValue(start),
        endDate: toLocalDateInputValue(now)
    };
};

export const IncomeStatementPage: React.FC = () => {
    const api = useApi();
    const navigate = useNavigate();
    const { t, i18n } = useTranslation();
    const locale = useMemo(() => normalizeLocale(i18n.language), [i18n.language]);
    const currency = useCurrency();

    const [branches, setBranches] = useState<Branch[]>([]);
    const [branchId, setBranchId] = useState<string>('');
    const [period, setPeriod] = useState<'month' | 'quarter' | 'year' | 'custom'>('month');
    const [range, setRange] = useState(getPeriodRange('month'));
    const [report, setReport] = useState<IncomeStatementReport | null>(null);
    const [isLoading, setIsLoading] = useState(true);
    const [error, setError] = useState('');

    const formatMoneyValue = useCallback(
        (value: number) => formatMoney(value, currency, locale),
        [currency, locale]
    );

    const formatPercent = (val?: number) => {
        if (val === undefined || isNaN(val)) return '0.0%';
        return `${val.toFixed(1)}%`;
    };

    const loadBranches = useCallback(async () => {
        try {
            const data = await api<{ items: Branch[] }>('/branches');
            setBranches(data.items || []);
        } catch {
            setBranches([]);
        }
    }, [api]);

    const loadIncomeStatement = useCallback(async () => {
        setIsLoading(true);
        setError('');
        try {
            const params = new URLSearchParams();
            params.set('startDate', toRangeIso(range.startDate, false));
            params.set('endDate', toRangeIso(range.endDate, true));
            if (branchId) params.set('branchId', branchId);
            const data = await api<IncomeStatementReport>(`/accounting/reports/income-statement?${params.toString()}`);
            setReport(data);
        } catch (err: any) {
            setError(err?.message || t('errors.reports.incomeStatementLoadFailed', 'تعذر تحميل قائمة الدخل'));
            setReport(null);
        } finally {
            setIsLoading(false);
        }
    }, [api, branchId, range, t]);

    useEffect(() => {
        loadBranches();
    }, [loadBranches]);

    useEffect(() => {
        loadIncomeStatement();
    }, [loadIncomeStatement]);

    const handlePeriodChange = (val: 'month' | 'quarter' | 'year' | 'custom') => {
        setPeriod(val);
        if (val !== 'custom') {
            setRange(getPeriodRange(val));
        }
    };

    const handlePrint = () => {
        window.print();
    };

    const renderGroupRows = (group: StatementGroup) => {
        return (
            <>
                {group.lines.map((line) => (
                    <tr
                        key={line.accountId}
                        className="financial-table-row financial-table-row--drilldown"
                        onClick={() => navigate(`/ledger?accountId=${line.accountId}`)}
                        title={t('common.viewLedger', 'انقر لعرض دفتر الأستاذ')}
                    >
                        <td className="financial-cell--indent">
                            <span className="account-code">{line.accountCode}</span>
                            <span className="account-name">{line.accountName}</span>
                        </td>
                        <td className="numeric font-financial">
                            <span className="financial-amount">{formatMoneyValue(line.amount)}</span>
                        </td>
                        <td className="numeric font-financial financial-cell--percent">
                            {formatPercent(line.percentageOfRevenue)}
                        </td>
                    </tr>
                ))}
                <tr className="financial-table-subtotal-row">
                    <td>
                        <strong>مجموع {group.title}</strong>
                    </td>
                    <td className="numeric font-financial">
                        <strong>{formatMoneyValue(group.total)}</strong>
                    </td>
                    <td className="numeric font-financial financial-cell--percent">
                        <strong>{formatPercent(group.percentageOfRevenue)}</strong>
                    </td>
                </tr>
            </>
        );
    };

    return (
        <div className="financial-statement-page">
            <PageHeader
                title={t('reports.incomeStatement.title', 'قائمة الدخل (الأرباح والخسائر)')}
                subtitle={t('reports.incomeStatement.subtitle', 'بيان الإيرادات وتكلفة المبيعات وهوامش الأرباح التشغيلية والصافية')}
                backButton={<BackButton />}
                actions={(
                    <div className="financial-header-actions">
                        <Button variant="secondary" onClick={handlePrint} size="sm">
                            🖨️ {t('common.print', 'طباعة التقرير')}
                        </Button>
                    </div>
                )}
            />

            {error && <div className="financial-page__error">{error}</div>}

            {/* Filter Bar */}
            <Card className="no-print">
                <CardHeader>
                    <CardTitle>{t('common.filters', 'خيارات الفلترة والتاريخ')}</CardTitle>
                </CardHeader>
                <CardContent className="financial-filters-grid">
                    <div className="financial-filter-field">
                        <Select
                            label={t('common.period', 'الفترة')}
                            value={period}
                            onChange={(e) => handlePeriodChange(e.target.value as any)}
                        >
                            <option value="month">{t('common.thisMonth', 'الشهر الحالي')}</option>
                            <option value="quarter">{t('common.thisQuarter', 'الربع الحالي')}</option>
                            <option value="year">{t('common.thisYear', 'العام الحالي')}</option>
                            <option value="custom">{t('common.customRange', 'فترة مخصصة')}</option>
                        </Select>
                    </div>
                    <div className="financial-filter-field">
                        <DateRangePicker
                            value={range}
                            onChange={(newRange) => {
                                setPeriod('custom');
                                setRange(newRange);
                            }}
                            startLabel={t('common.startDate', 'من تاريخ')}
                            endLabel={t('common.endDate', 'إلى تاريخ')}
                            separatorLabel={t('common.to', 'إلى')}
                        />
                    </div>
                    {branches.length > 0 && (
                        <div className="financial-filter-field">
                            <Select
                                label={t('common.branch', 'الفرع')}
                                value={branchId}
                                onChange={(e) => setBranchId(e.target.value)}
                            >
                                <option value="">{t('common.allBranches', 'جميع الفروع')}</option>
                                {branches.map((b) => (
                                    <option key={b.id} value={String(b.id)}>{b.name}</option>
                                ))}
                            </Select>
                        </div>
                    )}
                </CardContent>
            </Card>

            {/* KPI Summary Cards */}
            {report && (
                <div className="financial-kpi-grid">
                    <div className="financial-kpi-card financial-kpi-card--revenue">
                        <span className="financial-kpi-label">إجمالي الإيرادات (المبيعات)</span>
                        <span className="financial-kpi-value font-financial">{formatMoneyValue(report.totalRevenue)}</span>
                        <span className="financial-kpi-hint">100% من حجم الأعمال</span>
                    </div>

                    <div className="financial-kpi-card financial-kpi-card--gross">
                        <span className="financial-kpi-label">مجمل الربح (Gross Profit)</span>
                        <span className="financial-kpi-value font-financial">{formatMoneyValue(report.grossProfit)}</span>
                        <span className="financial-kpi-badge">هامش: {formatPercent(report.grossProfitMargin)}</span>
                    </div>

                    <div className="financial-kpi-card financial-kpi-card--expenses">
                        <span className="financial-kpi-label">المصروفات التشغيلية</span>
                        <span className="financial-kpi-value font-financial">{formatMoneyValue(report.totalOperatingExpenses)}</span>
                        <span className="financial-kpi-hint">تمثل {formatPercent(report.totalRevenue > 0 ? (report.totalOperatingExpenses / report.totalRevenue) * 100 : 0)} من الإيراد</span>
                    </div>

                    <div className={`financial-kpi-card ${report.netProfit >= 0 ? 'financial-kpi-card--profit' : 'financial-kpi-card--loss'}`}>
                        <span className="financial-kpi-label">صافي الربح / (الخسارة)</span>
                        <span className="financial-kpi-value font-financial">{formatMoneyValue(report.netProfit)}</span>
                        <span className="financial-kpi-badge">هامش الصافي: {formatPercent(report.netProfitMargin)}</span>
                    </div>
                </div>
            )}

            {/* Main Financial Statement Document */}
            <Card className="financial-report-card">
                <CardHeader className="financial-document-header">
                    <div className="financial-company-brand">
                        <h2>قائمة الدخل والأرباح والخسائر</h2>
                        <span className="financial-subtitle">
                            الفترة من: {range.startDate} إلى: {range.endDate}
                            {branchId && ` | الفرع: ${branches.find(b => String(b.id) === branchId)?.name || branchId}`}
                        </span>
                    </div>
                </CardHeader>
                <CardContent>
                    {isLoading ? (
                        <div className="financial-loading">{t('common.loading', 'جاري إعداد التقرير المالي...')}</div>
                    ) : !report ? (
                        <div className="financial-empty">{t('common.noData', 'لا توجد بيانات لهذه الفترة')}</div>
                    ) : (
                        <div className="financial-table-container">
                            <table className="financial-statement-table">
                                <thead>
                                    <tr>
                                        <th style={{ width: '60%' }}>البند / الحساب المالي</th>
                                        <th style={{ width: '25%' }} className="numeric">المبلغ ({currency})</th>
                                        <th style={{ width: '15%' }} className="numeric">% من المبيعات</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {/* 1. Operating Revenue */}
                                    <tr className="financial-section-header">
                                        <td colSpan={3}>1. إيرادات المبيعات والنشاط التشغيلي</td>
                                    </tr>
                                    {renderGroupRows(report.operatingRevenue)}

                                    {/* Other Revenue if any */}
                                    {report.otherRevenue.lines.length > 0 && (
                                        <>
                                            <tr className="financial-section-header">
                                                <td colSpan={3}>إيرادات وعوائد أخرى</td>
                                            </tr>
                                            {renderGroupRows(report.otherRevenue)}
                                        </>
                                    )}

                                    {/* Total Revenue Highlight Row */}
                                    <tr className="financial-major-total-row financial-major-total-row--revenue">
                                        <td><strong>إجمالي الإيرادات (المبيعات)</strong></td>
                                        <td className="numeric font-financial"><strong>{formatMoneyValue(report.totalRevenue)}</strong></td>
                                        <td className="numeric font-financial financial-cell--percent"><strong>100.0%</strong></td>
                                    </tr>

                                    {/* 2. COGS */}
                                    <tr className="financial-section-header">
                                        <td colSpan={3}>2. تكلفة المبيعات (كلفة البضاعة والمواد المستهلكة)</td>
                                    </tr>
                                    {renderGroupRows(report.costOfGoodsSold)}

                                    {/* Gross Profit Highlight Row */}
                                    <tr className="financial-major-total-row financial-major-total-row--gross">
                                        <td><strong>مجمل الربح التشغيلي (إجمالي الربح)</strong></td>
                                        <td className="numeric font-financial"><strong>{formatMoneyValue(report.grossProfit)}</strong></td>
                                        <td className="numeric font-financial financial-cell--percent"><strong>{formatPercent(report.grossProfitMargin)}</strong></td>
                                    </tr>

                                    {/* 3. Operating Expenses */}
                                    <tr className="financial-section-header">
                                        <td colSpan={3}>3. المصروفات التشغيلية والعمومية</td>
                                    </tr>
                                    {report.operatingExpenses.map((group) => (
                                        <React.Fragment key={group.key}>
                                            <tr className="financial-subsection-header">
                                                <td colSpan={3}>🔹 {group.title}</td>
                                            </tr>
                                            {renderGroupRows(group)}
                                        </React.Fragment>
                                    ))}

                                    {/* Total Operating Expenses Highlight Row */}
                                    <tr className="financial-major-total-row">
                                        <td><strong>إجمالي المصروفات التشغيلية</strong></td>
                                        <td className="numeric font-financial"><strong>{formatMoneyValue(report.totalOperatingExpenses)}</strong></td>
                                        <td className="numeric font-financial financial-cell--percent">
                                            <strong>{formatPercent(report.totalRevenue > 0 ? (report.totalOperatingExpenses / report.totalRevenue) * 100 : 0)}</strong>
                                        </td>
                                    </tr>

                                    {/* Operating Profit Row */}
                                    <tr className="financial-major-total-row financial-major-total-row--operating">
                                        <td><strong>الربح التشغيلي (Operating Profit)</strong></td>
                                        <td className="numeric font-financial"><strong>{formatMoneyValue(report.operatingProfit)}</strong></td>
                                        <td className="numeric font-financial financial-cell--percent"><strong>{formatPercent(report.operatingProfitMargin)}</strong></td>
                                    </tr>

                                    {/* Other Expenses if any */}
                                    {report.otherExpenses.lines.length > 0 && (
                                        <>
                                            <tr className="financial-section-header">
                                                <td colSpan={3}>مصروفات وأعباء أخرى</td>
                                            </tr>
                                            {renderGroupRows(report.otherExpenses)}
                                        </>
                                    )}

                                    {/* Final Net Profit Row (Classic Double Underline) */}
                                    <tr className={`financial-grand-total-row ${report.netProfit >= 0 ? 'financial-grand-total-row--profit' : 'financial-grand-total-row--loss'}`}>
                                        <td>
                                            <strong>{report.netProfit >= 0 ? '✓ صافي الربح للفترة' : '⚠️ صافي الخسارة للفترة'}</strong>
                                        </td>
                                        <td className="numeric font-financial">
                                            <strong>{formatMoneyValue(report.netProfit)}</strong>
                                        </td>
                                        <td className="numeric font-financial financial-cell--percent">
                                            <strong>{formatPercent(report.netProfitMargin)}</strong>
                                        </td>
                                    </tr>
                                </tbody>
                            </table>
                        </div>
                    )}
                </CardContent>
            </Card>
        </div>
    );
};

export default IncomeStatementPage;
