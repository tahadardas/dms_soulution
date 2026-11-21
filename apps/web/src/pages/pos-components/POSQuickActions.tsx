import React from 'react';
import {
    ArrowDownToLine,
    ArrowUpFromLine,
    BarChart3,
    ChefHat,
    MessageCircle,
    Printer,
    PackagePlus,
    RotateCcw,
    Truck
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useCan } from '../../hooks/useCan';
import { PERMISSIONS } from '../../lib/permissions';

interface POSQuickActionsProps {
    onOpenSales: () => void;
    onOpenReturns: () => void;
    onOpenPending: () => void;
    onOpenAddons?: () => void;
    onPrintLast: () => void;
    onSendKitchen: () => void;
    onCashIn: () => void;
    onCashOut: () => void;
    onWhatsApp?: () => void;
    whatsappEnabled?: boolean;
    isSubmitting: boolean;
    lastOrder: any;
    hasPendingCart?: boolean;
    printReceiptShortcut?: string;
    printKitchenShortcut?: string;
}

export const POSQuickActions: React.FC<POSQuickActionsProps> = ({
    onOpenSales,
    onOpenReturns,
    onOpenPending,
    onOpenAddons,
    onPrintLast,
    onSendKitchen,
    onCashIn,
    onCashOut,
    onWhatsApp,
    whatsappEnabled = false,
    isSubmitting,
    lastOrder,
    hasPendingCart = false,
    printReceiptShortcut = 'F9',
    printKitchenShortcut = 'F10'
}) => {
    const { t } = useTranslation();
    const canReturns = useCan(undefined, [PERMISSIONS.POS_RETURN_CREATE, PERMISSIONS.POS_RETURNS]);
    const canPrint = useCan(PERMISSIONS.POS_ORDER_PRINT);
    const canCashIn = useCan(PERMISSIONS.POS_CASH_IN);
    const canCashOut = useCan(PERMISSIONS.POS_CASH_OUT);
    const canCollectDelivery = useCan(PERMISSIONS.POS_DELIVERY_COLLECT);
    const canManageAddons = useCan(PERMISSIONS.PRD_EDIT);
    const hasPrintableOrder = hasPendingCart
        || Boolean(lastOrder && !String(lastOrder.orderId || '').startsWith('offline-'));

    return (
        <div className="pos-actions">
            <div className="pos-actions__left">
                <div className="pos-actions__group">
                    <button type="button" className="pos-actions__btn" onClick={onOpenSales}>
                        <BarChart3 aria-hidden="true" />
                        {t('pos.toolbar.sales')}
                    </button>
                    {canReturns && (
                        <button type="button" className="pos-actions__btn" onClick={onOpenReturns}>
                            <RotateCcw aria-hidden="true" />
                            {t('pos.toolbar.returns')}
                        </button>
                    )}
                    {canCollectDelivery && (
                        <button type="button" className="pos-actions__btn" onClick={onOpenPending}>
                            <Truck aria-hidden="true" />
                            {t('pos.toolbar.pendingDelivery')}
                        </button>
                    )}
                    {canManageAddons && onOpenAddons && (
                        <button type="button" className="pos-actions__btn" onClick={onOpenAddons}>
                            <PackagePlus aria-hidden="true" />
                            {t('pos.toolbar.addons', 'الإضافات السعرية')}
                        </button>
                    )}
                    {whatsappEnabled && onWhatsApp && lastOrder && !String(lastOrder.orderId || '').startsWith('offline-') && (
                        <button type="button" className="pos-actions__btn" onClick={onWhatsApp} disabled={isSubmitting}>
                            <MessageCircle aria-hidden="true" />
                            {t('pos.toolbar.whatsappConfirmation')}
                        </button>
                    )}
                </div>
                <div className="pos-actions__group-divider" />
                <div className="pos-actions__group">
                    {canCashIn && (
                        <button type="button" className="pos-actions__btn" onClick={onCashIn}>
                            <ArrowDownToLine aria-hidden="true" />
                            {t('pos.toolbar.cashIn')}
                        </button>
                    )}
                    {canCashOut && (
                        <button type="button" className="pos-actions__btn" onClick={onCashOut}>
                            <ArrowUpFromLine aria-hidden="true" />
                            {t('pos.toolbar.cashOut')}
                        </button>
                    )}
                </div>
            </div>

            {canPrint && <div className="pos-actions__right" data-tour="pos-printing">
                <button
                    type="button"
                    className="pos-actions__btn pos-actions__btn--primary"
                    disabled={!hasPrintableOrder || isSubmitting || !canPrint}
                    onClick={onPrintLast}
                >
                    <Printer aria-hidden="true" />
                    {t('pos.toolbar.print')}
                    <span className="pos-actions__shortcut">{printReceiptShortcut}</span>
                </button>
                <button
                    type="button"
                    className="pos-actions__btn pos-actions__btn--primary"
                    disabled={!hasPrintableOrder || isSubmitting || !canPrint}
                    onClick={onSendKitchen}
                >
                    <ChefHat aria-hidden="true" />
                    {t('pos.toolbar.sendKitchen')}
                    <span className="pos-actions__shortcut">{printKitchenShortcut}</span>
                </button>
            </div>}
        </div>
    );
};
