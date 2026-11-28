import type { PrintTemplate } from '../types/printing';

export type TemplateType = 'RECEIPT' | 'KOT' | 'Z_REPORT';
export type TemplatePresetKey = 'RECEIPT_80' | 'RECEIPT_58' | 'KITCHEN' | 'Z_REPORT' | 'CUSTOM';
export type PaperWidth = 58 | 80;

export type PrintTemplatePayload = Pick<
    PrintTemplate,
    | 'name' | 'type' | 'content' | 'restaurant_name' | 'receipt_header'
    | 'receipt_phone' | 'receipt_address' | 'receipt_footer' | 'paper_width'
    | 'show_phone' | 'show_address' | 'show_zero_tax' | 'show_zero_service'
    | 'is_default' | 'is_active'
>;

export const RECEIPT_80_PRESET = `<section dir="rtl" style="box-sizing:border-box;width:72mm;max-width:100%;margin:0 auto;padding:0 1mm;color:#000;background:#fff;font-family:Tahoma,Arial,sans-serif;font-size:9.5pt;line-height:1.35;">
{{receipt_identity_block}}
<div style="border-top:0.45mm solid #000;margin:1.8mm 0 1.3mm;"></div>
<div style="text-align:center;font-size:12pt;font-weight:800;">إيصال بيع</div>
{{receipt_meta_block}}
<div style="border-top:0.25mm dashed #000;margin:1.5mm 0;"></div>
{{receipt_items_80}}
<div style="border-top:0.25mm dashed #000;margin:1.5mm 0 1mm;"></div>
{{receipt_totals_block}}
{{receipt_payment_block}}
{{receipt_order_notes_block}}
<div style="border-top:0.45mm solid #000;margin:1.7mm 0 1.2mm;"></div>
{{receipt_footer_block}}
</section>`;

export const RECEIPT_58_PRESET = `<section dir="rtl" style="box-sizing:border-box;width:48mm;max-width:100%;margin:0 auto;padding:0 0.6mm;color:#000;background:#fff;font-family:Tahoma,Arial,sans-serif;font-size:8.4pt;line-height:1.3;">
{{receipt_identity_block}}
<div style="border-top:0.4mm solid #000;margin:1.3mm 0 1mm;"></div>
<div style="text-align:center;font-size:10.5pt;font-weight:800;">إيصال بيع</div>
{{receipt_meta_block}}
<div style="border-top:0.25mm dashed #000;margin:1.1mm 0;"></div>
{{receipt_items_58}}
<div style="border-top:0.25mm dashed #000;margin:1.1mm 0 0.8mm;"></div>
{{receipt_totals_block}}
{{receipt_payment_block}}
{{receipt_order_notes_block}}
<div style="border-top:0.4mm solid #000;margin:1.3mm 0 1mm;"></div>
{{receipt_footer_block}}
</section>`;

export const KITCHEN_PRESET = `<section dir="rtl" style="box-sizing:border-box;width:72mm;max-width:100%;margin:0 auto;padding:0 0.8mm;color:#000;background:#fff;font-family:Tahoma,Arial,sans-serif;font-size:10pt;line-height:1.35;">
{{kot_header_block}}
{{kitchen_section_block}}
<div style="border-top:0.55mm solid #000;margin:1.4mm 0 1mm;"></div>
{{kot_meta_block}}
<div style="border-top:0.3mm dashed #000;margin:1.3mm 0;"></div>
{{kitchen_items_compact}}
{{shared_sections_block}}
{{kot_order_notes_block}}
<div style="border-top:0.55mm solid #000;margin-top:1.5mm;"></div>
</section>`;

export const Z_REPORT_PRESET = `تقرير الإغلاق اليومي Z
{{branch_name}}
================================
رقم الجلسة: {{session_id}}
الموظف: {{cashier}}
الافتتاح: {{start_time}}
الإغلاق: {{end_time}}
--------------------------------
عدد الطلبات: {{orders_count}}
إجمالي المبيعات: {{total_sales}} {{currency_code}}
النقد عند الإغلاق: {{closing_cash}} {{currency_code}}
================================`;

export interface TemplatePreset {
    key: TemplatePresetKey;
    type: TemplateType;
    label: string;
    paperWidth: PaperWidth | null;
    content: string | null;
}

