import { z } from 'zod';

const requiredFieldMessage = 'هذا الحقل مطلوب.';
const positiveNumberMessage = 'يجب أن تكون القيمة أكبر من صفر.';
const nonNegativeNumberMessage = 'يجب ألا تكون القيمة سالبة.';

const emptyToUndefined = (value: unknown) => {
    if (value === null || value === undefined) return undefined;
    if (typeof value === 'string' && value.trim() === '') return undefined;
    return value;
};

const optionalText = (max = 1000) => z.preprocess((value) => {
    if (value === null || value === undefined) return undefined;
    const text = String(value).trim();
    return text.length > 0 ? text : undefined;
}, z.string().max(max, `يجب ألا يتجاوز النص ${max} حرفاً.`).optional());

const requiredId = (message = requiredFieldMessage) => z.preprocess(
    emptyToUndefined,
    z.union([
        z.string({ required_error: message }).min(1, message),
        z.coerce.number({ required_error: message }).int('يجب أن يكون المعرف رقماً صحيحاً.').positive('يجب أن يكون المعرف أكبر من صفر.')
    ])
);

const requiredPositiveInt = z.preprocess(
    emptyToUndefined,
    z.coerce.number({ required_error: requiredFieldMessage })
        .int('يجب أن يكون الرقم صحيحاً.')
        .positive('يجب أن يكون الرقم أكبر من صفر.')
);

const requiredPositiveNumber = z.preprocess(
    emptyToUndefined,
    z.coerce.number({ required_error: requiredFieldMessage })
        .positive(positiveNumberMessage)
);

const optionalPositiveInt = z.preprocess(
    emptyToUndefined,
    z.coerce.number()
        .int('يجب أن يكون الرقم صحيحاً.')
        .positive('يجب أن يكون الرقم أكبر من صفر.')
        .optional()
);

const optionalNonNegativeNumber = z.preprocess(
    emptyToUndefined,
    z.coerce.number()
        .min(0, nonNegativeNumberMessage)
        .default(0)
);

export const POSSessionStatusEnum = z.enum(['OPEN', 'CLOSED']);
export type POSSessionStatus = z.infer<typeof POSSessionStatusEnum>;

export const POSSessionSchema = z.object({
    id: z.union([z.string(), z.number()]),
    userId: z.number(),
    branchId: z.number().nullable().optional(),
    status: POSSessionStatusEnum,
    openingCash: z.number(),
    closingCash: z.number().optional().nullable(),
    openedAt: z.string().optional(),
    closedAt: z.string().optional().nullable(),
    notes: z.string().optional().nullable()
});
export type POSSession = z.infer<typeof POSSessionSchema>;

export const OpenPOSSessionSchema = z.object({
    userId: z.number(),
    branchId: z.number().nullable().optional(),
    openingCash: z.number(),
    stationId: z.string().optional().nullable()
});
export type OpenPOSSession = z.infer<typeof OpenPOSSessionSchema>;

export const ClosePOSSessionSchema = z.object({
    sessionId: z.union([z.string(), z.number()]),
    closingCash: z.number(),
    notes: z.string().optional().nullable(),
    managerUsername: z.string().optional().nullable(),
    managerPassword: z.string().optional().nullable(),
    reason: z.string().optional().nullable(),
    userId: z.number().optional()
});
export type ClosePOSSession = z.infer<typeof ClosePOSSessionSchema>;

export const OrderStatusEnum = z.enum(['PENDING', 'PAID', 'VOID', 'COMPLETED', 'CANCELLED']);
export type OrderStatus = z.infer<typeof OrderStatusEnum>;

export const PaymentMethodEnum = z.enum(['CASH', 'CARD', 'TRANSFER', 'CREDIT']);
export type PaymentMethod = z.infer<typeof PaymentMethodEnum>;

export const POSOrderTypeEnum = z.enum(['DINE_IN', 'TAKEAWAY', 'DELIVERY', 'PHONE_PICKUP'], {
    required_error: 'نوع الطلب مطلوب.',
    invalid_type_error: 'نوع الطلب غير صحيح.'
});
export type POSOrderType = z.infer<typeof POSOrderTypeEnum>;

