import { describe, expect, it } from 'vitest';
import { resolveSaveLabelKey } from './saveOrderLabel';

const label = (orderType: any, paymentMode: any, paymentMethod: any = 'CASH') =>
    resolveSaveLabelKey({ orderType, paymentMode, paymentMethod });

describe('save order label', () => {
    it('names an unpaid delivery as a pending delivery, even if CREDIT is still selected', () => {
        expect(label('DELIVERY', 'PAY_LATER')).toBe('pos.toolbar.saveDelivery');
        expect(label('DELIVERY', 'PAY_LATER', 'CREDIT')).toBe('pos.toolbar.saveDelivery');
    });
    it('names an explicit immediate delivery payment', () => {
        expect(label('DELIVERY', 'PAY_NOW')).toBe('pos.toolbar.saveDeliveryPaid');
    });
    it('keeps phone pick-up, take-away and dine-in distinct', () => {
        expect(label('PHONE_PICKUP', 'PAY_LATER')).toBe('pos.toolbar.savePhonePickup');
        expect(label('TAKEAWAY', 'PAY_NOW')).toBe('pos.toolbar.saveTakeaway');
        expect(label('DINE_IN', 'PAY_LATER')).toBe('pos.toolbar.saveDineInCheck');
        expect(label('DINE_IN', 'PAY_NOW')).toBe('pos.toolbar.save');
    });
    it('says sale on account for a credit sale on delivery and dine-in when it is paid now', () => {
        expect(label('DELIVERY', 'PAY_NOW', 'CREDIT')).toBe('pos.toolbar.saveOnAccount');
        expect(label('DINE_IN', 'PAY_NOW', 'CREDIT')).toBe('pos.toolbar.saveOnAccount');
        expect(label('DINE_IN', 'PAY_LATER', 'CREDIT')).toBe('pos.toolbar.saveDineInCheck');
        expect(label('PHONE_PICKUP', 'PAY_LATER', 'CREDIT')).toBe('pos.toolbar.savePhonePickup');
    });
    it('only says sale on account for a real credit sale', () => {
        expect(label('TAKEAWAY', 'PAY_NOW', 'CREDIT')).toBe('pos.toolbar.saveOnAccount');
    });
});
