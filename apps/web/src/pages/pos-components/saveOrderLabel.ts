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
    if (orderType === 'DELIVERY') {
        return paymentMode === 'PAY_NOW' ? 'pos.toolbar.saveDeliveryPaid' : 'pos.toolbar.saveDelivery';
    }
    if (orderType === 'PHONE_PICKUP') return 'pos.toolbar.savePhonePickup';
    if (orderType === 'DINE_IN') {
        return paymentMode === 'PAY_LATER' ? 'pos.toolbar.saveDineInCheck' : 'pos.toolbar.save';
    }
    if (paymentMethod === 'CREDIT' && paymentMode === 'PAY_NOW') return 'pos.toolbar.saveOnAccount';
    return orderType === 'TAKEAWAY' ? 'pos.toolbar.saveTakeaway' : 'pos.toolbar.save';
}
