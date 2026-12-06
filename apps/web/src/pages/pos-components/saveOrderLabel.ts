import type { OrderType } from '../../types/orders';

export type SaveLabelKey =
    | 'pos.toolbar.saveDelivery'
    | 'pos.toolbar.saveDeliveryPaid'
    | 'pos.toolbar.savePhonePickup'
    | 'pos.toolbar.saveOnAccount'
    | 'pos.toolbar.saveTakeaway'
    | 'pos.toolbar.saveDineInCheck'
    | 'pos.toolbar.save';

export interface SaveLabelInput {
    orderType: OrderType;
    paymentMode: 'PAY_NOW' | 'PAY_LATER';
    paymentMethod: 'CASH' | 'CARD' | 'TRANSFER' | 'CREDIT';
}

/**
 * The one place that names what the save button will actually do. The label follows the request
 * the POS sends: delivery and phone pick-up saved for later are never described as a sale on account.
 */
export function resolveSaveLabelKey({ orderType, paymentMode, paymentMethod }: SaveLabelInput): SaveLabelKey {
    if (orderType === 'PHONE_PICKUP') return 'pos.toolbar.savePhonePickup';
    const onAccount = paymentMethod === 'CREDIT' && paymentMode === 'PAY_NOW';
    if (orderType === 'DELIVERY') {
        if (paymentMode === 'PAY_LATER') return 'pos.toolbar.saveDelivery';
        return onAccount ? 'pos.toolbar.saveOnAccount' : 'pos.toolbar.saveDeliveryPaid';
    }
    if (orderType === 'DINE_IN') {
        if (paymentMode === 'PAY_LATER') return 'pos.toolbar.saveDineInCheck';
        return onAccount ? 'pos.toolbar.saveOnAccount' : 'pos.toolbar.save';
    }
    if (onAccount) return 'pos.toolbar.saveOnAccount';
    return orderType === 'TAKEAWAY' ? 'pos.toolbar.saveTakeaway' : 'pos.toolbar.save';
}
