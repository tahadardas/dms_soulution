import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { parseServerDate } from '../../lib/serverDate';
import { Button, useToast } from '@dms/ui';
import { ArrowRight, Clock3, Eye, MapPin, Package, Phone, RefreshCw, UserRound } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useApi } from '../../hooks/useApi';
import { useAuth } from '../../context/AuthContext';
import { usePOS } from '../../context/POSContext';
import { useCurrencyFormatter } from '../../hooks/useCurrencyFormatter';
import {
    PendingDeliveryOrder,
    PendingDeliverySummary,
    PendingDeliveryTotal,
    BulkDeliveryCollectionResult,
    AwaitingDeliveryOrder
} from '../../types/orders';
import { formatMoney } from '../../utils/format';
import { useCan } from '../../hooks/useCan';
import { PERMISSIONS } from '../../lib/permissions';
import { POSActivityModal } from './POSActivityModal';
import { POSOrderDetailsPanel, type OrderReplacement } from './POSOrderDetailsPanel';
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
    requireVerifiedServerIdentity,
    resolveActiveApiBaseUrl,
    dispatchOwnedFinancialOperation
} from '../../services/outboxSyncService';

interface PendingDeliveryDrawerProps {
    isOpen: boolean;
    onClose: () => void;
    onCompleted?: () => void;
}

type PaymentMethod = 'CASH' | 'CARD' | 'TRANSFER';

const PAYMENT_METHODS: PaymentMethod[] = ['CASH', 'CARD', 'TRANSFER'];

/** What is still owed on an order; older servers only send the original total. */
const outstandingOf = (order: PendingDeliveryOrder) => Number(order.outstanding_amount ?? order.total);

const sumByCurrency = (orders: PendingDeliveryOrder[], fallbackCurrency: string): PendingDeliveryTotal[] => {
    const grouped = new Map<string, PendingDeliveryTotal>();
    for (const order of orders) {
        const code = String(order.currency_code || fallbackCurrency).toUpperCase();
        const entry = grouped.get(code) ?? { currencyCode: code, orderCount: 0, totalOutstanding: 0 };
        entry.orderCount += 1;
        entry.totalOutstanding = Math.round((entry.totalOutstanding + outstandingOf(order)) * 1e6) / 1e6;
        grouped.set(code, entry);
    }
    return Array.from(grouped.values());
};

