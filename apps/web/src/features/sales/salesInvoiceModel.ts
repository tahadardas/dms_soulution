export interface SalesInvoiceFormLine {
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

export interface SalesInvoiceFormState {
    customer_id: string;
    branch_id: string;
    invoice_number?: string;
    date: string;
    notes: string;
    discount_amount: number;
    payment_account_id?: string;
    discount_account_id?: string;
    lines: SalesInvoiceFormLine[];
}

export interface SalesInvoiceTotals {
    gross: number;
    lineDiscount: number;
    subtotal: number;
    invoiceDiscount: number;
    tax: number;
    total: number;
}

const amount = (value: unknown) => {
    const parsed = Number(value || 0);
    return Number.isFinite(parsed) ? parsed : 0;
};

export function calculateSalesInvoiceTotals(form: SalesInvoiceFormState): SalesInvoiceTotals {
    // Only calculate lines that have a product selected and non-zero quantity
    const activeLines = form.lines.filter(l => Boolean(l.product_id) && amount(l.quantity) > 0);

    const lineTotals = activeLines.map(line => {
        const gross = Math.max(0, amount(line.quantity)) * Math.max(0, amount(line.unit_price));
        const discountRate = Math.min(100, Math.max(0, amount(line.discount_rate)));
        return {
            gross,
            discount: gross * (discountRate / 100),
            tax: Math.max(0, amount(line.tax_amount))
        };
    });
    const gross = lineTotals.reduce((sum, line) => sum + line.gross, 0);
    const lineDiscount = lineTotals.reduce((sum, line) => sum + line.discount, 0);
    const subtotal = gross - lineDiscount;
    const invoiceDiscount = Math.min(subtotal, Math.max(0, amount(form.discount_amount)));
    const tax = lineTotals.reduce((sum, line) => sum + line.tax, 0);
    return {
        gross,
        lineDiscount,
        subtotal,
        invoiceDiscount,
        tax,
        total: subtotal - invoiceDiscount + tax
    };
}

export function buildSalesInvoicePayload(form: SalesInvoiceFormState) {
    // Filter out empty spreadsheet rows so the user can leave rows blank
    const activeLines = form.lines.filter(l => Boolean(l.product_id) && amount(l.quantity) > 0);

    return {
        customer_id: Number(form.customer_id),
        branch_id: Number(form.branch_id),
        date: form.date,
        notes: form.notes.trim() || undefined,
        discount_amount: amount(form.discount_amount),
        lines: activeLines.map(line => ({
            product_id: Number(line.product_id),
            quantity: amount(line.quantity),
            unit_price: amount(line.unit_price),
            tax_amount: amount(line.tax_amount),
            discount_rate: amount(line.discount_rate)
        }))
    };
}
