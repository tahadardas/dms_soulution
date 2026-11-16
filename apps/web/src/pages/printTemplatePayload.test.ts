import { describe, expect, it } from 'vitest';
import {
    buildRealisticSamplePayload,
    RECEIPT_58_PRESET,
    toPrintTemplatePayload,
    validateTemplateMarkup
} from './printTemplatePayload';

describe('toPrintTemplatePayload', () => {
    it('removes database-managed fields before saving an edited template', () => {
        const payload = toPrintTemplatePayload({
            id: 7,
            name: '  إيصال عربي  ',
            type: 'RECEIPT',
            content: '{{total}}',
            restaurant_name: 'مطعم الياسمين',
            receipt_header: 'أهلاً وسهلاً',
            receipt_phone: '011-0000000',
            receipt_address: 'دمشق',
            receipt_footer: 'شكراً لزيارتكم',
            paper_width: 80,
            show_phone: 1,
            show_address: 1,
            show_zero_tax: 0,
            show_zero_service: 0,
            is_default: 1,
            is_active: 1,
            created_at: '2026-09-16 10:00:00',
            updated_at: '2026-09-16 11:00:00'
        } as any);

        expect(payload).toEqual({
            name: 'إيصال عربي',
            type: 'RECEIPT',
            content: '{{total}}',
            restaurant_name: 'مطعم الياسمين',
            receipt_header: 'أهلاً وسهلاً',
            receipt_phone: '011-0000000',
            receipt_address: 'دمشق',
            receipt_footer: 'شكراً لزيارتكم',
            paper_width: 80,
            show_phone: 1,
            show_address: 1,
            show_zero_tax: 0,
            show_zero_service: 0,
            is_default: 1,
            is_active: 1
        });
        expect(payload).not.toHaveProperty('id');
        expect(payload).not.toHaveProperty('created_at');
        expect(payload).not.toHaveProperty('updated_at');
    });

    it('builds a realistic 20-item Arabic preview without a four-column 58mm table', () => {
        const payload = buildRealisticSamplePayload('RECEIPT');

        expect((String(payload.receipt_items_58).match(/<article/g) || [])).toHaveLength(20);
        expect(String(payload.receipt_items_58)).toContain('وجبة شاورما عربية كبيرة جداً مع إضافات خاصة');
        expect(String(payload.receipt_items_58)).toContain('1.5 × 1,250,000');
        expect(String(payload.receipt_items_58)).toContain('بدون ثوم + صوص');
        expect(RECEIPT_58_PRESET).not.toContain('<table');
        expect(RECEIPT_58_PRESET).not.toContain('receipt_items_table');
        expect(validateTemplateMarkup(RECEIPT_58_PRESET, 'RECEIPT', 58)).toEqual([]);
    });

    it('reports unknown placeholders and blocks executable custom HTML', () => {
        expect(validateTemplateMarkup('{{totla}} {{receipt_items_58}}', 'RECEIPT', 58))
            .toContain('الحقل {{totla}} غير معروف. هل تقصد حقلاً من القائمة الجاهزة؟');
        expect(validateTemplateMarkup('<img src=x onerror="alert(1)">{{total}}{{receipt_items_58}}', 'RECEIPT', 58))
            .toContain('لا يسمح بمعالجات JavaScript مثل onerror أو onclick.');
        expect(validateTemplateMarkup('<iframe src="https://example.com"></iframe>{{total}}{{receipt_items_58}}', 'RECEIPT', 58))
            .toContain('لا يسمح باستخدام وسوم تنفيذية مثل script أو iframe.');
    });

    it('recognizes customer_name and customer_phone as valid placeholders', () => {
        const template = '{{receipt_meta_block}} {{customer_name}} {{customer_phone}} {{delivery_address}} {{receipt_items_80}} {{receipt_totals_block}}';
        expect(validateTemplateMarkup(template, 'RECEIPT', 80)).toEqual([]);
    });

    it('prevents financial fields from being added to kitchen tickets', () => {
        const errors = validateTemplateMarkup('{{kitchen_items_compact}}{{total}}', 'KOT', 80);
        expect(errors).toContain('تذكرة المطبخ لا يجوز أن تعرض أسعاراً أو خصومات أو بيانات دفع.');
    });
});
