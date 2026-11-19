import { describe, expect, it } from 'vitest';
import { clearCustomerDerivedContacts, contactsFromCustomer } from './posCustomerState';

const taha = {
    id: 1,
    name: 'طه الأحمد',
    phone: '0991111111',
    address: 'دمشق - المزة'
};

describe('POS customer contact state', () => {
    it('replaces all inherited fields, including missing values, when a new customer is selected', () => {
        expect(contactsFromCustomer({ id: 2, name: 'سارة', phone: null, address: null })).toEqual({
            customerName: 'سارة', customerPhone: '', address: ''
        });
    });

    it('clears only customer-derived values and preserves intentional order edits', () => {
        expect(clearCustomerDerivedContacts({
            customerName: taha.name,
            customerPhone: '0999999999',
            address: taha.address,
            notes: 'اتصل قبل الوصول'
        }, taha)).toEqual({
            customerName: '',
            customerPhone: '0999999999',
            address: '',
            notes: 'اتصل قبل الوصول'
        });
    });
});