export const POSPaymentModeEnum = z.enum(['PAY_NOW', 'PAY_LATER'], {
    required_error: 'طريقة السداد مطلوبة.',
    invalid_type_error: 'طريقة السداد غير صحيحة.'
});
export type POSPaymentMode = z.infer<typeof POSPaymentModeEnum>;

export const POSPaymentMethodEnum = z.enum(['CASH', 'CARD', 'TRANSFER', 'CREDIT'], {
    required_error: 'وسيلة الدفع مطلوبة.',
    invalid_type_error: 'وسيلة الدفع غير صحيحة.'
});
export type POSPaymentMethod = z.infer<typeof POSPaymentMethodEnum>;

export const POSDiscountTypeEnum = z.enum(['PERCENTAGE', 'FIXED'], {
    invalid_type_error: 'نوع الخصم غير صحيح.'
});
export type POSDiscountType = z.infer<typeof POSDiscountTypeEnum>;

export const POSDeliveryCommissionTypeEnum = z.enum(['NONE', 'FIXED_PER_ORDER', 'PERCENT_OF_ORDER', 'MANUAL']);
export type POSDeliveryCommissionType = z.infer<typeof POSDeliveryCommissionTypeEnum>;

// Independent print decision per paper type. RECEIPT policy resolves from
// RECEIPT NONE/ASK/AUTO; KOT policy resolves from KITCHEN NONE/AUTO.
// DEFAULT defers to policy (and to the legacy printNow/printTypes contract).
export const PrintIntentEnum = z.enum(['NONE', 'PRINT', 'DEFAULT']);
export type PrintIntent = z.infer<typeof PrintIntentEnum>;

export const CreatePOSOrderItemSchema = z.object({
    productId: requiredPositiveInt,
    quantity: requiredPositiveNumber,
    note: optionalText(500),
    addons: z.array(z.object({
        addonId: requiredPositiveInt,
        quantity: z.preprocess(
            emptyToUndefined,
            z.coerce.number().positive(positiveNumberMessage).max(100, 'كمية الإضافة كبيرة جداً.').default(1)
        )
    }).strict()).max(50, 'عدد الإضافات على الصنف كبير جداً.').optional()
}).strict();
export type CreatePOSOrderItem = z.infer<typeof CreatePOSOrderItemSchema>;

export const POSCartItemSchema = CreatePOSOrderItemSchema.extend({
    unitPrice: z.coerce.number().optional()
});
export type CreateOrderItem = z.infer<typeof POSCartItemSchema>;

