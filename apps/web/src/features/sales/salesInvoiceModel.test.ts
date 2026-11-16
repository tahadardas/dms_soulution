import { describe, expect, it } from 'vitest';
import { buildSalesInvoicePayload, calculateSalesInvoiceTotals, SalesInvoiceFormState } from './salesInvoiceModel';

const form: SalesInvoiceFormState = {
    customer_id: '7',
    branch_id: '2',
    date: '2026-09-26',
    notes: 'فاتورة اختبار',
    discount_amount: 10,
    lines: [
        { key: '1', product_id: '11', quantity: 2, unit_price: 100, tax_amount: 9, discount_rate: 10 },
        { key: '2', product_id: '12', quantity: 1, unit_price: 50, tax_amount: 1, discount_rate: 0 },
        // Empty rows should be safely ignored
        { key: '3', product_id: '', quantity: 0, unit_price: 0, tax_amount: 0, discount_rate: 0 },
        { key: '4', product_id: '', quantity: 0, unit_price: 0, tax_amount: 0, discount_rate: 0 }
    ]
};

describe('sales invoice model', () => {
    it('calculates two lines, line discount, invoice discount and tax without mixing pre-tax and final totals while ignoring blank rows', () => {
        expect(calculateSalesInvoiceTotals(form)).toEqual({
            gross: 250,
            lineDiscount: 20,
            subtotal: 230,
            invoiceDiscount: 10,
            tax: 10,
            total: 230
        });
    });

    it('builds the server contract, filters out empty rows, and never sends an editable invoice number', () => {
        const payload = buildSalesInvoicePayload(form);
        expect(payload.customer_id).toBe(7);
        expect(payload.lines).toHaveLength(2);
        expect(payload).not.toHaveProperty('invoice_number');
    });
});
