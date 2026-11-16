import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Button, Card, CardContent, Input, LoadingState, PageHeader, Select, useConfirmDialog, useToast } from '@dms/ui';
import { CheckCircle2, ClipboardCheck, Play, Search } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { BackButton } from '../components/BackButton';
import { useApi } from '../hooks/useApi';
import type { Branch } from '../types/inventory';
import '../styles/InventoryStocktakePage.css';

type Candidate = {
    id: number;
    name: string;
    sku: string;
    type: string;
    expected_quantity: number;
    unit_abbr?: string | null;
};

type DraftLine = {
    id?: number;
    product_id: number;
    product_name?: string | null;
    expected_quantity: number;
    actual_quantity: number;
    difference: number;
    baseline_quantity?: number | null;
    posted_at?: string | null;
};

type Conflict = {
    productId: number;
    productName?: string | null;
    baselineQuantity: number;
    currentQuantity: number;
    countedActual: number;
    movementsSince: Array<{ id: string; date: string; type: string; quantity: number }>;
    message: string;
};

type HistoryItem = {
    id: string;
    branch_name: string;
    reason: string;
    status?: string;
    counted_at: string;
    items_count: number;
    adjusted_items_count: number;
    created_by_name?: string | null;
};

export const InventoryStocktakePage: React.FC = () => {
    const api = useApi();
    const toast = useToast();
    const { t, i18n } = useTranslation();
    const [branches, setBranches] = useState<Branch[]>([]);
    const [branchId, setBranchId] = useState('');
    const [items, setItems] = useState<Candidate[]>([]);
    const [actual, setActual] = useState<Record<number, string>>({});
    const [reason, setReason] = useState('جرد دوري');
    const [notes, setNotes] = useState('');
    const [search, setSearch] = useState('');
    const [history, setHistory] = useState<HistoryItem[]>([]);
    const [loading, setLoading] = useState(true);
    const [saving, setSaving] = useState(false);
    const [draftId, setDraftId] = useState<string | null>(null);
    const [draftLines, setDraftLines] = useState<DraftLine[]>([]);
    const [conflicts, setConflicts] = useState<Conflict[]>([]);
    const [reconcile, setReconcile] = useState(false);
    const { confirm, confirmationDialog } = useConfirmDialog();

    const loadHistory = useCallback(async () => {
        const suffix = branchId ? `?branchId=${branchId}` : '';
        const result = await api<{ items: HistoryItem[] }>(`/inventory/stocktakes${suffix}`);
        setHistory(result.items || []);
    }, [api, branchId]);

    const loadCandidates = useCallback(async (selectedBranchId: string) => {
        if (!selectedBranchId) return;
        const result = await api<{ items: Candidate[] }>(`/inventory/stocktakes/candidates?branchId=${selectedBranchId}`);
        setItems(result.items || []);
        setActual({});
        setDraftId(null);
        setDraftLines([]);
        setConflicts([]);
    }, [api]);

    useEffect(() => {
        let active = true;
        (async () => {
            setLoading(true);
            try {
                const result = await api<{ items: Branch[] }>('/branches');
                if (!active) return;
                const available = result.items || [];
                setBranches(available);
                const selected = available[0] ? String(available[0].id) : '';
                setBranchId(selected);
                if (selected) await loadCandidates(selected);
                await loadHistory();
            } catch {
                if (active) setItems([]);
            } finally {
                if (active) setLoading(false);
            }
        })();
        return () => { active = false; };
    }, [api, loadCandidates]);

    useEffect(() => {
        if (!branchId || loading) return;
        void loadHistory();
    }, [branchId, loadHistory, loading]);

    const filtered = useMemo(() => {
        const query = search.trim().toLocaleLowerCase(i18n.language);
        if (!query) return items;
        return items.filter(item => item.name.toLocaleLowerCase(i18n.language).includes(query) || item.sku.toLocaleLowerCase().includes(query));
    }, [i18n.language, items, search]);

    const baselineOf = useCallback((productId: number, fallback: number) => {
        const line = draftLines.find(entry => entry.product_id === productId);
        const baseline = line?.baseline_quantity ?? line?.expected_quantity;
        return baseline === undefined || baseline === null ? fallback : Number(baseline);
    }, [draftLines]);

    const parseActual = (productId: number): number | null => {
        const raw = actual[productId];
        if (raw === undefined || raw === '') return null;
        const value = Number(raw);
        if (!Number.isFinite(value)) {
            toast.error(t('stocktake.invalidNumber', 'الكمية الفعلية يجب أن تكون رقمًا صالحًا.'));
            return NaN as unknown as null;
        }
        if (value < 0) {
            toast.error(t('stocktake.noNegative', 'الكمية الفعلية لا يمكن أن تكون سالبة.'));
            return NaN as unknown as null;
        }
        return value;
    };

    const enteredCount = Object.values(actual).filter(value => value !== '').length;

    const startCount = async () => {
        if (!branchId) return;
        if (!reason.trim()) return toast.error(t('stocktake.reasonRequired'));
        if (items.length === 0) {
            return toast.error(t('stocktake.noCandidates', 'لا توجد أصناف مخزنية فعالة في هذا الفرع لبدء الجرد.'));
        }
        setSaving(true);
        try {
            const result = await api<{ id: string }>(`/inventory/stocktakes/start`, {
                method: 'POST',
                body: JSON.stringify({
                    branchId: Number(branchId),
                    reason: reason.trim(),
                    notes: notes.trim() || null,
                    ...(draftId ? { stocktakeId: draftId } : {}),
                    items: items.map(item => ({ productId: item.id }))
                })
            });
            setDraftId(result.id);
            const draft = await api<{ items: DraftLine[] }>(`/inventory/stocktakes/${result.id}`);
            setDraftLines(draft.items || []);
            setConflicts([]);
            toast.success(t('stocktake.countStarted', 'تم تجميد أرصدة بدء العد — أدخل الكميات الفعلية ثم اعتمد.'));
        } catch (error: any) {
            toast.error(error?.message || t('stocktake.saveFailed'));
        } finally {
            setSaving(false);
        }
    };

    const resumeDraft = async (id: string) => {
        setSaving(true);
        try {
            const draft = await api<{ branch_id: number; reason: string; notes?: string | null; items: DraftLine[] }>(`/inventory/stocktakes/${id}`);
            setDraftId(id);
            setBranchId(String(draft.branch_id));
            setReason(draft.reason || reason);
            setNotes(draft.notes || '');
            setDraftLines(draft.items || []);
            setConflicts([]);
            const restored: Record<number, string> = {};
            for (const line of draft.items || []) {
                if (!line.posted_at) restored[line.product_id] = '';
            }
            setActual(restored);
        } catch (error: any) {
            toast.error(error?.message || t('stocktake.saveFailed'));
        } finally {
            setSaving(false);
        }
    };

    const cancelDraft = async () => {
        if (!draftId) return;
        setSaving(true);
        try {
            await api(`/inventory/stocktakes/${draftId}/cancel`, { method: 'POST', body: JSON.stringify({}) });
            setDraftId(null);
            setDraftLines([]);
            setConflicts([]);
            await loadHistory();
        } catch (error: any) {
            toast.error(error?.message || t('stocktake.saveFailed'));
        } finally {
            setSaving(false);
        }
    };

    const submit = async () => {
        if (!draftId) return toast.error(t('stocktake.startFirst', 'ابدأ العدّ أولًا لتجميد الأرصدة.'));
        const lines: Array<{ productId: number; actualQuantity: number }> = [];
        for (const item of items) {
            const value = parseActual(item.id);
            if (value === null) continue;
            if (Number.isNaN(value)) return;
            lines.push({ productId: item.id, actualQuantity: value });
        }
        if (!lines.length) return toast.error(t('stocktake.enterOne'));
        const variances = lines
            .map(line => ({
                ...line,
                difference: line.actualQuantity - baselineOf(line.productId, 0)
            }))
            .filter(line => Math.abs(line.difference) > 0.000001);
        const accepted = await confirm({
            title: t('stocktake.confirmTitle', 'تأكيد اعتماد الجرد'),
            message: variances.length > 0
                ? t('stocktake.confirmVarianceMessage', 'سيؤدي الاعتماد إلى إنشاء حركات تسوية للفروق المعروضة.')
                : t('stocktake.confirmNoVarianceMessage', 'سيتم اعتماد الكميات المعدودة دون فروق.'),
            confirmLabel: t('stocktake.post'),
            cancelLabel: t('common.cancel'),
            destructive: variances.length > 0,
            critical: true,
            details: [
                { label: t('stocktake.entered', { count: lines.length }), value: lines.length },
                { label: t('stocktake.differencesCount', 'الأصناف ذات الفروق'), value: variances.length, tone: variances.length > 0 ? 'danger' : 'success' },
                { label: t('stocktake.branch'), value: branches.find(branch => String(branch.id) === branchId)?.name || branchId }
            ]
        });
        if (!accepted) return;
        setSaving(true);
        try {
            const result = await api<{ status: string; posted: unknown[]; skippedReplay: number[]; conflicts: Conflict[] }>(`/inventory/stocktakes/${draftId}/submit`, {
                method: 'POST',
                body: JSON.stringify({ lines, reconcile })
            });
            setConflicts(result.conflicts || []);
            if ((result.conflicts || []).length > 0) {
                toast.error(t('stocktake.hasConflicts', `تم اعتماد ${result.posted.length} صنف، وتعذر ${result.conflicts.length} لتعارضها — راجع القائمة.`));
            } else {
                toast.success(t('stocktake.saved', { count: result.posted.length }));
            }
            const draft = await api<{ items: DraftLine[] }>(`/inventory/stocktakes/${draftId}`);
            setDraftLines(draft.items || []);
            if (result.status === 'POSTED') {
                setDraftId(null);
                setActual({});
            }
            const refreshed = await api<{ items: Candidate[] }>(`/inventory/stocktakes/candidates?branchId=${branchId}`);
            setItems(refreshed.items || []);
            await loadHistory();
        } catch (error: any) {
            toast.error(error?.message || t('stocktake.saveFailed'));
        } finally {
            setSaving(false);
        }
    };

    if (loading) return <LoadingState />;

    return <><div className="stocktake-page">
        <PageHeader title={t('stocktake.title')} subtitle={t('stocktake.subtitle')} backButton={<BackButton />} actions={
            draftId
                ? <Button variant="primary" isLoading={saving} disabled={!enteredCount} onClick={() => void submit()}><ClipboardCheck />{t('stocktake.post')}</Button>
                : <Button variant="primary" isLoading={saving} disabled={!branchId || items.length === 0} onClick={() => void startCount()}><Play />{t('stocktake.startCount', 'بدء العدّ')}</Button>
        } />
        <Card><CardContent>
            <div className="stocktake-page__controls">
                <Select label={t('stocktake.branch')} value={branchId} onChange={event => { const value = event.target.value; setBranchId(value); void loadCandidates(value); }}>{branches.map(branch => <option key={branch.id} value={branch.id}>{branch.name}</option>)}</Select>
                <Input label={t('stocktake.reason')} value={reason} onChange={event => setReason(event.target.value)} />
                <Input label={t('stocktake.notes')} value={notes} onChange={event => setNotes(event.target.value)} />
                <label className="stocktake-page__search"><span>{t('stocktake.search')}</span><div><Search /><input value={search} onChange={event => setSearch(event.target.value)} placeholder={t('stocktake.searchPlaceholder')} /></div></label>
            </div>
            {draftId && <div className="stocktake-page__draftbar"><span>{t('stocktake.draftActive', 'مسودة جرد نشطة — الأرصدة مجمدة منذ بدء العد.')}</span><label><input type="checkbox" checked={reconcile} onChange={event => setReconcile(event.target.checked)} />{t('stocktake.reconcile', 'احتساب الحركات الجديدة ضمن العد (تسوية)')}</label><Button variant="ghost" onClick={() => void cancelDraft()}>{t('stocktake.cancelDraft', 'إلغاء المسودة')}</Button></div>}
            <div className="stocktake-page__summary"><span>{t('stocktake.entered', { count: enteredCount })}</span></div>
            <div className="stocktake-page__table-wrap"><table className="stocktake-page__table"><thead><tr><th>{t('stocktake.product')}</th><th>{t('stocktake.expected')}</th><th>{t('stocktake.actual')}</th><th>{t('stocktake.difference')}</th></tr></thead><tbody>{filtered.length === 0 && <tr><td colSpan={4} className="stocktake-page__empty">{items.length === 0 ? t('stocktake.noCandidates', 'لا توجد أصناف مخزنية فعالة في هذا الفرع لبدء الجرد.') : t('common.noResults', 'لا توجد نتائج مطابقة.')}</td></tr>}{filtered.map(item => {
                const entered = actual[item.id] !== undefined && actual[item.id] !== '';
                const baseline = baselineOf(item.id, Number(item.expected_quantity || 0));
                const parsed = entered ? Number(actual[item.id]) : null;
                const variance = parsed !== null && Number.isFinite(parsed) ? parsed - baseline : null;
                const posted = draftLines.find(entry => entry.product_id === item.id)?.posted_at;
                return <tr key={item.id} className={variance !== null && variance !== 0 ? 'has-variance' : ''}><td><strong>{item.name}</strong><small>{item.sku}</small>{posted && <small> · {t('stocktake.postedLine', 'مُعتمد')}</small>}</td><td>{baseline.toLocaleString()} {item.unit_abbr || ''}</td><td><input type="number" min="0" step="any" value={actual[item.id] ?? ''} disabled={Boolean(posted)} onChange={event => setActual(current => ({ ...current, [item.id]: event.target.value }))} placeholder="—" /></td><td>{variance === null ? <span className="stocktake-page__pending">{t('stocktake.notEntered')}</span> : <strong className={variance === 0 ? 'is-zero' : variance > 0 ? 'is-positive' : 'is-negative'}>{variance > 0 ? '+' : ''}{variance.toLocaleString()}</strong>}</td></tr>;
            })}</tbody></table></div>
            {conflicts.length > 0 && <div className="stocktake-page__conflicts"><h3>{t('stocktake.conflictsTitle', 'أصناف متعارضة — تغير رصيدها بعد بدء العد')}</h3>{conflicts.map(conflict => <article key={conflict.productId}><div><strong>{conflict.productName || conflict.productId}</strong><span>{t('stocktake.conflictDetail', `الأساس: ${conflict.baselineQuantity} · الحالي: ${conflict.currentQuantity} · المعدود: ${conflict.countedActual}`)}</span><span>{conflict.message}</span>{conflict.movementsSince.length > 0 && <small>{t('stocktake.movementsSince', `حركات لاحقة: ${conflict.movementsSince.length}`)} — {conflict.movementsSince.map(m => `${m.type} ${m.quantity}`).join('، ')}</small>}</div><div><Button variant="secondary" onClick={() => setActual(current => ({ ...current, [conflict.productId]: '' }))}>{t('stocktake.recount', 'أعد العد')}</Button></div></article>)}</div>}
        </CardContent></Card>
        <Card><CardContent><h2>{t('stocktake.history')}</h2>{history.length === 0 ? <p className="stocktake-page__empty">{t('stocktake.noHistory')}</p> : <div className="stocktake-page__history">{history.map(item => <article key={item.id}><CheckCircle2 /><div><strong>{item.reason}</strong><span>{item.branch_name} · {new Date(item.counted_at).toLocaleString(i18n.language)} · {item.status || ''}</span></div><b>{t('stocktake.historyCount', { counted: item.items_count, adjusted: item.adjusted_items_count })}</b>{item.status === 'DRAFT' && <Button variant="secondary" onClick={() => void resumeDraft(item.id)}>{t('stocktake.resume', 'استئناف')}</Button>}</article>)}</div>}</CardContent></Card>
    </div>{confirmationDialog}</>;
};

export default InventoryStocktakePage;
