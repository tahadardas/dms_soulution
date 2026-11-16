import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Button, Card, CardContent, CardHeader, CardTitle, Input, PageHeader, Select } from '@dms/ui';
import { useNavigate } from 'react-router-dom';
import { BackButton } from '../components/BackButton';
import { useApi } from '../hooks/useApi';
import { useTranslation } from 'react-i18next';
import { Branch } from '../types/inventory';
import { BalanceSheetReport, StatementGroup } from '../types/accountingReports';
import { useCurrency } from '../hooks/useCurrency';
import { formatMoney, normalizeLocale, toLocalDateInputValue } from '../utils/format';
import '../styles/FinancialStatements.css';

export const BalanceSheetPage: React.FC = () => {
    const api = useApi();
    const navigate = useNavigate();
    const { t, i18n } = useTranslation();
    const locale = useMemo(() => normalizeLocale(i18n.language), [i18n.language]);
    const currency = useCurrency();

    const [branches, setBranches] = useState<Branch[]>([]);
    const [branchId, setBranchId] = useState<string>('');
    const [asOfDate, setAsOfDate] = useState<string>(toLocalDateInputValue(new Date()));
    const [report, setReport] = useState<BalanceSheetReport | null>(null);
    const [isLoading, setIsLoading] = useState(true);
    const [error, setError] = useState('');

    const formatMoneyValue = useCallback(
        (value: number) => formatMoney(value, currency, locale),
        [currency, locale]
    );

    const loadBranches = useCallback(async () => {
        try {
            const data = await api<{ items: Branch[] }>('/branches');
            setBranches(data.items || []);
        } catch {
            setBranches([]);
        }
    }, [api]);

    const loadBalanceSheet = useCallback(async () => {
        setIsLoading(true);
        setError('');
        try {
            const params = new URLSearchParams();
            params.set('asOfDate', asOfDate);
            if (branchId) params.set('branchId', branchId);
            const data = await api<BalanceSheetReport>(`/accounting/reports/balance-sheet?${params.toString()}`);
            setReport(data);
        } catch (err: any) {
            setError(err?.message || t('errors.reports.balanceSheetLoadFailed', 'تعذر تحميل الميزانية العمومية'));
            setReport(null);
        } finally {
            setIsLoading(false);
        }
    }, [api, asOfDate, branchId, t]);

    useEffect(() => {
        loadBranches();
    }, [loadBranches]);

    useEffect(() => {
        loadBalanceSheet();
    }, [loadBalanceSheet]);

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
                            <span className={`financial-amount ${line.amount < 0 ? 'financial-negative' : ''}`}>
                                {formatMoneyValue(line.amount)}
                            </span>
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
                </tr>
            </>
        );
    };

    return (
        <div className="financial-statement-page">
            <PageHeader
                title={t('reports.balanceSheet.title', 'الميزانية العمومية (قائمة المركز المالي)')}
                subtitle={t('reports.balanceSheet.subtitle', 'الأصول المتداولة والثابتة، الالتزامات، حقوق الملكية والتوازن المحاسبي')}
                backButton={<BackButton />}
                actions={(
                    <div className="financial-header-actions">
                        <Button variant="secondary" onClick={handlePrint} size="sm">
                            🖨️ {t('common.print', 'طباعة الميزانية')}
                        </Button>
                    </div>
                )}
            />

            {error && <div className="financial-page__error">{error}</div>}

            {/* Filter Bar */}
            <Card className="no-print">
                <CardHeader>
                    <CardTitle>{t('common.filters', 'خيارات التاريخ والفرع')}</CardTitle>
                </CardHeader>
                <CardContent className="financial-filters-grid">
                    <div className="financial-filter-field">
                        <label>{t('reports.balanceSheet.asOfDate', 'المركز المالي حتى تاريخ')}</label>
                        <Input
                            type="date"
                            value={asOfDate}
                            onChange={(e) => setAsOfDate(e.target.value)}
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
                    <div className="financial-kpi-card financial-kpi-card--assets">
                        <span className="financial-kpi-label">إجمالي الأصول (الموجودات)</span>
                        <span className="financial-kpi-value font-financial">{formatMoneyValue(report.assets.totalAssets)}</span>
                        <span className="financial-kpi-hint">
                            متداولة: {formatMoneyValue(report.assets.currentAssets.total)} | ثابتة: {formatMoneyValue(report.assets.fixedAssets.total)}
                        </span>
                    </div>

                    <div className="financial-kpi-card financial-kpi-card--liabilities">
                        <span className="financial-kpi-label">إجمالي الالتزامات (المطاليب)</span>
                        <span className="financial-kpi-value font-financial">{formatMoneyValue(report.liabilities.totalLiabilities)}</span>
                        <span className="financial-kpi-hint">
                            قصيرة الأجل: {formatMoneyValue(report.liabilities.currentLiabilities.total)}
                        </span>
                    </div>

                    <div className="financial-kpi-card financial-kpi-card--equity">
                        <span className="financial-kpi-label">إجمالي حقوق الملكية</span>
                        <span className="financial-kpi-value font-financial">{formatMoneyValue(report.equity.totalEquity)}</span>
                        <span className="financial-kpi-hint">
                            أرباح الفترة: {formatMoneyValue(report.equity.currentPeriodEarnings.amount)}
                        </span>
                    </div>

                    <div className={`financial-kpi-card ${report.isBalanced ? 'financial-kpi-card--balanced' : 'financial-kpi-card--unbalanced'}`}>
                        <span className="financial-kpi-label">حالة التوازن المحاسبي</span>
                        <span className="financial-kpi-value">
                            {report.isBalanced ? 'متوازنة ✓' : 'غير متوازنة ⚠️'}
                        </span>
                        <span className="financial-kpi-hint">
                            الأصول = الخصوم + الملكية {report.isBalanced ? '' : `(فارق: ${formatMoneyValue(report.difference)})`}
                        </span>
                    </div>
                </div>
            )}

            {/* Main Financial Statement Document */}
            <Card className="financial-report-card">
                <CardHeader className="financial-document-header">
                    <div className="financial-company-brand">
                        <h2>الميزانية العمومية وقائمة المركز المالي</h2>
                        <span className="financial-subtitle">
                            كما في تاريخ: {asOfDate}
                            {branchId && ` | الفرع: ${branches.find(b => String(b.id) === branchId)?.name || branchId}`}
                        </span>
                    </div>
                </CardHeader>
                <CardContent>
                    {isLoading ? (
                        <div className="financial-loading">{t('common.loading', 'جاري إعداد الميزانية العمومية...')}</div>
                    ) : !report ? (
                        <div className="financial-empty">{t('common.noData', 'لا توجد بيانات لهذا التاريخ')}</div>
                    ) : (
                        <div className="financial-balance-sheet-grid">
                            {/* Assets Side (الجانب المدين / الأصول) */}
                            <div className="financial-sheet-side">
                                <h3 className="financial-sheet-side-title">الأصول (الموجودات)</h3>
                                <table className="financial-statement-table">
                                    <thead>
                                        <tr>
                                            <th>الحساب المالي</th>
                                            <th className="numeric">المبلغ ({currency})</th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {/* Current Assets */}
                                        <tr className="financial-section-header">
                                            <td colSpan={2}>أولاً: الأصول المتداولة (القصيرة الأجل)</td>
                                        </tr>
                                        {renderGroupRows(report.assets.currentAssets)}

                                        {/* Fixed Assets */}
                                        <tr className="financial-section-header">
                                            <td colSpan={2}>ثانياً: الأصول الثابتة وغير المتداولة</td>
                                        </tr>
                                        {renderGroupRows(report.assets.fixedAssets)}

                                        {/* Total Assets Row */}
                                        <tr className="financial-grand-total-row financial-grand-total-row--assets">
                                            <td><strong>مجموع الأصول (الموجودات)</strong></td>
                                            <td className="numeric font-financial">
                                                <strong>{formatMoneyValue(report.assets.totalAssets)}</strong>
                                            </td>
                                        </tr>
                                    </tbody>
                                </table>
                            </div>

                            {/* Liabilities & Equity Side (الجانب الدائن / المطاليب وحقوق الملكية) */}
                            <div className="financial-sheet-side">
                                <h3 className="financial-sheet-side-title">الالتزامات وحقوق الملكية</h3>
                                <table className="financial-statement-table">
                                    <thead>
                                        <tr>
                                            <th>الحساب المالي</th>
                                            <th className="numeric">المبلغ ({currency})</th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {/* Current Liabilities */}
                                        <tr className="financial-section-header">
                                            <td colSpan={2}>أولاً: الالتزامات المتداولة (القصيرة الأجل)</td>
                                        </tr>
                                        {renderGroupRows(report.liabilities.currentLiabilities)}

                                        {/* Long-Term Liabilities */}
                                        {report.liabilities.longTermLiabilities.lines.length > 0 && (
                                            <>
                                                <tr className="financial-section-header">
                                                    <td colSpan={2}>ثانياً: الالتزامات طويلة الأجل</td>
                                                </tr>
                                                {renderGroupRows(report.liabilities.longTermLiabilities)}
                                            </>
                                        )}

                                        {/* Total Liabilities Row */}
                                        <tr className="financial-major-total-row">
                                            <td><strong>مجموع الالتزامات (المطاليب)</strong></td>
                                            <td className="numeric font-financial">
                                                <strong>{formatMoneyValue(report.liabilities.totalLiabilities)}</strong>
                                            </td>
                                        </tr>

                                        {/* Equity */}
                                        <tr className="financial-section-header">
                                            <td colSpan={2}>ثالثاً: حقوق الملكية وصافي الموجودات</td>
                                        </tr>
                                        {renderGroupRows(report.equity.capitalAndReserves)}

                                        {report.equity.partnersDrawings.lines.length > 0 && (
                                            renderGroupRows(report.equity.partnersDrawings)
                                        )}

                                        {/* Current Period Earnings */}
                                        <tr className="financial-table-row">
                                            <td className="financial-cell--indent">
                                                <span className="account-code">P&L</span>
                                                <span className="account-name">{report.equity.currentPeriodEarnings.title}</span>
                                            </td>
                                            <td className="numeric font-financial">
                                                <span className={`financial-amount ${report.equity.currentPeriodEarnings.amount < 0 ? 'financial-negative' : ''}`}>
                                                    {formatMoneyValue(report.equity.currentPeriodEarnings.amount)}
                                                </span>
                                            </td>
                                        </tr>

                                        {/* Total Equity Subtotal */}
                                        <tr className="financial-major-total-row">
                                            <td><strong>مجموع حقوق الملكية</strong></td>
                                            <td className="numeric font-financial">
                                                <strong>{formatMoneyValue(report.equity.totalEquity)}</strong>
                                            </td>
                                        </tr>

                                        {/* Total Liabilities & Equity Row */}
                                        <tr className="financial-grand-total-row financial-grand-total-row--liabilities">
                                            <td><strong>مجموع الالتزامات وحقوق الملكية</strong></td>
                                            <td className="numeric font-financial">
                                                <strong>{formatMoneyValue(report.totalLiabilitiesAndEquity)}</strong>
                                            </td>
                                        </tr>
                                    </tbody>
                                </table>
                            </div>
                        </div>
                    )}
                </CardContent>
            </Card>
        </div>
    );
};

export default BalanceSheetPage;
