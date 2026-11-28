export interface SelectedPOSCustomer {
    id: number;
    name: string;
    phone?: string | null;
    email?: string | null;
    address?: string | null;
    receivable_account_id?: number | null;
    receivable_account_code?: string | null;
    receivable_account_name?: string | null;
}

export interface CustomerContactFields {
    customerName?: string;
    customerPhone?: string;
    address?: string;
}

const text = (value: unknown): string => String(value ?? '').trim();

export function contactsFromCustomer(customer: SelectedPOSCustomer): Required<CustomerContactFields> {
    return {
        customerName: text(customer.name),
        customerPhone: text(customer.phone),
        address: text(customer.address)
    };
}

export function clearCustomerDerivedContacts<T extends CustomerContactFields>(
    current: T,
    customer: SelectedPOSCustomer
): T {
    const source = contactsFromCustomer(customer);
    return {
        ...current,
        customerName: text(current.customerName) === source.customerName ? '' : current.customerName,
        customerPhone: text(current.customerPhone) === source.customerPhone ? '' : current.customerPhone,
        address: text(current.address) === source.address ? '' : current.address
    };
}
