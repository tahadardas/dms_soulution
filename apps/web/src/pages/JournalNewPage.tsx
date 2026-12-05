import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Button, Card, CardContent, CardHeader, CardTitle, Input, PageHeader, StatusBadge, useToast } from '@dms/ui';
import { useNavigate } from 'react-router-dom';
import { BackButton } from '../components/BackButton';
import JournalLinesEditor from '../components/journals/JournalLinesEditor';
import { NumericEditSessionContext, useNumericEditSession, useSnapshotState } from '../components/invoices/numericEditSession';
import PermissionGate from '../components/PermissionGate';
import { useApi } from '../hooks/useApi';
import { PERMISSIONS } from '../lib/permissions';
import { Account } from '../types/accounting';
import { JournalLine } from '../types/journal';
import { useTranslation } from 'react-i18next';
import { toLocalDateInputValue } from '../utils/format';
import '../styles/JournalEntryPage.css';

const toIso = (value: string) => {
    if (!value) return new Date().toISOString();
    const date = new Date(value);
    date.setHours(0, 0, 0, 0);
    return date.toISOString();
};

const createInitialLines = (): JournalLine[] => ([
    { account_id: 0, debit: 0, credit: 0, description: '' },
    { account_id: 0, debit: 0, credit: 0, description: '' }
]);

export const JournalNewPage: React.FC = () => {
    const api = useApi();
    const toast = useToast();
    const navigate = useNavigate();
    const { t } = useTranslation();
    const [accounts, setAccounts] = useState<Account[]>([]);
    const [lines, setLines, linesRef] = useSnapshotState<JournalLine[]>(createInitialLines());
    const { session: numericSession } = useNumericEditSession();
    const [date, setDate] = useState(() => toLocalDateInputValue());
    const [description, setDescription] = useState('');
    const [unbalancedReason, setUnbalancedReason] = useState('');
    const [isLoading, setIsLoading] = useState(true);
    const [isSaving, setIsSaving] = useState(false);
    const [hasNumericErrors, setHasNumericErrors] = useState(false);
    const [error, setError] = useState('');

    const loadAccounts = useCallback(async () => {
        setIsLoading(true);
        try {
            const data = await api<{ items: Account[] }>('/accounting/accounts');
            setAccounts(data.items || []);
        } catch (err: any) {
            setError(err?.message || t('errors.journals.accountsLoadFailed'));
        } finally {
            setIsLoading(false);
        }
    }, [api, t]);

    useEffect(() => {
        loadAccounts();
    }, [loadAccounts]);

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

    const handleSave = async () => {
        setError('');
        // Commit raw cell text first; everything below reads the committed snapshot.
        const rawError = numericSession.flush();
        const snapshot = linesRef.current;
        const snapshotDebit = snapshot.reduce((sum, line) => sum + (Number(line.debit) || 0), 0);
        const snapshotCredit = snapshot.reduce((sum, line) => sum + (Number(line.credit) || 0), 0);
        const balanced = Math.abs(snapshotDebit - snapshotCredit) < 0.001;
        if (rawError || hasNumericErrors) {
            setError(t('errors.journals.invalidNumericValue', 'يوجد حقول رقمية غير صالحة في سطور القيد. يرجى مراجعتها قبل الحفظ.'));
            return;
        }
        if (!description.trim()) {
            setError(t('errors.journals.descriptionRequired'));
            return;
        }
        if (snapshot.length < 2) {
            setError(t('errors.journals.minimumLines'));
            return;
        }
        if (snapshot.some((line) => !line.account_id)) {
            setError(t('errors.journals.accountRequired'));
            return;
        }
        setIsSaving(true);
        try {
            const reason = unbalancedReason.trim() || (!balanced ? t('journals.defaultUnbalancedReason', 'مسودة قيد قيد المراجعة والموازنة') : undefined);
            const payload = {
                date: toIso(date),
                description: description.trim(),
                source_type: 'MANUAL',
                source_id: null,
                allowUnbalanced: true,
                unbalancedReason: reason,
                unbalanced_reason: reason,
                lines: snapshot.map((line) => ({
                    account_id: line.account_id,
                    debit: Number(line.debit || 0),
                    credit: Number(line.credit || 0),
                    description: line.description || ''
                }))
            };
            const data = await api<{ id: string }>('/accounting/entries', {
                method: 'POST',
                body: JSON.stringify(payload)
            });
            toast.success(t('toast.journals.draftSaved'));
            if (data?.id) {
                navigate(`/journals/${data.id}`);
            }
        } catch (err: any) {
            const message = err?.message || t('errors.journals.draftSaveFailed');
            setError(message);
            toast.error(message);
        } finally {
            setIsSaving(false);
        }
    };

    return (
        <div className="journal-entry-page">
            <PageHeader
                title={t('nav.routes.journalsNew.title')}
                subtitle={t('nav.routes.journalsNew.subtitle')}
                backButton={<BackButton />}
                actions={(
                    <PermissionGate
                        perm={PERMISSIONS.ACC_CREATE_JOURNAL}
                        tooltip={t('errors.journals.createDenied')}
                    >
                        <Button variant="primary" onClick={handleSave} isLoading={isSaving} disabled={hasNumericErrors}>
                            {t('journals.actions.saveDraft')}
                        </Button>
                    </PermissionGate>
                )}
            />

            {error && <div className="journal-entry-page__error">{error}</div>}
            {isLoading && <div className="journal-entry-page__loading">{t('journals.loadingAccounts')}</div>}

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
                        />
                        <Input
                            label={t('journals.entry.description')}
                            value={description}
                            onChange={(event) => setDescription(event.target.value)}
                            placeholder={t('journals.entry.descriptionPlaceholder')}
                        />
                        <div className="journal-entry-page__status" style={{ display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap' }}>
                            <StatusBadge variant={totals.balanced ? 'success' : 'warning'} size="sm">
                                {totals.balanced ? t('journals.entry.balanced', 'متوازن') : t('journals.entry.unbalanced', 'غير متوازن')}
                            </StatusBadge>
                            <span className="font-financial financial-debit">{t('journals.entry.totalDebit', { value: totals.debit.toFixed(2) })}</span>
                            <span className="font-financial financial-credit">{t('journals.entry.totalCredit', { value: totals.credit.toFixed(2) })}</span>
                            {!totals.balanced && (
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
                        {!totals.balanced && (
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
                        <JournalLinesEditor accounts={accounts} lines={lines} onChange={setLines} onNumericErrorChange={setHasNumericErrors} />
                    </NumericEditSessionContext.Provider>
                </CardContent>
            </Card>
        </div>
    );
};

export default JournalNewPage;