export const CreatePOSOrderSchema = z.object({
    sessionId: requiredId('جلسة البيع مطلوبة.'),
    items: z.array(CreatePOSOrderItemSchema, {
        required_error: 'يجب إضافة صنف واحد على الأقل إلى الطلب.',
        invalid_type_error: 'الأصناف يجب أن تكون قائمة.'
    })
        .min(1, 'يجب إضافة صنف واحد على الأقل إلى الطلب.')
        .max(200, 'عدد الأصناف في الطلب يتجاوز الحد المسموح.'),
    tableId: optionalPositiveInt,
    tableNumber: optionalText(50),
    notes: z.array(z.string().trim().min(1, 'الملاحظة لا يمكن أن تكون فارغة.').max(1000, 'الملاحظة طويلة جداً.')).optional(),
    orderType: POSOrderTypeEnum,
    paymentMode: POSPaymentModeEnum,
    paymentMethod: POSPaymentMethodEnum,
    customerId: optionalPositiveInt,
    customerName: optionalText(120),
    customerPhone: optionalText(40),
    discountAmount: optionalNonNegativeNumber,
    discountType: POSDiscountTypeEnum.default('PERCENTAGE'),
    discountRuleId: optionalPositiveInt,
    serviceCharge: optionalNonNegativeNumber,
    tipsAmount: optionalNonNegativeNumber,
    deliveryPersonName: optionalText(120),
    deliveryPhone: optionalText(40),
    deliveryCourierPhone: optionalText(40),
    deliveryAddress: optionalText(500),
    deliveryNotes: optionalText(1000),
    deliveryCourierId: optionalPositiveInt,
    deliveryCourierOneTime: z.boolean().optional(),
    deliveryCommissionAmount: z.preprocess(
        emptyToUndefined,
        z.coerce.number().min(0, nonNegativeNumberMessage).optional()
    ),
    deliveryCommissionType: POSDeliveryCommissionTypeEnum.optional(),
    // The policy's rate (percent) or fixed amount; deliveryCommissionAmount is the resulting money.
    deliveryCommissionValue: z.preprocess(
        emptyToUndefined,
        z.coerce.number().min(0, nonNegativeNumberMessage).optional()
    ),
    managerUsername: optionalText(120),
    managerPassword: optionalText(200),
    discountReason: optionalText(500),
    couponCode: optionalText(80),
    clientOrderUuid: z.string().uuid('معرف الطلب الموحد غير صحيح.').optional(),
    clientSubmittedAt: z.string().optional(),
    printNow: z.boolean().optional(),
    printTypes: z.array(z.enum(['RECEIPT', 'KOT'])).min(1).max(2).optional(),
    receiptIntent: PrintIntentEnum.optional(),
    kitchenIntent: PrintIntentEnum.optional()
}).strict().superRefine((data, ctx) => {
    if (data.paymentMethod === 'CREDIT' && !data.customerId) {
        ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['customerId'],
            message: 'اختيار العميل مطلوب عند البيع على الحساب.'
        });
    }

    if (data.orderType === 'DELIVERY') {
        if (!data.deliveryAddress) {
            ctx.addIssue({
                code: z.ZodIssueCode.custom,
                path: ['deliveryAddress'],
                message: 'عنوان التوصيل مطلوب لطلبات التوصيل.'
            });
        }
        if (!data.deliveryPhone) {
            ctx.addIssue({
                code: z.ZodIssueCode.custom,
                path: ['deliveryPhone'],
                message: 'رقم هاتف التوصيل مطلوب لطلبات التوصيل.'
            });
        }
        if (!data.deliveryCourierId && !data.deliveryPersonName) {
            ctx.addIssue({
                code: z.ZodIssueCode.custom,
                path: ['deliveryPersonName'],
                message: 'اسم مندوب التوصيل أو اختياره من القائمة مطلوب.'
            });
        }
    }

    if (data.orderType === 'PHONE_PICKUP') {
        if (!data.customerName) {
            ctx.addIssue({
                code: z.ZodIssueCode.custom,
                path: ['customerName'],
                message: 'اسم الزبون مطلوب للطلب الهاتفي.'
            });
        }
        if (!data.customerPhone) {
            ctx.addIssue({
                code: z.ZodIssueCode.custom,
                path: ['customerPhone'],
                message: 'رقم هاتف الزبون مطلوب للطلب الهاتفي.'
            });
        }
        if (data.paymentMode !== 'PAY_LATER') {
            ctx.addIssue({
                code: z.ZodIssueCode.custom,
                path: ['paymentMode'],
                message: 'الطلب الهاتفي يحفظ معلقاً ويُحصّل عند الاستلام.'
            });
        }
    }
});
export type CreatePOSOrder = z.infer<typeof CreatePOSOrderSchema>;

export const POSOrderSchema = CreatePOSOrderSchema;
export type CreateOrder = CreatePOSOrder;
export type POSOrder = CreateOrder;

export const OrderLineSchema = z.object({
    id: z.number(),
    orderId: z.union([z.string(), z.number()]),
    productId: z.number(),
    quantity: z.number(),
    unitPrice: z.number(),
    total: z.number(),
    note: z.string().optional().nullable()
});
export type OrderLine = z.infer<typeof OrderLineSchema>;

export const OrderSchema = z.object({
    id: z.union([z.string(), z.number()]),
    orderNumber: z.string(),
    totalAmount: z.number(),
    status: OrderStatusEnum,
    createdAt: z.string().optional()
});
export type Order = z.infer<typeof OrderSchema>;

