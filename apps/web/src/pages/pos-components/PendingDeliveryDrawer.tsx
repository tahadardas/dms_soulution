import React, { useCallback, useEffect, useState } from 'react';
import { parseServerDate } from '../../lib/serverDate';
import { Button, useToast } from '@dms/ui';
import { ArrowRight, Clock3, Eye, MapPin, Package, Phone, UserRound } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useApi } from '../../hooks/useApi';
import { usePOS } from '../../context/POSContext';
import { useCurrencyFormatter } from '../../hooks/useCurrencyFormatter';
import { PendingDeliveryOrder } from '../../types/orders';
import { useCan } from '../../hooks/useCan';
import { PERMISSIONS } from '../../lib/permissions';
import { POSActivityModal } from './POSActivityModal';
import { POSOrderDetailsPanel } from './POSOrderDetailsPanel';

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
            void fetchOrders();
        }
    }, [fetchOrders, isOpen]);

    const handleCollect = async () => {
        if (!collectingOrder || !session || !canCollectDelivery) return;
        setIsCollecting(true);
        setError('');
        try {
            await api(`/pos/orders/${collectingOrder.id}/collect-delivery`, {
                method: 'POST',
                body: JSON.stringify({
                    amount: collectingOrder.total,
                    paymentMethod: collectionPaymentMethod,
                    sessionId: session.id
                })
            });
            toast.success(t('pos.pendingOrders.collectSuccess'));
            setCollectingOrder(null);
            setCollectionPaymentMethod('CASH');
            await fetchOrders();
            onCompleted?.();
        } catch (err: any) {
            setError(err?.message || t('pos.pendingOrders.collectFailed'));
        } finally {
            setIsCollecting(false);
        }
    };

    const closePanel = () => {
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
                            <strong>{formatCurrency(collectingOrder.total)}</strong>
                        </div>
                        <Button
                            type="button"
                            variant="success"
                            size="lg"
                            disabled={!canCollectDelivery}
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
                                        <strong>{order.order_number}</strong>
                                        <small>{order.order_type === 'PHONE_PICKUP' ? 'طلب هاتفي للاستلام' : 'طلب توصيل'}</small>
                                    </div>
                                    <strong className="pos-order-card__total">{formatCurrency(order.total)}</strong>
                                </header>
                                <div className="pos-order-card__body">
                                    <div className="pos-order-card__meta">
                                        <span><Clock3 aria-hidden="true" />{parseServerDate(order.created_at).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}</span>
                                        <span><Package aria-hidden="true" />{t('pos.pendingOrders.itemsCount', { count: order.items_count })}</span>
                                    </div>
                                    {order.delivery_person_name && (
                                        <div className="pos-order-card__detail">
                                            <UserRound aria-hidden="true" />
                                            <span>
                                                {order.delivery_person_name}
                                                {order.delivery_phone && <small>{order.delivery_phone}</small>}
                                            </span>
                                        </div>
                                    )}
                                    {order.order_type === 'PHONE_PICKUP' && order.customer_name && (
                                        <div className="pos-order-card__detail">
                                            <UserRound aria-hidden="true" />
                                            <span>
                                                {order.customer_name}
                                                {order.customer_phone && <small><Phone aria-hidden="true" /> {order.customer_phone}</small>}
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
