import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Button, Input, Modal, useToast } from '@dms/ui';
import { useApi } from '../../hooks/useApi';
import { useAuth } from '../../context/AuthContext';
import { usePOS } from '../../context/POSContext';
import { useCurrencyFormatter } from '../../hooks/useCurrencyFormatter';
import type { OrderDetail } from '../../types/orders';
import { computeEditPreview } from './editOrderPreview';
import {
    pendingFinancialOperationService,
    getSubmissionRuntimeOwnerId,
    verifyOwnedActiveLease,
    isUncertainSubmissionError,
    isDefinitePreCommitRejection,
    type PendingFinancialOperation
} from '../../services/pendingFinancialOperationService';
import { generateOperationUuid } from '../../lib/operationUuid';
import { checkOrderEditResult, findUnresolvedOrderEdit } from '../../services/orderEditRecovery';
import { resolvePrintPolicy, toPrintIntents } from '../../services/printPolicy';
import {
    requireVerifiedServerIdentity,
    resolveActiveApiBaseUrl,
    dispatchOwnedFinancialOperation
} from '../../services/outboxSyncService';

interface EditableLine {
    key: string;
    /** The stored order line this row continues (keeps its original prices); null for a new line. */
    originalLineId: number | null;
    productId: number;
    name: string;
    unitPrice: number;
    quantity: number;
    note?: string;
    addons: Array<{ addonId: number; quantity: number }>;
}

interface ProductHit {
    id: number;
    name: string;
    price: number;
}

interface EditOrderModalProps {
    order: OrderDetail & { edit?: { editable: boolean; remainingSeconds: number; windowMinutes: number; reason: string | null } };
    onClose: () => void;
    onSaved: (result: any) => void;
}

const formatRemaining = (seconds: number) => {
    const safe = Math.max(0, seconds);
    return `${String(Math.floor(safe / 60)).padStart(2, '0')}:${String(safe % 60).padStart(2, '0')}`;
};

