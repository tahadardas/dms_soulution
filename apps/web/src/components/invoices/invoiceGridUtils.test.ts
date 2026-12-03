import { describe, expect, it } from 'vitest';
import {
    normalizeArabicDigitsText,
    parseExcelTsvPaste,
    parseLocalizedNumber
} from './invoiceGridUtils';

describe('invoiceGridUtils', () => {
    it('normalizes Arabic-Indic and Eastern Arabic numerals and decimal separators', () => {
        expect(normalizeArabicDigitsText('١٢٣٫٤٥')).toBe('123.45');
        expect(normalizeArabicDigitsText('۴۵۰٬۰۰۰')).toBe('450000');
        expect(parseLocalizedNumber('٢٥٫٧٥')).toBe(25.75);
        expect(parseLocalizedNumber('')).toBe(0);
    });

    it('parses multi-row Excel TSV clipboard payloads accurately', () => {
        const pasted = 'SKU-101\t٣\t١٥٠٠\t5\tملاحظة 1\nBurger-01\t2\t2500\t0\t';
        const rows = parseExcelTsvPaste(pasted);
        expect(rows).toEqual([
            {
                query: 'SKU-101',
                quantity: 3,
                unitPrice: 1500,
                discountRate: 5,
                notes: 'ملاحظة 1'
            },
            {
                query: 'Burger-01',
                quantity: 2,
                unitPrice: 2500,
                discountRate: 0,
                notes: ''
            }
        ]);
    });
});
