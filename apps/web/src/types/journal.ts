export interface JournalLine {
    id?: number;
    account_id: number;
    account_code?: string;
    account_name?: string;
    debit: number;
    credit: number;
    description?: string;
}

export interface JournalSourceDocumentLine {
    id?: number | string;
    name?: string;
    product_name?: string;
    sku?: string | null;
    quantity?: number;
    unit_price?: number;
    discount_amount?: number;
    tax_amount?: number;
    total?: number;
    total_price?: number;
    notes?: string | null;
    addons?: Array<{ name?: string; addon_name?: string; quantity?: number; unit_price?: number; total?: number; total_price?: number }>;
}

export interface JournalSourceDocument {
    type?: string;
    kind?: string;
    title?: string;
    id: string | number;
    number?: string | null;
    document_number?: string | null;
    original_document_number?: string | null;
    date?: string | null;
    party_name?: string | null;
    customer_name?: string | null;
    customer_phone?: string | null;
    order_type?: string | null;
    payment_method?: string | null;
    status?: string | null;
    subtotal?: number;
    discount_amount?: number;
    tax_amount?: number;
    service_charge?: number;
    tips?: number;
    total?: number;
    total_amount?: number;
    branch_name?: string | null;
    coupon_code?: string | null;
    notes?: string | null;
    lines?: JournalSourceDocumentLine[];
}

export interface JournalEntry {
    id: string;
    date: string;
    description: string;
    posted: boolean | number;
    posted_at?: string | null;
    source_type?: string | null;
    source_id?: string | null;
    branch_id?: number | null;
    reversed_of?: string | null;
    total_debit?: number;
    total_credit?: number;
    lines?: JournalLine[];
    source_document?: JournalSourceDocument | null;
}
