import { FastifyInstance, FastifyReply } from 'fastify';
import { ZodError } from 'zod';

export interface ApiErrorDetail {
    field?: string;
    code: string;
}

export interface ApiErrorContract {
    code: string;
    requestId: string;
    details?: ApiErrorDetail[] | Record<string, boolean | number | string | null>;
}

export class AppError extends Error {
    constructor(
        public readonly code: string,
        public readonly statusCode = 400,
        public readonly details?: ApiErrorContract['details']
    ) {
        super(code);
        this.name = 'AppError';
    }
}

const MESSAGE_CODES: Array<[RegExp, string, number]> = [
    // Invoice & Payment
    [/invoice not found/i, 'INVOICE_NOT_FOUND', 404],
    [/only draft invoices can be (updated|posted)/i, 'INVOICE_NOT_DRAFT', 409],
    [/already (linked|been posted|posted)/i, 'DOCUMENT_ALREADY_POSTED', 409],
    [/payment exceeds invoice outstanding amount/i, 'PAYMENT_EXCEEDS_OUTSTANDING', 409],
    [/receipts must use an active cash or bank account/i, 'PAYMENT_ACCOUNT_INVALID', 422],
    [/paid sales invoices cannot be returned/i, 'PAID_INVOICE_RETURN_BLOCKED', 409],
    [/reversal reason is required/i, 'REVERSAL_REASON_REQUIRED', 422],
    [/must have at least one line/i, 'INVOICE_LINES_REQUIRED', 422],
    [/customer not found/i, 'CUSTOMER_NOT_FOUND', 404],
    [/supplier not found/i, 'SUPPLIER_NOT_FOUND', 404],
    [/branch not found/i, 'BRANCH_NOT_FOUND', 404],
    [/insufficient stock|المخزون غير كافٍ|الرصيد غير كافٍ/i, 'INSUFFICIENT_STOCK', 409],
    [/already exists|unique constraint/i, 'DUPLICATE_RECORD', 409],
    [/foreign key constraint/i, 'RELATED_RECORD_INVALID', 422],
    [/greater than zero|cannot be negative|cannot exceed/i, 'AMOUNT_INVALID', 422],

    // POS Sessions & Cash
    [/فرق الصندوق|سبب لفرق/i, 'CASH_DIFFERENCE_REASON_REQUIRED', 422],
    [/يوجد فرق صندوق/i, 'CASH_DIFFERENCE_MANAGER_REQUIRED', 400],
    [/توصيل معلقة غير محصلة/i, 'PENDING_DELIVERY_BLOCKS_CLOSE', 409],
    [/طلبات توصيل معلقة/i, 'PENDING_DELIVERY_MANAGER_REQUIRED', 400],
    [/manager approval is required|تتطلب موافقة مدير|يتطلب موافقة مدير/i, 'MANAGER_APPROVAL_REQUIRED', 400],
    [/بيانات المدير غير صحيحة/i, 'MANAGER_CREDENTIALS_INVALID', 401],
    [/الموافقة على عمليته الخاصة/i, 'MANAGER_SELF_APPROVAL', 403],
    [/لا يملك صلاحية الموافقة/i, 'MANAGER_NOT_AUTHORIZED', 403],
    [/المبلغ الفعلي|مبلغ الافتتاح/i, 'CASH_AMOUNT_INVALID', 422],
    [/already closed|not found or already closed/i, 'SESSION_ALREADY_CLOSED', 409],
    [/SESSION_STATE_CHANGED/i, 'SESSION_STATE_CHANGED', 409],
    [/RECOVERY_NOT_CONFIGURED/i, 'RECOVERY_NOT_CONFIGURED', 503],
    [/RESTORE_ROLLBACK_FAILED/i, 'RESTORE_ROLLBACK_FAILED', 500],
    [/CURRENCY_HISTORICAL_MISMATCH/i, 'CURRENCY_HISTORICAL_MISMATCH', 409],
    [/PRODUCT_INACTIVE/i, 'PRODUCT_INACTIVE', 409],
    [/OPERATION_UNCERTAIN/i, 'OPERATION_UNCERTAIN', 503],
    [/IDEMPOTENCY_SCOPE_MISMATCH/i, 'IDEMPOTENCY_SCOPE_MISMATCH', 409],
    [/ORDER_HAS_EXISTING_RETURNS/i, 'ORDER_HAS_EXISTING_RETURNS', 409],
    [/RETURN_PAYMENT_RECONCILIATION_REQUIRED/i, 'RETURN_PAYMENT_RECONCILIATION_REQUIRED', 409],
    [/HISTORICAL_SNAPSHOT_UNAVAILABLE/i, 'HISTORICAL_SNAPSHOT_UNAVAILABLE', 409],
    [/DATABASE_EPOCH_MISMATCH/i, 'DATABASE_EPOCH_MISMATCH', 409],
    [/DATABASE_EPOCH_UNVERIFIED/i, 'DATABASE_EPOCH_UNVERIFIED', 409],
    [/DURABLE_OPERATION_STORAGE_UNAVAILABLE/i, 'DURABLE_OPERATION_STORAGE_UNAVAILABLE', 503],
    [/OPERATION_ALREADY_SUBMITTING/i, 'OPERATION_ALREADY_SUBMITTING', 409],
    [/OPERATION_IN_PROGRESS/i, 'OPERATION_IN_PROGRESS', 409],
    [/OPERATION_PREVIOUSLY_REJECTED/i, 'OPERATION_PREVIOUSLY_REJECTED', 409],
    [/INVENTORY_LINEAGE_REVIEW_REQUIRED/i, 'INVENTORY_LINEAGE_REVIEW_REQUIRED', 409],
    [/ADMIN_ACCOUNT_PROTECTED/i, 'ADMIN_ACCOUNT_PROTECTED', 403],
    [/TARGET_PRIVILEGE_EXCEED(?:S|ED)_ACTOR/i, 'TARGET_PRIVILEGE_EXCEEDS_ACTOR', 403],
    [/BACKUP_PATH_NOT_ALLOWED/i, 'BACKUP_PATH_NOT_ALLOWED', 403],
    [/BACKUP_ARTIFACT_UNVERIFIED/i, 'BACKUP_ARTIFACT_UNVERIFIED', 409],
    [/HISTORICAL_ACCOUNT_RECONCILIATION_REQUIRED/i, 'HISTORICAL_ACCOUNT_RECONCILIATION_REQUIRED', 409],
    [/OUTBOX_SCOPE_UNVERIFIED/i, 'OUTBOX_SCOPE_UNVERIFIED', 409],
    [/WORKSTATION_REPAIRING_REQUIRED/i, 'WORKSTATION_REPAIRING_REQUIRED', 401],
    [/JOURNAL_ACCOUNT_BRANCH_MISMATCH/i, 'JOURNAL_ACCOUNT_BRANCH_MISMATCH', 422],
    [/JOURNAL_SOURCE_FORBIDDEN/i, 'JOURNAL_SOURCE_FORBIDDEN', 403],
    [/AUTH_SESSION_EPOCH_MISMATCH/i, 'AUTH_SESSION_EPOCH_MISMATCH', 401],
    [/PAIRING_RATE_LIMIT_EXCEEDED/i, 'PAIRING_RATE_LIMIT_EXCEEDED', 429],
    [/RESTORE_RECOVERY_REQUIRED/i, 'RESTORE_RECOVERY_REQUIRED', 503],
    [/JOURNAL_CANCELLED/i, 'JOURNAL_CANCELLED', 409],
    [/SECURE_RANDOM_UNAVAILABLE/i, 'SECURE_RANDOM_UNAVAILABLE', 500],
    [/DATABASE_UPGRADE_REQUIRED/i, 'DATABASE_UPGRADE_REQUIRED', 503],
    [/جلسة مفتوحة بالفعل/i, 'SESSION_ALREADY_OPEN', 409],
    [/يجب تحديد فرع/i, 'USER_BRANCH_REQUIRED', 422],
    [/فرع آخر/i, 'USER_BRANCH_MISMATCH', 403],
    [/غير موجود أو غير نشط/i, 'USER_INACTIVE', 403],
    [/مبلغ الافتتاح/i, 'OPENING_CASH_INVALID', 422],
    [/جلسة صندوق مفتوحة|لا توجد جلسة مفتوحة/i, 'NO_ACTIVE_SESSION', 409],
    [/وضع صيانة HOST|وضع صيانة/i, 'MAINTENANCE_MODE_REQUIRED', 409],

    // Restaurant Tables & Sessions
    [/توجد جلسة مفتوحة مسبقاً|مشغولة مسبقاً/i, 'TABLE_ALREADY_OCCUPIED', 409],
    [/لا يمكن فتح جلسة على طاولة مشغولة أو معطلة/i, 'TABLE_NOT_AVAILABLE', 409],
    [/جلسة الطاولة غير موجودة أو مغلقة/i, 'TABLE_SESSION_NOT_FOUND', 404],
    [/لا يمكن النقل إلى طاولة مشغولة/i, 'TABLE_TRANSFER_OCCUPIED', 409],
    [/لا يمكن النقل إلى طاولة معطلة/i, 'TABLE_TRANSFER_DISABLED', 409],
    [/يجب اختيار جلستين على الأقل/i, 'TABLE_MERGE_MIN_REQUIRED', 422],
    [/جلسة الدمج الرئيسية يجب أن تكون ضمن الجلسات/i, 'TABLE_MERGE_TARGET_INVALID', 422],
    [/كل الجلسات المحددة يجب أن تكون مفتوحة/i, 'TABLE_MERGE_ALL_OPEN_REQUIRED', 409],
    [/ادمج فواتير الطاولات أولاً قبل دمج الجلسات/i, 'TABLE_MERGE_BILLS_REQUIRED', 409],
    [/الطاولة مرتبطة بطلب مفتوح آخر/i, 'TABLE_ALREADY_HAS_OPEN_ORDER', 409],
    [/لا يمكن أرشفة طاولة عليها جلسة مفتوحة/i, 'TABLE_ARCHIVE_BLOCKED', 409],
    [/لا يمكن إغلاق طاولة عليها طلب غير مدفوع|فواتير غير مدفوعة|حساب مفتوح/i, 'TABLE_CLOSE_UNPAID_CHECK', 409],
    [/الطاولة غير موجودة/i, 'TABLE_NOT_FOUND', 404],
    [/المنطقة غير موجودة/i, 'AREA_NOT_FOUND', 404],
    [/اسم المنطقة مطلوب|رقم الطاولة مطلوب/i, 'TABLE_FIELD_REQUIRED', 422],

    // POS Orders & Discounts
    [/لا يمكن إضافة أصناف لطلب مدفوع/i, 'ORDER_ALREADY_PAID', 409],
    [/لا يمكن تعديل الطلب بعد 20 دقيقة/i, 'ORDER_EDIT_EXPIRED', 409],
    [/الطلب غير موجود/i, 'ORDER_NOT_FOUND', 404],
    [/قيمة الخصم تتجاوز|الخصم لا يمكن أن يتجاوز/i, 'DISCOUNT_LIMIT_EXCEEDED', 400],
    [/كوبون منتهي|قسيمة غير صالحة|coupon expired/i, 'COUPON_INVALID_OR_EXPIRED', 409],
    [/استنفد حد الاستخدام/i, 'COUPON_LIMIT_EXCEEDED', 409],
    [/سبب الحركة النقدية مطلوب/i, 'CASH_MOVEMENT_REASON_REQUIRED', 422],

    // Accounting & General Ledger
    [/At least two lines are required|سطرين على الأقل/i, 'JOURNAL_MIN_LINES_REQUIRED', 422],
    [/Account not found for code|حساب غير موجود/i, 'ACCOUNT_NOT_FOUND', 404],
    [/debit and credit must balance|cannot post unbalanced journal|غير متوازن/i, 'JOURNAL_UNBALANCED', 422],
    [/posted journal entries cannot be edited|لا يمكن تعديل القيود المرحلة/i, 'JOURNAL_ALREADY_POSTED', 409],
    [/fiscal year closed|السنة المالية مغلقة/i, 'FISCAL_YEAR_CLOSED', 409],

    // Inventory & Waste
    [/waste quantity must be greater than zero|كمية الهدر/i, 'WASTE_QUANTITY_INVALID', 422],
    [/waste reason is required|سبب الهدر مطلوب/i, 'WASTE_REASON_REQUIRED', 422],
    [/cannot transfer to same branch|لا يمكن التحويل لنفس الفرع/i, 'STOCK_TRANSFER_SAME_BRANCH', 422],

    // Delivery
    [/courier not found|المندوب غير موجود/i, 'COURIER_NOT_FOUND', 404],
    [/order already assigned to another courier|الطلب مسند لمندوب آخر/i, 'COURIER_ORDER_ALREADY_ASSIGNED', 409]
];

