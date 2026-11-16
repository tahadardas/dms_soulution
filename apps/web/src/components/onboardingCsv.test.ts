import { describe, expect, it } from 'vitest';
import { buildProductImportPreview, parseDelimitedRows } from './onboardingCsv';

describe('onboarding CSV import', () => {
    it('parses UTF-8 BOM, quoted commas, escaped quotes, and multiline Arabic fields', () => {
        const csv = '\uFEFFالاسم,التصنيف,السعر,الوحدة,التكلفة,الرصيد الافتتاحي\r\n"شاورما, دجاج","وجبات\nسريعة","1,250",قطعة,900,10\r\n"برغر ""دبل""",برغر,2500,قطعة,1500,5';
        const preview = buildProductImportPreview(csv, 'SYP');
        expect(preview.errors).toEqual([]);
        expect(preview.products).toHaveLength(2);
        expect(preview.products[0]).toMatchObject({ name: 'شاورما, دجاج', category: 'وجبات\nسريعة', price: '1250' });
        expect(preview.products[1].name).toBe('برغر "دبل"');
    });

    it('detects Arabic comma delimiter and Arabic digits', () => {
        const preview = buildProductImportPreview('الاسم،السعر،الوحدة\nفروج مشوي،١٢٥٠٠،وجبة');
        expect(preview.delimiter).toBe('،');
        expect(preview.errors).toEqual([]);
        expect(preview.products[0]).toMatchObject({ name: 'فروج مشوي', price: '12500', unit: 'وجبة' });
    });

    it('rejects malformed column counts and invalid or negative amounts per row', () => {
        const preview = buildProductImportPreview('name,price,unit\nValid,100,pcs\nBroken,100\nNegative,-5,pcs\nText,abc,pcs');
        expect(preview.products.map(product => product.name)).toEqual(['Valid']);
        expect(preview.errors).toEqual([
            { row: 3, message: 'عدد الأعمدة 2 لا يطابق العناوين 3' },
            { row: 4, message: 'السعر ليس رقمًا صالحًا' },
            { row: 5, message: 'السعر ليس رقمًا صالحًا' }
        ]);
    });

    it('reports an unterminated quote instead of silently producing a product', () => {
        const parsed = parseDelimitedRows('name,price\n"صنف طويل,100');
        expect(parsed.errors).toEqual([{ row: 2, message: 'علامة اقتباس غير مغلقة' }]);
    });
});
