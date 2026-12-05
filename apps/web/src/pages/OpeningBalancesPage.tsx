import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Button, Card, CardContent, CardHeader, CardTitle, Column, Input, PageHeader, StatusBadge, Table, useToast } from '@dms/ui';
import { useNavigate } from 'react-router-dom';
import { BackButton } from '../components/BackButton';
import JournalLinesEditor from '../components/journals/JournalLinesEditor';
import { useApi } from '../hooks/useApi';
import { useFinancialSubmission } from '../hooks/useFinancialSubmission';
import { Account } from '../types/accounting';
import { JournalEntry, JournalLine } from '../types/journal';
import { toLocalDateInputValue } from '../utils/format';
import '../styles/OpeningBalancesPage.css';

const emptyLine = (): JournalLine => ({ account_id: 0, debit: 0, credit: 0, description: '' });

const OpeningBalancesPage: React.FC = () => {
    const api = useApi();
    const toast = useToast();
    const submitFinancial = useFinancialSubmission();
    const navigate = useNavigate();
    const [accounts, setAccounts] = useState<Account[]>([]);
    const [entries, setEntries] = useState<JournalEntry[]>([]);
    const [date, setDate] = useState(() => toLocalDateInputValue(new Date()));
    const [description, setDescription] = useState('الأرصدة الافتتاحية');
    const [lines, setLines] = useState<JournalLine[]>([emptyLine()]);
    const [loading, setLoading] = useState(true);
    const [saving, setSaving] = useState(false);
    const [hasNumericErrors, setHasNumericErrors] = useState(false);
    const [error, setError] = useState('');

    const load = useCallback(async () => {
        setLoading(true);
        setError('');
        try {
            const [accountResult, entryResult] = await Promise.all([
                api<{ items: Account[] }>('/accounting/accounts'),
                api<{ items: JournalEntry[] }>('/accounting/opening-balances')
            ]);
            setAccounts((accountResult.items || []).filter((account) =>
                account.is_active !== 0 && account.is_control !== 1 && account.code !== '3300'
            ));
            setEntries(entryResult.items || []);
        } catch (cause: any) {
            setError(cause?.message || 'تعذر تحميل الأرصدة الافتتاحية.');
        } finally {
            setLoading(false);
        }
    }, [api]);

    useEffect(() => { void load(); }, [load]);

    const totals = useMemo(() => {
        const debit = lines.reduce((sum, line) => sum + (Number(line.debit) || 0), 0);
        const credit = lines.reduce((sum, line) => sum + (Number(line.credit) || 0), 0);
        return { debit, credit, difference: debit - credit };
    }, [lines]);

    const save = async () => {
        if (hasNumericErrors) {
            setError('يوجد حقول رقمية غير صالحة في الأرصدة الافتتاحية. يرجى مراجعتها قبل الحفظ.');
            return;
        }
        const validLines = lines.filter((line) => line.account_id && ((Number(line.debit) || 0) > 0 || (Number(line.credit) || 0) > 0));
        if (!date || validLines.length === 0) {
            setError('اختر حسابًا واحدًا على الأقل وأدخل قيمته المدينة أو الدائنة.');
            return;
        }
        setSaving(true);
        setError('');
        try {
            const outcome = await submitFinancial({
                operationType: 'OPENING_BALANCE_POST',
                resourceId: 'opening-balances',
                branchId: undefined,
                payload: { date: new Date(`${date}T00:00:00`).toISOString(), description: description.trim() || undefined, lines: validLines }
            });
            if (outcome.status === 'PREVIOUS_CONFIRMED') {
                toast.info(outcome.message);
                await load();
                return;
            }
            toast.success('تم ترحيل قيد الأرصدة الافتتاحية بنجاح.');
            navigate(`/journals/${(outcome.result as JournalEntry).id}`);
        } catch (cause: any) {
            const message = cause?.message || 'تعذر حفظ الأرصدة الافتتاحية.';
            setError(message);
            toast.error(message);
        } finally {
            setSaving(false);
        }
    };

    const columns: Column<JournalEntry>[] = [
        { header: 'التاريخ', accessorKey: 'date', cell: (row) => new Date(row.date).toLocaleDateString('ar-SY') },
        { header: 'الوصف', accessorKey: 'description' },
        { header: 'المدين', accessorKey: 'total_debit', cell: (row) => Number(row.total_debit || 0).toLocaleString('ar-SY') },
        { header: 'الدائن', accessorKey: 'total_credit', cell: (row) => Number(row.total_credit || 0).toLocaleString('ar-SY') },
        { header: 'الحالة', accessorKey: 'posted', cell: () => <StatusBadge variant="success">مرحّل</StatusBadge> }
    ];

    return (
        <div className="opening-balances-page">
            <PageHeader
                title="قيد الأرصدة الافتتاحية"
                subtitle="تهيئة أرصدة الصناديق والبنوك والعملاء والموردين والحسابات عند بدء العمل دون المساس بالحركات التشغيلية"
                backButton={<BackButton />}
                actions={<Button variant="primary" onClick={save} isLoading={saving} disabled={hasNumericErrors}>حفظ وترحيل القيد</Button>}
            />

            {error && <div className="opening-balances-page__error">{error}</div>}

            <Card>
                <CardHeader><CardTitle>بيانات القيد</CardTitle></CardHeader>
                <CardContent>
                    <div className="opening-balances-page__form">
                        <Input label="تاريخ بدء العمل" type="date" value={date} onChange={(event) => setDate(event.target.value)} />
                        <Input label="وصف القيد" value={description} onChange={(event) => setDescription(event.target.value)} />
                    </div>
                    <div className="opening-balances-page__notice">
                        أدخل الرصيد في جهة الحساب الصحيحة. سيضيف النظام حساب فروقات الأرصدة الافتتاحية تلقائيًا ليبقى القيد متوازنًا. كميات المخزون تُثبت من شاشة الجرد الافتتاحي، أما قيمته المحاسبية فتدخل هنا.
                    </div>
                </CardContent>
            </Card>

            <Card>
                <CardHeader><CardTitle>الحسابات والأرصدة</CardTitle></CardHeader>
                <CardContent>
                    <JournalLinesEditor accounts={accounts} lines={lines} onChange={setLines} disabled={saving} onNumericErrorChange={setHasNumericErrors} />
                    <div className="opening-balances-page__summary">
                        <span>إجمالي المدين: <strong>{totals.debit.toLocaleString('ar-SY')}</strong></span>
                        <span>إجمالي الدائن: <strong>{totals.credit.toLocaleString('ar-SY')}</strong></span>
                        <span>الموازنة التلقائية: <strong>{Math.abs(totals.difference).toLocaleString('ar-SY')} {totals.difference >= 0 ? 'دائن' : 'مدين'}</strong></span>
                    </div>
                </CardContent>
            </Card>

            <Card>
                <CardHeader><CardTitle>قيود الأرصدة الافتتاحية السابقة</CardTitle></CardHeader>
                <CardContent>
                    <Table data={entries} columns={columns} isLoading={loading} onRowClick={(row) => navigate(`/journals/${row.id}`)} />
                    {!loading && entries.length === 0 && <div className="opening-balances-page__empty">لم يُسجل قيد افتتاحي بعد.</div>}
                </CardContent>
            </Card>
        </div>
    );
};

export default OpeningBalancesPage;