export const TEMPLATE_PRESETS: readonly TemplatePreset[] = [
    { key: 'RECEIPT_80', type: 'RECEIPT', label: 'إيصال 80 مم', paperWidth: 80, content: RECEIPT_80_PRESET },
    { key: 'RECEIPT_58', type: 'RECEIPT', label: 'إيصال 58 مم', paperWidth: 58, content: RECEIPT_58_PRESET },
    { key: 'KITCHEN', type: 'KOT', label: 'مطبخ', paperWidth: null, content: KITCHEN_PRESET },
    { key: 'Z_REPORT', type: 'Z_REPORT', label: 'تقرير Z', paperWidth: null, content: Z_REPORT_PRESET }
];

export const presetsForType = (type: TemplateType): TemplatePreset[] => [
    ...TEMPLATE_PRESETS.filter(preset => preset.type === type),
    { key: 'CUSTOM', type, label: 'مخصص', paperWidth: null, content: null }
];

export const inferPreset = (template: Partial<PrintTemplate>): TemplatePresetKey => {
    if (template.system_key?.includes('receipt.thermal.58') || template.content === RECEIPT_58_PRESET) return 'RECEIPT_58';
    if (template.system_key?.includes('receipt.thermal.80') || template.content === RECEIPT_80_PRESET) return 'RECEIPT_80';
    if (template.system_key?.includes('kot.thermal') || template.content === KITCHEN_PRESET) return 'KITCHEN';
    if (template.type === 'Z_REPORT' && template.content === Z_REPORT_PRESET) return 'Z_REPORT';
    return 'CUSTOM';
};

export interface PlaceholderField { key: string; label: string; types: TemplateType[]; }
export interface PlaceholderGroup { id: string; label: string; fields: PlaceholderField[]; }
const field = (key: string, label: string, types: TemplateType[]): PlaceholderField => ({ key, label, types });

export const PLACEHOLDER_GROUPS: readonly PlaceholderGroup[] = [
    { id: 'header', label: 'رأس الإيصال', fields: [
        field('receipt_identity_block', 'رأس الإيصال المنسق', ['RECEIPT']), field('restaurant_name', 'اسم المطعم', ['RECEIPT', 'KOT']),
        field('receipt_header', 'عبارة الترحيب', ['RECEIPT']), field('branch_name', 'اسم الفرع', ['RECEIPT', 'KOT', 'Z_REPORT']),
        field('receipt_phone', 'الهاتف', ['RECEIPT']), field('receipt_address', 'العنوان', ['RECEIPT']), field('kot_header_block', 'رأس المطبخ المنسق', ['KOT'])
    ] },
    { id: 'invoice', label: 'الفاتورة والطلب', fields: [
        field('receipt_meta_block', 'بيانات الفاتورة المنسقة', ['RECEIPT']), field('kot_meta_block', 'بيانات طلب المطبخ', ['KOT']),
        field('order_number', 'رقم الطلب', ['RECEIPT', 'KOT']), field('created_at', 'التاريخ والوقت', ['RECEIPT', 'KOT']),
        field('order_date', 'التاريخ', ['RECEIPT', 'KOT']), field('order_time', 'الوقت', ['RECEIPT', 'KOT']),
        field('cashier', 'الكاشير', ['RECEIPT', 'KOT', 'Z_REPORT']), field('order_type', 'نوع الطلب', ['RECEIPT', 'KOT']),
        field('table_number', 'الطاولة', ['RECEIPT', 'KOT']), field('delivery_address', 'عنوان التوصيل', ['RECEIPT', 'KOT']),
        field('customer_name', 'اسم الزبون', ['RECEIPT', 'KOT']), field('customer_phone', 'هاتف الزبون', ['RECEIPT', 'KOT']),
        field('kitchen_section_block', 'قسم المطبخ', ['KOT'])
    ] },
    { id: 'items', label: 'الأصناف', fields: [
        field('receipt_items_80', 'أصناف الإيصال 80 مم', ['RECEIPT']), field('receipt_items_58', 'أصناف الإيصال 58 مم', ['RECEIPT']),
        field('receipt_items_table', 'جدول أصناف قديم', ['RECEIPT']), field('receipt_items', 'أصناف نصية', ['RECEIPT']),
        field('kitchen_items_compact', 'أصناف المطبخ المنسقة', ['KOT']), field('kitchen_items', 'أصناف المطبخ النصية', ['KOT']),
        field('shared_sections_block', 'الأقسام المشتركة', ['KOT']), field('kot_order_notes_block', 'ملاحظات الطلب', ['KOT']),
        field('receipt_order_notes_block', 'ملاحظات الطلب بالكامل', ['RECEIPT']),
        field('notes', 'ملاحظات نصية', ['RECEIPT', 'KOT']), field('items', 'الأصناف (توافق قديم)', ['RECEIPT', 'KOT'])
    ] },
    { id: 'payments', label: 'المدفوعات', fields: [
        field('receipt_totals_block', 'الإجماليات المنسقة', ['RECEIPT']), field('subtotal', 'المجموع الفرعي', ['RECEIPT']),
        field('discount', 'الخصم', ['RECEIPT']), field('service_charge', 'الخدمة', ['RECEIPT']), field('tax', 'الضريبة', ['RECEIPT']),
        field('tips', 'الإكرامية', ['RECEIPT']), field('total', 'الإجمالي النهائي', ['RECEIPT']),
        field('currency_code', 'العملة', ['RECEIPT', 'Z_REPORT']), field('receipt_payment_block', 'بيانات الدفع المنسقة', ['RECEIPT']),
        field('payment_status', 'حالة الدفع', ['RECEIPT']), field('payment_method', 'طريقة الدفع', ['RECEIPT'])
    ] },
    { id: 'footer', label: 'التذييل والتقرير', fields: [
        field('receipt_footer_block', 'تذييل الإيصال المنسق', ['RECEIPT']), field('footer_message', 'نص الشكر', ['RECEIPT']),
        field('session_id', 'رقم الجلسة', ['Z_REPORT']), field('start_time', 'بداية الجلسة', ['Z_REPORT']),
        field('end_time', 'نهاية الجلسة', ['Z_REPORT']), field('orders_count', 'عدد الطلبات', ['Z_REPORT']),
        field('total_sales', 'إجمالي المبيعات', ['Z_REPORT']), field('closing_cash', 'نقد الإغلاق', ['Z_REPORT'])
    ] }
];

