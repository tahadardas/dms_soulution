import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { parseServerDate } from '../../lib/serverDate';
import { Button, useConfirmDialog, useToast } from '@dms/ui';
import { History, Plus, Search } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useApi } from '../../hooks/useApi';
import { useCurrencyFormatter } from '../../hooks/useCurrencyFormatter';
import { Order, OrderDetail, ReturnRecord } from '../../types/orders';
import { usePOS } from '../../context/POSContext';
import { useAuth } from '../../context/AuthContext';
import { useCan } from '../../hooks/useCan';
import { PERMISSIONS } from '../../lib/permissions';
import { POSActivityModal } from './POSActivityModal';
import { ManagerApprovalModal } from '../../components/ManagerApprovalModal';
import {
    pendingFinancialOperationService,
    getSubmissionRuntimeOwnerId,
    verifyOwnedActiveLease,
    isUncertainSubmissionError,
    isDefinitePreCommitRejection,
    type PendingFinancialOperation
} from '../../services/pendingFinancialOperationService';
import { generateOperationUuid } from '../../lib/operationUuid';
import {
    ensureServerIdentityInfo,
    requireVerifiedServerIdentity,
    resolveActiveApiBaseUrl
} from '../../services/outboxSyncService';

interface ReturnRequest {
    orderNumber: string;
    requestKey: number;
}

interface ReturnsDrawerProps {
    isOpen: boolean;
    onClose: () => void;
    initialRequest?: ReturnRequest | null;
    onCompleted?: () => void;
}

type ReturnsView = 'history' | 'create';

const getAvailableQuantity = (quantity: number, returnedQuantity?: number): number => {
    return Math.max(0, Number(quantity) - Number(returnedQuantity || 0));
};

