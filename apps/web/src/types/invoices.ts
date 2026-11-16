export interface Supplier {
    id: number;
    name: string;
    phone?: string;
    email?: string;
    address?: string;
    tax_number?: string;
    is_active: number;
    payable_account_id?: number;
    advance_account_id?: number;
    payable_account_code?: string;
    payable_account_name?: string;
    currency_code?: string;
    opening_balance?: number;
    current_balance?: number;
    posted_invoice_count?: number;
    payment_count?: number;
}

export interface PurchaseInvoiceLine {
    id?: number;
    invoice_id?: string;
    product_id: number;
    product_name?: string;
    product_sku?: string;
    unit_name?: string;
    unit_abbr?: string;
    quantity: number;
    unit_price: number;
    total_price: number;
    tax_amount: number;
    discount_amount?: number;
    discount_rate?: number;
    landed_cost_amount?: number;
}

export interface PurchaseInvoice {
    id: string;
    supplier_id: number;
    supplier_name?: string;
    supplier_phone?: string;
    branch_id: number;
    branch_name?: string;
    invoice_number: string;
    date: string;
    status: 'DRAFT' | 'POSTED' | 'CANCELLED';
    total_amount: number;
    tax_amount: number;
    discount_amount?: number;
    landed_cost_amount?: number;
    notes?: string;
    created_by: number;
    created_at: string;
    journal_entry_id?: string | null;
    posted_by?: number | null;
    posted_at?: string | null;
    reversed_by?: number | null;
    reversed_at?: string | null;
    reversal_reason?: string | null;
    lines?: PurchaseInvoiceLine[];
}

export interface SupplierStatementItem {
    journal_entry_id: string;
    date: string;
    description: string;
    line_description?: string;
    source_type: string;
    source_id?: string | null;
    type: 'invoice' | 'payment' | 'return' | 'opening' | 'journal';
    document_number?: string | null;
    internal_document_number?: string | null;
    document_status?: string | null;
    reference_number?: string | null;
    payment_method?: string | null;
    notes?: string | null;
    branch_name?: string | null;
    debit: number;
    credit: number;
    amount: number;
    running_balance: number;
    invoice_items?: Array<{
        product_id: number;
        product_name: string;
        sku?: string;
        quantity: number;
        unit_price: number;
        total_price: number;
        tax_amount?: number;
    }>;
}

export interface SupplierStatement {
    party: Supplier;
    opening_balance: number;
    items: SupplierStatementItem[];
    closing_balance: number;
}

export interface SalesInvoiceLine {
    id: number;
    invoice_id: string;
    product_id: number;
    product_name?: string;
    product_sku?: string;
    unit_name?: string;
    unit_abbr?: string;
    quantity: number;
    unit_price: number;
    cost_at_time: number;
    total_price: number;
    tax_amount: number;
    discount_amount?: number;
    discount_rate?: number;
}

export interface SalesInvoice {
    id: string;
    customer_id: number;
    customer_name?: string;
    customer_phone?: string;
    branch_id: number;
    branch_name?: string;
    invoice_number: string;
    date: string;
    status: 'DRAFT' | 'POSTED' | 'CANCELLED';
    total_amount: number;
    tax_amount: number;
    discount_amount?: number;
    paid_amount?: number;
    due_amount?: number;
    invoice_total?: number;
    payment_status: 'UNPAID' | 'PARTIAL' | 'PAID';
    notes?: string;
    created_by: number;
    created_at: string;
    journal_entry_id?: string | null;
    posted_by?: number | null;
    posted_at?: string | null;
    reversed_by?: number | null;
    reversed_at?: string | null;
    reversal_reason?: string | null;
    lines?: SalesInvoiceLine[];
}

export interface SalesInvoiceSummary {
    posted_count: number;
    total_sales: number;
    outstanding_amount: number;
}
