import { describe, expect, it } from 'vitest';
import {
    clearCustomerDerivedContacts,
    contactsFromCustomer,
    type SelectedPOSCustomer
} from '../pages/pos-components/posCustomerState';

describe('POS customer selection & leakage protection', () => {
    const customerA: SelectedPOSCustomer = {
        id: 10,
        name: 'خالد المنصور',
        phone: '0991234567',
        address: 'حمص - الحمراء'
    };

    const customerBNoPhone: SelectedPOSCustomer = {
        id: 11,
        name: 'ليلى حسن',
        phone: null,
        address: null
    };

    it('replaces previously derived customer fields when switching to another customer with empty fields', () => {
        const fromA = contactsFromCustomer(customerA);
        expect(fromA).toEqual({
            customerName: 'خالد المنصور',
            customerPhone: '0991234567',
            address: 'حمص - الحمراء'
        });

        const switchedToB = contactsFromCustomer(customerBNoPhone);
        expect(switchedToB).toEqual({
            customerName: 'ليلى حسن',
            customerPhone: '',
            address: ''
        });
    });

    it('clears only customer-derived contact fields while retaining cashier manual overrides', () => {
        const afterClear = clearCustomerDerivedContacts({
            customerName: customerA.name,
            customerPhone: '0930000001',
            address: customerA.address ?? '',
            notes: 'توصيل لباب البناء'
        }, customerA);

        expect(afterClear).toEqual({
            customerName: '',
            customerPhone: '0930000001',
            address: '',
            notes: 'توصيل لباب البناء'
        });
    });

    it('never mixes customer contacts with delivery courier phone across order types', () => {
        const customerContacts = contactsFromCustomer(customerA);
        const deliveryState = {
            ...customerContacts,
            personName: 'سامر المندوب',
            phone: '0944555666'
        };

        expect(deliveryState.customerPhone).toBe('0991234567');
        expect(deliveryState.phone).toBe('0944555666');

        const afterCustomerCleared = clearCustomerDerivedContacts(deliveryState, customerA);
        expect(afterCustomerCleared.customerPhone).toBe('');
        expect(afterCustomerCleared.phone).toBe('0944555666');
        expect(afterCustomerCleared.personName).toBe('سامر المندوب');
    });

    it('keeps customer name and phone separate from delivery courier name and phone during order construction', () => {
        const selected = contactsFromCustomer(customerA);
        const orderContactPayload = {
            customerName: selected.customerName,
            customerPhone: selected.customerPhone,
            deliveryPhone: selected.customerPhone,
            deliveryPersonName: 'مندوب التوصيل',
            deliveryCourierPhone: '0955112233'
        };

        expect(orderContactPayload.customerName).toBe('خالد المنصور');
        expect(orderContactPayload.customerName).not.toBe(orderContactPayload.deliveryPersonName);
        expect(orderContactPayload.customerPhone).toBe('0991234567');
        expect(orderContactPayload.deliveryPhone).toBe('0991234567');
        expect(orderContactPayload.deliveryCourierPhone).toBe('0955112233');
    });
});