export const ReturnsDrawer: React.FC<ReturnsDrawerProps> = ({
    isOpen,
    onClose,
    initialRequest,
    onCompleted
}) => {
    const { t } = useTranslation();
    const api = useApi();
    const toast = useToast();
    const { formatCurrency } = useCurrencyFormatter();
    const { session } = usePOS();
    const { user } = useAuth();
    const canReturns = useCan(undefined, [PERMISSIONS.POS_RETURN_CREATE, PERMISSIONS.POS_RETURNS]);
    const [view, setView] = useState<ReturnsView>('history');
    const [returns, setReturns] = useState<ReturnRecord[]>([]);
    const [returnOrder, setReturnOrder] = useState<OrderDetail | null>(null);
    const [returnQuery, setReturnQuery] = useState('');
    const [returnReason, setReturnReason] = useState('');
    const [returnItems, setReturnItems] = useState<Record<number, number>>({});
    const [loading, setLoading] = useState(false);
    const [historyError, setHistoryError] = useState('');
    const [formError, setFormError] = useState('');
    const { confirm, confirmationDialog } = useConfirmDialog();
    const [pendingReturnOp, setPendingReturnOp] = useState<PendingFinancialOperation | null>(null);
    const [approvalModal, setApprovalModal] = useState<{ isOpen: boolean; description: string; error: string }>({
        isOpen: false,
        description: '',
        error: ''
    });
    const submitLockRef = useRef(false);

    const loadReturns = useCallback(async () => {
        setLoading(true);
        setHistoryError('');
        try {
            const sessionParam = session?.id ? `?sessionId=${session.id}` : '';
            const data = await api<{ items: ReturnRecord[] }>(`/pos/returns${sessionParam}`);
            setReturns(data.items || []);
        } catch (err: any) {
            setHistoryError(err?.message || t('errors.pos.loadOrderFailed'));
        } finally {
            setLoading(false);
        }
    }, [api, session?.id, t]);

    const loadOrder = useCallback(async (requestedOrderNumber: string) => {
        const query = requestedOrderNumber.trim();
        if (!query) {
            setFormError(t('pos.returnsDrawer.orderRequired'));
            return;
        }

        setLoading(true);
        setFormError('');
        try {
            const data = await api<{ items: Order[] }>(`/pos/orders?orderNumber=${encodeURIComponent(query)}`);
            if (!data.items?.length) {
                setReturnOrder(null);
                setFormError(t('errors.pos.orderNotFound'));
                return;
            }

            const order = await api<OrderDetail>(`/pos/orders/${data.items[0].id}`);
            setReturnOrder(order);
            setReturnItems({});
            setReturnReason('');
            setReturnQuery(order.order_number);
        } catch (err: any) {
            setReturnOrder(null);
            setFormError(err?.message || t('errors.pos.loadOrderFailed'));
        } finally {
            setLoading(false);
        }
    }, [api, t]);

    const clearDraft = useCallback((options?: { force?: boolean }) => {
        if (!options?.force && pendingReturnOp?.status === 'UNCERTAIN') {
            return;
        }
        setPendingReturnOp(null);
        setReturnOrder(null);
        setReturnQuery('');
        setReturnReason('');
        setReturnItems({});
        setFormError('');
    }, [pendingReturnOp?.status]);

    useEffect(() => {
        if (!isOpen || !session || !user) return;
        let cancelled = false;
        void (async () => {
            await pendingFinancialOperationService.recoverInterruptedOnStartup();
            const identity = await ensureServerIdentityInfo(resolveActiveApiBaseUrl());
            if (!identity?.installationId || !identity.databaseEpoch) return;
            const existing = await pendingFinancialOperationService.findActiveForContext({
                operationType: 'POS_RETURN',
                installationId: identity.installationId,
                databaseEpoch: identity.databaseEpoch,
                userId: user.id,
                branchId: session.branchId,
                stationId: session.stationId ?? undefined,
                sessionId: session.id
            });
            if (!cancelled && existing) {
                setPendingReturnOp(existing);
            }
        })();
        return () => {
            cancelled = true;
        };
    }, [isOpen, session, user]);

    useEffect(() => {
        if (!isOpen) return;

        if (initialRequest?.orderNumber) {
            setView('create');
            setReturnQuery(initialRequest.orderNumber);
            void loadOrder(initialRequest.orderNumber);
            return;
        }

        setView('history');
        void loadReturns();
    }, [initialRequest?.orderNumber, initialRequest?.requestKey, isOpen, loadOrder, loadReturns]);

    const returnTotal = useMemo(() => {
        if (!returnOrder) return 0;
        return returnOrder.lines.reduce((sum, line) => {
            return sum + (returnItems[line.id] || 0) * Number(line.unit_price);
        }, 0);
    }, [returnItems, returnOrder]);

    const selectedItemsCount = useMemo(() => {
        return Object.values(returnItems).filter((quantity) => quantity > 0).length;
    }, [returnItems]);

    const isLockedByPendingOp = Boolean(
        pendingReturnOp
        && (pendingReturnOp.status === 'UNCERTAIN' || pendingReturnOp.requiresApproval)
    );

    const handleSubmitReturn = async (managerCreds?: { managerUsername: string; managerPassword: string }) => {
        if (submitLockRef.current || !returnOrder || !session || !user || !canReturns) return;

        const selected = Object.entries(returnItems)
            .filter(([, quantity]) => quantity > 0)
            .map(([lineId, quantity]) => ({ orderLineId: Number(lineId), quantity }));

        if (selected.length === 0) {
            setFormError(t('errors.pos.noItemsSelected'));
            return;
        }
        if (!returnReason.trim()) {
            setFormError(t('errors.pos.returnReasonRequired'));
            return;
        }

        if (!managerCreds) {
            const accepted = await confirm({
                title: t('pos.returnsDrawer.confirmTitle', 'تأكيد تنفيذ المرتجع'),
                message: t('pos.returnsDrawer.confirmMessage', 'راجع بيانات الاسترداد قبل تنفيذه. لا يمكن التراجع عن هذه العملية من هذه الشاشة.'),
                description: returnReason.trim(),
                confirmLabel: t('pos.issueRefund'),
                cancelLabel: t('common.cancel'),
                destructive: true,
                critical: true,
                details: [
                    { label: t('pos.returnsDrawer.orderNumber'), value: returnOrder.order_number },
                    { label: t('pos.returnsDrawer.refund'), value: formatCurrency(returnTotal), tone: 'danger' },
                    { label: t('pos.paymentMethod.label', 'وسيلة الاسترداد'), value: returnOrder.payment_method || t('common.notAvailable', 'غير محدد') },
                    { label: t('pos.returnsDrawer.selectedItems', { count: selectedItemsCount }), value: selectedItemsCount }
                ]
            });
            if (!accepted) return;
        }

        submitLockRef.current = true;
        setLoading(true);
        setFormError('');
        let operationId = pendingReturnOp?.operationId;
        try {
            const baseUrl = resolveActiveApiBaseUrl();
            const identity = await requireVerifiedServerIdentity(baseUrl, { requireLiveIdentity: true });
            const rawPayload = {
                orderId: returnOrder.id,
                reason: returnReason.trim(),
                items: selected,
                sessionId: session.id
            };

            const { operation, blockedByUnresolved } = await pendingFinancialOperationService.prepareOperation({
                operationType: 'POS_RETURN',
                installationId: identity.installationId,
                databaseEpoch: identity.databaseEpoch,
                userId: user.id,
                branchId: session.branchId,
                stationId: session.stationId ?? undefined,
                sessionId: session.id,
                resourceId: String(returnOrder.id),
                payload: rawPayload,
                requiresApproval: Boolean(managerCreds || pendingReturnOp?.requiresApproval),
                existingOperationId: pendingReturnOp?.operationId
            });
            operationId = operation.operationId;
            setPendingReturnOp(operation);

            if (blockedByUnresolved) {
                setFormError(t('errors.api.codes.operationUncertain', 'لم يتم تأكيد نتيجة العملية. سيتم التحقق منها قبل إعادة التنفيذ.'));
                return;
            }

            if (operation.status === 'UNCERTAIN') {
                try {
                    const lookup = await api<{ status?: string; errorCode?: string; result?: any }>(
                        `/operations/POS_RETURN/${encodeURIComponent(operation.operationId)}`
                    );
                    if (lookup?.status === 'COMMITTED') {
                        await pendingFinancialOperationService.markCommitted(operation.operationId, lookup.result || lookup, { reconciliationVerified: true });
                        setPendingReturnOp(null);
                        setApprovalModal({ isOpen: false, description: '', error: '' });
                        toast.success(t('toast.pos.returnProcessed'));
                        clearDraft({ force: true });
                        setView('history');
                        await loadReturns();
                        onCompleted?.();
                        return;
                    }
                    if (lookup?.status === 'REJECTED') {
                        await pendingFinancialOperationService.markRejected(operation.operationId, lookup.errorCode, { serverConfirmedRejection: true });
                        setPendingReturnOp(null);
                        setFormError(lookup.errorCode || t('errors.pos.returnFailed'));
                        return;
                    }
                } catch {
                    // Lookup uncertainty leaves UUID intact
                }
            }

            const sendPayload = (operation.status === 'UNCERTAIN' || operation.requiresApproval)
                ? operation.payload
                : rawPayload;
            const returnLease = { ownerId: getSubmissionRuntimeOwnerId(), attemptId: generateOperationUuid() };
            const leasedOp = await pendingFinancialOperationService.markSubmitting(operation.operationId, returnLease);
            if (!verifyOwnedActiveLease(leasedOp, returnLease.ownerId, returnLease.attemptId)) {
                throw new Error('SUBMISSION_LEASE_MISMATCH');
            }

            try {
                const result = await api<{
                    printJobs?: Array<{ id: string; type: string }>;
                    printErrors?: Array<{ type: string; message: string }>;
                }>('/pos/returns', {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        'X-DMS-Database-Epoch': operation.databaseEpoch,
                        'X-DMS-Installation-Id': operation.installationId
                    },
                    body: JSON.stringify({
                        ...sendPayload,
                        clientOperationUuid: operation.operationId,
                        managerUsername: managerCreds?.managerUsername,
                        managerPassword: managerCreds?.managerPassword
                    })
                });
                await pendingFinancialOperationService.markCommitted(operation.operationId, result, returnLease);
                setPendingReturnOp(null);
                setApprovalModal({ isOpen: false, description: '', error: '' });
                toast.success(t('toast.pos.returnProcessed'));
                if (Array.isArray(result.printErrors) && result.printErrors.length > 0) {
                    toast.warning(t('toast.pos.returnProcessedPrintFailed', {
                        reason: result.printErrors[0]?.message || t('errors.pos.receiptPrintFailed')
                    }));
                }
                clearDraft({ force: true });
                setView('history');
                await loadReturns();
                onCompleted?.();
            } catch (postErr: any) {
                const msg = postErr?.message || '';
                const isManagerRequired = postErr?.code === 'MANAGER_APPROVAL_REQUIRED'
                    || postErr?.data?.code === 'MANAGER_APPROVAL_REQUIRED'
                    || msg.includes('يتطلب موافقة مدير')
                    || msg.includes('تتطلب موافقة مدير')
                    || msg.includes('موافقة مدير')
                    || msg.includes('manager approval')
                    || msg.includes('Manager approval');
                if (isManagerRequired) {
                    const updated = await pendingFinancialOperationService.markUncertain(operation.operationId, 'MANAGER_APPROVAL_REQUIRED', true, returnLease);
                    if (updated) setPendingReturnOp(updated);
                    setApprovalModal({
                        isOpen: true,
                        description: msg,
                        error: ''
                    });
                    return;
                }
                if (isUncertainSubmissionError(postErr)) {
                    const updated = await pendingFinancialOperationService.markUncertain(operation.operationId, postErr?.code || 'OPERATION_UNCERTAIN', undefined, returnLease);
                    if (updated) setPendingReturnOp(updated);
                    setFormError(t('errors.api.codes.operationUncertain', 'لم يتم تأكيد نتيجة العملية. سيتم التحقق منها قبل إعادة التنفيذ.'));
                    return;
                }
                if (isDefinitePreCommitRejection(postErr)) {
                    await pendingFinancialOperationService.markRejected(operation.operationId, postErr?.code, { serverConfirmedRejection: true, ...returnLease });
                    setPendingReturnOp(null);
                } else if (postErr?.code === 'DATABASE_EPOCH_MISMATCH' || postErr?.code === 'DATABASE_EPOCH_UNVERIFIED') {
                    const updated = await pendingFinancialOperationService.markNeedsAttention(operation.operationId, postErr.code, returnLease);
                    if (updated) setPendingReturnOp(updated);
                }
                if (approvalModal.isOpen) {
                    setApprovalModal(prev => ({ ...prev, error: msg || t('errors.pos.returnFailed') }));
                }
                setFormError(msg || t('errors.pos.returnFailed'));
                return;
            }
        } catch (err: any) {
            const msg = err?.message || '';
            const isManagerRequired = err?.code === 'MANAGER_APPROVAL_REQUIRED'
                || err?.data?.code === 'MANAGER_APPROVAL_REQUIRED'
                || msg.includes('يتطلب موافقة مدير')
                || msg.includes('تتطلب موافقة مدير')
                || msg.includes('موافقة مدير')
                || msg.includes('manager approval')
                || msg.includes('Manager approval');
            if (isManagerRequired) {
                if (operationId) {
                    const updated = await pendingFinancialOperationService.markUncertain(operationId, 'MANAGER_APPROVAL_REQUIRED', true);
                    if (updated) setPendingReturnOp(updated);
                }
                setApprovalModal({
                    isOpen: true,
                    description: msg,
                    error: ''
                });
            } else if (isUncertainSubmissionError(err)) {
                if (operationId) {
                    const updated = await pendingFinancialOperationService.markUncertain(operationId, err?.code || 'OPERATION_UNCERTAIN');
                    if (updated) setPendingReturnOp(updated);
                }
                setFormError(t('errors.api.codes.operationUncertain', 'لم يتم تأكيد نتيجة العملية. سيتم التحقق منها قبل إعادة التنفيذ.'));
            } else {
                if (operationId && isDefinitePreCommitRejection(err)) {
                    await pendingFinancialOperationService.markRejected(operationId, err?.code);
                    setPendingReturnOp(null);
                } else if (operationId && (err?.code === 'DATABASE_EPOCH_MISMATCH' || err?.code === 'DATABASE_EPOCH_UNVERIFIED')) {
                    const updated = await pendingFinancialOperationService.markNeedsAttention(operationId, err.code);
                    if (updated) setPendingReturnOp(updated);
                }
                if (approvalModal.isOpen) {
                    setApprovalModal(prev => ({ ...prev, error: msg || t('errors.pos.returnFailed') }));
                }
                setFormError(msg || t('errors.pos.returnFailed'));
            }
        } finally {
            submitLockRef.current = false;
            setLoading(false);
        }
    };

    const showHistory = () => {
        setView('history');
        setFormError('');
        void loadReturns();
    };

    const showCreate = () => {
        setView('create');
        clearDraft();
    };

    const toolbar = (
        <div className="pos-activity__tabs" role="tablist" aria-label={t('pos.returnsDrawer.title')}>
            <button
                type="button"
                role="tab"
                aria-selected={view === 'history'}
                className={`pos-activity__tab ${view === 'history' ? 'pos-activity__tab--active' : ''}`}
                onClick={showHistory}
            >
                <History aria-hidden="true" />
                {t('pos.returnsDrawer.historyTab')}
            </button>
            <button
                type="button"
                role="tab"
                aria-selected={view === 'create'}
                className={`pos-activity__tab ${view === 'create' ? 'pos-activity__tab--active' : ''}`}
                onClick={showCreate}
                disabled={!canReturns}
            >
                <Plus aria-hidden="true" />
                {t('pos.returnsDrawer.newTab')}
            </button>
        </div>
    );

    return (
        <>
        <POSActivityModal
            isOpen={isOpen}
            onClose={onClose}
            title={t('pos.returnsDrawer.title')}
            subtitle={view === 'history'
                ? t('pos.returnsDrawer.historySubtitle')
                : t('pos.returnsDrawer.createSubtitle')}
            toolbar={toolbar}
            loading={loading}
            error={view === 'history' ? historyError : ''}
            empty={view === 'history' && returns.length === 0}
            emptyTitle={t('pos.returnsDrawer.empty')}
            emptyDescription={t('pos.returnsDrawer.emptyHint')}
            onRetry={view === 'history' ? loadReturns : undefined}
            critical={view === 'create' && Boolean(returnOrder)}
            preventClose={loading && view === 'create' && Boolean(returnOrder)}
        >
            {view === 'history' ? (
                <div className="pos-activity__content">
                    <div className="pos-activity-table-wrap">
                        <table className="pos-activity-table">
                            <thead>
                                <tr>
                                    <th>{t('pos.returnsDrawer.orderNumber')}</th>
                                    <th>{t('pos.returnsDrawer.reason')}</th>
                                    <th>{t('pos.returnsDrawer.refund')}</th>
                                    <th>{t('pos.returnsDrawer.cashier')}</th>
                                    <th>{t('pos.returnsDrawer.date')}</th>
                                </tr>
                            </thead>
                            <tbody>
                                {returns.map((ret) => (
                                    <tr key={ret.id}>
                                        <td data-label={t('pos.returnsDrawer.orderNumber')}><strong>{ret.order_number || '—'}</strong></td>
                                        <td data-label={t('pos.returnsDrawer.reason')}>{ret.reason}</td>
                                        <td data-label={t('pos.returnsDrawer.refund')} className="pos-activity-table__money pos-activity-table__money--negative">
                                            -{formatCurrency(ret.total_refund)}
                                        </td>
                                        <td data-label={t('pos.returnsDrawer.cashier')} className="pos-activity-table__muted">{ret.cashier_name || '—'}</td>
                                        <td data-label={t('pos.returnsDrawer.date')} className="pos-activity-table__muted">
                                            {parseServerDate(ret.created_at).toLocaleString()}
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                </div>
            ) : (
                <div className="pos-activity__content pos-return-workflow">
                    <form
                        className="pos-return-search"
                        onSubmit={(event) => {
                            event.preventDefault();
                            void loadOrder(returnQuery);
                        }}
                    >
                        <div className="pos-operation-field">
                            <label htmlFor="pos-return-order-number">{t('pos.orderNumber')}</label>
                            <div className="pos-return-search__row">
                                <input
                                    id="pos-return-order-number"
                                    className="pos-operation-input"
                                    value={returnQuery}
                                    onChange={(event) => setReturnQuery(event.target.value)}
                                    placeholder={t('pos.orderNumberPlaceholder')}
                                    autoComplete="off"
                                    dir="auto"
                                />
                                <Button type="submit" variant="primary">
                                    <Search size={17} aria-hidden="true" />
                                    {t('pos.loadOrder')}
                                </Button>
                            </div>
                            <small>{t('pos.returnsDrawer.searchHint')}</small>
                        </div>
                    </form>

                    {formError && <div className="pos-operation-error" role="alert">{formError}</div>}

                    {returnOrder ? (
                        <div className="pos-return-order">
                            <div className="pos-return-order__summary">
                                <div>
                                    <span>{t('pos.returnsDrawer.selectedOrder')}</span>
                                    <strong>{returnOrder.order_number}</strong>
                                </div>
                                <div>
                                    <span>{t('pos.salesDrawer.total')}</span>
                                    <strong>{formatCurrency(returnOrder.total_amount)}</strong>
                                </div>
                                <div>
                                    <span>{t('pos.salesDrawer.date')}</span>
                                    <strong>{parseServerDate(returnOrder.created_at).toLocaleString()}</strong>
                                </div>
                            </div>

                            <div className="pos-return-lines">
                                {returnOrder.lines.map((line) => {
                                    const availableQuantity = getAvailableQuantity(line.quantity, line.returned_quantity);
                                    const selectedQuantity = returnItems[line.id] || 0;
                                    return (
                                        <div
                                            key={line.id}
                                            className={`pos-return-line ${selectedQuantity > 0 ? 'pos-return-line--selected' : ''}`}
                                        >
                                            <div className="pos-return-line__product">
                                                <strong>{line.product_name}</strong>
                                                {line.addons?.map((addon, index) => (
                                                    <small key={`${addon.addon_id || addon.name}-${index}`}>+ {addon.quantity} × {addon.name}</small>
                                                ))}
                                                <span>
                                                    {formatCurrency(line.unit_price)}
                                                    {' · '}
                                                    {t('pos.availableToReturn')}: {availableQuantity}
                                                </span>
                                            </div>
                                            <div className="pos-return-line__quantity">
                                                <label htmlFor={`return-line-${line.id}`}>{t('pos.returnQuantity')}</label>
                                                <input
                                                    id={`return-line-${line.id}`}
                                                    className="pos-operation-input"
                                                    type="number"
                                                    min="0"
                                                    max={availableQuantity}
                                                    step="1"
                                                    disabled={availableQuantity === 0 || isLockedByPendingOp}
                                                    value={selectedQuantity || ''}
                                                    placeholder="0"
                                                    onChange={(event) => {
                                                        if (isLockedByPendingOp) return;
                                                        const requested = Math.max(0, Number(event.target.value) || 0);
                                                        const quantity = Math.min(requested, availableQuantity);
                                                        setReturnItems((current) => ({ ...current, [line.id]: quantity }));
                                                    }}
                                                />
                                                <button
                                                    type="button"
                                                    className="pos-return-line__all"
                                                    disabled={availableQuantity === 0 || isLockedByPendingOp}
                                                    onClick={() => {
                                                        if (isLockedByPendingOp) return;
                                                        setReturnItems((current) => ({
                                                            ...current,
                                                            [line.id]: availableQuantity
                                                        }));
                                                    }}
                                                >
                                                    {t('pos.returnsDrawer.allQuantity')}
                                                </button>
                                            </div>
                                        </div>
                                    );
                                })}
                            </div>

                            <div className="pos-operation-field">
                                <label htmlFor="pos-return-reason">{t('pos.returnReason')}</label>
                                <textarea
                                    id="pos-return-reason"
                                    className="pos-operation-input"
                                    rows={3}
                                    placeholder={t('pos.returnReasonPlaceholder')}
                                    value={returnReason}
                                    onChange={(event) => setReturnReason(event.target.value)}
                                />
                            </div>

                            <div className="pos-return-footer">
                                <div className="pos-return-footer__total">
                                    <span>{t('pos.returnsDrawer.selectedItems', { count: selectedItemsCount })}</span>
                                    <strong>{formatCurrency(returnTotal)}</strong>
                                </div>
                                <Button
                                    type="button"
                                    variant="danger"
                                    size="lg"
                                    disabled={returnTotal <= 0 || !returnReason.trim() || !canReturns || loading}
                                    isLoading={loading}
                                    onClick={() => void handleSubmitReturn()}
                                >
                                    {t('pos.issueRefund')}
                                </Button>
                            </div>
                        </div>
                    ) : (
                        <div className="pos-return-placeholder">
                            <Search aria-hidden="true" />
                            <strong>{t('pos.returnsDrawer.searchTitle')}</strong>
                            <span>{t('pos.returnsDrawer.searchEmptyHint')}</span>
                        </div>
                    )}
                </div>
            )}
        </POSActivityModal>
        <ManagerApprovalModal
            isOpen={approvalModal.isOpen}
            onClose={() => setApprovalModal({ isOpen: false, description: '', error: '' })}
            onApprove={(creds) => {
                void handleSubmitReturn({
                    managerUsername: creds.managerUsername,
                    managerPassword: creds.managerPassword
                });
            }}
            title={t('pos.returnsDrawer.title', 'اعتماد المرتجع')}
            description={approvalModal.description}
            loading={loading}
            error={approvalModal.error}
        />
        {confirmationDialog}
        </>
    );
};
