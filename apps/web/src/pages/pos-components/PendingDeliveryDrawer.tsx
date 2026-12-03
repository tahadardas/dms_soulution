import React, { useCallback, useEffect, useRef, useState } from 'react';
import { parseServerDate } from '../../lib/serverDate';
import { Button, useToast } from '@dms/ui';
import { ArrowRight, Clock3, Eye, MapPin, Package, Phone, UserRound } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useApi } from '../../hooks/useApi';
import { useAuth } from '../../context/AuthContext';
import { usePOS } from '../../context/POSContext';
import { useCurrencyFormatter } from '../../hooks/useCurrencyFormatter';
import { PendingDeliveryOrder } from '../../types/orders';
import { useCan } from '../../hooks/useCan';
import { PERMISSIONS } from '../../lib/permissions';
import { POSActivityModal } from './POSActivityModal';
import { POSOrderDetailsPanel } from './POSOrderDetailsPanel';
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
    resolveActiveApiBaseUrl
} from '../../services/outboxSyncService';

interface PendingDeliveryDrawerProps {
    isOpen: boolean;
    onClose: () => void;
    onCompleted?: () => void;
}

type PaymentMethod = 'CASH' | 'CARD' | 'TRANSFER';

const PAYMENT_METHODS: PaymentMethod[] = ['CASH', 'CARD', 'TRANSFER'];

export const PendingDeliveryDrawer: React.FC<PendingDeliveryDrawerProps> = ({ isOpen, onClose, onCompleted }) => {
    const { t } = useTranslation();
    const api = useApi();
    const { user } = useAuth();
    const { formatCurrency } = useCurrencyFormatter();
    const toast = useToast();
    const { session } = usePOS();
    const canCollectDelivery = useCan(PERMISSIONS.POS_DELIVERY_COLLECT);
    const [orders, setOrders] = useState<PendingDeliveryOrder[]>([]);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState('');
    const [collectingOrder, setCollectingOrder] = useState<PendingDeliveryOrder | null>(null);
    const [collectionPaymentMethod, setCollectionPaymentMethod] = useState<PaymentMethod>('CASH');
    const [isCollecting, setIsCollecting] = useState(false);
    const [viewOrderId, setViewOrderId] = useState<string | null>(null);
    const [pendingCollectOp, setPendingCollectOp] = useState<PendingFinancialOperation | null>(null);
    const collectLockRef = useRef<boolean>(false);

    const fetchOrders = useCallback(async () => {
        if (!session?.id) return;
        setLoading(true);
        setError('');
        try {
            const data = await api<{ items: PendingDeliveryOrder[] }>(
                '/pos/orders/pending-delivery'
            );
            setOrders(data.items || []);
        } catch (err: any) {
            setError(err?.message || t('pos.pendingOrders.loadFailed'));
        } finally {
            setLoading(false);
        }
    }, [api, session?.id, t]);

    useEffect(() => {
        if (isOpen) {
            setCollectingOrder(null);
            setViewOrderId(null);
            setCollectionPaymentMethod('CASH');
            setPendingCollectOp(null);
            void fetchOrders();
        }
    }, [fetchOrders, isOpen]);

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
                amount: collectingOrder.total,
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
                        await pendingFinancialOperationService.markCommitted(operation.operationId, lookup.result || lookup, { reconciliationVerified: true });
                        setPendingCollectOp(null);
                        toast.success(t('pos.pendingOrders.collectSuccess'));
                        setCollectingOrder(null);
                        setCollectionPaymentMethod('CASH');
                        await fetchOrders();
                        onCompleted?.();
                        return;
                    }
                    if (lookup?.status === 'REJECTED') {
                        await pendingFinancialOperationService.markRejected(operation.operationId, lookup.errorCode, { serverConfirmedRejection: true });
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

            const res = await api(`/pos/orders/${operation.resourceId || collectingOrder.id}/collect-delivery`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'X-DMS-Database-Epoch': operation.databaseEpoch,
                    'X-DMS-Installation-Id': operation.installationId
                },
                body: JSON.stringify({
                    amount: sendPayload.amount,
                    paymentMethod: sendPayload.paymentMethod,
                    sessionId: operation.sessionId,
                    clientOperationUuid: operation.operationId
                })
            });
            await pendingFinancialOperationService.markCommitted(operation.operationId, res, deliveryLease);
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

    const closePanel = () => {
        if (isCollecting) return;
        setCollectingOrder(null);
        setViewOrderId(null);
        setCollectionPaymentMethod('CASH');
        setError('');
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
            critical={Boolean(collectingOrder)}
            preventClose={isCollecting}
            title={viewOrderId
                ? t('pos.orderDetails.title')
                : collectingOrder ? t('pos.pendingOrders.collectTitle') : t('pos.pendingOrders.title')}
            subtitle={viewOrderId
                ? t('pos.orderDetails.subtitle')
                : collectingOrder
                ? t('pos.pendingOrders.collectSubtitle')
                : t('pos.pendingOrders.subtitle')}
            toolbar={toolbar}
            loading={!viewOrderId && loading}
            error={!viewOrderId ? error : ''}
            empty={!viewOrderId && !collectingOrder && orders.length === 0}
            emptyTitle={t('pos.pendingOrders.empty')}
            emptyDescription={t('pos.pendingOrders.emptyHint')}
            onRetry={collectingOrder ? undefined : fetchOrders}
        >
            {viewOrderId ? (
                <POSOrderDetailsPanel orderId={viewOrderId} />
            ) : collectingOrder ? (
                <div className="pos-activity__content pos-collect-workflow">
                    <div className="pos-collect-summary">
                        <div>
                            <span>{t('pos.orderNumber')}</span>
                            <strong>{collectingOrder.order_number}</strong>
                        </div>
                        <div>
                            <span>{t('pos.pendingOrders.orderTotal')}</span>
                            <strong>{formatCurrency(collectingOrder.total)}</strong>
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
                            <strong><bdi dir="ltr">{formatCurrency(collectingOrder.total)}</bdi></strong>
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
                                    <strong className="pos-order-card__total"><bdi dir="ltr">{formatCurrency(order.total)}</bdi></strong>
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
                                        disabled={!canCollectDelivery}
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
                </div>
            )}
        </POSActivityModal>
    );
};
