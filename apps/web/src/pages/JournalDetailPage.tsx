import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Button, Card, CardContent, CardHeader, CardTitle, Input, Modal, PageHeader, StatusBadge, useToast } from '@dms/ui';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { BackButton } from '../components/BackButton';
import JournalLinesEditor from '../components/journals/JournalLinesEditor';
import { NumericEditSessionContext, useNumericEditSession, useSnapshotState } from '../components/invoices/numericEditSession';
import PermissionGate from '../components/PermissionGate';
import { useApi } from '../hooks/useApi';
import { useFinancialSubmission } from '../hooks/useFinancialSubmission';
import { PERMISSIONS } from '../lib/permissions';
import { Account } from '../types/accounting';
import { JournalEntry, JournalLine } from '../types/journal';
import { useTranslation } from 'react-i18next';
import '../styles/JournalEntryPage.css';

const toIso = (value: string) => {
    if (!value) return new Date().toISOString();
    const date = new Date(value);
    date.setHours(0, 0, 0, 0);
    return date.toISOString();
};

const resolveSourcePath = (entry?: JournalEntry | null) => {
    const type = entry?.source_type || '';
    if (!type) return null;
    if (type.startsWith('POS')) return '/pos';
    if (type.toLowerCase().includes('inventory')) return '/inventory/movements';
    if (type.toLowerCase().includes('settings')) return '/settings';
    return null;
};

