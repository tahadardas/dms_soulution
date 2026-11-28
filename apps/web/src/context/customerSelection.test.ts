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
});
