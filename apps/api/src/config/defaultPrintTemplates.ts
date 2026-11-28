export type DefaultPrintTemplateType = 'RECEIPT' | 'KOT' | 'Z_REPORT';

export const PRINT_TEMPLATE_SYSTEM_KEYS = {
    receipt80: 'dms.receipt.thermal.80.v2',
    receipt58: 'dms.receipt.thermal.58.v2',
    kitchenAdaptive: 'dms.kot.thermal.adaptive.v2'
} as const;

export interface DefaultPrintTemplate {
    name: string;
    type: DefaultPrintTemplateType;
    content: string;
    systemKey?: string | null;
    paperWidth?: 58 | 80 | null;
    isDefault?: boolean;
    /** Compatibility-only entries remain available to historical migrations but are not seeded. */
    seed?: boolean;
}

export const LEGACY_SQUARE_RECEIPT_CONTENT = [
    '<div style="text-align:center; direction:rtl; font-family:Tahoma, Arial, sans-serif; font-size:11pt; line-height:1.5;">',
    '<div style="font-weight:bold; font-size:13pt; margin-bottom:4px;">{{restaurant_name}}</div>',
    '<div style="font-size:10pt; color:#333;">{{receipt_header}}</div>',
    '<div style="font-size:9pt;">{{branch_name}}</div>',
    '<div style="font-size:9pt;">{{receipt_address}}</div>',
    '<div style="font-size:9pt;">هاتف: {{receipt_phone}}</div>',
    '<div style="margin:8px 0; border-top:2px solid #000;"></div>',
    '<div style="font-weight:bold; font-size:11pt;">إيصال بيع</div>',
    '<div>رقم الطلب: {{order_number}}</div>',
    '<div>التاريخ: {{created_at}}</div>',
    '<div>الموظف: {{cashier}}</div>',
    '<div>نوع الطلب: {{order_type}}</div>',
    '<div>الطاولة: {{table_number}}</div>',
    '<div style="margin:8px 0; border-top:1px dashed #000;"></div>',
    '<table cellspacing="0" cellpadding="0" style="width:100%; border-collapse:collapse; border-spacing:0; table-layout:fixed; text-align:center; margin:8px 0; font-size:8.5pt; border:2px solid #000; border-radius:0;" dir="rtl">',
    '<colgroup><col style="width:46%;"><col style="width:14%;"><col style="width:20%;"><col style="width:20%;"></colgroup>',
    '<thead><tr style="background:#e5e7eb; font-weight:bold;"><th style="border:1px solid #000; border-radius:0; padding:5px 3px; text-align:center;">الصنف</th><th style="border:1px solid #000; border-radius:0; padding:5px 2px; text-align:center;">الكمية</th><th style="border:1px solid #000; border-radius:0; padding:5px 2px; text-align:center;">السعر</th><th style="border:1px solid #000; border-radius:0; padding:5px 2px; text-align:center;">الإجمالي</th></tr></thead>',
    '<tbody>',
    '{{receipt_items_table}}',
    '</tbody>',
    '</table>',
    '<div style="margin:8px 0; border-top:1px dashed #000;"></div>',
    '<div style="display:flex; justify-content:space-between; padding:2px 0;"><span>المجموع الفرعي:</span><span>{{subtotal}} {{currency_code}}</span></div>',
    '<div style="display:flex; justify-content:space-between; padding:2px 0;"><span>الخصم:</span><span>{{discount}} {{currency_code}}</span></div>',
    '<div style="display:flex; justify-content:space-between; padding:2px 0;"><span>الخدمة:</span><span>{{service_charge}} {{currency_code}}</span></div>',
    '<div style="display:flex; justify-content:space-between; padding:2px 0;"><span>الإكرامية:</span><span>{{tips}} {{currency_code}}</span></div>',
    '<div style="display:flex; justify-content:space-between; padding:4px 0; font-weight:bold; border-top:1px solid #000; margin-top:4px;"><span>الإجمالي:</span><span>{{total}} {{currency_code}}</span></div>',
    '<div style="margin:4px 0;">حالة الدفع: {{payment_status}}</div>',
    '<div style="font-size:9pt; color:#d00; margin:4px 0;">{{payment_notice}}</div>',
    '<div style="margin:8px 0; border-top:2px solid #000;"></div>',
    '<div style="font-size:9pt; margin-top:8px;">{{footer_message}}</div>',
    '</div>'
].join('\n');