export const JournalDetailPage: React.FC = () => {
    const { id } = useParams<{ id: string }>();
    const api = useApi();
    const toast = useToast();
    const submitFinancial = useFinancialSubmission();
    const navigate = useNavigate();
    const [searchParams] = useSearchParams();
    const { t, i18n } = useTranslation();
    const [entry, setEntry] = useState<JournalEntry | null>(null);
    const [accounts, setAccounts] = useState<Account[]>([]);
    const [lines, setLines, linesRef] = useSnapshotState<JournalLine[]>([]);
    const { session: numericSession } = useNumericEditSession();
    const [date, setDate] = useState('');
    const [description, setDescription] = useState('');
    const [unbalancedReason, setUnbalancedReason] = useState('');
    const [isLoading, setIsLoading] = useState(true);
    const [isSaving, setIsSaving] = useState(false);
    const [hasNumericErrors, setHasNumericErrors] = useState(false);
    const [error, setError] = useState('');
    const [showPostConfirm, setShowPostConfirm] = useState(false);
    const [showReverseConfirm, setShowReverseConfirm] = useState(false);
    const [showSourceDocument, setShowSourceDocument] = useState(false);

    const loadAccounts = useCallback(async () => {
        const data = await api<{ items: Account[] }>('/accounting/accounts');
        setAccounts(data.items || []);
    }, [api]);

    const loadEntry = useCallback(async () => {
        if (!id) return;
        setIsLoading(true);
        setError('');
        try {
            const data = await api<JournalEntry>(`/accounting/entries/${id}`);
            setEntry(data);
            setLines(data.lines || []);
            setDate(data.date ? data.date.slice(0, 10) : '');
            setDescription(data.description || '');
            setUnbalancedReason((data as any).unbalanced_reason || '');
        } catch (err: any) {
            setError(err?.message || t('errors.journals.loadFailed'));
        } finally {
            setIsLoading(false);
        }
    }, [api, id, t]);

    useEffect(() => {
        loadAccounts();
        loadEntry();
    }, [loadAccounts, loadEntry]);

    useEffect(() => {
        if (entry?.source_document && searchParams.get('source') === '1') {
            setShowSourceDocument(true);
        }
    }, [entry, searchParams]);

    const totals = useMemo(() => {
        const debit = lines.reduce((sum, line) => sum + (Number(line.debit) || 0), 0);
        const credit = lines.reduce((sum, line) => sum + (Number(line.credit) || 0), 0);
        const difference = Math.round((debit - credit) * 100) / 100;
        return { debit, credit, difference, balanced: Math.abs(debit - credit) < 0.001 };
    }, [lines]);

    const handleAutoBalance = () => {
        const diff = totals.difference;
        if (Math.abs(diff) < 0.001) return;

        const lastIdx = lines.length - 1;
        const lastLine = lines[lastIdx];
        if (lastLine && Number(lastLine.debit || 0) === 0 && Number(lastLine.credit || 0) === 0) {
            const next = [...lines];
            next[lastIdx] = {
                ...lastLine,
                debit: diff < 0 ? Math.abs(diff) : 0,
                credit: diff > 0 ? diff : 0
            };
            setLines(next);
        } else {
            setLines([
                ...lines,
                {
                    account_id: 0,
                    debit: diff < 0 ? Math.abs(diff) : 0,
                    credit: diff > 0 ? diff : 0,
                    description: 'موازنة تلقائية'
                }
            ]);
        }
        toast.info(t('journals.autoBalanced', 'تمت إضافة سطر موازنة تلقائي لمطابقة القيد.'));
    };

    const locale = i18n.language === 'ar' ? 'ar' : 'en-US';
    const formatDateTime = useCallback((value?: string | null) => {
        if (!value) return t('common.placeholder');
        const date = new Date(value);
        if (Number.isNaN(date.getTime())) return value;
        return new Intl.DateTimeFormat(locale, {
            month: 'short',
            day: 'numeric',
            year: 'numeric',
            hour: 'numeric',
            minute: '2-digit'
        }).format(date);
    }, [locale, t]);

    const handleSave = async (): Promise<boolean> => {
        if (!id) return false;
        setError('');
        // Commit raw cell text first; everything below reads the committed snapshot.
        const rawError = numericSession.flush();
        const snapshot = linesRef.current;
        const snapshotDebit = snapshot.reduce((sum, line) => sum + (Number(line.debit) || 0), 0);
        const snapshotCredit = snapshot.reduce((sum, line) => sum + (Number(line.credit) || 0), 0);
        const balanced = Math.abs(snapshotDebit - snapshotCredit) < 0.001;
        if (rawError || hasNumericErrors) {
            setError(t('errors.journals.invalidNumericValue', 'يوجد حقول رقمية غير صالحة في سطور القيد. يرجى مراجعتها قبل الحفظ.'));
            return false;
        }
        if (!description.trim()) {
            setError(t('errors.journals.descriptionRequired'));
            return false;
        }
        if (snapshot.length < 2) {
            setError(t('errors.journals.minimumLines'));
            return false;
        }
        if (snapshot.some((line) => !line.account_id)) {
            setError(t('errors.journals.accountRequired'));
            return false;
        }
        setIsSaving(true);
        try {
            const reason = unbalancedReason.trim() || (!balanced ? t('journals.defaultUnbalancedReason', 'مسودة قيد قيد التعديل والموازنة') : undefined);
            await api(`/accounting/entries/${id}`, {
                method: 'PUT',
                body: JSON.stringify({
                    date: toIso(date),
                    description: description.trim(),
                    allowUnbalanced: true,
                    unbalancedReason: reason,
                    unbalanced_reason: reason,
                    lines: snapshot.map((line) => ({
                        account_id: line.account_id,
                        debit: Number(line.debit || 0),
                        credit: Number(line.credit || 0),
                        description: line.description || ''
                    }))
                })
            });
            toast.success(t('toast.journals.draftUpdated'));
            loadEntry();
            return true;
        } catch (err: any) {
            const message = err?.message || t('errors.journals.draftSaveFailed');
            setError(message);
            toast.error(message);
            return false;
        } finally {
            setIsSaving(false);
        }
    };

    const handlePost = async () => {
        if (!id) return;
        // Posting must act on what is on screen, so the draft is saved from the same snapshot first.
        if (!(await handleSave())) {
            setShowPostConfirm(false);
            return;
        }
        setIsSaving(true);
        try {
            const outcome = await submitFinancial({
                operationType: 'JOURNAL_POST',
                resourceId: id,
                branchId: entry?.branch_id ?? null,
                payload: { entryId: id }
            });
            if (outcome.status === 'PREVIOUS_CONFIRMED') toast.info(outcome.message);
            else toast.success(t('toast.journals.posted'));
            setShowPostConfirm(false);
            loadEntry();
        } catch (err: any) {
            toast.error(err?.message || t('errors.journals.postFailed'));
        } finally {
            setIsSaving(false);
        }
    };

    const handleReverse = async () => {
        if (!id) return;
        setIsSaving(true);
        try {
            const data = await api<{ id: string }>(`/accounting/entries/${id}/reverse`, { method: 'POST' });
            toast.success(t('toast.journals.reversed'));
            setShowReverseConfirm(false);
            if (data?.id) {
                navigate(`/journals/${data.id}`);
            } else {
                loadEntry();
            }
        } catch (err: any) {
            toast.error(err?.message || t('errors.journals.reverseFailed'));
        } finally {
            setIsSaving(false);
        }
    };

    const sourcePath = resolveSourcePath(entry);
    const sourceDocument = entry?.source_document;
    const formatAmount = (value?: number | null) => Number(value || 0).toLocaleString(locale, { maximumFractionDigits: 2 });

    return (
        <div className="journal-entry-page">
            <PageHeader
                title={t('nav.routes.journalsDetail.title')}
                subtitle={entry ? t('journals.detail.subtitleWithId', { id: entry.id }) : t('journals.detail.subtitle')}
                backButton={<BackButton />}
                actions={(
                    <div className="journal-entry-page__actions">
                        {entry?.posted ? (
                            <PermissionGate perm={PERMISSIONS.ACC_REVERSE_JOURNAL} tooltip={t('errors.journals.reverseDenied')}>
                                <Button variant="secondary" onClick={() => setShowReverseConfirm(true)}>
                                    {t('journals.actions.reverse')}
                                </Button>
                            </PermissionGate>
                        ) : (
                            <>
                                <PermissionGate perm={PERMISSIONS.ACC_CREATE_JOURNAL} tooltip={t('errors.journals.saveDenied')}>
                                    <Button variant="secondary" onClick={() => void handleSave()} isLoading={isSaving} disabled={hasNumericErrors}>
                                        {t('journals.actions.saveDraft')}
                                    </Button>
                                </PermissionGate>
                                <PermissionGate perm={PERMISSIONS.ACC_POST_JOURNAL} tooltip={t('errors.journals.postDenied')}>
                                    <Button variant="primary" onClick={() => setShowPostConfirm(true)} disabled={!totals.balanced}>
                                        {t('journals.actions.postEntry')}
                                    </Button>
                                </PermissionGate>
                            </>
                        )}
                    </div>
                )}
            />

            {error && <div className="journal-entry-page__error">{error}</div>}
            {isLoading && <div className="journal-entry-page__loading">{t('journals.loadingEntry')}</div>}

            {entry && (
                <Card>
                    <CardHeader>
                        <CardTitle>{t('journals.detail.statusTitle')}</CardTitle>
                    </CardHeader>
                    <CardContent>
                        <div className="journal-entry-page__status-grid">
                            <div>
                                <div className="journal-entry-page__label">{t('common.status')}</div>
                                <StatusBadge variant={entry.posted ? 'success' : 'warning'} size="sm">
                                    {entry.posted ? t('journals.status.posted') : t('journals.status.draft')}
                                </StatusBadge>
                            </div>
                            <div>
                                <div className="journal-entry-page__label">{t('journals.detail.postedAt')}</div>
                                <div className="journal-entry-page__value">{formatDateTime(entry.posted_at)}</div>
                            </div>
                            <div>
                                <div className="journal-entry-page__label">{t('journals.detail.balanced')}</div>
                                <StatusBadge variant={totals.balanced ? 'success' : 'warning'} size="sm">
                                    {totals.balanced ? t('common.yes') : t('common.no')}
                                </StatusBadge>
                            </div>
                            {entry.source_type && (
                                <div>
                                    <div className="journal-entry-page__label">{t('journals.detail.source')}</div>
                                    <div className="journal-entry-page__value">
                                        {t('journals.table.source', { type: entry.source_type, id: entry.source_id })}
                                    </div>
                                    {sourcePath && (
                                        <Button variant="ghost" size="sm" onClick={() => navigate(sourcePath)}>
                                            {t('journals.detail.openSource')}
                                        </Button>
                                    )}
                                    {sourceDocument && (
                                        <Button variant="secondary" size="sm" onClick={() => setShowSourceDocument(true)}>
                                            عرض أصل الفاتورة وتفاصيلها
                                        </Button>
                                    )}
                                </div>
                            )}
                        </div>
                    </CardContent>
                </Card>
            )}

            <Card>
                <CardHeader>
                    <CardTitle>{t('journals.entry.detailsTitle')}</CardTitle>
                </CardHeader>
                <CardContent>
                    <div className="journal-entry-page__form">
                        <Input
                            label={t('journals.entry.postingDate')}
                            type="date"
                            value={date}
                            onChange={(event) => setDate(event.target.value)}
                            disabled={Boolean(entry?.posted)}
                        />
                        <Input
                            label={t('journals.entry.description')}
                            value={description}
                            onChange={(event) => setDescription(event.target.value)}
                            disabled={Boolean(entry?.posted)}
                        />
                        <div className="journal-entry-page__status" style={{ display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap' }}>
                            <StatusBadge variant={totals.balanced ? 'success' : 'warning'} size="sm">
                                {totals.balanced ? t('journals.entry.balanced', 'متوازن') : t('journals.entry.unbalanced', 'غير متوازن')}
                            </StatusBadge>
                            <span className="font-financial financial-debit">{t('journals.entry.totalDebit', { value: totals.debit.toFixed(2) })}</span>
                            <span className="font-financial financial-credit">{t('journals.entry.totalCredit', { value: totals.credit.toFixed(2) })}</span>
                            {!entry?.posted && !totals.balanced && (
                                <>
                                    <span className="font-financial financial-negative">
                                        الفرق: {Math.abs(totals.difference).toFixed(2)}
                                    </span>
                                    <Button size="sm" variant="secondary" onClick={handleAutoBalance}>
                                        ⚡ موازنة تلقائية
                                    </Button>
                                </>
                            )}
                        </div>
                        {!entry?.posted && !totals.balanced && (
                            <div style={{ marginTop: '8px' }}>
                                <Input
                                    label="سبب عدم التوازن (مطلوب لحفظ المسودة)"
                                    value={unbalancedReason}
                                    onChange={(e) => setUnbalancedReason(e.target.value)}
                                    placeholder="مثال: قيد تسوية تحت المراجعة واستكمال المستندات"
                                />
                            </div>
                        )}
                    </div>
                </CardContent>
            </Card>

            <Card>
                <CardHeader>
                    <CardTitle>{t('journals.entry.linesTitle')}</CardTitle>
                </CardHeader>
                <CardContent>
                    <NumericEditSessionContext.Provider value={numericSession}>
                        <JournalLinesEditor
                            accounts={accounts}
                            lines={lines}
                            onChange={setLines}
                            disabled={Boolean(entry?.posted)}
                            onNumericErrorChange={setHasNumericErrors}
                        />
                    </NumericEditSessionContext.Provider>
                </CardContent>
            </Card>

            <Modal
                isOpen={showPostConfirm}
                onClose={() => setShowPostConfirm(false)}
                title={t('journals.modals.postTitle')}
                footer={(
                    <div className="journal-entry-page__modal-footer">
                        <Button variant="secondary" onClick={() => setShowPostConfirm(false)}>{t('common.cancel')}</Button>
                        <Button variant="primary" onClick={handlePost} isLoading={isSaving} disabled={!totals.balanced}>
                            {t('journals.modals.confirmPost')}
                        </Button>
                    </div>
                )}
            >
                <div className="journal-entry-page__modal-body">
                    {t('journals.modals.postBody')}
                </div>
            </Modal>

            <Modal
                isOpen={showReverseConfirm}
                onClose={() => setShowReverseConfirm(false)}
                title={t('journals.modals.reverseTitle')}
                footer={(
                    <div className="journal-entry-page__modal-footer">
                        <Button variant="secondary" onClick={() => setShowReverseConfirm(false)}>{t('common.cancel')}</Button>
                        <Button variant="primary" onClick={handleReverse} isLoading={isSaving}>
                            {t('journals.modals.confirmReverse')}
                        </Button>
                    </div>
                )}
            >
                <div className="journal-entry-page__modal-body">
                    {t('journals.modals.reverseBody')}
                </div>
            </Modal>

            <Modal
                isOpen={showSourceDocument}
                onClose={() => setShowSourceDocument(false)}
                title={sourceDocument?.title || 'المستند الأصلي للقيد'}
                subtitle={sourceDocument?.document_number ? `رقم المستند: ${sourceDocument.document_number}` : undefined}
                size="xl"
                footer={<Button variant="secondary" onClick={() => setShowSourceDocument(false)}>إغلاق</Button>}
            >
                {sourceDocument && (
                    <div className="journal-source-document">
                        <div className="journal-source-document__meta">
                            <div><span>رقم المستند</span><strong>{sourceDocument.document_number || sourceDocument.id}</strong></div>
                            {sourceDocument.original_document_number && <div><span>الفاتورة الأصلية</span><strong>{sourceDocument.original_document_number}</strong></div>}
                            <div><span>التاريخ</span><strong>{formatDateTime(sourceDocument.date)}</strong></div>
                            <div><span>الطرف</span><strong>{sourceDocument.party_name || 'بيع نقدي'}</strong></div>
                            <div><span>الفرع</span><strong>{sourceDocument.branch_name || '—'}</strong></div>
                            <div><span>الحالة</span><strong>{sourceDocument.status || 'مرحّل'}</strong></div>
                            {sourceDocument.payment_method && <div><span>طريقة الدفع</span><strong>{sourceDocument.payment_method}</strong></div>}
                            {sourceDocument.coupon_code && <div><span>الكوبون</span><strong>{sourceDocument.coupon_code}</strong></div>}
                        </div>

                        {(sourceDocument.lines?.length || 0) > 0 && (
                            <div className="journal-source-document__table-wrap">
                                <table className="journal-source-document__table">
                                    <thead>
                                        <tr>
                                            <th>الصنف</th>
                                            <th>SKU</th>
                                            <th>الكمية</th>
                                            <th>سعر الوحدة</th>
                                            <th>الحسم</th>
                                            <th>الضريبة</th>
                                            <th>الإجمالي</th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {sourceDocument.lines?.map((line, index) => (
                                            <React.Fragment key={line.id ?? `${line.sku || 'line'}-${index}`}>
                                                <tr>
                                                    <td>{line.product_name || line.name || '—'}{line.notes ? <small>{line.notes}</small> : null}</td>
                                                    <td>{line.sku || '—'}</td>
                                                    <td>{formatAmount(line.quantity)}</td>
                                                    <td>{formatAmount(line.unit_price)}</td>
                                                    <td>{formatAmount(line.discount_amount)}</td>
                                                    <td>{formatAmount(line.tax_amount)}</td>
                                                    <td>{formatAmount(line.total_price ?? line.total)}</td>
                                                </tr>
                                                {line.addons?.map((addon, addonIndex) => (
                                                    <tr className="journal-source-document__addon" key={`${index}-addon-${addonIndex}`}>
                                                        <td>↳ إضافة: {addon.addon_name || addon.name}</td>
                                                        <td>—</td>
                                                        <td>{formatAmount(addon.quantity)}</td>
                                                        <td>{formatAmount(addon.unit_price)}</td>
                                                        <td>0</td>
                                                        <td>0</td>
                                                        <td>{formatAmount(addon.total_price ?? addon.total)}</td>
                                                    </tr>
                                                ))}
                                            </React.Fragment>
                                        ))}
                                    </tbody>
                                </table>
                            </div>
                        )}

                        <div className="journal-source-document__totals">
                            <div><span>المجموع قبل الحسم</span><strong>{formatAmount(sourceDocument.subtotal)}</strong></div>
                            <div><span>الحسم</span><strong>{formatAmount(sourceDocument.discount_amount)}</strong></div>
                            <div><span>الضريبة</span><strong>{formatAmount(sourceDocument.tax_amount)}</strong></div>
                            {Number(sourceDocument.service_charge || 0) !== 0 && <div><span>الخدمة</span><strong>{formatAmount(sourceDocument.service_charge)}</strong></div>}
                            {Number(sourceDocument.tips || 0) !== 0 && <div><span>الإكرامية</span><strong>{formatAmount(sourceDocument.tips)}</strong></div>}
                            <div className="journal-source-document__grand-total"><span>الإجمالي النهائي</span><strong>{formatAmount(sourceDocument.total_amount ?? sourceDocument.total)}</strong></div>
                        </div>
                        {sourceDocument.notes && <div className="journal-source-document__notes"><strong>الملاحظات:</strong> {sourceDocument.notes}</div>}
                    </div>
                )}
            </Modal>
        </div>
    );
};

export default JournalDetailPage;
