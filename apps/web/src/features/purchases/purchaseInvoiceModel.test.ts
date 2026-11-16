import { describe, expect, it } from 'vitest';
import { buildPurchaseInvoicePayload, calculatePurchaseInvoiceTotals, PurchaseInvoiceFormState } from './purchaseInvoiceModel';

const form: PurchaseInvoiceFormState = {
    supplier_id: '7',
    branch_id: '2',
    invoice_number: '  SUP-2026-44  ',
    date: '2026-09-22',
    notes: ' توريد مواد أولية ',
    discount_amount: 5,
    landed_cost_amount: 8,
    lines: [
        { key: 'a', product_id: '11', quantity: 2, unit_price: 100, tax_amount: 10, discount_rate: 10 },
        { key: 'b', product_id: '12', quantity: 1, unit_price: 50, tax_amount: 2.5, discount_rate: 0 }
    ]
};

describe('purchase invoice model', () => {
    it('calculates gross, discounts, taxes, landed cost, and payable total consistently', () => {
        expect(calculatePurchaseInvoiceTotals(form)).toEqual({
            gross: 250,
            lineDiscount: 20,
            subtotal: 230,
            tax: 12.5,
            invoiceDiscount: 5,
            landedCost: 8,
            payable: 245.5
        });
    });

    it('builds the backend purchase invoice contract with numeric identifiers', () => {
        expect(buildPurchaseInvoicePayload(form)).toEqual({
            supplier_id: 7,
            branch_id: 2,
            invoice_number: 'SUP-2026-44',
            date: '2026-09-22',
            notes: 'توريد مواد أولية',
            discount_amount: 5,
            landed_cost_amount: 8,
            lines: [
                { product_id: 11, quantity: 2, unit_price: 100, tax_amount: 10, discount_rate: 10 },
                { product_id: 12, quantity: 1, unit_price: 50, tax_amount: 2.5, discount_rate: 0 }
            ]
        });
    });
});
