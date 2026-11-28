import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { parseServerDate } from '../../lib/serverDate';
import { Button, useConfirmDialog, useToast } from '@dms/ui';
import { History, Plus, Search } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useApi } from '../../hooks/useApi';
import { useCurrencyFormatter } from '../../hooks/useCurrencyFormatter';
import { Order, OrderDetail, ReturnRecord } from '../../types/orders';
import { usePOS } from '../../context/POSContext';
import { useCan } from '../../hooks/useCan';
import { PERMISSIONS } from '../../lib/permissions';
import { POSActivityModal } from './POSActivityModal';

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
    const returnOpRef = useRef<{ uuid: string; fingerprint: string; uncertain: boolean } | null>(null);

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

    const clearDraft = useCallback(() => {
        returnOpRef.current = null;
        setReturnOrder(null);
        setReturnQuery('');
        setReturnReason('');
        setReturnItems({});
        setFormError('');
    }, []);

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

    const handleSubmitReturn = async () => {
        if (!returnOrder || !session || !canReturns) return;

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

        const fingerprint = JSON.stringify({
            orderId: returnOrder.id,
            sessionId: session.id,
            reason: returnReason.trim(),
            items: selected
        });
        let currentOp = returnOpRef.current;
        if (currentOp?.uncertain && currentOp.fingerprint !== fingerprint) {
            try {
                const lookup = await api<{ found?: boolean }>(
                    `/pos/operations/${encodeURIComponent(currentOp.uuid)}?operationType=POS_RETURN`
                );
                if (lookup?.found) {
                    toast.success(t('toast.pos.returnProcessed'));
                    clearDraft();
                    setView('history');
                    await loadReturns();
                    onCompleted?.();
                    return;
                }
            } catch {
                // Prior attempt not confirmed on server -> safe to create fresh UUID for changed payload
            }
            currentOp = { uuid: crypto.randomUUID(), fingerprint, uncertain: false };
            returnOpRef.current = currentOp;
        } else if (!currentOp || currentOp.fingerprint !== fingerprint) {
            currentOp = { uuid: crypto.randomUUID(), fingerprint, uncertain: false };
            returnOpRef.current = currentOp;
        }

        setLoading(true);
        setFormError('');
        try {
            const result = await api<{
                printJobs?: Array<{ id: string; type: string }>;
                printErrors?: Array<{ type: string; message: string }>;
            }>('/pos/returns', {
                method: 'POST',
                body: JSON.stringify({
                    orderId: returnOrder.id,
                    reason: returnReason.trim(),
                    items: selected,
                    sessionId: session.id,
                    clientOperationUuid: currentOp.uuid
                })
            });
            returnOpRef.current = null;
            toast.success(t('toast.pos.returnProcessed'));
            if (Array.isArray(result.printErrors) && result.printErrors.length > 0) {
                toast.warning(t('toast.pos.returnProcessedPrintFailed', {
                    reason: result.printErrors[0]?.message || t('errors.pos.receiptPrintFailed')
                }));
            }
            clearDraft();
            setView('history');
            await loadReturns();
            onCompleted?.();
        } catch (err: any) {
            const isNetworkFailure = err?.name === 'NetworkError'
                || err?.code === 'NETWORK_ERROR'
                || err?.code === 'TIMEOUT';
            if (isNetworkFailure && returnOpRef.current) {
                returnOpRef.current.uncertain = true;
            }
            setFormError(err?.message || t('errors.pos.returnFailed'));
        } finally {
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
                                                    disabled={availableQuantity === 0}
                                                    value={selectedQuantity || ''}
                                                    placeholder="0"
                                                    onChange={(event) => {
                                                        const requested = Math.max(0, Number(event.target.value) || 0);
                                                        const quantity = Math.min(requested, availableQuantity);
                                                        setReturnItems((current) => ({ ...current, [line.id]: quantity }));
                                                    }}
                                                />
                                                <button
                                                    type="button"
                                                    className="pos-return-line__all"
                                                    disabled={availableQuantity === 0}
                                                    onClick={() => setReturnItems((current) => ({
                                                        ...current,
                                                        [line.id]: availableQuantity
                                                    }))}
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
        {confirmationDialog}
        </>
    );
};
