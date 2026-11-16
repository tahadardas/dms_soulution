import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
    Button,
    Card,
    CardContent,
    CardHeader,
    CardTitle,
    Input,
    LoadingState,
    PageHeader,
    StatusBadge
} from '@dms/ui';
import { useNavigate, useParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { BackButton } from '../components/BackButton';
import { useApi } from '../hooks/useApi';
import { useCurrencyFormatter } from '../hooks/useCurrencyFormatter';
import { formatDate } from '../utils/format';
import { SupplierStatement, SupplierStatementItem } from '../types/invoices';
import '../styles/SupplierStatementPage.css';

const typeVariant = (type: SupplierStatementItem['type']): 'success' | 'warning' | 'danger' | 'neutral' => {
    if (type === 'invoice') return 'warning';
    if (type === 'payment') return 'success';
    if (type === 'return') return 'danger';
    if (type === 'opening') return 'neutral';
    return 'neutral';
};

export const SupplierStatementPage: React.FC = () => {
    const { id } = useParams<{ id: string }>();
    const api = useApi();
    const navigate = useNavigate();
    const { t, i18n } = useTranslation();
    const { formatCurrency } = useCurrencyFormatter();
    const [statement, setStatement] = useState<SupplierStatement | null>(null);
    const [startDate, setStartDate] = useState('');
    const [endDate, setEndDate] = useState('');
    const [isLoading, setIsLoading] = useState(true);
    const [error, setError] = useState('');

    const loadStatement = useCallback(async () => {
        if (!id) return;
        setIsLoading(true);
        setError('');
        try {
            const params = new URLSearchParams();
            if (startDate) params.set('startDate', startDate);
            if (endDate) params.set('endDate', endDate);
            const query = params.toString();
            const data = await api<SupplierStatement>(`/suppliers/${id}/statement${query ? `?${query}` : ''}`);
            setStatement(data);
        } catch (loadError: any) {
            setError(loadError?.message || t('suppliers.statement.errors.load'));
        } finally {
            setIsLoading(false);
        }
    }, [api, endDate, id, startDate, t]);

    useEffect(() => {
        loadStatement();
    }, [loadStatement]);

    const summary = useMemo(() => {
        const items = statement?.items || [];
        return {
            invoices: items.filter(item => item.type === 'invoice').reduce((sum, item) => sum + Math.max(0, item.amount), 0),
            payments: Math.abs(items.filter(item => item.type === 'payment').reduce((sum, item) => sum + item.amount, 0)),
            returns: Math.abs(items.filter(item => item.type === 'return').reduce((sum, item) => sum + item.amount, 0))
        };
    }, [statement]);

    const openSource = (item: SupplierStatementItem) => {
        if (item.type === 'invoice' && item.source_id) navigate(`/purchase-invoices/${item.source_id}`);
    };

    if (isLoading && !statement) return <LoadingState message={t('common.loading')} />;

    return (
        <div className="supplier-statement-page">
            <PageHeader
                title={t('suppliers.statement.title')}
                subtitle={statement?.party ? `${statement.party.name}${statement.party.phone ? ` · ${statement.party.phone}` : ''}` : undefined}
                backButton={<BackButton />}
                actions={(
                    <div className="supplier-statement-page__actions">
                        <Button variant="secondary" onClick={() => navigate(`/purchase-invoices/new?supplierId=${id}`)}>
                            {t('invoices.actions.newPurchase')}
                        </Button>
                        <Button variant="primary" onClick={() => navigate(`/suppliers/payment?supplierId=${id}&returnTo=${encodeURIComponent(`/suppliers/${id}/statement`)}`)}>
                            {t('suppliers.actions.recordPayment')}
                        </Button>
                    </div>
                )}
            />

            {error && <div className="standard-page__error">{error}</div>}

            <Card>
                <CardContent className="supplier-statement-page__filters">
                    <Input label={t('suppliers.statement.fields.fromDate')} type="date" value={startDate} onChange={event => setStartDate(event.target.value)} />
                    <Input label={t('suppliers.statement.fields.toDate')} type="date" value={endDate} onChange={event => setEndDate(event.target.value)} />
                    <Button variant="secondary" onClick={loadStatement} isLoading={isLoading}>{t('common.apply')}</Button>
                    {(startDate || endDate) && (
                        <Button variant="ghost" onClick={() => { setStartDate(''); setEndDate(''); }}>{t('common.clear')}</Button>
                    )}
                </CardContent>
            </Card>

            <div className="supplier-statement-page__summary">
                <Card><CardHeader><CardTitle>{t('suppliers.statement.openingBalance')}</CardTitle></CardHeader><CardContent><strong>{formatCurrency(statement?.opening_balance || 0)}</strong></CardContent></Card>
                <Card><CardHeader><CardTitle>{t('suppliers.statement.periodInvoices')}</CardTitle></CardHeader><CardContent><strong>{formatCurrency(summary.invoices)}</strong></CardContent></Card>
                <Card><CardHeader><CardTitle>{t('suppliers.statement.periodPayments')}</CardTitle></CardHeader><CardContent><strong>{formatCurrency(summary.payments)}</strong></CardContent></Card>
                <Card className="supplier-statement-page__balance-card"><CardHeader><CardTitle>{t('suppliers.statement.closingBalance')}</CardTitle></CardHeader><CardContent><strong>{formatCurrency(statement?.closing_balance || 0)}</strong></CardContent></Card>
            </div>

            <Card>
                <CardHeader>
                    <div className="supplier-statement-page__table-title">
                        <CardTitle>{t('suppliers.statement.movements')}</CardTitle>
                        {summary.returns > 0 && <span>{t('suppliers.statement.periodReturns')}: {formatCurrency(summary.returns)}</span>}
                    </div>
                </CardHeader>
                <CardContent>
                    <div className="supplier-statement-page__table-wrap">
                        <table className="supplier-statement-page__table">
                            <thead>
                                <tr>
                                    <th>{t('common.date')}</th>
                                    <th>{t('suppliers.statement.fields.type')}</th>
                                    <th>{t('suppliers.statement.fields.document')}</th>
                                    <th>{t('common.description')}</th>
                                    <th>{t('suppliers.statement.fields.increase')}</th>
                                    <th>{t('suppliers.statement.fields.decrease')}</th>
                                    <th>{t('suppliers.statement.fields.balance')}</th>
                                </tr>
                            </thead>
                            <tbody>
                                {(statement?.items || []).map(item => (
                                    <React.Fragment key={`${item.journal_entry_id}-${item.source_type}`}>
                                        <tr className={item.type === 'invoice' ? 'supplier-statement-page__clickable' : ''} onClick={() => openSource(item)}>
                                            <td data-label={t('common.date')}>{formatDate(item.date, i18n.language.startsWith('ar') ? 'ar' : 'en-US')}</td>
                                            <td data-label={t('suppliers.statement.fields.type')}><StatusBadge variant={typeVariant(item.type)}>{t(`suppliers.statement.types.${item.type}`)}</StatusBadge></td>
                                            <td data-label={t('suppliers.statement.fields.document')}>
                                                <strong>{item.document_number || item.reference_number || '—'}</strong>
                                                {item.internal_document_number && item.internal_document_number !== item.document_number && (
                                                    <small>{t('suppliers.statement.fields.internalDocument')}: {item.internal_document_number}</small>
                                                )}
                                                {item.reference_number && item.reference_number !== item.document_number && (
                                                    <small>{t('suppliers.statement.fields.externalReference')}: {item.reference_number}</small>
                                                )}
                                                {item.payment_method && <small>{t(`suppliers.paymentMethods.${item.payment_method.toLowerCase()}`, { defaultValue: item.payment_method })}</small>}
                                            </td>
                                            <td data-label={t('common.description')}>
                                                <span>{item.line_description || item.description}</span>
                                                {(item.notes || item.branch_name) && <small>{[item.notes, item.branch_name].filter(Boolean).join(' · ')}</small>}
                                            </td>
                                            <td className="supplier-statement-page__increase" data-label={t('suppliers.statement.fields.increase')}>{item.amount > 0 ? formatCurrency(item.amount) : '—'}</td>
                                            <td className="supplier-statement-page__decrease" data-label={t('suppliers.statement.fields.decrease')}>{item.amount < 0 ? formatCurrency(Math.abs(item.amount)) : '—'}</td>
                                            <td data-label={t('suppliers.statement.fields.balance')}><strong>{formatCurrency(item.running_balance)}</strong></td>
                                        </tr>
                                        {item.type === 'invoice' && Boolean(item.invoice_items?.length) && (
                                            <tr className="supplier-statement-page__invoice-details">
                                                <td colSpan={7}>
                                                    <div>
                                                        <span>تفاصيل أصناف فاتورة المشتريات</span>
                                                        <table>
                                                            <thead><tr><th>الصنف</th><th>الكمية</th><th>سعر الوحدة</th><th>الإجمالي</th></tr></thead>
                                                            <tbody>
                                                                {item.invoice_items!.map((line, index) => (
                                                                    <tr key={`${line.product_id}-${index}`}>
                                                                        <td data-label={t('invoices.fields.product')}><strong>{line.product_name}</strong>{line.sku && <small>{line.sku}</small>}</td>
                                                                        <td data-label={t('invoices.fields.quantity')}>{line.quantity}</td>
                                                                        <td data-label={t('invoices.fields.unitPrice')}>{formatCurrency(line.unit_price)}</td>
                                                                        <td data-label={t('invoices.fields.total')}>{formatCurrency(line.total_price)}</td>
                                                                    </tr>
                                                                ))}
                                                            </tbody>
                                                        </table>
                                                    </div>
                                                </td>
                                            </tr>
                                        )}
                                    </React.Fragment>
                                ))}
                            </tbody>
                        </table>
                    </div>
                    {!statement?.items.length && <div className="supplier-statement-page__empty">{t('suppliers.statement.empty')}</div>}
                </CardContent>
            </Card>
        </div>
    );
};

export default SupplierStatementPage;