export const LEGACY_COORDINATED_KOT_CONTENT = [
    '<div style="direction:rtl; font-family:Tahoma, Arial, sans-serif; font-size:11pt; line-height:1.5;">',
    '<div style="text-align:center; font-weight:bold; font-size:14pt;">تذكرة المطبخ — {{kitchen_section}}</div>',
    '<div style="text-align:center;">{{restaurant_name}} — {{branch_name}}</div>',
    '<div style="margin:7px 0; border-top:2px solid #000;"></div>',
    '<div><strong>الطلب:</strong> #{{order_number}}</div>',
    '<div><strong>الوقت:</strong> {{created_at}}</div>',
    '<div><strong>نوع الطلب:</strong> {{order_type}}</div>',
    '<div><strong>الطاولة:</strong> {{table_number}}</div>',
    '<div><strong>الزبون:</strong> {{customer_name}} — {{customer_phone}}</div>',
    '<table style="width:100%; border-collapse:collapse; margin:8px 0;" dir="rtl">',
    '<thead><tr style="background:#eee;"><th style="border:1px solid #000; padding:5px;">الصنف والإضافات</th><th style="border:1px solid #000; padding:5px; width:22%;">الكمية</th></tr></thead>',
    '<tbody>{{kitchen_items_table}}</tbody>',
    '</table>',
    '<div style="white-space:pre-line; font-weight:bold; border-top:1px dashed #000; padding-top:6px;">{{shared_items_block}}</div>',
    '<div style="margin-top:8px; border-top:1px dashed #000; padding-top:6px;"><strong>ملاحظات الطلب:</strong><br>{{notes}}</div>',
    '<div style="margin-top:8px; border-top:2px solid #000;"></div>',
    '</div>'
].join('\n');

export const RECEIPT_80_CONTENT = [
    '<section dir="rtl" style="box-sizing:border-box; width:72mm; max-width:100%; margin:0 auto; padding:0 1mm; color:#000; background:#fff; font-family:Tahoma,Arial,sans-serif; font-size:9.5pt; line-height:1.35;">',
    '{{receipt_identity_block}}',
    '<div style="border-top:0.45mm solid #000; margin:1.8mm 0 1.3mm;"></div>',
    '<div style="text-align:center; font-size:12pt; font-weight:800;">إيصال بيع</div>',
    '{{receipt_meta_block}}',
    '<div style="border-top:0.25mm dashed #000; margin:1.5mm 0;"></div>',
    '{{receipt_items_80}}',
    '<div style="border-top:0.25mm dashed #000; margin:1.5mm 0 1mm;"></div>',
    '{{receipt_totals_block}}',
    '{{receipt_payment_block}}',
    '{{receipt_order_notes_block}}',
    '<div style="border-top:0.45mm solid #000; margin:1.7mm 0 1.2mm;"></div>',
    '{{receipt_footer_block}}',
    '</section>'
].join('\n');

export const RECEIPT_58_CONTENT = [
    '<section dir="rtl" style="box-sizing:border-box; width:48mm; max-width:100%; margin:0 auto; padding:0 0.6mm; color:#000; background:#fff; font-family:Tahoma,Arial,sans-serif; font-size:8.4pt; line-height:1.3;">',
    '{{receipt_identity_block}}',
    '<div style="border-top:0.4mm solid #000; margin:1.3mm 0 1mm;"></div>',
    '<div style="text-align:center; font-size:10.5pt; font-weight:800;">إيصال بيع</div>',
    '{{receipt_meta_block}}',
    '<div style="border-top:0.25mm dashed #000; margin:1.1mm 0;"></div>',
    '{{receipt_items_58}}',
    '<div style="border-top:0.25mm dashed #000; margin:1.1mm 0 0.8mm;"></div>',
    '{{receipt_totals_block}}',
    '{{receipt_payment_block}}',
    '{{receipt_order_notes_block}}',
    '<div style="border-top:0.4mm solid #000; margin:1.3mm 0 1mm;"></div>',
    '{{receipt_footer_block}}',
    '</section>'
].join('\n');

