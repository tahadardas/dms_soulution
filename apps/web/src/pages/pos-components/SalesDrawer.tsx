import React, { useCallback, useEffect, useRef, useState } from 'react';
import { parseServerDate } from '../../lib/serverDate';
import { Button } from '@dms/ui';
import { ArrowRight, Eye, RotateCcw } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useApi } from '../../hooks/useApi';
import { useCurrencyFormatter } from '../../hooks/useCurrencyFormatter';
import { Order } from '../../types/orders';
import { POSActivityModal } from './POSActivityModal';
import { POSOrderDetailsPanel, type OrderReplacement } from './POSOrderDetailsPanel';

interface SalesDrawerProps {
    isOpen: boolean;
    onClose: () => void;
    onInitiateReturn: (orderNumber: string) => void;
    sessionId?: string;
    onOrderChanged?: () => void;
}

export const SalesDrawer: React.FC<SalesDrawerProps> = ({
    isOpen,
    onClose,
    onInitiateReturn,
    sessionId,
    onOrderChanged
}) => {
    const { t } = useTranslation();
    const api = useApi();
    const { formatCurrency } = useCurrencyFormatter();
    const [orders, setOrders] = useState<Order[]>([]);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState('');
    const [viewOrderId, setViewOrderId] = useState<string | null>(null);

    // Only the newest request may write state; closing the drawer invalidates whatever is in flight.
    const loadSeqRef = useRef(0);
    const loadOrders = useCallback(async () => {
        const seq = ++loadSeqRef.current;
        setLoading(true);
        setError('');
        try {
            const sessionParam = sessionId ? `&sessionId=${sessionId}` : '';
            const data = await api<{ items: Order[] }>(`/pos/orders?pageSize=50${sessionParam}`);
            if (seq === loadSeqRef.current) setOrders(data.items || []);
        } catch (err: any) {
            if (seq === loadSeqRef.current) setError(err?.message || t('errors.pos.loadOrderFailed'));
        } finally {
            if (seq === loadSeqRef.current) setLoading(false);
        }
    }, [api, sessionId, t]);

    useEffect(() => {
        if (isOpen) void loadOrders();
        else {
            loadSeqRef.current += 1;
            setViewOrderId(null);
        }
    }, [isOpen, loadOrders]);

    const handleOrderReplaced = (replacement: OrderReplacement) => {
        setViewOrderId(replacement.replacementOrderId);
        void loadOrders();
        onOrderChanged?.();
    };

    const closePanel = () => {
        setViewOrderId(null);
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
    ) : undefined;

    return (
        <POSActivityModal
            isOpen={isOpen}
            onClose={closePanel}
            title={viewOrderId ? t('pos.orderDetails.title') : t('pos.salesDrawer.title')}
            subtitle={viewOrderId ? t('pos.orderDetails.subtitle') : t('pos.salesDrawer.subtitle')}
            toolbar={toolbar}
            loading={!viewOrderId && loading}
            error={!viewOrderId ? error : ''}
            empty={!viewOrderId && orders.length === 0}
            emptyTitle={t('pos.salesDrawer.empty')}
            emptyDescription={t('pos.salesDrawer.emptyHint')}
            onRetry={loadOrders}
        >
            {viewOrderId ? (
                <POSOrderDetailsPanel orderId={viewOrderId} onReplaced={handleOrderReplaced} />
            ) : (
            <div className="pos-activity__content">
                <div className="pos-activity-table-wrap">
                    <table className="pos-activity-table">
                        <thead>
                            <tr>
                                <th>{t('pos.salesDrawer.orderNumber')}</th>
                                <th>{t('pos.salesDrawer.type')}</th>
                                <th>{t('pos.salesDrawer.status')}</th>
                                <th>{t('pos.salesDrawer.total')}</th>
                                <th>{t('pos.salesDrawer.date')}</th>
                                <th>{t('pos.salesDrawer.actions')}</th>
                            </tr>
                        </thead>
                        <tbody>
                            {orders.map((order) => {
                                const hasDiscount = Number(order.discount_amount || 0) > 0;
                                const canReturnOrder = order.status === 'COMPLETED';
                                return (
                                    <tr key={order.id} className={hasDiscount ? 'pos-activity-row--discount' : ''}>
                                        <td data-label={t('pos.salesDrawer.orderNumber')}>
                                            <strong>{order.order_number}</strong>
                                            {hasDiscount && (
                                                <span className="pos-sales-discount-badge">
                                                    {t('pos.salesDrawer.discounted')}
                                                </span>
                                            )}
                                        </td>
                                        <td data-label={t('pos.salesDrawer.type')}>
                                            <span className="pos-activity-badge">
                                                {t(`pos.orderType.${order.order_type || 'DINE_IN'}`)}
                                            </span>
                                        </td>
                                        <td data-label={t('pos.salesDrawer.status')}>
                                            <span className={`pos-activity-badge ${canReturnOrder ? 'pos-activity-badge--success' : ''}`}>
                                                {t(`pos.status.${order.status}`)}
                                            </span>
                                        </td>
                                        <td data-label={t('pos.salesDrawer.total')} className="pos-activity-table__money">{formatCurrency(order.total_amount)}</td>
                                        <td data-label={t('pos.salesDrawer.date')} className="pos-activity-table__muted">
                                            {parseServerDate(order.created_at).toLocaleTimeString(undefined, {
                                                hour: '2-digit',
                                                minute: '2-digit'
                                            })}
                                        </td>
                                        <td data-label={t('pos.salesDrawer.actions')}>
                                            <div className="pos-order-actions-inline">
                                                <Button
                                                    type="button"
                                                    variant="secondary"
                                                    size="sm"
                                                    onClick={() => setViewOrderId(order.id)}
                                                >
                                                    <Eye size={15} aria-hidden="true" />
                                                    {t('pos.salesDrawer.viewOrder')}
                                                </Button>
                                            {canReturnOrder && (
                                                <Button
                                                    type="button"
                                                    variant="secondary"
                                                    size="sm"
                                                    onClick={() => onInitiateReturn(order.order_number)}
                                                    className="pos-return-btn"
                                                >
                                                    <RotateCcw size={15} aria-hidden="true" />
                                                    {t('pos.salesDrawer.returnBtn')}
                                                </Button>
                                            )}
                                            </div>
                                        </td>
                                    </tr>
                                );
                            })}
                        </tbody>
                    </table>
                </div>
            </div>
            )}
        </POSActivityModal>
    );
};
