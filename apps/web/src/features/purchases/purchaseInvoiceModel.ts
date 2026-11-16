export interface PurchaseInvoiceFormLine {
    key: string;
    product_id: string;
    product_name?: string;
    product_sku?: string;
    unit_name?: string;
    unit_abbr?: string;
    quantity: number;
    unit_price: number;
    tax_amount: number;
    discount_rate: number;
    notes?: string;
}

export interface PurchaseInvoiceFormState {
    supplier_id: string;
    branch_id: string;
    invoice_number: string;
    date: string;
    notes: string;
    discount_amount: number;
    landed_cost_amount: number;
    payment_account_id?: string;
    discount_account_id?: string;
    lines: PurchaseInvoiceFormLine[];
}

export interface PurchaseInvoiceTotals {
    gross: number;
    lineDiscount: number;
    subtotal: number;
    tax: number;
    invoiceDiscount: number;
    landedCost: number;
    payable: number;
}

const money = (value: number) => Math.round((Number(value) + Number.EPSILON) * 1000) / 1000;

export const calculatePurchaseInvoiceTotals = (state: PurchaseInvoiceFormState): PurchaseInvoiceTotals => {
    const activeLines = (state.lines || []).filter(line => Boolean(line.product_id) && Number(line.quantity || 0) > 0);
    const gross = activeLines.reduce((sum, line) => sum + Number(line.quantity || 0) * Number(line.unit_price || 0), 0);
    const lineDiscount = activeLines.reduce((sum, line) => {
        const lineGross = Number(line.quantity || 0) * Number(line.unit_price || 0);
        return sum + lineGross * (Number(line.discount_rate || 0) / 100);
    }, 0);
    const subtotal = Math.max(0, gross - lineDiscount);
    const tax = activeLines.reduce((sum, line) => sum + Number(line.tax_amount || 0), 0);
    const invoiceDiscount = Number(state.discount_amount || 0);
    const landedCost = Number(state.landed_cost_amount || 0);
    return {
        gross: money(gross),
        lineDiscount: money(lineDiscount),
        subtotal: money(subtotal),
        tax: money(tax),
        invoiceDiscount: money(invoiceDiscount),
        landedCost: money(landedCost),
        payable: money(subtotal - invoiceDiscount + tax + landedCost)
    };
};

export const buildPurchaseInvoicePayload = (state: PurchaseInvoiceFormState) => ({
    supplier_id: Number(state.supplier_id),
    branch_id: Number(state.branch_id),
    invoice_number: state.invoice_number.trim(),
    date: state.date,
    notes: state.notes.trim() || undefined,
    discount_amount: Number(state.discount_amount || 0),
    landed_cost_amount: Number(state.landed_cost_amount || 0),
    lines: (state.lines || [])
        .filter(line => Boolean(line.product_id) && Number(line.quantity || 0) > 0)
        .map(line => ({
            product_id: Number(line.product_id),
            quantity: Number(line.quantity),
            unit_price: Number(line.unit_price),
            tax_amount: Number(line.tax_amount || 0),
            discount_rate: Number(line.discount_rate || 0)
        }))
});