export const KOT_ADAPTIVE_CONTENT = [
    '<section dir="rtl" style="box-sizing:border-box; width:72mm; max-width:100%; margin:0 auto; padding:0 0.8mm; color:#000; background:#fff; font-family:Tahoma,Arial,sans-serif; font-size:10pt; line-height:1.35;">',
    '{{kot_header_block}}',
    '{{kitchen_section_block}}',
    '<div style="border-top:0.55mm solid #000; margin:1.4mm 0 1mm;"></div>',
    '{{kot_meta_block}}',
    '<div style="border-top:0.3mm dashed #000; margin:1.3mm 0;"></div>',
    '{{kitchen_items_compact}}',
    '{{shared_sections_block}}',
    '{{kot_order_notes_block}}',
    '<div style="border-top:0.55mm solid #000; margin-top:1.5mm;"></div>',
    '</section>'
].join('\n');

export const DEFAULT_PRINT_TEMPLATES: readonly DefaultPrintTemplate[] = [
    {
        name: 'إيصال المبيعات العربي - جدول مربّع',
        type: 'RECEIPT',
        content: LEGACY_SQUARE_RECEIPT_CONTENT,
        seed: false
    },
    {
        name: 'تذكرة المطبخ العربية',
        type: 'KOT',
        content: LEGACY_COORDINATED_KOT_CONTENT,
        seed: false
    },
    {
        name: 'إيصال حراري عربي 80 مم',
        type: 'RECEIPT',
        content: RECEIPT_80_CONTENT,
        systemKey: PRINT_TEMPLATE_SYSTEM_KEYS.receipt80,
        paperWidth: 80,
        isDefault: true
    },
    {
        name: 'إيصال حراري عربي 58 مم',
        type: 'RECEIPT',
        content: RECEIPT_58_CONTENT,
        systemKey: PRINT_TEMPLATE_SYSTEM_KEYS.receipt58,
        paperWidth: 58,
        isDefault: false
    },
    {
        name: 'تذكرة مطبخ حرارية عربية',
        type: 'KOT',
        content: KOT_ADAPTIVE_CONTENT,
        systemKey: PRINT_TEMPLATE_SYSTEM_KEYS.kitchenAdaptive,
        paperWidth: null,
        isDefault: true
    },
    {
        name: 'تقرير الإغلاق Z العربي',
        type: 'Z_REPORT',
        isDefault: true,
        content: [
            'تقرير الإغلاق اليومي Z',
            '{{branch_name}}',
            '================================',
            'رقم الجلسة: {{session_id}}',
            'الموظف: {{cashier}}',
            'الافتتاح: {{start_time}}',
            'الإغلاق: {{end_time}}',
            '--------------------------------',
            'عدد الطلبات: {{orders_count}}',
            'إجمالي المبيعات: {{total_sales}} {{currency_code}}',
            'النقد الافتتاحي: {{opening_cash}} {{currency_code}}',
            'النقد المتوقع: {{expected_cash}} {{currency_code}}',
            'النقد الفعلي: {{actual_cash}} {{currency_code}}',
            'فرق الصندوق: {{cash_difference}} {{currency_code}}',
            '{{cash_difference_reason}}',
            '{{notes}}',
            '================================'
        ].join('\n')
    }
] as const;

export const LEGACY_DEFAULT_PRINT_TEMPLATES = [
    {
        name: 'Default Kitchen Ticket',
        type: 'KOT' as const,
        content: [
            '*** KITCHEN TICKET ***',
            'Order: {{order_number}}',
            'Table: {{table_number}}',
            'Time: {{created_at}}',
            'Branch: {{branch_name}}',
            '',
            '{{items}}',
            '',
            '{{notes}}'
        ].join('\n')
    },
    {
        name: 'Default Receipt',
        type: 'RECEIPT' as const,
        content: [
            '*** RECEIPT ***',
            'Order: {{order_number}}',
            'Time: {{created_at}}',
            'Table: {{table_number}}',
            '',
            '{{items}}',
            '',
            'Total: {{total}}',
            '',
            'Thank you!'
        ].join('\n')
    },
    {
        name: 'Default Z Report',
        type: 'Z_REPORT' as const,
        content: [
            '*** Z REPORT ***',
            'Session: {{session_id}}',
            'Opened: {{start_time}}',
            'Closed: {{end_time}}',
            'Orders: {{orders_count}}',
            'Sales: {{total_sales}}',
            'Opening cash: {{opening_cash}}',
            'Expected cash: {{expected_cash}}',
            'Actual cash: {{actual_cash}}',
            'Cash difference: {{cash_difference}}',
            '{{cash_difference_reason}}',
            '{{notes}}'
        ].join('\n')
    }
] as const;
