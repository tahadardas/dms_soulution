import { describe, expect, it } from 'vitest';
import {
    normalizeArabicDigitsText,
    parseExcelTsvPaste,
    parseLocalizedNumberStrict,
    validateNumericDomain
} from './invoiceGridUtils';

describe('invoiceGridUtils (FIN-03)', () => {
    it('parses Arabic-Indic, Eastern Arabic, decimal and strict grouping formats per specification table', () => {
        expect(normalizeArabicDigitsText('١٢٣٫٤٥')).toBe('123٫45');
        expect(normalizeArabicDigitsText('۴۵۰٬۰۰۰')).toBe('450٬000');

        expect(parseLocalizedNumberStrict('١٥٠٠')).toMatchObject({ status: 'VALID', value: 1500 });
        expect(parseLocalizedNumberStrict('۱۵۰۰')).toMatchObject({ status: 'VALID', value: 1500 });
        expect(parseLocalizedNumberStrict('١٢٫٥')).toMatchObject({ status: 'VALID', value: 12.5 });
        expect(parseLocalizedNumberStrict('٤٥٠٬٠٠٠')).toMatchObject({ status: 'VALID', value: 450000 });
        expect(parseLocalizedNumberStrict('1500.25')).toMatchObject({ status: 'VALID', value: 1500.25 });

        // 1,500 is ambiguous under auto because it could be 1.5 (European) or 1500 (thousands)
        expect(parseLocalizedNumberStrict('1,500', { locale: 'auto' }).status).toBe('AMBIGUOUS');
        expect(parseLocalizedNumberStrict('1,500', { locale: 'en' })).toMatchObject({ status: 'VALID', value: 1500 });

        // Multi-group comma requires exact 3-digit thousands grouping
        expect(parseLocalizedNumberStrict('1,500,000')).toMatchObject({ status: 'VALID', value: 1500000 });
        expect(parseLocalizedNumberStrict('1,50,000').status).toBe('INVALID');

        // 1.500,25 valid under explicit de locale, ambiguous under auto
        expect(parseLocalizedNumberStrict('1.500,25', { locale: 'de' })).toMatchObject({ status: 'VALID', value: 1500.25 });
        expect(parseLocalizedNumberStrict('1.500,25', { locale: 'auto' }).status).toBe('AMBIGUOUS');

        // Rejects malformed / non-finite / scientific / partial strings
        expect(parseLocalizedNumberStrict('500abc').status).toBe('INVALID');
        expect(parseLocalizedNumberStrict('Infinity').status).toBe('INVALID');
        expect(parseLocalizedNumberStrict('NaN').status).toBe('INVALID');
        expect(parseLocalizedNumberStrict('1e6').status).toBe('INVALID');
        expect(parseLocalizedNumberStrict('1 500').status).toBe('INVALID');
        expect(parseLocalizedNumberStrict('   ').status).toBe('EMPTY');
        expect(parseLocalizedNumberStrict('-25', { allowNegative: false }).status).toBe('INVALID');
        expect(parseLocalizedNumberStrict('-25', { allowNegative: true })).toMatchObject({ status: 'VALID', value: -25 });
    });

    it('property check: normalized integer & decimal round-trips cleanly without coercion', () => {
        let seed = 421337;
        const nextRand = () => {
            seed = (seed * 1664525 + 1013904223) >>> 0;
            return seed / 4294967296;
        };
        const toArabicDigits = (s: string) => s.replace(/[0-9.]/g, ch => (ch === '.' ? '٫' : '٠١٢٣٤٥٦٧٨٩'[Number(ch)]));

        for (let i = 0; i < 200; i += 1) {
            const whole = Math.floor(nextRand() * 500000);
            const frac = Math.floor(nextRand() * 1000);
            const ascii = frac > 0 ? `${whole}.${String(frac).padStart(3, '0')}` : `${whole}`;
            const arabic = toArabicDigits(ascii);
            const res = parseLocalizedNumberStrict(arabic, { locale: 'ar' });
            expect(res.status).toBe('VALID');
            if (res.status === 'VALID') {
                expect(res.value).toBeCloseTo(Number(ascii), 6);
            }
        }
    });

    it('parses valid Excel TSV rows and reports cell-level errors instead of coercing invalid numbers to 0 or 1', () => {
        const pasted = 'SKU-101\t٣\t١٥٠٠\t5\tملاحظة 1\nBurger-01\t2\t2500\t0\t\nBadRow\t5abc\t1,500\t120\tCheck';
        const result = parseExcelTsvPaste(pasted, { locale: 'auto' });

        expect(result.truncated).toBe(false);
        expect(result.rows).toHaveLength(3);
        expect(result.rows[0]).toMatchObject({
            rowNumber: 1,
            query: 'SKU-101',
            quantity: 3,
            unitPrice: 1500,
            discountRate: 5,
            notes: 'ملاحظة 1',
            issues: []
        });
        expect(result.rows[1]).toMatchObject({
            rowNumber: 2,
            query: 'Burger-01',
            quantity: 2,
            unitPrice: 2500,
            discountRate: 0,
            issues: []
        });

        // Third row must report exact column issues without silently inventing numeric values
        expect(result.rows[2].quantity).toBeUndefined();
        expect(result.rows[2].unitPrice).toBeUndefined();
        expect(result.rows[2].discountRate).toBeUndefined();
        expect(result.errors.map(e => `${e.rowNumber}:${e.column}:${e.status}`)).toEqual([
            '3:quantity:INVALID',
            '3:unitPrice:AMBIGUOUS',
            '3:discountRate:INVALID'
        ]);
    });
});

describe('1.4.26 FIX-09: numeric domain', () => {
    it('rejects values the document cannot hold exactly instead of rounding them', () => {
        expect(validateNumericDomain('9007199254740993', 'amount')).not.toBeNull();
        expect(validateNumericDomain('1234567890.1234567', 'price')).not.toBeNull();
        expect(validateNumericDomain('1.23456', 'quantity')).not.toBeNull();
        expect(validateNumericDomain('100.001', 'percent')).not.toBeNull();
        expect(validateNumericDomain('100.5', 'percent')).not.toBeNull();
        expect(validateNumericDomain('1.234500', 'quantity')).toBeNull();
        expect(validateNumericDomain('450000', 'price')).toBeNull();
        expect(validateNumericDomain('100', 'percent')).toBeNull();
    });
});
