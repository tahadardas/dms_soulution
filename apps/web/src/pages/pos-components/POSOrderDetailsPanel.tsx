import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { parseServerDate } from '../../lib/serverDate';
import { Button } from '@dms/ui';
import { AlertTriangle, LoaderCircle, PackageOpen, StickyNote } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useApi } from '../../hooks/useApi';
import { useCurrencyFormatter } from '../../hooks/useCurrencyFormatter';
import type { OrderDetail } from '../../types/orders';
import { getOrderFinancialRows, normalizeOrderNotes } from './orderDetailsModel';
import { EditOrderModal } from './EditOrderModal';
import { useCan } from '../../hooks/useCan';
import { PERMISSIONS } from '../../lib/permissions';

export interface OrderReplacement {
    originalOrderId: string;
    replacementOrderId: string;
    replacementOrderNumber?: string;
    totalAmount?: number;
}

interface POSOrderDetailsPanelProps {
    orderId: string;
    /** Called after a successful edit, with the order that replaced the viewed one. */
    onReplaced?: (replacement: OrderReplacement) => void;
}

export const POSOrderDetailsPanel: React.FC<POSOrderDetailsPanelProps> = ({ orderId, onReplaced }) => {
    const { t, i18n } = useTranslation();
    const api = useApi();
    const { formatCurrency } = useCurrencyFormatter();
    const [order, setOrder] = useState<OrderDetail | null>(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState('');
    const [isEditing, setIsEditing] = useState(false);
    const canSell = useCan(PERMISSIONS.POS_SALE);

    // Only the newest request may write state, so a slow response for a previous order
    // (e.g. the one just replaced) can never overwrite the one on screen.
    const loadSeqRef = useRef(0);
    const loadOrder = useCallback(async () => {
        const seq = ++loadSeqRef.current;
        setLoading(true);
        setError('');
        try {
            const detail = await api<OrderDetail>(`/pos/orders/${orderId}`);
            if (seq === loadSeqRef.current) setOrder(detail);
        } catch (err: any) {
            if (seq !== loadSeqRef.current) return;
            setOrder(null);
            setError(err?.message || t('pos.orderDetails.loadFailed'));
        } finally {
            if (seq === loadSeqRef.current) setLoading(false);
        }
    }, [api, orderId, t]);

    useEffect(() => {
        void loadOrder();
    }, [loadOrder]);

    const quantityFormatter = useMemo(() => new Intl.NumberFormat(
        i18n.language.startsWith('ar') ? 'ar-SY' : 'en-US',
        { maximumFractionDigits: 3 }
    ), [i18n.language]);

    if (loading) {
        return (
            <div className="pos-activity-state" role="status" aria-live="polite">
                <LoaderCircle className="pos-activity-state__spinner" aria-hidden="true" />
                <strong>{t('pos.orderDetails.loading')}</strong>
                <span>{t('pos.orderDetails.loadingHint')}</span>
            </div>
        );
    }

    if (error || !order) {
        return (
            <div className="pos-activity-state pos-activity-state--error" role="alert">
                <AlertTriangle aria-hidden="true" />
                <strong>{t('pos.orderDetails.loadFailed')}</strong>
                {error && <span>{error}</span>}
                <Button type="button" variant="secondary" onClick={loadOrder}>
                    {t('common.retry')}
                </Button>
            </div>
        );
    }

    const orderNotes = normalizeOrderNotes(order.notes);
    const financialRows = getOrderFinancialRows(order);
    const customerName = order.customer_name_snapshot || order.delivery_person_name;
    const customerPhone = order.customer_phone_snapshot || order.delivery_phone;

    const editState = (order as any).edit as { editable: boolean; remainingSeconds: number; windowMinutes: number; reason: string | null } | undefined;

    return (
        <div className="pos-order-details">
            {canSell && editState?.editable && (
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: 8 }}>
                    <span>
                        يمكن تعديل الطلب خلال {editState.windowMinutes} دقيقة من إنشائه (المتبقي حوالي {Math.max(1, Math.ceil(editState.remainingSeconds / 60))} د).
                    </span>
                    <Button type="button" variant="secondary" onClick={() => setIsEditing(true)}>تعديل الطلب</Button>
                </div>
            )}
            {isEditing && (
                <EditOrderModal
                    order={order as any}
                    onClose={() => setIsEditing(false)}
                    onSaved={(result) => {
                        setIsEditing(false);
                        const replacementOrderId = String(result?.replacementOrderId || result?.orderId || '');
                        if (onReplaced && replacementOrderId && replacementOrderId !== orderId) {
                            // The parent switches to the replacement; the original is now cancelled.
                            onReplaced({
                                originalOrderId: orderId,
                                replacementOrderId,
                                replacementOrderNumber: result?.replacementOrderNumber ?? result?.orderNumber,
                                totalAmount: result?.totalAmount
                            });
                        } else {
                            void loadOrder();
                        }
                    }}
                />
            )}
            <section className="pos-order-details__summary" aria-label={t('pos.orderDetails.summary')}>
                <div>
                    <span>{t('pos.orderNumber')}</span>
                    <strong dir="ltr">{order.order_number}</strong>
                </div>
                <div>
                    <span>{t('pos.orderDetails.createdAt')}</span>
                    <strong>{parseServerDate(order.created_at).toLocaleString()}</strong>
                </div>
                <div>
                    <span>{t('pos.orderDetails.type')}</span>
                    <strong>{t(`pos.orderType.${order.order_type || 'DINE_IN'}`)}</strong>
                </div>
                <div>
                    <span>{t('pos.orderDetails.status')}</span>
                    <strong>{t(`pos.status.${order.status}`)}</strong>
                </div>
                {order.payment_status && (
                    <div>
                        <span>{t('pos.orderDetails.paymentStatus')}</span>
                        <strong>{t(`pos.status.${order.payment_status}`)}</strong>
                    </div>
                )}
                {order.payment_method && (
                    <div>
                        <span>{t('pos.orderDetails.paymentMethod')}</span>
                        <strong>{t(`pos.paymentMethod.${order.payment_method}`, { defaultValue: order.payment_method })}</strong>
                    </div>
                )}
                {order.table_number && (
                    <div>
                        <span>{t('pos.orderDetails.table')}</span>
                        <strong>{order.table_number}</strong>
                    </div>
                )}
                {customerName && (
                    <div>
                        <span>{t('pos.orderDetails.customer')}</span>
                        <strong>{customerName}</strong>
                    </div>
                )}
                {customerPhone && (
                    <div>
                        <span>{t('pos.orderDetails.phone')}</span>
                        <strong dir="ltr">{customerPhone}</strong>
                    </div>
                )}
                {order.delivery_address && (
                    <div className="pos-order-details__summary-wide">
                        <span>{t('pos.orderDetails.deliveryAddress')}</span>
                        <strong>{order.delivery_address}</strong>
                    </div>
                )}
            </section>

            <section className="pos-order-details__section">
                <div className="pos-order-details__section-title">
                    <PackageOpen aria-hidden="true" />
                    <h4>{t('pos.orderDetails.items')}</h4>
                    <span>{t('pos.orderDetails.itemsCount', { count: order.lines?.length || 0 })}</span>
                </div>

                {order.lines?.length ? (
                    <div className="pos-order-details__items">
                        {order.lines.map((line) => (
                            <article className="pos-order-detail-line" key={line.id}>
                                <div className="pos-order-detail-line__main">
                                    <strong>{line.product_name}</strong>
                                    <span dir="ltr">
                                        {quantityFormatter.format(Number(line.quantity))}
                                        {' × '}
                                        {formatCurrency(Number(line.unit_price))}
                                    </span>
                                </div>
                                <strong className="pos-order-detail-line__total" dir="ltr">
                                    {formatCurrency(Number(line.total))}
                                </strong>

                                {Number(line.returned_quantity || 0) > 0 && (
                                    <div className="pos-order-detail-line__returned">
                                        {t('pos.orderDetails.returnedQuantity', {
                                            quantity: quantityFormatter.format(Number(line.returned_quantity))
                                        })}
                                    </div>
                                )}

                                {line.addons && line.addons.length > 0 && (
                                    <div className="pos-order-detail-line__addons">
                                        <span>{t('pos.orderDetails.addons')}</span>
                                        {line.addons.map((addon, addonIndex) => (
                                            <div key={`${line.id}-${addon.addon_id ?? addonIndex}`}>
                                                <span>
                                                    + {addon.name} × {quantityFormatter.format(Number(addon.quantity))}
                                                </span>
                                                <strong dir="ltr">{formatCurrency(Number(addon.total_price))}</strong>
                                            </div>
                                        ))}
                                    </div>
                                )}

                                {line.notes && (
                                    <div className="pos-order-detail-line__note">
                                        <StickyNote aria-hidden="true" />
                                        <span><b>{t('pos.orderDetails.itemNote')}:</b> {line.notes}</span>
                                    </div>
                                )}
                            </article>
                        ))}
                    </div>
                ) : (
                    <div className="pos-order-details__empty">{t('pos.orderDetails.noItems')}</div>
                )}
            </section>

            {orderNotes.length > 0 && (
                <section className="pos-order-details__section">
                    <div className="pos-order-details__section-title">
                        <StickyNote aria-hidden="true" />
                        <h4>{t('pos.orderDetails.orderNotes')}</h4>
                    </div>
                    <ul className="pos-order-details__notes">
                        {orderNotes.map((note, index) => <li key={`${note}-${index}`}>{note}</li>)}
                    </ul>
                </section>
            )}

            <section className="pos-order-details__totals" aria-label={t('pos.orderDetails.totals')}>
                {financialRows.map((row) => (
                    <div
                        key={row.key}
                        className={row.key === 'total' ? 'pos-order-details__grand-total' : undefined}
                    >
                        <span>{t(`pos.orderDetails.${row.key}`)}</span>
                        <strong dir="ltr">{formatCurrency(row.value)}</strong>
                    </div>
                ))}
            </section>
        </div>
    );
};