export const PendingDeliveryDrawer: React.FC<PendingDeliveryDrawerProps> = ({ isOpen, onClose, onCompleted }) => {
    const { t } = useTranslation();
    const api = useApi();
    const { user } = useAuth();
    const { formatCurrency, currency, locale } = useCurrencyFormatter();
    const toast = useToast();
    const { session } = usePOS();
    const canCollectDelivery = useCan(PERMISSIONS.POS_DELIVERY_COLLECT);
    const [orders, setOrders] = useState<PendingDeliveryOrder[]>([]);
    const [summary, setSummary] = useState<PendingDeliverySummary | null>(null);
    const [excludedIds, setExcludedIds] = useState<Set<string>>(new Set());
    const [bulkConfirmOpen, setBulkConfirmOpen] = useState(false);
    const [bulkAcknowledged, setBulkAcknowledged] = useState(false);
    const [bulkError, setBulkError] = useState('');
    const [pendingBulkOp, setPendingBulkOp] = useState<PendingFinancialOperation | null>(null);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState('');
    const [collectingOrder, setCollectingOrder] = useState<PendingDeliveryOrder | null>(null);
    const [collectionPaymentMethod, setCollectionPaymentMethod] = useState<PaymentMethod>('CASH');
    const [isCollecting, setIsCollecting] = useState(false);
    const [viewOrderId, setViewOrderId] = useState<string | null>(null);
    const [pendingCollectOp, setPendingCollectOp] = useState<PendingFinancialOperation | null>(null);
    const collectLockRef = useRef<boolean>(false);

    // Only the newest request may write state; closing the drawer invalidates whatever is in flight.
    const fetchSeqRef = useRef(0);
    const [awaitingHandover, setAwaitingHandover] = useState<AwaitingDeliveryOrder[]>([]);
    const [handoverLoadError, setHandoverLoadError] = useState('');
    const [handoverBusyIds, setHandoverBusyIds] = useState<Set<string>>(new Set());
    const handoverLockRef = useRef<Set<string>>(new Set());

    const fetchOrders = useCallback(async () => {
        if (!session?.id) return;
        const seq = ++fetchSeqRef.current;
        setLoading(true);
        setError('');
        try {
            const [pendingResult, awaitingResult] = await Promise.allSettled([
                api<{ items: PendingDeliveryOrder[]; summary?: PendingDeliverySummary }>('/pos/orders/pending-delivery'),
                api<{ items: AwaitingDeliveryOrder[] }>('/pos/orders/awaiting-delivery')
            ]);
            if (seq !== fetchSeqRef.current) return;
            if (pendingResult.status === 'fulfilled') {
                const items = pendingResult.value.items || [];
                setOrders(items);
                setSummary(pendingResult.value.summary ?? null);
                // Keep only exclusions that still refer to a listed order.
                setExcludedIds(previous => new Set(Array.from(previous).filter(id => items.some(order => order.id === id))));
            } else {
                setError((pendingResult.reason as any)?.message || t('pos.pendingOrders.loadFailed'));
            }
            if (awaitingResult.status === 'fulfilled') {
                setAwaitingHandover(awaitingResult.value.items || []);
                setHandoverLoadError('');
            } else {
                setAwaitingHandover([]);
                const status = (awaitingResult.reason as any)?.status;
                // A 404 means an older server without the handover list; anything else is a real failure.
                setHandoverLoadError(status === 404
                    ? ''
                    : (awaitingResult.reason as any)?.message || t('pos.pendingOrders.handoverLoadFailed', 'تعذر تحميل الطلبات المدفوعة بانتظار التسليم.'));
            }
        } finally {
            if (seq === fetchSeqRef.current) setLoading(false);
        }
    }, [api, session?.id, t]);

    const handleConfirmHandover = async (orderId: string) => {
        if (handoverLockRef.current.has(orderId)) return;
        handoverLockRef.current.add(orderId);
        setHandoverBusyIds(previous => new Set(previous).add(orderId));
        try {
            await api(`/pos/orders/${orderId}/confirm-delivery`, { method: 'POST', body: JSON.stringify({}) });
            setAwaitingHandover(previous => previous.filter(order => order.id !== orderId));
            toast.success(t('pos.pendingOrders.handoverConfirmed', 'تم تأكيد تسليم الطلب.'));
        } catch (err: any) {
            toast.error(err?.message || t('pos.pendingOrders.handoverFailed', 'تعذر تأكيد التسليم.'));
        } finally {
            handoverLockRef.current.delete(orderId);
            setHandoverBusyIds(previous => {
                const next = new Set(previous);
                next.delete(orderId);
                return next;
            });
        }
    };

    useEffect(() => {
        if (!isOpen) fetchSeqRef.current += 1;
    }, [isOpen]);

    useEffect(() => {
        if (isOpen) {
            setCollectingOrder(null);
            setViewOrderId(null);
            setCollectionPaymentMethod('CASH');
            setPendingCollectOp(null);
            setBulkConfirmOpen(false);
            setBulkAcknowledged(false);
            setBulkError('');
            setExcludedIds(new Set());
            void fetchOrders();
        }
    }, [fetchOrders, isOpen]);

    const fallbackCurrency = String(currency || 'SYP').toUpperCase();
    // An edit cancels the viewed order and creates its replacement: show the replacement at once,
    // refresh the pending list (the cancelled order disappears) and the session stats/inventory.
    const handleOrderReplaced = useCallback((replacement: OrderReplacement) => {
        setViewOrderId(replacement.replacementOrderId);
        // The cashier's exclusion follows the order to its replacement; a replacement of an order that
        // was selected stays selected (it is never excluded automatically).
        setExcludedIds(previous => {
            const next = new Set(previous);
            const wasExcluded = next.delete(replacement.originalOrderId);
            if (wasExcluded) next.add(replacement.replacementOrderId);
            return next;
        });
        // A bulk confirmation that was open showed the old amounts: it must be confirmed again.
        if (bulkConfirmOpen) {
            setBulkConfirmOpen(false);
            setBulkAcknowledged(false);
            setBulkError(t('pos.pendingOrders.bulkStale'));
        }
        void fetchOrders();
        onCompleted?.();
    }, [bulkConfirmOpen, fetchOrders, onCompleted, t]);

    const formatTotals = useCallback((totals: PendingDeliveryTotal[]) => (
        totals.length === 0
            ? formatMoney(0, fallbackCurrency, locale)
            : totals.map(entry => formatMoney(entry.totalOutstanding, entry.currencyCode, locale)).join(' + ')
    ), [fallbackCurrency, locale]);
    const selectedOrders = useMemo(() => orders.filter(order => !excludedIds.has(order.id)), [orders, excludedIds]);
    const selectedTotals = useMemo(() => sumByCurrency(selectedOrders, fallbackCurrency), [selectedOrders, fallbackCurrency]);
    const headerTotals = summary?.totalsByCurrency ?? sumByCurrency(orders, fallbackCurrency);
    const headerCount = summary?.orderCount ?? orders.length;

    const handleCollect = async () => {
        if (collectLockRef.current || !collectingOrder || !session || !user || !canCollectDelivery || isCollecting) return;
        collectLockRef.current = true;
        setIsCollecting(true);
        setError('');
        let operationId = pendingCollectOp?.operationId;
        let deliveryLease: { ownerId: string; attemptId: string } | undefined;
        try {
            const identity = await requireVerifiedServerIdentity(resolveActiveApiBaseUrl(), { requireLiveIdentity: true });
            const rawPayload = {
                orderId: collectingOrder.id,
                amount: outstandingOf(collectingOrder),
                paymentMethod: collectionPaymentMethod,
                sessionId: session.id
            };
            const { operation, blockedByUnresolved } = await pendingFinancialOperationService.prepareOperation({
                operationType: 'POS_DELIVERY_COLLECTION',
                installationId: identity.installationId,
                databaseEpoch: identity.databaseEpoch,
                userId: Number(user.id),
                branchId: Number(session.branchId),
                stationId: session.stationId ?? undefined,
                sessionId: session.id,
                resourceId: collectingOrder.id,
                payload: rawPayload,
                existingOperationId: pendingCollectOp?.operationId
            });
            operationId = operation.operationId;
            setPendingCollectOp(operation);

            if (blockedByUnresolved) {
                setError(t('errors.api.codes.operationUncertain', 'لم يتم تأكيد نتيجة العملية. سيتم التحقق منها قبل إعادة التنفيذ.'));
                return;
            }

            if (operation.status === 'UNCERTAIN') {
                try {
                    const lookup = await api<{ status?: string; errorCode?: string; result?: any }>(
                        `/operations/POS_DELIVERY_COLLECTION/${encodeURIComponent(operation.operationId)}`
                    );
                    if (lookup?.status === 'COMMITTED') {
                        await pendingFinancialOperationService.applyServerLookup(operation.operationId, lookup);
                        setPendingCollectOp(null);
                        toast.success(t('pos.pendingOrders.collectSuccess'));
                        setCollectingOrder(null);
                        setCollectionPaymentMethod('CASH');
                        await fetchOrders();
                        onCompleted?.();
                        return;
                    }
                    if (lookup?.status === 'REJECTED') {
                        await pendingFinancialOperationService.applyServerLookup(operation.operationId, lookup);
                        setPendingCollectOp(null);
                        setError(lookup.errorCode || t('pos.pendingOrders.collectFailed'));
                        return;
                    }
                } catch {
                    // Proceed with same UUID and saved payload snapshot
                }
            }

            const sendPayload = operation.status === 'UNCERTAIN' ? operation.payload : rawPayload;
            deliveryLease = { ownerId: getSubmissionRuntimeOwnerId(), attemptId: generateOperationUuid() };
            const leasedOp = await pendingFinancialOperationService.markSubmitting(operation.operationId, deliveryLease);
            if (!verifyOwnedActiveLease(leasedOp, deliveryLease.ownerId, deliveryLease.attemptId)) {
                throw new Error('SUBMISSION_LEASE_MISMATCH');
            }

            await dispatchOwnedFinancialOperation({
                operationId: operation.operationId,
                lease: deliveryLease,
                path: `/pos/orders/${operation.resourceId || collectingOrder.id}/collect-delivery`,
                body: {
                    amount: sendPayload.amount,
                    paymentMethod: sendPayload.paymentMethod,
                    sessionId: operation.sessionId,
                    clientOperationUuid: operation.operationId
                }
            });
            setPendingCollectOp(null);
            toast.success(t('pos.pendingOrders.collectSuccess'));
            setCollectingOrder(null);
            setCollectionPaymentMethod('CASH');
            await fetchOrders();
            onCompleted?.();
        } catch (err: any) {
            if (operationId && isUncertainSubmissionError(err)) {
                const updated = await pendingFinancialOperationService.markUncertain(operationId, err?.code || 'OPERATION_UNCERTAIN', undefined, deliveryLease);
                if (updated) setPendingCollectOp(updated);
                setError(t('errors.api.codes.operationUncertain', 'لم يتم تأكيد نتيجة العملية. سيتم التحقق منها قبل إعادة التنفيذ.'));
            } else {
                if (operationId && isDefinitePreCommitRejection(err)) {
                    await pendingFinancialOperationService.markRejected(operationId, err?.code, { serverConfirmedRejection: true, ...deliveryLease });
                    setPendingCollectOp(null);
                } else if (operationId && (err?.code === 'DATABASE_EPOCH_MISMATCH' || err?.code === 'DATABASE_EPOCH_UNVERIFIED')) {
                    const updated = await pendingFinancialOperationService.markNeedsAttention(operationId, err.code, deliveryLease);
                    if (updated) setPendingCollectOp(updated);
                }
                setError(err?.message || t('pos.pendingOrders.collectFailed'));
            }
        } finally {
            collectLockRef.current = false;
            setIsCollecting(false);
        }
    };

    const toggleExcluded = (orderId: string) => {
        setExcludedIds(previous => {
            const next = new Set(previous);
            if (next.has(orderId)) next.delete(orderId); else next.add(orderId);
            return next;
        });
    };

    const finishBulk = async (result: BulkDeliveryCollectionResult) => {
        setPendingBulkOp(null);
        setBulkConfirmOpen(false);
        setBulkAcknowledged(false);
        setExcludedIds(new Set());
        setCollectionPaymentMethod('CASH');
        toast.success(t('pos.pendingOrders.bulkSuccess', {
            count: result.collectedCount,
            total: formatTotals(result.totalsByCurrency || [])
        }));
        await fetchOrders();
        onCompleted?.();
    };

    const handleBulkCollect = async () => {
        if (collectLockRef.current || !session || !user || !canCollectDelivery || isCollecting) return;
        if (selectedOrders.length === 0 || !bulkAcknowledged) return;
        collectLockRef.current = true;
        setIsCollecting(true);
        setBulkError('');
        let operationId = pendingBulkOp?.operationId;
        let lease: { ownerId: string; attemptId: string } | undefined;
        try {
            const identity = await requireVerifiedServerIdentity(resolveActiveApiBaseUrl(), { requireLiveIdentity: true });
            const rawPayload = {
                orderIds: selectedOrders.map(order => order.id),
                expectedTotals: selectedOrders.map(order => ({
                    orderId: order.id,
                    amount: outstandingOf(order),
                    currencyCode: String(order.currency_code || fallbackCurrency).toUpperCase()
                })),
                paymentMethod: collectionPaymentMethod,
                sessionId: session.id
            };
            const { operation, blockedByUnresolved } = await pendingFinancialOperationService.prepareOperation({
                operationType: 'POS_DELIVERY_BULK_COLLECTION',
                installationId: identity.installationId,
                databaseEpoch: identity.databaseEpoch,
                userId: Number(user.id),
                branchId: Number(session.branchId),
                stationId: session.stationId ?? undefined,
                sessionId: session.id,
                payload: rawPayload,
                existingOperationId: pendingBulkOp?.operationId
            });
            operationId = operation.operationId;
            setPendingBulkOp(operation);

            // An earlier batch whose outcome is unknown always wins: it is settled by lookup, or resent
            // byte-for-byte under its own id, never replaced by a new batch with a new id.
            const resuming = operation.status === 'UNCERTAIN';
            if (blockedByUnresolved && !resuming) {
                setBulkError(t('errors.api.codes.operationUncertain', 'لم يتم تأكيد نتيجة العملية. سيتم التحقق منها قبل إعادة التنفيذ.'));
                return;
            }
            if (resuming) {
                try {
                    const lookup = await api<{ status?: string; errorCode?: string; result?: BulkDeliveryCollectionResult }>(
                        `/operations/POS_DELIVERY_BULK_COLLECTION/${encodeURIComponent(operation.operationId)}`
                    );
                    if (lookup?.status === 'COMMITTED' && lookup.result) {
                        await pendingFinancialOperationService.applyServerLookup(operation.operationId, lookup);
                        await finishBulk(lookup.result);
                        return;
                    }
                    if (lookup?.status === 'REJECTED') {
                        await pendingFinancialOperationService.applyServerLookup(operation.operationId, lookup);
                        setPendingBulkOp(null);
                        setBulkError(lookup.errorCode || t('pos.pendingOrders.bulkFailed'));
                        return;
                    }
                } catch {
                    // Lookup unavailable: resend the saved payload under the same id; the server deduplicates.
                }
                if (blockedByUnresolved) toast.info(t('pos.pendingOrders.bulkResumed'));
            }

            const sendPayload = (resuming ? operation.payload : rawPayload) as typeof rawPayload;
            lease = { ownerId: getSubmissionRuntimeOwnerId(), attemptId: generateOperationUuid() };
            const leased = await pendingFinancialOperationService.markSubmitting(operation.operationId, lease);
            if (!verifyOwnedActiveLease(leased, lease.ownerId, lease.attemptId)) {
                throw new Error('SUBMISSION_LEASE_MISMATCH');
            }
            const { result } = await dispatchOwnedFinancialOperation<BulkDeliveryCollectionResult>({
                operationId: operation.operationId,
                lease,
                path: '/pos/orders/collect-delivery-bulk',
                body: {
                    orderIds: sendPayload.orderIds,
                    expectedTotals: sendPayload.expectedTotals,
                    paymentMethod: sendPayload.paymentMethod,
                    sessionId: operation.sessionId,
                    clientOperationUuid: operation.operationId
                }
            });
            await finishBulk(result);
        } catch (err: any) {
            if (operationId && isUncertainSubmissionError(err)) {
                const updated = await pendingFinancialOperationService.markUncertain(operationId, err?.code || 'OPERATION_UNCERTAIN', undefined, lease);
                if (updated) setPendingBulkOp(updated);
                setBulkError(t('errors.api.codes.operationUncertain', 'لم يتم تأكيد نتيجة العملية. سيتم التحقق منها قبل إعادة التنفيذ.'));
            } else {
                if (operationId && isDefinitePreCommitRejection(err)) {
                    await pendingFinancialOperationService.markRejected(operationId, err?.code, { serverConfirmedRejection: true, ...lease });
                    setPendingBulkOp(null);
                } else if (operationId && (err?.code === 'DATABASE_EPOCH_MISMATCH' || err?.code === 'DATABASE_EPOCH_UNVERIFIED')) {
                    const updated = await pendingFinancialOperationService.markNeedsAttention(operationId, err.code, lease);
                    if (updated) setPendingBulkOp(updated);
                }
                if (err?.code === 'BULK_COLLECTION_STALE') {
                    // Nothing was collected; show the current list so the cashier can review it.
                    setBulkConfirmOpen(false);
                    setBulkAcknowledged(false);
                    setBulkError(t('pos.pendingOrders.bulkStale'));
                    await fetchOrders();
                } else {
                    setBulkError(err?.message || t('pos.pendingOrders.bulkFailed'));
                }
            }
        } finally {
            collectLockRef.current = false;
            setIsCollecting(false);
        }
    };

    const closePanel = () => {
        if (isCollecting) return;
        setCollectingOrder(null);
        setViewOrderId(null);
        setBulkConfirmOpen(false);
        setBulkAcknowledged(false);
        setCollectionPaymentMethod('CASH');
        setError('');
        setBulkError('');
        onClose();
    };

    const toolbar = viewOrderId ? (
        <Button
            type="button"
            variant="ghost"
            className="pos-activity__toolbar-action"
            onClick={() => setViewOrderId(null)}
        >
            <ArrowRight aria-hidden="true" />
            {t('pos.orderDetails.backToList')}
        </Button>
    ) : bulkConfirmOpen ? (
        <Button
            type="button"
            variant="ghost"
            className="pos-activity__toolbar-action"
            disabled={isCollecting}
            onClick={() => {
                setBulkConfirmOpen(false);
                setBulkAcknowledged(false);
                setBulkError('');
            }}
        >
            <ArrowRight aria-hidden="true" />
            {t('pos.pendingOrders.backToList')}
        </Button>
    ) : collectingOrder ? (
        <Button
            type="button"
            variant="ghost"
            className="pos-activity__toolbar-action"
            disabled={isCollecting}
            onClick={() => {
                setCollectingOrder(null);
                setError('');
            }}
        >
            <ArrowRight aria-hidden="true" />
            {t('pos.pendingOrders.backToList')}
        </Button>
    ) : undefined;

    return (
        <POSActivityModal
            isOpen={isOpen}
            onClose={closePanel}
            critical={Boolean(collectingOrder || bulkConfirmOpen)}
            preventClose={isCollecting}
            title={viewOrderId
                ? t('pos.orderDetails.title')
                : bulkConfirmOpen ? t('pos.pendingOrders.bulkTitle')
                : collectingOrder ? t('pos.pendingOrders.collectTitle') : t('pos.pendingOrders.title')}
            subtitle={viewOrderId
                ? t('pos.orderDetails.subtitle')
                : bulkConfirmOpen
                ? t('pos.pendingOrders.bulkSubtitle')
                : collectingOrder
                ? t('pos.pendingOrders.collectSubtitle')
                : t('pos.pendingOrders.subtitle')}
            toolbar={toolbar}
            loading={!viewOrderId && loading}
            error={!viewOrderId ? error : ''}
            empty={!viewOrderId && !collectingOrder && !bulkConfirmOpen && orders.length === 0 && awaitingHandover.length === 0 && !handoverLoadError}
            emptyTitle={t('pos.pendingOrders.empty')}
            emptyDescription={t('pos.pendingOrders.emptyHint')}
            onRetry={collectingOrder || bulkConfirmOpen ? undefined : fetchOrders}
        >
            {viewOrderId ? (
                <POSOrderDetailsPanel orderId={viewOrderId} onReplaced={handleOrderReplaced} />
            ) : bulkConfirmOpen ? (
                <div className="pos-activity__content pos-collect-workflow">
                    <div className="pos-collect-summary">
                        <div>
                            <span>{t('pos.pendingOrders.bulkOrders')}</span>
                            <strong>{selectedOrders.length}</strong>
                        </div>
                        <div>
                            <span>{t('pos.pendingOrders.bulkTotal')}</span>
                            <strong><bdi dir="ltr">{formatTotals(selectedTotals)}</bdi></strong>
                        </div>
                        <div>
                            <span>{t('pos.pendingOrders.bulkSession')}</span>
                            <strong><bdi dir="ltr">{session?.id ? String(session.id).slice(0, 8) : '—'}</bdi></strong>
                        </div>
                    </div>

                    <div className="pos-payment-selector">
                        <div className="pos-operation-field">
                            <label>{t('pos.paymentMethod.label')}</label>
                            <small>{t('pos.pendingOrders.paymentHint')}</small>
                        </div>
                        <div className="pos-payment-selector__options">
                            {PAYMENT_METHODS.map((method) => (
                                <button
                                    key={method}
                                    type="button"
                                    className={`pos-payment-option ${collectionPaymentMethod === method ? 'pos-payment-option--active' : ''}`}
                                    aria-pressed={collectionPaymentMethod === method}
                                    disabled={isCollecting}
                                    onClick={() => setCollectionPaymentMethod(method)}
                                >
                                    {t(`pos.paymentMethod.${method}`)}
                                </button>
                            ))}
                        </div>
                    </div>

                    <p className="pos-bulk-warning" role="note">{t('pos.pendingOrders.bulkWarning')}</p>
                    <label className="pos-bulk-ack">
                        <input
                            type="checkbox"
                            checked={bulkAcknowledged}
                            disabled={isCollecting}
                            onChange={event => setBulkAcknowledged(event.target.checked)}
                        />
                        <span>{t('pos.pendingOrders.bulkAck')}</span>
                    </label>
                    {bulkError && <div className="pos-pending-error" role="alert">{bulkError}</div>}

                    <div className="pos-collect-confirmation">
                        <div>
                            <span>{t('pos.pendingOrders.bulkTotal')}</span>
                            <strong><bdi dir="ltr">{formatTotals(selectedTotals)}</bdi></strong>
                        </div>
                        <Button
                            type="button"
                            variant="success"
                            size="lg"
                            disabled={!canCollectDelivery || isCollecting || !bulkAcknowledged || selectedOrders.length === 0}
                            isLoading={isCollecting}
                            onClick={handleBulkCollect}
                        >
                            {t('pos.pendingOrders.bulkConfirm', { count: selectedOrders.length })}
                        </Button>
                    </div>
                </div>
            ) : collectingOrder ? (
                <div className="pos-activity__content pos-collect-workflow">
                    <div className="pos-collect-summary">
                        <div>
                            <span>{t('pos.orderNumber')}</span>
                            <strong>{collectingOrder.order_number}</strong>
                        </div>
                        <div>
                            <span>{t('pos.pendingOrders.orderTotal')}</span>
                            <strong>{formatCurrency(outstandingOf(collectingOrder))}</strong>
                        </div>
                        <div>
                            <span>{collectingOrder.order_type === 'PHONE_PICKUP' ? 'الزبون' : t('pos.pendingOrders.deliveryPerson')}</span>
                            <strong>{collectingOrder.order_type === 'PHONE_PICKUP' ? (collectingOrder.customer_name || '—') : (collectingOrder.delivery_person_name || '—')}</strong>
                        </div>
                    </div>

                    <div className="pos-payment-selector">
                        <div className="pos-operation-field">
                            <label>{t('pos.paymentMethod.label')}</label>
                            <small>{t('pos.pendingOrders.paymentHint')}</small>
                        </div>
                        <div className="pos-payment-selector__options">
                            {PAYMENT_METHODS.map((method) => (
                                <button
                                    key={method}
                                    type="button"
                                    className={`pos-payment-option ${collectionPaymentMethod === method ? 'pos-payment-option--active' : ''}`}
                                    aria-pressed={collectionPaymentMethod === method}
                                    disabled={isCollecting}
                                    onClick={() => setCollectionPaymentMethod(method)}
                                >
                                    {t(`pos.paymentMethod.${method}`)}
                                </button>
                            ))}
                        </div>
                    </div>

                    <div className="pos-collect-confirmation">
                        <div>
                            <span>{t('pos.pendingOrders.collectAmount')}</span>
                            <strong><bdi dir="ltr">{formatCurrency(outstandingOf(collectingOrder))}</bdi></strong>
                        </div>
                        <Button
                            type="button"
                            variant="success"
                            size="lg"
                            disabled={!canCollectDelivery || isCollecting}
                            isLoading={isCollecting}
                            onClick={handleCollect}
                        >
                            {t('pos.pendingOrders.confirmCollect')}
                        </Button>
                    </div>
                </div>
            ) : (
                <div className="pos-activity__content">
                    <div className="pos-pending-summary" role="status">
                        <div>
                            <span>{t('pos.pendingOrders.summaryCount')}</span>
                            <strong>{headerCount}</strong>
                        </div>
                        <div>
                            <span>{t('pos.pendingOrders.summaryTotal')}</span>
                            <strong><bdi dir="ltr">{headerTotals.length > 1 ? t('pos.pendingOrders.mixedCurrencies') : formatTotals(headerTotals)}</bdi></strong>
                            {headerTotals.length > 1 && <small><bdi dir="ltr">{formatTotals(headerTotals)}</bdi></small>}
                        </div>
                        <Button type="button" variant="secondary" disabled={loading || isCollecting} onClick={() => void fetchOrders()}>
                            <RefreshCw size={16} aria-hidden="true" />
                            {t('pos.pendingOrders.refresh')}
                        </Button>
                    </div>
                    {bulkError && <div className="pos-pending-error" role="alert">{bulkError}</div>}
                    {handoverLoadError && <div className="pos-pending-error" role="alert">{handoverLoadError}</div>}
                    {awaitingHandover.length > 0 && (
                        <section className="pos-handover" aria-label={t('pos.pendingOrders.awaitingHandover', 'مدفوعة بانتظار التسليم')}>
                            <h4>{t('pos.pendingOrders.awaitingHandover', 'مدفوعة بانتظار التسليم')} ({awaitingHandover.length})</h4>
                            <small>{t('pos.pendingOrders.awaitingHandoverHint', 'هذه الطلبات مدفوعة؛ لا يوجد مبلغ للتحصيل، فقط تأكيد وصولها للزبون.')}</small>
                            <ul>
                                {awaitingHandover.map(order => (
                                    <li key={order.id}>
                                        <span dir="ltr">{order.order_number}</span>
                                        <span>{order.customer_name || order.delivery_person_name || '—'}</span>
                                        {canCollectDelivery && (
                                            <Button
                                                type="button"
                                                variant="secondary"
                                                disabled={handoverBusyIds.has(order.id)}
                                                onClick={() => void handleConfirmHandover(order.id)}
                                            >
                                                {t('pos.pendingOrders.confirmHandover', 'تأكيد التسليم')}
                                            </Button>
                                        )}
                                    </li>
                                ))}
                            </ul>
                        </section>
                    )}
                    <div className="pos-order-grid">
                        {orders.map((order) => (
                            <article key={order.id} className="pos-order-card">
                                <header className="pos-order-card__header">
                                    <div>
                                        <span>{t('pos.orderNumber')}</span>
                                        <strong><bdi dir="ltr">{order.order_number}</bdi></strong>
                                        <small className={`pos-order-card__status-badge pos-order-card__status-badge--${order.order_type === 'PHONE_PICKUP' ? 'pickup' : 'delivery'}`}>
                                            {order.order_type === 'PHONE_PICKUP' ? 'طلب هاتفي للاستلام' : 'قيد التوصيل — بانتظار التحصيل'}
                                        </small>
                                    </div>
                                    <strong className="pos-order-card__total"><bdi dir="ltr">{formatMoney(outstandingOf(order), order.currency_code || fallbackCurrency, locale)}</bdi></strong>
                                </header>
                                <div className="pos-order-card__body">
                                    <div className="pos-order-card__meta">
                                        <span><Clock3 aria-hidden="true" /><bdi dir="ltr">{parseServerDate(order.created_at).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}</bdi></span>
                                        <span><Package aria-hidden="true" />{t('pos.pendingOrders.itemsCount', { count: order.items_count })}</span>
                                    </div>
                                    {order.delivery_person_name && (
                                        <div className="pos-order-card__detail">
                                            <UserRound aria-hidden="true" />
                                            <span>
                                                {order.delivery_person_name}
                                                {order.delivery_phone && <small><bdi dir="ltr">{order.delivery_phone}</bdi></small>}
                                            </span>
                                        </div>
                                    )}
                                    {order.order_type === 'PHONE_PICKUP' && order.customer_name && (
                                        <div className="pos-order-card__detail">
                                            <UserRound aria-hidden="true" />
                                            <span>
                                                {order.customer_name}
                                                {order.customer_phone && <small><Phone aria-hidden="true" /> <bdi dir="ltr">{order.customer_phone}</bdi></small>}
                                            </span>
                                        </div>
                                    )}
                                    {order.delivery_address && (
                                        <div className="pos-order-card__detail">
                                            <MapPin aria-hidden="true" />
                                            <span>{order.delivery_address}</span>
                                        </div>
                                    )}
                                </div>
                                <footer className="pos-order-card__actions">
                                    {canCollectDelivery && (
                                        <label className="pos-order-card__include">
                                            <input
                                                type="checkbox"
                                                checked={!excludedIds.has(order.id)}
                                                disabled={isCollecting}
                                                onChange={() => toggleExcluded(order.id)}
                                            />
                                            <span>{excludedIds.has(order.id) ? t('pos.pendingOrders.excluded') : t('pos.pendingOrders.include')}</span>
                                        </label>
                                    )}
                                    <Button
                                        type="button"
                                        variant="secondary"
                                        onClick={() => setViewOrderId(order.id)}
                                    >
                                        <Eye size={16} aria-hidden="true" />
                                        {t('pos.pendingOrders.viewOrder')}
                                    </Button>
                                    <Button
                                        type="button"
                                        variant="success"
                                        disabled={!canCollectDelivery || isCollecting}
                                        onClick={() => {
                                            setCollectingOrder(order);
                                            setCollectionPaymentMethod('CASH');
                                            setError('');
                                        }}
                                    >
                                        {t('pos.pendingOrders.collectBtn')}
                                    </Button>
                                </footer>
                            </article>
                        ))}
                    </div>
                    {canCollectDelivery && orders.length > 0 && (
                        <div className="pos-pending-bulkbar">
                            <Button
                                type="button"
                                variant="success"
                                size="lg"
                                disabled={isCollecting || selectedOrders.length === 0}
                                onClick={() => {
                                    setBulkError('');
                                    setBulkAcknowledged(false);
                                    setCollectionPaymentMethod('CASH');
                                    setBulkConfirmOpen(true);
                                }}
                            >
                                {selectedOrders.length === 0
                                    ? t('pos.pendingOrders.nothingSelected')
                                    : selectedOrders.length === orders.length
                                        ? `${t('pos.pendingOrders.collectAll')} · ${selectedOrders.length} · ${formatTotals(selectedTotals)}`
                                        : t('pos.pendingOrders.collectSelected', { count: selectedOrders.length, total: formatTotals(selectedTotals) })}
                            </Button>
                        </div>
                    )}
                </div>
            )}
        </POSActivityModal>
    );
};