// Corrects an order during the first minutes after it was created (the server enforces the window).
export const EditOrderModal: React.FC<EditOrderModalProps> = ({ order, onClose, onSaved }) => {
    const api = useApi();
    const toast = useToast();
    const { user } = useAuth();
    const { session } = usePOS();
    const { formatCurrency } = useCurrencyFormatter();
    const [lines, setLines] = useState<EditableLine[]>(() => (order.lines || []).map(line => ({
        key: `line-${line.id}`,
        originalLineId: Number(line.id),
        productId: Number(line.product_id),
        name: line.product_name,
        unitPrice: Number(line.unit_price),
        quantity: Number(line.quantity),
        note: line.notes || undefined,
        addons: (line.addons || [])
            .filter(addon => addon.addon_id !== null && addon.addon_id !== undefined)
            .map(addon => ({ addonId: Number(addon.addon_id), quantity: Number(addon.quantity) }))
    })));
    const [remaining, setRemaining] = useState(Number(order.edit?.remainingSeconds || 0));
    const [query, setQuery] = useState('');
    const [hits, setHits] = useState<ProductHit[]>([]);
    const [saving, setSaving] = useState(false);
    // Taken synchronously before the first await so a double click can never start two edits.
    const saveLockRef = useRef(false);
    // The operation of this edit survives a lost response: a retry reuses its id and payload.
    const operationRef = useRef<PendingFinancialOperation | null>(null);
    const [saveError, setSaveError] = useState('');
    // An earlier attempt whose outcome is unknown; it is settled by lookup, never by a second edit.
    const [uncertainOp, setUncertainOp] = useState<PendingFinancialOperation | null>(null);
    const [checking, setChecking] = useState(false);
    // The receipt question (print policy ASK) is answered here, before the edit is sent; it never covers the kitchen.
    const [askPrint, setAskPrint] = useState<{ approval?: { username: string; password: string } } | null>(null);
    const [managerApproval, setManagerApproval] = useState<{ description: string } | null>(null);
    const [managerCreds, setManagerCreds] = useState({ username: '', password: '' });
    const [commissionInput, setCommissionInput] = useState('');
    const orderAny = order as OrderDetail & Record<string, any>;
    const needsCommissionAmount = orderAny.order_type === 'DELIVERY'
        && Boolean(orderAny.delivery_courier_id || orderAny.delivery_person_name)
        && orderAny.delivery_commission_type === 'PERCENT_OF_ORDER'
        && (orderAny.delivery_commission_value === null || orderAny.delivery_commission_value === undefined);

    useEffect(() => {
        let cancelled = false;
        void findUnresolvedOrderEdit(String(order.id)).then(found => {
            if (cancelled || !found) return;
            operationRef.current = found;
            setUncertainOp(found);
        }).catch(() => undefined);
        return () => { cancelled = true; };
    }, [order.id]);

    useEffect(() => {
        const timer = window.setInterval(() => setRemaining(previous => Math.max(0, previous - 1)), 1000);
        return () => window.clearInterval(timer);
    }, []);

    useEffect(() => {
        const term = query.trim();
        if (term.length < 2) {
            setHits([]);
            return undefined;
        }
        let cancelled = false;
        const handle = window.setTimeout(async () => {
            try {
                const result = await api<{ items: ProductHit[] }>(`/pos/products?search=${encodeURIComponent(term)}&pageSize=8`);
                if (!cancelled) setHits(result.items || []);
            } catch {
                if (!cancelled) setHits([]);
            }
        }, 250);
        return () => {
            cancelled = true;
            window.clearTimeout(handle);
        };
    }, [api, query]);

    const originalTotal = Number(orderAny.total_amount ?? orderAny.total ?? 0);
    const preview = useMemo(() => {
        const discountAmount = Number(orderAny.discount_amount || 0);
        const inputValue = orderAny.discount_input_value;
        const hasRuleOrCoupon = Boolean(orderAny.discount_rule_id || orderAny.coupon_id);
        const discount = discountAmount <= 0 && !orderAny.coupon_id
            ? { kind: 'NONE' as const }
            : hasRuleOrCoupon
                ? { kind: 'ESTIMATE' as const, originalAmount: discountAmount }
                : orderAny.discount_type === 'PERCENTAGE'
                    ? (inputValue ? { kind: 'PERCENTAGE' as const, value: Number(inputValue) } : { kind: 'ESTIMATE' as const, originalAmount: discountAmount })
                    : { kind: 'FIXED' as const, value: Number(inputValue ?? discountAmount) };
        return computeEditPreview({
            lines,
            discount,
            serviceCharge: Number(orderAny.service_charge || 0),
            tipsAmount: Number(orderAny.tips_amount || 0),
            originalTotal,
            currencyCode: orderAny.currency_code
        });
    }, [lines, orderAny, originalTotal]);
    const expired = remaining <= 0;

    const changeQuantity = (key: string, delta: number) => setLines(previous => previous
        .map(line => (line.key === key ? { ...line, quantity: Math.max(1, line.quantity + delta) } : line)));
    const removeLine = (key: string) => setLines(previous => previous.filter(line => line.key !== key));
    const addProduct = (product: ProductHit) => {
        setLines(previous => {
            const existing = previous.find(line => line.originalLineId === null && line.productId === Number(product.id) && line.addons.length === 0 && !line.note);
            if (existing) {
                return previous.map(line => (line.key === existing.key ? { ...line, quantity: line.quantity + 1 } : line));
            }
            return [...previous, {
                key: `new-${product.id}-${previous.length}`,
                originalLineId: null,
                productId: Number(product.id),
                name: product.name,
                unitPrice: Number(product.price),
                quantity: 1,
                addons: []
            }];
        });
        setQuery('');
        setHits([]);
    };

    const finish = (result: any) => {
        toast.success(`تم تعديل الطلب. الطلب الجديد: ${result?.replacementOrderNumber || result?.orderNumber || ''}`);
        if (result?.kitchenNotice) toast.info(String(result.kitchenNotice));
        if (Array.isArray(result?.printErrors) && result.printErrors.length > 0) {
            // The edit is committed; only the paper failed and can be printed again from the order.
            toast.error('تم التعديل لكن تعذرت الطباعة. يمكنك إعادة الطباعة من تفاصيل الطلب.');
        }
        onSaved(result);
    };

    // Settles an earlier attempt of unknown outcome using its ORIGINAL operation id. Independent of the
    // edit window and of the form: it only asks the server and never sends an edit.
    const checkPreviousResult = async () => {
        const op = uncertainOp ?? operationRef.current;
        if (!op || saveLockRef.current || checking) return;
        setChecking(true);
        setSaveError('');
        try {
            const outcome = await checkOrderEditResult(api, op.operationId);
            if (outcome.outcome === 'COMMITTED') {
                operationRef.current = null;
                setUncertainOp(null);
                finish(outcome.result);
            } else if (outcome.outcome === 'REJECTED') {
                operationRef.current = null;
                setUncertainOp(null);
                setSaveError(`رفض الخادم التعديل السابق${outcome.errorCode ? ` (${outcome.errorCode})` : ''}. لم يتغير الطلب.`);
            } else {
                setSaveError(outcome.reason === 'UNAVAILABLE'
                    ? 'تعذر الوصول إلى الخادم. تبقى العملية محفوظة؛ أعد التحقق عند عودة الاتصال.'
                    : 'لم يؤكد الخادم نتيجة التعديل السابق بعد. تبقى العملية محفوظة ولن يُنشأ طلب جديد.');
            }
        } finally {
            setChecking(false);
        }
    };

    const save = async (approval?: { username: string; password: string }, receiptAnswer?: boolean) => {
        if (saveLockRef.current) return;

        if (lines.length === 0) {
            toast.error('يجب أن يحتوي الطلب على صنف واحد على الأقل.');
            return;
        }
        if (!user || !session) return;
        const commissionAmount = commissionInput.trim() === '' ? undefined : Number(commissionInput);
        if (needsCommissionAmount && (commissionAmount === undefined || !Number.isFinite(commissionAmount) || commissionAmount < 0)) {
            setSaveError('أدخل مبلغ عمولة المندوب الجديد؛ نسبتها الأصلية غير محفوظة.');
            return;
        }
        saveLockRef.current = true;
        setSaving(true);
        setSaveError('');
        let operationId = operationRef.current?.operationId;
        const resumedUncertain = operationRef.current?.status === 'UNCERTAIN';
        let lease: { ownerId: string; attemptId: string } | undefined;
        try {
            const identity = await requireVerifiedServerIdentity(resolveActiveApiBaseUrl(), { requireLiveIdentity: true });
            // An earlier attempt keeps the print decision it was saved with; a new one reads the current policy.
            let intents: { receiptIntent: 'PRINT' | 'NONE'; kitchenIntent: 'PRINT' | 'NONE' } | undefined;
            if (!resumedUncertain) {
                const policy = resolvePrintPolicy(await api<any>('/settings/printing').catch(() => null));
                if (policy.receipt === 'ASK' && receiptAnswer === undefined) {
                    setAskPrint({ approval });
                    return;
                }
                intents = toPrintIntents(policy, receiptAnswer);
            }
            const rawPayload = {
                orderId: order.id,
                sessionId: String(orderAny.session_id || session.id),
                items: lines.map(line => ({
                    productId: line.productId,
                    quantity: line.quantity,
                    originalLineId: line.originalLineId,
                    ...(line.note ? { note: line.note } : {}),
                    ...(line.addons.length > 0 ? { addons: line.addons } : {})
                })),
                expectedTotalAmount: originalTotal,
                expectedPaymentStatus: orderAny.payment_status === 'PAID' ? 'PAID' : 'UNPAID',
                ...(commissionAmount !== undefined ? { deliveryCommissionAmount: commissionAmount } : {}),
                ...(intents ?? {})
            };
            const { operation, blockedByUnresolved } = await pendingFinancialOperationService.prepareOperation({
                operationType: 'POS_ORDER_EDIT',
                installationId: identity.installationId,
                databaseEpoch: identity.databaseEpoch,
                userId: Number(user.id),
                branchId: Number(session.branchId),
                stationId: session.stationId ?? undefined,
                sessionId: session.id,
                payload: rawPayload,
                existingOperationId: operationRef.current?.operationId
            });
            operationId = operation.operationId;
            operationRef.current = operation;

            // An earlier attempt whose outcome is unknown always wins: settle it by lookup (which also
            // recovers the replacement order id) or resend it under the same id; never start a new edit.
            const resuming = operation.status === 'UNCERTAIN';
            if (blockedByUnresolved && !resuming) {
                setSaveError('لم يتم تأكيد نتيجة عملية سابقة. سيتم التحقق منها قبل إعادة التنفيذ.');
                return;
            }
            if (resuming) {
                try {
                    const lookup = await api<{ status?: string; errorCode?: string; result?: any }>(
                        `/operations/POS_ORDER_EDIT/${encodeURIComponent(operation.operationId)}`
                    );
                    if (lookup?.status === 'COMMITTED' && lookup.result) {
                        await pendingFinancialOperationService.applyServerLookup(operation.operationId, lookup);
                        operationRef.current = null;
                        finish(lookup.result);
                        return;
                    }
                    if (lookup?.status === 'REJECTED') {
                        await pendingFinancialOperationService.applyServerLookup(operation.operationId, lookup);
                        operationRef.current = null;
                        setSaveError(lookup.errorCode || 'تعذر تعديل الطلب.');
                        return;
                    }
                } catch {
                    // Lookup unavailable: resend the saved payload under the same id; the server deduplicates.
                }
            }

            const sendPayload = (resuming ? operation.payload : rawPayload) as typeof rawPayload;
            lease = { ownerId: getSubmissionRuntimeOwnerId(), attemptId: generateOperationUuid() };
            const leased = await pendingFinancialOperationService.markSubmitting(operation.operationId, lease);
            if (!verifyOwnedActiveLease(leased, lease.ownerId, lease.attemptId)) {
                throw new Error('SUBMISSION_LEASE_MISMATCH');
            }
            const { result } = await dispatchOwnedFinancialOperation<any>({
                operationId: operation.operationId,
                lease,
                path: `/pos/orders/${order.id}/edit`,
                body: {
                    items: sendPayload.items,
                    expectedTotalAmount: sendPayload.expectedTotalAmount,
                    expectedPaymentStatus: sendPayload.expectedPaymentStatus,
                    ...(sendPayload.deliveryCommissionAmount !== undefined
                        ? { deliveryCommissionAmount: sendPayload.deliveryCommissionAmount }
                        : {}),
                    ...(sendPayload.receiptIntent ? { receiptIntent: sendPayload.receiptIntent } : {}),
                    ...(sendPayload.kitchenIntent ? { kitchenIntent: sendPayload.kitchenIntent } : {}),
                    clientOperationUuid: operation.operationId,
                    // Sent for this request only; never part of the stored operation payload.
                    ...(approval ? { managerUsername: approval.username, managerPassword: approval.password } : {})
                }
            });
            operationRef.current = null;
            setUncertainOp(null);
            finish(result);
        } catch (err: any) {
            if (operationId && isUncertainSubmissionError(err)) {
                const updated = await pendingFinancialOperationService.markUncertain(operationId, err?.code || 'OPERATION_UNCERTAIN', undefined, lease);
                if (updated) {
                    operationRef.current = updated;
                    setUncertainOp(updated);
                }
                setSaveError('لم يتم تأكيد نتيجة التعديل. استخدم «التحقق من نتيجة التعديل»؛ لن يُنشأ طلب جديد.');
            } else {
                const status = Number(err?.status || 0);
                const errDetails = (err?.details ?? err?.data?.details) as Record<string, any> | undefined;
                const approvalNeeded = (err?.code === 'MANAGER_APPROVAL_REQUIRED' || err?.data?.code === 'MANAGER_APPROVAL_REQUIRED')
                    && errDetails?.reason === 'edit_discount_exceeds_authority';
                // A 4xx answer proves the edit did not run only for a first attempt. After an attempt whose
                // outcome is unknown, only the operation lookup may settle it.
                if (operationId && !resumedUncertain && (isDefinitePreCommitRejection(err) || [400, 403, 404, 409].includes(status))) {
                    // The server rolled the edit back: the next attempt is a new, independent operation.
                    await pendingFinancialOperationService.markRejected(operationId, err?.code, { serverConfirmedRejection: true, ...lease });
                    operationRef.current = null;
                } else if (operationId && (err?.code === 'DATABASE_EPOCH_MISMATCH' || err?.code === 'DATABASE_EPOCH_UNVERIFIED')) {
                    const updated = await pendingFinancialOperationService.markNeedsAttention(operationId, err.code, lease);
                    if (updated) operationRef.current = updated;
                } else if (operationId && resumedUncertain) {
                    setSaveError('تعذر حسم التعديل السابق من رد الخادم. استخدم «التحقق من نتيجة التعديل».');
                    return;
                }
                if (approvalNeeded) {
                    const details = errDetails as Record<string, any>;
                    setManagerCreds({ username: '', password: '' });
                    setManagerApproval({
                        description: `الخصم الجديد ${details.discountAmount} (${details.discountPercent}%) يتجاوز صلاحيتك. يلزم اعتماد مدير لهذا التعديل.`
                    });
                }
                setSaveError(err?.message || 'تعذر تعديل الطلب.');
            }
        } finally {
            saveLockRef.current = false;
            setSaving(false);
        }
    };

    return (
        <Modal
            isOpen
            onClose={() => { if (!saving) onClose(); }}
            title={`تعديل الطلب ${order.order_number}`}
            subtitle="يمكن تعديل الطلب خلال 20 دقيقة فقط من إنشائه. يُلغى الطلب القديم ويُنشأ طلب جديد بالأصناف المعدلة."
            size="lg"
            preventClose={saving}
            footer={(
                <div style={{ display: 'flex', gap: 8, alignItems: 'center', justifyContent: 'flex-end', width: '100%' }}>
                    <span style={{ marginInlineEnd: 'auto' }} dir="ltr">
                        {expired ? 'انتهت المهلة' : `المتبقي ${formatRemaining(remaining)}`}
                    </span>
                    <Button variant="secondary" onClick={onClose} disabled={saving || checking}>إلغاء</Button>
                    {uncertainOp && (
                        <Button variant="secondary" onClick={() => void checkPreviousResult()} disabled={saving || checking} isLoading={checking}>
                            التحقق من نتيجة التعديل
                        </Button>
                    )}
                    <Button onClick={() => void save()} disabled={saving || checking || expired || lines.length === 0 || Boolean(askPrint)}>
                        {saving ? 'جارٍ الحفظ...' : uncertainOp ? 'إعادة إرسال التعديل' : 'حفظ التعديل'}
                    </Button>
                </div>
            )}
        >
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }} dir="rtl">
                {expired && (
                    <div role="alert" style={{ color: 'var(--color-danger)' }}>
                        انتهت مهلة تعديل الطلب (20 دقيقة)، ولا يمكن تعديله بعد الآن.
                    </div>
                )}
                {lines.map(line => (
                    <div key={line.key} style={{ display: 'flex', alignItems: 'center', gap: 8, borderBottom: '1px solid var(--border-color, #ddd)', paddingBottom: 8 }}>
                        <div style={{ flex: 1, minWidth: 0 }}>
                            <strong>{line.name}</strong>
                            <div dir="ltr" style={{ fontSize: 12 }}>{formatCurrency(line.unitPrice)}</div>
                            {line.note && <small>ملاحظة: {line.note}</small>}
                        </div>
                        <Button size="sm" variant="secondary" onClick={() => changeQuantity(line.key, -1)} disabled={saving || expired || line.quantity <= 1}>−</Button>
                        <strong dir="ltr" style={{ minWidth: 28, textAlign: 'center' }}>{line.quantity}</strong>
                        <Button size="sm" variant="secondary" onClick={() => changeQuantity(line.key, 1)} disabled={saving || expired}>+</Button>
                        <Button size="sm" variant="danger" onClick={() => removeLine(line.key)} disabled={saving || expired}>حذف</Button>
                    </div>
                ))}

                <Input
                    label="إضافة صنف"
                    placeholder="ابحث باسم الصنف أو رمزه..."
                    value={query}
                    onChange={(event) => setQuery(event.target.value)}
                    disabled={saving || expired}
                />
                {hits.length > 0 && (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                        {hits.map(hit => (
                            <Button key={hit.id} variant="ghost" onClick={() => addProduct(hit)} disabled={saving || expired}>
                                {hit.name} — <span dir="ltr">{formatCurrency(Number(hit.price))}</span>
                            </Button>
                        ))}
                    </div>
                )}
                {needsCommissionAmount && (
                    <Input
                        label="عمولة المندوب الجديدة"
                        type="number"
                        min={0}
                        value={commissionInput}
                        onChange={(event) => setCommissionInput(event.target.value)}
                        disabled={saving || expired}
                    />
                )}
                <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }} aria-live="polite">
                    <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                        <span>مجموع الأصناف (الإضافات مشمولة في سعر الصنف)</span>
                        <strong dir="ltr">{formatCurrency(preview.subtotal)}</strong>
                    </div>
                    {preview.discount > 0 && (
                        <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                            <span>الخصم{preview.discountEstimated ? ' (تقديري، يحسبه الخادم)' : ''}</span>
                            <strong dir="ltr">−{formatCurrency(preview.discount)}</strong>
                        </div>
                    )}
                    <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                        <span>الإجمالي الأصلي</span>
                        <strong dir="ltr">{formatCurrency(originalTotal)}</strong>
                    </div>
                    <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                        <span>الإجمالي الجديد (معاينة)</span>
                        <strong dir="ltr">{formatCurrency(preview.total)}</strong>
                    </div>
                    <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                        <span>الفرق</span>
                        <strong dir="ltr">{preview.difference > 0 ? '+' : ''}{formatCurrency(preview.difference)}</strong>
                    </div>
                    <small>الإجمالي المعتمد هو ما يحسبه الخادم عند الحفظ.</small>
                </div>
                {uncertainOp && (
                    <div role="status" style={{ color: 'var(--color-warning, #b26a00)' }}>
                        نتيجة محاولة تعديل سابقة غير مؤكدة. تحقق منها قبل أي إجراء؛ يبقى ذلك ممكناً حتى بعد انتهاء مهلة التعديل.
                    </div>
                )}
                {saveError && <div role="alert" style={{ color: 'var(--color-danger)' }}>{saveError}</div>}
            </div>
            {askPrint && (
                <div role="dialog" aria-label="طباعة الإيصال المعدل" style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 12 }} dir="rtl">
                    <strong>هل تريد طباعة الإيصال المعدل؟</strong>
                    <small>هذا السؤال يخص الإيصال فقط؛ ورقة المطبخ تتبع إعداد المطبخ.</small>
                    <div style={{ display: 'flex', gap: 8 }}>
                        <Button onClick={() => { const approval = askPrint.approval; setAskPrint(null); void save(approval, true); }}>طباعة</Button>
                        <Button variant="secondary" onClick={() => { const approval = askPrint.approval; setAskPrint(null); void save(approval, false); }}>بدون طباعة</Button>
                        <Button variant="ghost" onClick={() => setAskPrint(null)}>إلغاء والعودة</Button>
                    </div>
                </div>
            )}
            {managerApproval && (
                <div role="dialog" aria-label="اعتماد المدير" style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 12 }} dir="rtl">
                    <strong>اعتماد المدير مطلوب</strong>
                    <small>{managerApproval.description}</small>
                    <Input label="اسم المدير" value={managerCreds.username} onChange={event => setManagerCreds(prev => ({ ...prev, username: event.target.value }))} autoComplete="off" />
                    <Input label="كلمة المرور" type="password" value={managerCreds.password} onChange={event => setManagerCreds(prev => ({ ...prev, password: event.target.value }))} autoComplete="off" />
                    <div style={{ display: 'flex', gap: 8 }}>
                        <Button
                            disabled={saving || !managerCreds.username || !managerCreds.password}
                            onClick={() => {
                                const creds = { username: managerCreds.username, password: managerCreds.password };
                                setManagerApproval(null);
                                setManagerCreds({ username: '', password: '' });
                                void save(creds);
                            }}
                        >
                            اعتماد وحفظ التعديل
                        </Button>
                        <Button variant="secondary" onClick={() => { setManagerApproval(null); setManagerCreds({ username: '', password: '' }); }}>
                            إلغاء الاعتماد
                        </Button>
                    </div>
                </div>
            )}
        </Modal>
    );
};

export default EditOrderModal;