const STATUS_CODES: Record<number, string> = {
    400: 'BAD_REQUEST',
    401: 'UNAUTHORIZED',
    403: 'FORBIDDEN',
    404: 'NOT_FOUND',
    409: 'CONFLICT',
    422: 'VALIDATION_ERROR',
    429: 'RATE_LIMITED',
    500: 'INTERNAL_ERROR',
    503: 'SERVICE_UNAVAILABLE'
};

export function validationDetails(error: ZodError): ApiErrorDetail[] {
    return error.issues.map(issue => ({
        field: issue.path.length > 0 ? issue.path.join('.') : 'body',
        code: `ZOD_${String(issue.code).toUpperCase()}`
    }));
}

export function classifyError(error: unknown, fallbackStatus = 500): { code: string; statusCode: number; details?: ApiErrorContract['details'] } {
    if (error instanceof AppError) {
        return { code: error.code, statusCode: error.statusCode, details: error.details };
    }
    if (error instanceof ZodError) {
        return { code: 'VALIDATION_ERROR', statusCode: 422, details: validationDetails(error) };
    }
    const message = error instanceof Error ? error.message : '';
    for (const [pattern, code, statusCode] of MESSAGE_CODES) {
        if (pattern.test(message)) return { code, statusCode };
    }
    const safeStatus = fallbackStatus >= 400 && fallbackStatus < 600 ? fallbackStatus : 500;
    return { code: STATUS_CODES[safeStatus] || (safeStatus >= 500 ? 'INTERNAL_ERROR' : 'REQUEST_REJECTED'), statusCode: safeStatus };
}