export const POSProductSchema = z.object({
    id: z.number(),
    name: z.string(),
    price: z.number(),
    sku: z.string(),
    description: z.string().optional().nullable(),
    image_url: z.string().optional().nullable(),
    thumbnail_url: z.string().optional().nullable(),
    category_id: z.number().optional().nullable(),
    category_name: z.string().optional().nullable(),
    is_active: z.number().optional(),
    stock_quantity: z.number().optional(),
    min_stock_level: z.number().optional().nullable(),
    stock_status: z.enum(['IN_STOCK', 'LOW_STOCK', 'OUT_OF_STOCK']).optional(),
    min_stock_warning: z.boolean().optional(),
    has_recipe: z.boolean().optional(),
    type: z.string().optional().nullable()
});
export type POSProduct = z.infer<typeof POSProductSchema>;

export const ReturnLineSchema = z.object({
    id: z.number(),
    returnId: z.number(),
    orderLineId: z.number(),
    quantity: z.number(),
    unitPrice: z.number().optional(),
    total: z.number().optional()
});
export type ReturnLine = z.infer<typeof ReturnLineSchema>;

export const POSReturnSchema = z.object({
    id: z.number(),
    orderId: z.union([z.string(), z.number()]),
    totalRefund: z.number(),
    reason: z.string().optional().nullable(),
    createdAt: z.string().optional()
});
export type POSReturn = z.infer<typeof POSReturnSchema>;

export const CreateReturnSchema = z.object({
    orderId: z.union([z.string(), z.number()]),
    items: z.array(z.object({
        orderLineId: z.number(),
        quantity: z.number()
    })),
    reason: z.string().optional().nullable()
});
export type CreateReturn = z.infer<typeof CreateReturnSchema>;

export const SplitPOSOrderLineSchema = z.object({
    orderLineId: z.coerce.number().int().positive('سطر الطلب غير صحيح.'),
    quantity: z.coerce.number().positive('كمية التقسيم يجب أن تكون أكبر من صفر.')
}).strict();

export const SplitPOSOrderBodySchema = z.object({
    lines: z.array(SplitPOSOrderLineSchema).min(1, 'اختر صنفاً واحداً على الأقل للتقسيم.'),
    reason: optionalText(500)
}).strict();
export type SplitPOSOrderBody = z.infer<typeof SplitPOSOrderBodySchema>;

export const MergePOSOrdersBodySchema = z.object({
    targetOrderId: z.string().trim().min(1, 'الفاتورة الرئيسية مطلوبة.'),
    sourceOrderIds: z.array(z.string().trim().min(1)).min(1, 'اختر فاتورة واحدة على الأقل للدمج.'),
    reason: optionalText(500)
}).strict().superRefine((data, ctx) => {
    if (data.sourceOrderIds.includes(data.targetOrderId)) {
        ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['sourceOrderIds'],
            message: 'لا يمكن دمج الفاتورة الرئيسية مع نفسها.'
        });
    }
    if (new Set(data.sourceOrderIds).size !== data.sourceOrderIds.length) {
        ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['sourceOrderIds'],
            message: 'قائمة الفواتير المراد دمجها تحتوي على تكرار.'
        });
    }
});
export type MergePOSOrdersBody = z.infer<typeof MergePOSOrdersBodySchema>;

export type POSOrderLineDetails = {
    id: number;
    product_id: number;
    product_name: string;
    quantity: number;
    unit_price: number;
    total: number;
    notes?: string | null;
};

export type POSOrderDetails = {
    id: string;
    order_number: string;
    status: string;
    payment_status: string;
    total_amount: number;
    total_before_discount?: number | null;
    discount_amount?: number | null;
    service_charge?: number | null;
    tips_amount?: number | null;
    lines: POSOrderLineDetails[];
};

export type POSOrderOperationTotals = {
    subtotal: number;
    discount: number;
    serviceCharge: number;
    tips: number;
    total: number;
};

export type SplitPOSOrderResult = {
    orderId: string;
    orderNumber: string;
    original: POSOrderOperationTotals;
    created: POSOrderOperationTotals;
};

export type MergePOSOrdersResult = {
    orderId: string;
    mergedOrderIds: string[];
    totals: POSOrderOperationTotals;
};