const escapeHtml = (value: unknown): string => String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const money = (value: number): string => Math.round(value).toLocaleString('en-US');

export const buildRealisticSamplePayload = (type: TemplateType, options: { emptyOptionalFields?: boolean } = {}): Record<string, unknown> => {
    const empty = Boolean(options.emptyOptionalFields);
    if (type === 'Z_REPORT') return {
        branch_name: 'فرع دمشق الرئيسي', session_id: 'SESSION-2026-0098', cashier: 'أحمد الخطيب',
        start_time: '2026-09-24 08:00', end_time: '2026-09-24 23:45', orders_count: '284',
        total_sales: '18,725,000', closing_cash: '12,450,000', currency_code: 'ل.س'
    };
    const items = Array.from({ length: 20 }, (_, index) => {
        if (index === 0) return { name: 'وجبة شاورما عربية كبيرة جداً مع إضافات خاصة', quantity: 1.5, price: 1_250_000, note: 'بدون ثوم + صوص' };
        if (index === 1) return { name: 'بطاطا مقلية عائلية', quantity: 2, price: 75_000, note: '' };
        return { name: `صنف اختبار حراري رقم ${index + 1}`, quantity: 1, price: 15_000 + index * 1_250, note: index % 5 === 0 ? 'تغليف منفصل' : '' };
    });
    const receiptItems = items.map(item => {
        const note = item.note ? `<div style="margin-top:0.6mm;font-size:8pt;font-weight:700;">ملاحظة: ${escapeHtml(item.note)}</div>` : '';
        return `<article style="box-sizing:border-box;border:0.25mm solid #000;padding:1mm;margin:0 0 1mm;break-inside:avoid;page-break-inside:avoid;overflow-wrap:anywhere;"><div style="font-weight:800;unicode-bidi:plaintext;">${escapeHtml(item.name)}</div><div dir="ltr" style="display:flex;flex-wrap:wrap;justify-content:space-between;gap:0.6mm 1mm;margin-top:0.6mm;unicode-bidi:isolate;"><span>${item.quantity} × ${money(item.price)}</span><strong>${money(item.quantity * item.price)} ل.س</strong></div>${note}</article>`;
    }).join('');
    const kitchenItems = items.map(item => {
        const note = item.note ? `<div style="margin-top:0.7mm;border-top:0.2mm dashed #000;padding-top:0.5mm;font-weight:800;white-space:pre-wrap;overflow-wrap:anywhere;">ملاحظة: ${escapeHtml(item.note)}</div>` : '';
        return `<article style="box-sizing:border-box;border:0.3mm solid #000;padding:1.2mm;margin:0 0 1.2mm;break-inside:avoid;page-break-inside:avoid;"><div style="display:flex;align-items:flex-start;gap:1mm;"><bdi dir="ltr" style="min-width:8mm;font-size:12pt;font-weight:900;">${item.quantity} ×</bdi><strong style="flex:1;font-size:11pt;overflow-wrap:anywhere;unicode-bidi:plaintext;">${escapeHtml(item.name)}</strong></div>${note}</article>`;
    }).join('');
    return {
        restaurant_name: 'مطعم الياسمين الدمشقي', branch_name: 'فرع دمشق الرئيسي', receipt_header: 'أهلاً وسهلاً بكم',
        receipt_phone: empty ? '' : '011-555-1234', receipt_address: empty ? '' : 'دمشق - ساحة المحافظة',
        footer_message: 'شكراً لزيارتكم — نتمنى لكم وجبة شهية', order_number: 'ORD-2026-987654', created_at: '2026-09-24 20:47',
        order_date: '2026-09-24', order_time: '20:47', cashier: 'أحمد الخطيب', order_type: 'توصيل', table_number: empty ? '' : 'T-12',
        delivery_address: empty ? '' : 'دمشق - المزة - شارع الجلاء', customer_name: 'طه العلي', customer_phone: '0999-123-456',
        items: items.map(item => `${item.quantity} × ${item.name}${item.note ? ` — ${item.note}` : ''}`).join('\n'),
        receipt_items: items.map(item => `${item.quantity} × ${item.name}`).join('\n'), receipt_items_80: receiptItems, receipt_items_58: receiptItems,
        kitchen_items: items.map(item => `${item.quantity} × ${item.name}${item.note ? `\n  ${item.note}` : ''}`).join('\n'), kitchen_items_compact: kitchenItems,
        subtotal: '4,825,000', discount: '125,000', service_charge: empty ? '0' : '50,000', tax: empty ? '0' : '75,000', tips: '25,000',
        total: '4,850,000', currency_code: 'ل.س', payment_status: 'مدفوع', payment_method: 'نقدي', kitchen_section: 'قسم الشاورما',
        notes: 'التسليم سريعاً — Order priority HIGH',
        receipt_order_notes_block: '<div style="border-top:0.25mm dashed #000;margin-top:1.2mm;padding-top:0.8mm;"><strong>ملاحظات الطلب:</strong><div style="white-space:pre-wrap;overflow-wrap:anywhere;unicode-bidi:plaintext;">بدون بصل للطلب بالكامل — Order priority HIGH</div></div>',
        kitchen_section_block: '<div style="text-align:center;font-size:12pt;font-weight:900;">قسم الشاورما</div>',
        shared_sections_block: '<div style="border:0.3mm dashed #000;padding:1mm;margin-top:1mm;font-weight:800;">مشترك مع: قسم البروستد</div>',
        kot_header_block: '<div style="text-align:center;font-size:15pt;font-weight:900;">تذكرة المطبخ</div><div style="text-align:center;font-weight:700;">مطعم الياسمين الدمشقي — فرع دمشق الرئيسي</div>',
        kot_meta_block: '<div style="display:flex;justify-content:space-between;"><span>رقم الطلب:</span><bdi dir="ltr">ORD-2026-987654</bdi></div><div style="display:flex;justify-content:space-between;"><span>الوقت:</span><bdi dir="ltr">20:47</bdi></div><div>نوع الطلب: توصيل</div><div>الطاولة: T-12</div>',
        kot_order_notes_block: '<div style="border-top:0.3mm dashed #000;margin-top:1.5mm;padding-top:1mm;"><strong>ملاحظات الطلب:</strong><div style="white-space:pre-wrap;overflow-wrap:anywhere;unicode-bidi:plaintext;">التسليم سريعاً — Order priority HIGH</div></div>'
    };
};

