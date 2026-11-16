import { z } from 'zod';

export const POSLayoutWidgetTypeEnum = z.enum([
    'POS_TOP_BAR',
    'POS_STATUS_BAR',
    'PRODUCT_GRID',
    'CATEGORY_BAR',
    'SEARCH_BOX',
    'CART_PANEL',
    'PAYMENT_ACTIONS',
    'QUICK_ACTIONS',
    'TABLE_SELECTOR',
    'DELIVERY_PANEL',
    'CUSTOMER_SELECTOR',
    'DISCOUNT_COUPON_PANEL',
    'ORDER_NOTES',
    'LAST_ORDER_PANEL',
    'PENDING_SYNC_STATUS',
    'PENDING_DELIVERY_PANEL',
    'KITCHEN_PRINT_ACTIONS',
    'SESSION_SUMMARY'
]);
export type POSLayoutWidgetType = z.infer<typeof POSLayoutWidgetTypeEnum>;

export const REQUIRED_WIDGET_TYPES: POSLayoutWidgetType[] = [
    'POS_TOP_BAR',
    'PRODUCT_GRID',
    'CART_PANEL',
    'PAYMENT_ACTIONS',
    'PENDING_SYNC_STATUS'
];

export const LOCKED_WIDGET_TYPES: POSLayoutWidgetType[] = [
    'POS_TOP_BAR',
    'PAYMENT_ACTIONS',
    'PENDING_SYNC_STATUS'
];

const positiveInt = z.number().int().min(0);

export const POSLayoutWidgetSchema = z.object({
    id: z.string().min(1, 'معرف القطعة مطلوب.'),
    type: POSLayoutWidgetTypeEnum,
    x: positiveInt,
    y: positiveInt,
    w: positiveInt.min(1, 'عرض القطعة يجب أن يكون 1 على الأقل.'),
    h: positiveInt.min(1, 'ارتفاع القطعة يجب أن يكون 1 على الأقل.'),
    locked: z.boolean().default(false),
    required: z.boolean().default(false),
    visible: z.boolean().default(true),
    props: z.record(z.unknown()).optional().default({})
});
export type POSLayoutWidget = z.infer<typeof POSLayoutWidgetSchema>;

export const POSLayoutGridSchema = z.object({
    columns: z.number().int().positive().default(12),
    rowHeight: z.number().int().positive().default(72),
    gap: z.number().int().min(0).default(8),
    breakpoints: z.object({
        desktop: z.number().int().positive().default(1200),
        tablet: z.number().int().positive().default(768)
    }).optional().default({ desktop: 1200, tablet: 768 })
});

export const POSLayoutSchema = z.object({
    version: z.literal(1),
    grid: POSLayoutGridSchema.default({ columns: 12, rowHeight: 72, gap: 8 }),
    widgets: z.array(POSLayoutWidgetSchema).min(1, 'يجب إضافة قطعة واحدة على الأقل.')
}).strict().superRefine((data, ctx) => {
    const widgetIds = new Set<string>();
    for (const widget of data.widgets) {
        if (widgetIds.has(widget.id)) {
            ctx.addIssue({
                code: z.ZodIssueCode.custom,
                path: ['widgets', widget.id],
                message: `معرف القطعة "${widget.id}" مكرر.`
            });
        }
        widgetIds.add(widget.id);
    }

    for (const required of REQUIRED_WIDGET_TYPES) {
        if (!data.widgets.some(w => w.type === required)) {
            ctx.addIssue({
                code: z.ZodIssueCode.custom,
                path: ['widgets'],
                message: `القطعة "${required}" مطلوبة ولا يمكن إزالتها.`
            });
        }
    }

    const cols = data.grid.columns;
    const rowHeight = data.grid.rowHeight;
    for (const widget of data.widgets) {
        if (widget.x + widget.w > cols) {
            ctx.addIssue({
                code: z.ZodIssueCode.custom,
                path: ['widgets', widget.id],
                message: `القطعة "${widget.id}" تتجاوز حدود الشبكة (x:${widget.x} + w:${widget.w} > ${cols}).`
            });
        }
    }

    for (let i = 0; i < data.widgets.length; i++) {
        for (let j = i + 1; j < data.widgets.length; j++) {
            const a = data.widgets[i];
            const b = data.widgets[j];
            if (a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y) {
                ctx.addIssue({
                    code: z.ZodIssueCode.custom,
                    path: ['widgets'],
                    message: `القطعتان "${a.id}" و "${b.id}" متداخلتان.`
                });
            }
        }
    }

    if (data.widgets.some(w => w.type === 'PENDING_SYNC_STATUS' && !w.visible)) {
        ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['widgets'],
            message: 'لا يمكن إخفاء قطعة حالة المزامنة.'
        });
    }
});
export type POSLayout = z.infer<typeof POSLayoutSchema>;

export const ScreenTypeEnum = z.enum(['DESKTOP', 'TOUCH_LARGE', 'TABLET', 'COMPACT']);
export const PosModeEnum = z.enum(['FAST_FOOD', 'RESTAURANT', 'CAFE', 'DELIVERY', 'CUSTOM']);

export const CreatePOSLayoutTemplateSchema = z.object({
    name: z.string().trim().min(1, 'اسم القالب مطلوب.'),
    description: z.string().optional().nullable(),
    layout_json: POSLayoutSchema,
    screen_type: ScreenTypeEnum.default('DESKTOP'),
    mode: PosModeEnum.default('RESTAURANT'),
    is_system: z.boolean().optional().default(false),
    is_active: z.boolean().optional().default(true)
}).strict();

export const UpdatePOSLayoutTemplateSchema = CreatePOSLayoutTemplateSchema.partial().strict().superRefine((data, ctx) => {
    if (data.layout_json === null) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['layout_json'], message: 'لا يمكن مسخ layout_json.' });
    }
});

export const POSStationLayoutSchema = z.object({
    station_id: z.string().min(1, 'معرف المحطة مطلوب.'),
    layout_template_id: z.string().optional().nullable(),
    layout_json: POSLayoutSchema.optional().nullable(),
    is_active: z.boolean().optional().default(true)
}).strict();

export const POSUserLayoutPreferenceSchema = z.object({
    user_id: z.number().int().positive(),
    station_id: z.string().optional().nullable(),
    layout_template_id: z.string().optional().nullable(),
    preferences_json: z.record(z.unknown()).optional().nullable()
}).strict();