export function sendAppError(reply: FastifyReply, error: unknown, fallbackStatus = 500) {
    const classified = classifyError(error, fallbackStatus);
    if (classified.statusCode >= 500) reply.log.error({ err: error }, 'Request failed');
    else reply.log.warn({ err: error, code: classified.code }, 'Request rejected');
    const response: ApiErrorContract = {
        code: classified.code,
        requestId: String(reply.request.id),
        ...(classified.details ? { details: classified.details } : {})
    };
    return reply.status(classified.statusCode).send(response);
}

function normalizeLegacyPayload(payload: unknown, statusCode: number, requestId: string): ApiErrorContract {
    const record = payload && typeof payload === 'object' ? payload as Record<string, unknown> : {};
    let explicitCode = typeof record.code === 'string' && /^[A-Z][A-Z0-9_]+$/.test(record.code)
        ? record.code
        : undefined;

    if (!explicitCode) {
        const textToClassify = typeof record.error === 'string'
            ? record.error
            : typeof record.message === 'string'
                ? record.message
                : '';
        if (textToClassify) {
            const classified = classifyError(new Error(textToClassify), statusCode);
            if (classified.code !== 'INTERNAL_ERROR' && classified.code !== 'BAD_REQUEST' && classified.code !== 'REQUEST_REJECTED') {
                explicitCode = classified.code;
            }
        }
    }

    if (!explicitCode) {
        explicitCode = STATUS_CODES[statusCode] || (statusCode >= 500 ? 'INTERNAL_ERROR' : 'REQUEST_REJECTED');
    }
    const safeDetails = Array.isArray(record.details)
        ? record.details.flatMap(detail => {
            if (!detail || typeof detail !== 'object') return [];
            const item = detail as Record<string, unknown>;
            const field = typeof item.field === 'string' ? item.field : undefined;
            const code = typeof item.code === 'string' && /^[A-Z][A-Z0-9_]+$/.test(item.code) ? item.code : 'INVALID';
            return [{ ...(field ? { field } : {}), code }];
        })
        : record.mustChangePassword === true
            ? { mustChangePassword: true }
            : undefined;
    return { code: explicitCode, requestId, ...(safeDetails ? { details: safeDetails } : {}) };
}

export function registerErrorHandling(app: FastifyInstance): void {
    app.setErrorHandler((error, _request, reply) => sendAppError(reply, error, Number((error as any).statusCode || 500)));
    app.addHook('onSend', async (request, reply, payload) => {
        if (reply.statusCode < 400) return payload;
        let parsed: unknown = payload;
        if (typeof payload === 'string') {
            try { parsed = JSON.parse(payload); } catch { parsed = {}; }
        }
        const record = parsed && typeof parsed === 'object' ? parsed as Record<string, unknown> : {};
        if (typeof record.code === 'string' && typeof record.requestId === 'string') return payload;
        reply.header('content-type', 'application/json; charset=utf-8');
        return JSON.stringify(normalizeLegacyPayload(parsed, reply.statusCode, String(request.id)));
    });
}