const allKnownFields = new Set(PLACEHOLDER_GROUPS.flatMap(group => group.fields.map(item => item.key)));

export const validateTemplateMarkup = (content: string, type: TemplateType, paperWidth: PaperWidth): string[] => {
    const errors: string[] = [];
    const blocked: Array<[RegExp, string]> = [
        [/<\s*\/?\s*(?:script|iframe|object|embed|applet|meta|base|form)\b/i, 'لا يسمح باستخدام وسوم تنفيذية مثل script أو iframe.'],
        [/\son[a-z]+\s*=/i, 'لا يسمح بمعالجات JavaScript مثل onerror أو onclick.'],
        [/(?:javascript|vbscript)\s*:/i, 'لا يسمح بروابط JavaScript داخل القالب.'],
        [/data\s*:\s*text\/html/i, 'لا يسمح بإدراج HTML عبر data URL.'],
        [/(?:expression\s*\(|@import\b|behavior\s*:|-moz-binding\s*:)/i, 'يتضمن القالب تعليمة CSS غير آمنة.']
    ];
    blocked.forEach(([pattern, message]) => { if (pattern.test(content)) errors.push(message); });
    const matches = [...content.matchAll(/\{\{\s*([\w.]+)\s*\}\}/g)];
    const used = new Set(matches.map(match => match[1]));
    const withoutValid = content.replace(/\{\{\s*[\w.]+\s*\}\}/g, '');
    if (withoutValid.includes('{{') || withoutValid.includes('}}')) errors.push('يوجد حقل غير مكتمل. استخدم الصيغة {{اسم_الحقل}} كاملة.');
    used.forEach(key => { if (!allKnownFields.has(key)) errors.push(`الحقل {{${key}}} غير معروف. هل تقصد حقلاً من القائمة الجاهزة؟`); });
    if (type === 'RECEIPT') {
        if (!used.has('receipt_totals_block') && !used.has('total')) errors.push('يجب إظهار الإجمالي النهائي في الإيصال.');
        if (![...used].some(key => ['receipt_items_80', 'receipt_items_58', 'receipt_items', 'receipt_items_table', 'items'].includes(key))) errors.push('يجب إضافة حقل الأصناف إلى الإيصال.');
        if (paperWidth === 58 && (/<\s*table\b/i.test(content) || used.has('receipt_items_table'))) errors.push('قالب 58 مم لا يقبل جدول الأصناف ذي الأعمدة الأربعة. استخدم «أصناف الإيصال 58 مم».');
    }
    if (type === 'KOT') {
        if (![...used].some(key => ['kitchen_items_compact', 'kitchen_items', 'items'].includes(key))) errors.push('يجب إضافة أصناف المطبخ إلى التذكرة.');
        if ([...used].some(key => ['subtotal', 'discount', 'service_charge', 'tax', 'tips', 'total', 'payment_status', 'payment_method', 'receipt_totals_block', 'receipt_payment_block'].includes(key))) errors.push('تذكرة المطبخ لا يجوز أن تعرض أسعاراً أو خصومات أو بيانات دفع.');
    }
    return [...new Set(errors)];
};

export const buildPreviewDocument = (html: string, printableWidthMm: number): string => `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:"><style>@page{size:${printableWidthMm}mm auto;margin:0}html,body{margin:0;padding:0;width:${printableWidthMm}mm;min-height:1px;background:#fff;color:#000}body{box-sizing:border-box;overflow:visible;font-family:Tahoma,Arial,sans-serif}*{box-sizing:border-box}img{max-width:100%;height:auto}</style></head><body>${html}</body></html>`;

/** Keep read-only database fields out of the strict printing API contract. */
export const toPrintTemplatePayload = (template: PrintTemplate): PrintTemplatePayload => ({
    name: template.name.trim(), type: template.type, content: template.content,
    restaurant_name: template.restaurant_name ?? null, receipt_header: template.receipt_header ?? null,
    receipt_phone: template.receipt_phone ?? null, receipt_address: template.receipt_address ?? null,
    receipt_footer: template.receipt_footer ?? null, paper_width: template.paper_width ?? null,
    show_phone: template.show_phone ?? 1, show_address: template.show_address ?? 1,
    show_zero_tax: template.show_zero_tax ?? 0, show_zero_service: template.show_zero_service ?? 0,
    is_default: template.is_default ?? 0, is_active: template.is_active ?? 1
});
