import React from 'react';
import { useTranslation } from 'react-i18next';
import { usePOS } from '../../context/POSContext';
import { useCan } from '../../hooks/useCan';
import { PERMISSIONS } from '../../lib/permissions';

interface POSQuickActionsProps {
    onSaveOrder: () => void;
    onOpenSales: () => void;
    onOpenReturns: () => void;
    onOpenPending: () => void;
    onPrintLast: () => void;
    onSendKitchen: () => void;
    onCashIn: () => void;
    onCashOut: () => void;
    isSubmitting: boolean;
    lastOrder: any;
}

export const POSQuickActions: React.FC<POSQuickActionsProps> = ({
    onSaveOrder,
    onOpenSales,
    onOpenReturns,
    onOpenPending,
    onPrintLast,
    onSendKitchen,
    onCashIn,
    onCashOut,
    isSubmitting,
    lastOrder
}) => {
    const { t } = useTranslation();
    const { cart, orderType } = usePOS();
    const canSale = useCan(PERMISSIONS.POS_SALE);
    const canReturns = useCan(undefined, [PERMISSIONS.POS_RETURN_CREATE, PERMISSIONS.POS_RETURNS]);
    const canPrint = useCan(PERMISSIONS.POS_ORDER_PRINT);
    const canCashIn = useCan(PERMISSIONS.POS_CASH_IN);
    const canCashOut = useCan(PERMISSIONS.POS_CASH_OUT);

    return (
        <div className="pos-actions">
            <div className="pos-actions__left">
                <div className="pos-actions__group">
                    <button className="pos-actions__btn" onClick={onOpenSales}>
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 20V10"/><path d="M18 20V4"/><path d="M6 20v-4"/></svg>
                        {t('pos.toolbar.sales')}
                    </button>
                    {canReturns && (
                        <button className="pos-actions__btn" onClick={onOpenReturns}>
                            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><polyline points="1 4 1 10 7 10"/><path d="M3.51 15a9 9 0 1 0 2.13-9.36L1 10"/></svg>
                            {t('pos.toolbar.returns')}
                        </button>
                    )}
                    <button className="pos-actions__btn" onClick={onOpenPending}>
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect x="1" y="3" width="15" height="13"/><polygon points="16 8 20 8 23 11 23 16 16 16 16 8"/><circle cx="5.5" cy="18.5" r="2.5"/><circle cx="18.5" cy="18.5" r="2.5"/></svg>
                        {t('pos.toolbar.pendingDelivery')}
                    </button>
                </div>
                <div className="pos-actions__group-divider" />
                <div className="pos-actions__group">
                    {canCashIn && (
                        <button className="pos-actions__btn" onClick={onCashIn}>
                            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><line x1="12" y1="1" x2="12" y2="23"/><path d="M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6"/></svg>
                            {t('pos.toolbar.cashIn')}
                        </button>
                    )}
                    {canCashOut && (
                        <button className="pos-actions__btn" onClick={onCashOut}>
                            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><line x1="12" y1="1" x2="12" y2="23"/><path d="M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6"/></svg>
                            {t('pos.toolbar.cashOut')}
                        </button>
                    )}
                </div>
            </div>

            <div className="pos-actions__right">
                <button
                    className="pos-actions__btn pos-actions__btn--success"
                    disabled={cart.length === 0 || isSubmitting || !canSale}
                    onClick={onSaveOrder}
                >
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z"/><polyline points="17 21 17 13 7 13 7 21"/><polyline points="7 3 7 8 15 8"/></svg>
                    {orderType === 'DELIVERY' ? t('pos.toolbar.saveDelivery') : t('pos.toolbar.save')}
                    <span className="pos-actions__shortcut">F8</span>
                </button>
                <button
                    className="pos-actions__btn pos-actions__btn--primary"
                    disabled={!lastOrder || isSubmitting || !canPrint}
                    onClick={onPrintLast}
                >
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><polyline points="6 9 6 2 18 2 18 9"/><path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"/><rect x="6" y="14" width="12" height="8"/></svg>
                    {t('pos.toolbar.print')}
                    <span className="pos-actions__shortcut">F9</span>
                </button>
                <button
                    className="pos-actions__btn pos-actions__btn--primary"
                    disabled={!lastOrder || isSubmitting || !canPrint}
                    onClick={onSendKitchen}
                >
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><path d="M6 2L3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4z"/><line x1="3" y1="6" x2="21" y2="6"/><path d="M16 10a4 4 0 0 1-8 0"/></svg>
                    {t('pos.toolbar.sendKitchen')}
                    <span className="pos-actions__shortcut">F10</span>
                </button>
            </div>
        </div>
    );
};
