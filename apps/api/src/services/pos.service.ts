import { Database } from 'better-sqlite3';
import { randomUUID } from 'crypto';
import { AccountingService } from './accountingService';
import { InventoryService } from './inventoryService';
import { SettingsService } from './settingsService';
import { PrintingService } from './printingService';
import { PolicyService } from './policy.service';
import { DeliveryCourierService } from './deliveryCourier.service';
import { DocumentService, DocumentStatus } from './documentService';
import { KDSService } from './kds.service';
import { RealtimeService } from './realtime.service';
import { TableService } from './table.service';
import { DiscountService } from './discount.service';
import { PERMISSIONS } from '../config/permissions';
import { CurrencyService } from './currencyService';
import { CashReconciliationService } from './cashReconciliationService';
import { PermissionService } from './permissionService';
import { AppError } from '../errors/errorContract';
import { normalizePagination, paginationMeta } from '../utils/pagination';
import { AccessScopeService } from './accessScopeService';
import { OperationIdempotencyService, hashOperationPayload } from './operationIdempotencyService';
import { assertOperationDatabaseEpoch, getOrCreateDatabaseEpoch } from '../db/databaseEpoch';
import { quantize, resolveCurrencyPolicy, sumMoney } from '@dms/shared';

type AccountResolutionMode = 'FIRST_RECOGNITION' | 'HISTORICAL_REVERSAL';

interface CommittedOrderResult {
    orderId: string;
    orderNumber: string;
    branchId: number;
    stationId?: string;
    totalAmount: number;
    subtotalAmount: number;
    discountAmount: number;
    discountClamped: boolean;
    warnings: string[];
    orderType: string;
    paymentStatus: string;
    deliveryStatus: string | null;
    requestedPrintTypes: Array<'RECEIPT' | 'KOT'>;
    idempotent: boolean;
    shouldEmitCreatedEvent: boolean;
}

/**
 * Pricing and discount terms an edited order must keep. Only editOrder supplies this; the normal
 * sale path never does, so new sales are always priced from the current catalogue.
 */
interface EditOrderContext {
    pricing: Map<number, {
        baseUnitPrice: number;
        addons: Map<number, { name: string; unitPrice: number }>;
    }>;
    resolveDiscount: (subtotal: number) => { value: number; type: 'PERCENTAGE' | 'FIXED' } | null;
    // Called with the discount the corrected order would really get; throws when the actor may not apply it.
    authorizeDiscount?: (info: { subtotal: number; actualDiscount: number; percent: number }) => void;
}

type EditDiscountPlan =
    | { ok: true; resolve: EditOrderContext['resolveDiscount']; couponId: number | null; couponCode: string | null }
    | { ok: false; reason: string };

// The database stores UTC ("YYYY-MM-DD HH:MM:SS"). Printed papers show the clock of the
// computer the program runs on, so convert with the machine's own time zone.
const parseDbTimestamp = (value: unknown): Date | null => {
    const raw = String(value ?? '').trim().replace(' ', 'T');
    if (!raw) return null;
    const parsed = new Date(/(?:[zZ]|[+-]\d\d:?\d\d)$/.test(raw) || !/T\d\d:\d\d/.test(raw) ? raw : `${raw}Z`);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
};
const toLocalDateTimeParts = (value: unknown): { date: string; time: string } => {
    const date = value instanceof Date ? value : parseDbTimestamp(value);
    if (!date) {
        const raw = String(value ?? '').replace('T', ' ');
        return { date: raw.slice(0, 10), time: raw.slice(11, 16) };
    }
    const pad = (n: number) => String(n).padStart(2, '0');
    return {
        date: `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`,
        time: `${pad(date.getHours())}:${pad(date.getMinutes())}`
    };
};
const formatLocalDateTime = (value: unknown): string => {
    const parts = toLocalDateTimeParts(value);
    return [parts.date, parts.time].filter(Boolean).join(' ');
};

interface OpenSessionDTO {
    userId: number;
    branchId: number;
    openingCash: number;
    stationId?: string;
}

interface CloseSessionDTO {
    sessionId: string;
    closingCash: number;
    notes?: string;
    managerUsername?: string;
    managerPassword?: string;
    reason?: string;
    userId: number;
}

interface CreateOrderDTO {
    sessionId: string;
    customerId?: number;
    customerName?: string;
    customerPhone?: string;
    items: {
        productId: number;
        quantity: number;
        note?: string;
        addons?: Array<{ addonId: number; quantity: number }>;
    }[];
    notes?: string[];
    tableId?: number;
    tableNumber?: string;
    orderType?: 'DINE_IN' | 'TAKEAWAY' | 'DELIVERY' | 'PHONE_PICKUP';
    paymentMode?: 'PAY_NOW' | 'PAY_LATER';
    paymentMethod?: 'CASH' | 'CARD' | 'TRANSFER' | 'CREDIT';
    deliveryPersonName?: string;
    deliveryPhone?: string;
    deliveryCourierPhone?: string;
    deliveryAddress?: string;
    deliveryNotes?: string;
    deliveryCourierId?: number;
    deliveryCourierOneTime?: boolean;
    deliveryCommissionAmount?: number;
    deliveryCommissionType?: 'NONE' | 'FIXED_PER_ORDER' | 'PERCENT_OF_ORDER' | 'MANUAL';
    /** Rate (percent) or fixed value the commission is priced with; absent means "use the courier's setting". */
    deliveryCommissionValue?: number;
    sourceDocumentType?: string;
    sourceDocumentId?: string;
    printNow?: boolean;
    printTypes?: Array<'RECEIPT' | 'KOT'>;
    receiptIntent?: 'NONE' | 'PRINT' | 'DEFAULT';
    kitchenIntent?: 'NONE' | 'PRINT' | 'DEFAULT';
    discountAmount?: number;
    discountType?: 'PERCENTAGE' | 'FIXED';
    discountRuleId?: number;
    serviceCharge?: number;
    tipsAmount?: number;
    managerUsername?: string;
    managerPassword?: string;
    discountReason?: string;
    couponCode?: string;
    clientOrderUuid?: string;
    clientSubmittedAt?: string;
}

interface SplitOrderDTO {
    orderId: string;
    lines: { orderLineId: number; quantity: number }[];
    reason?: string;
}

interface MergeOrdersDTO {
    targetOrderId: string;
    sourceOrderIds: string[];
    reason?: string;
}

interface CreateReturnDTO {
    orderId: string;
    reason: string;
    items: { orderLineId: number; quantity: number }[];
    managerUsername?: string;
    managerPassword?: string;
    sessionId?: string;
    clientOperationUuid?: string;
}

interface CashMovementDTO {
    sessionId: string;
    amount: number;
    reason: string;
    method?: 'CASH';
    managerUsername?: string;
    managerPassword?: string;
    clientOperationUuid?: string;
}

type PreparedReturnLine = {
    lineId: number;
    productId: number;
    quantity: number;
    unitPrice: number;
    totalPrice: number;
    productCost: number;
    productName: string;
    inventoryRecognized: boolean;
};

type PreparedOrderLine = {
    id: number;
    product_id: number;
    quantity: number;
    unit_price: number;
    product_cost: number;
    product_name: string;
    has_recipe: number;
    cost_recognition_status: 'POSTED' | 'DEFERRED';
};

type PreparedReturn = {
    orderLines: PreparedOrderLine[];
    lineItems: PreparedReturnLine[];
    totalRefund: number;
    totalCogs: number;
};

type PaymentMethod = 'CASH' | 'CARD' | 'TRANSFER' | 'CREDIT';
type RefundAllocation = { originalPaymentId?: string; method: PaymentMethod; amount: number; ledgerAccountId: number | null };
type DeliveryAccountingPolicy = 'RECOGNIZE_ON_ORDER' | 'RECOGNIZE_ON_COLLECTION' | 'RECOGNIZE_ON_DELIVERY';
type POSProductStockStatus = 'IN_STOCK' | 'LOW_STOCK' | 'OUT_OF_STOCK';

type POSProductDTO = {
    id: number;
    name: string;
    sku: string;
    price: number;
    description?: string | null;
    image_url?: string | null;
    thumbnail_url?: string | null;
    category_id?: number | null;
    category_name?: string | null;
    is_active: number;
    type?: string | null;
    has_recipe: boolean;
    stock_quantity: number;
    min_stock_level?: number | null;
    stock_status: POSProductStockStatus;
    min_stock_warning: boolean;
    pos_sort_order: number;
};

const toNullableNumber = (value: unknown): number | null => (
    value === null || value === undefined ? null : Number(value)
);

const getPOSStockPresentation = (
    stockQuantity: number,
    minStockLevel: number | null,
    isStockTrackedProduct: boolean
): { stockStatus: POSProductStockStatus; minStockWarning: boolean } => {
    if (!isStockTrackedProduct) {
        return { stockStatus: 'IN_STOCK', minStockWarning: false };
    }
    if (stockQuantity <= 0) {
        return {
            stockStatus: 'OUT_OF_STOCK',
            minStockWarning: minStockLevel !== null && stockQuantity <= minStockLevel
        };
    }
    const minStockWarning = minStockLevel !== null && stockQuantity <= minStockLevel;
    return {
        stockStatus: minStockWarning ? 'LOW_STOCK' : 'IN_STOCK',
        minStockWarning
    };
};

export class POSService {
    private inventoryService: InventoryService;
    private accountingService: AccountingService;
    private settingsService: SettingsService;
    private printingService: PrintingService;
    private policyService: PolicyService;
    private deliveryCourierService: DeliveryCourierService;
    private documentService: DocumentService;
    private kdsService: KDSService;
    private discountService: DiscountService;
    private currencyService: CurrencyService;
    private cashReconciliationService: CashReconciliationService;
    private accessScope: AccessScopeService;
    private operationIdempotency: OperationIdempotencyService;

    constructor(private db: Database) {
        this.inventoryService = new InventoryService(db);
        this.accountingService = new AccountingService(db);
        this.settingsService = new SettingsService(db);
        this.printingService = new PrintingService(db);
        this.policyService = new PolicyService(db);
        this.deliveryCourierService = new DeliveryCourierService(db);
        this.documentService = new DocumentService(db);
        this.kdsService = new KDSService(db);
        this.discountService = new DiscountService(db);
        this.currencyService = new CurrencyService(db);
        this.cashReconciliationService = new CashReconciliationService(db);
        this.accessScope = new AccessScopeService(db);
        this.operationIdempotency = new OperationIdempotencyService(db);
    }

    private hasTable(tableName: string): boolean {
        const row = this.db.prepare(
            "SELECT 1 as ok FROM sqlite_master WHERE type = 'table' AND name = ?"
        ).get(tableName) as { ok: number } | undefined;
        return Boolean(row?.ok);
    }

    private hasColumn(tableName: string, columnName: string): boolean {
        const cols = this.db.prepare(`PRAGMA table_info(${tableName})`).all() as Array<{ name: string }>;
        return cols.some(col => col.name === columnName);
    }

    private trimmedText(value?: string | null): string {
        return String(value || '').trim();
    }

    // Contract: type = policy kind, value = the policy's rate or fixed amount, amount = the resulting money.
    // A rate or an amount is never reinterpreted as the other, and ambiguous combinations are refused.
    private validateCommissionContract(data: CreateOrderDTO): void {
        const fail = (reason: string): never => {
            throw new AppError('VALIDATION_ERROR', 422, { reason });
        };
        const check = (raw: unknown, reason: string): number | undefined => {
            if (raw === undefined || raw === null) return undefined;
            const n = Number(raw);
            if (!Number.isFinite(n) || n < 0) fail(reason);
            return n;
        };
        const amount = check(data.deliveryCommissionAmount, 'invalid_delivery_commission');
        const value = check(data.deliveryCommissionValue, 'invalid_delivery_commission_value');
        const type = data.deliveryCommissionType;
        if (value !== undefined && type === 'PERCENT_OF_ORDER' && value > 100) fail('commission_percent_out_of_range');
        if (amount !== undefined && (type === 'PERCENT_OF_ORDER' || type === 'FIXED_PER_ORDER')) {
            fail('commission_amount_conflicts_with_type');
        }
        if (value !== undefined && value > 0 && (type === 'MANUAL' || type === 'NONE' || type === undefined)) {
            fail('commission_value_requires_policy_type');
        }
        if (type === 'NONE' && amount !== undefined && amount > 0) fail('commission_amount_conflicts_with_type');
    }

    private validateCreateOrderContract(data: CreateOrderDTO): void {
        const orderType = data.orderType || 'DINE_IN';
        const paymentMode = data.paymentMode || 'PAY_NOW';
        const paymentMethod = data.paymentMethod || 'CASH';

        if (!['DINE_IN', 'TAKEAWAY', 'DELIVERY', 'PHONE_PICKUP'].includes(orderType)) {
            throw new Error('نوع الطلب غير صحيح.');
        }
        if (!['PAY_NOW', 'PAY_LATER'].includes(paymentMode)) {
            throw new Error('طريقة السداد غير صحيحة.');
        }
        if (!['CASH', 'CARD', 'TRANSFER', 'CREDIT'].includes(paymentMethod)) {
            throw new Error('وسيلة الدفع غير صحيحة.');
        }
        if (paymentMethod === 'CREDIT' && !data.customerId) {
            throw new Error('اختيار العميل مطلوب عند البيع على الحساب.');
        }
        // A deferred delivery / phone order is collected later: it cannot also be booked as a credit
        // sale now. The payment method of such an order is chosen when the money is collected.
        if (
            data.paymentMethod === 'CREDIT'
            && (orderType === 'PHONE_PICKUP' || (orderType === 'DELIVERY' && paymentMode === 'PAY_LATER'))
        ) {
            throw new AppError('VALIDATION_ERROR', 422, { reason: 'credit_conflicts_with_deferred_order' });
        }
        if (Number(data.discountAmount || 0) < 0) {
            throw new Error('قيمة الخصم لا يمكن أن تكون سالبة.');
        }
        if (Number(data.serviceCharge || 0) < 0) {
            throw new Error('رسم الخدمة لا يمكن أن يكون سالباً.');
        }
        if (Number(data.tipsAmount || 0) < 0) {
            throw new Error('قيمة الإكرامية لا يمكن أن تكون سالبة.');
        }
        this.validateCommissionContract(data);

        const posSettings = this.settingsService.getSettings('pos') || {};
        if (data.orderType === 'DINE_IN' && posSettings.tablesEnabled !== false && !data.tableId && !this.trimmedText(data.tableNumber)) {
            throw new Error('رقم الطاولة مطلوب لطلبات الصالة.');
        }

        if (orderType === 'DELIVERY') {
            let effectiveAddress = this.trimmedText(data.deliveryAddress);
            let effectivePhone = this.trimmedText(data.deliveryPhone) || this.trimmedText(data.customerPhone);
            if ((!effectiveAddress || !effectivePhone) && data.customerId) {
                const customer = this.db.prepare('SELECT address, phone FROM customers WHERE id = ?').get(data.customerId) as { address?: string; phone?: string } | undefined;
                if (customer) {
                    if (!effectiveAddress && customer.address) effectiveAddress = this.trimmedText(customer.address);
                    if (!effectivePhone && customer.phone) effectivePhone = this.trimmedText(customer.phone);
                }
            }
            if (!effectiveAddress) {
                throw new Error('عنوان التوصيل مطلوب لطلبات التوصيل.');
            }
            if (!effectivePhone) {
                throw new Error('رقم هاتف التوصيل مطلوب لطلبات التوصيل.');
            }
            if (!data.deliveryCourierId && !this.trimmedText(data.deliveryPersonName)) {
                throw new Error('اسم مندوب التوصيل أو اختياره من القائمة مطلوب.');
            }
        }
        if (orderType === 'PHONE_PICKUP') {
            if (!this.trimmedText(data.customerName)) {
                throw new Error('اسم الزبون مطلوب للطلب الهاتفي.');
            }
            if (!this.trimmedText(data.customerPhone)) {
                throw new Error('رقم هاتف الزبون مطلوب للطلب الهاتفي.');
            }
            if (paymentMode !== 'PAY_LATER') {
                throw new Error('الطلب الهاتفي يحفظ معلقاً ويُحصّل عند الاستلام.');
            }
        }
    }

    private toPOSProductDTO(row: any): POSProductDTO {
        const stockQuantity = Number(row.stock_quantity ?? 0);
        const hasRecipe = Number(row.has_recipe || 0) === 1;
        const isStockTrackedProduct = !hasRecipe && String(row.type || '').toUpperCase() !== 'SERVICE';
        const minStockLevel = toNullableNumber(row.min_stock_level);
        const { stockStatus, minStockWarning } = getPOSStockPresentation(
            stockQuantity,
            minStockLevel,
            isStockTrackedProduct
        );

        return {
            id: Number(row.id),
            name: row.name,
            sku: row.sku,
            price: Number(row.price || 0),
            description: row.description ?? null,
            image_url: row.image_url ?? null,
            thumbnail_url: row.thumbnail_url ?? null,
            category_id: row.category_id ?? null,
            category_name: row.category_name ?? null,
            is_active: Number(row.is_active ?? 1),
            type: row.type ?? null,
            has_recipe: hasRecipe,
            stock_quantity: stockQuantity,
            min_stock_level: minStockLevel,
            stock_status: stockStatus,
            min_stock_warning: minStockWarning,
            pos_sort_order: Number(row.pos_sort_order || 0)
        };
    }

    private getManagedTableByNumber(tableNumber?: string | null): any {
        const normalized = this.trimmedText(tableNumber);
        if (!normalized) return null;
        return this.db.prepare(`
            SELECT *
            FROM restaurant_tables
            WHERE table_number = ?
              AND is_active = 1
            ORDER BY area_id IS NULL, area_id, id
            LIMIT 1
        `).get(normalized);
    }

    private getManagedTableById(tableId?: number | null): any {
        if (!tableId) return null;
        return this.db.prepare(`
            SELECT *
            FROM restaurant_tables
            WHERE id = ?
              AND is_active = 1
            LIMIT 1
        `).get(tableId);
    }

    private getManagedTable(tableId?: number | null, tableNumber?: string | null): any {
        return this.getManagedTableById(tableId) || this.getManagedTableByNumber(tableNumber);
    }

    private recordTableSessionEvent(input: {
        tableSessionId: string;
        eventType: 'OPEN' | 'CLOSE' | 'TRANSFER' | 'MERGE' | 'SPLIT' | 'CLEANING' | 'RESERVE';
        oldTableId?: number | null;
        newTableId?: number | null;
        orderId?: string | null;
        userId?: number | null;
        notes?: string | null;
    }): void {
        this.db.prepare(`
            INSERT INTO table_session_events (
                table_session_id, event_type, old_table_id, new_table_id, order_id, user_id, notes
            )
            VALUES (?, ?, ?, ?, ?, ?, ?)
        `).run(
            input.tableSessionId,
            input.eventType,
            input.oldTableId || null,
            input.newTableId || null,
            input.orderId || null,
            input.userId || null,
            input.notes || null
        );
    }

    private attachOrderToManagedTable(orderId: string, tableId: number | undefined | null, tableNumber: string | undefined | null, userId: number): void {
        const table = this.getManagedTable(tableId, tableNumber);
        if (!table) return;
        this.db.prepare('UPDATE orders SET table_number = ? WHERE id = ?').run(table.table_number, orderId);
        if (table.status === 'DISABLED') {
            throw new Error('لا يمكن ربط الطلب بطاولة معطلة.');
        }

        const openSession = this.db.prepare(`
            SELECT *
            FROM table_sessions
            WHERE table_id = ? AND status = 'OPEN'
        `).get(table.id) as any;

        if (openSession) {
            if (openSession.order_id && openSession.order_id !== orderId) {
                throw new Error('الطاولة مشغولة بطلب آخر.');
            }
            this.db.prepare('UPDATE table_sessions SET order_id = ? WHERE id = ?').run(orderId, openSession.id);
            this.recordTableSessionEvent({
                tableSessionId: openSession.id,
                eventType: 'OPEN',
                newTableId: table.id,
                orderId,
                userId,
                notes: 'ربط طلب POS بجلسة طاولة مفتوحة'
            });
        } else {
            if (table.status === 'OCCUPIED') {
                throw new Error('الطاولة مشغولة ولا توجد جلسة مفتوحة صالحة لها.');
            }
            const tableSessionId = randomUUID();
            this.db.prepare(`
                INSERT INTO table_sessions (id, table_id, order_id, status, opened_by)
                VALUES (?, ?, ?, 'OPEN', ?)
            `).run(tableSessionId, table.id, orderId, userId || null);
            this.recordTableSessionEvent({
                tableSessionId,
                eventType: 'OPEN',
                newTableId: table.id,
                orderId,
                userId,
                notes: 'فتح جلسة طاولة من طلب POS'
            });
        }

        this.db.prepare(`
            UPDATE restaurant_tables
            SET status = 'OCCUPIED', updated_at = datetime('now')
            WHERE id = ?
        `).run(table.id);
    }

    private autoFreeTableAfterPaymentEnabled(): boolean {
        const posSettings = this.settingsService.getSettings('pos') || {};
        return posSettings.autoFreeTableAfterPayment === true;
    }

    private getOrderFamilyRootId(orderId: string): string {
        let currentId = orderId;
        const visited = new Set<string>();
        while (!visited.has(currentId)) {
            visited.add(currentId);
            const row = this.db.prepare(
                'SELECT split_from_order_id FROM orders WHERE id = ?'
            ).get(currentId) as { split_from_order_id?: string | null } | undefined;
            if (!row?.split_from_order_id) return currentId;
            currentId = String(row.split_from_order_id);
        }
        throw new Error('تعذر تحديد أصل الفاتورة المقسمة بسبب ارتباط دائري غير صالح.');
    }

    private getOpenTableSessionForOrder(orderId: string): any | null {
        const rootOrderId = this.getOrderFamilyRootId(orderId);
        return this.db.prepare(`
            SELECT *
            FROM table_sessions
            WHERE order_id = ? AND status = 'OPEN'
            ORDER BY opened_at DESC
            LIMIT 1
        `).get(rootOrderId) as any || null;
    }

    private countUnpaidOpenChecksInFamily(rootOrderId: string): number {
        const row = this.db.prepare(`
            WITH RECURSIVE order_family(id) AS (
                SELECT id FROM orders WHERE id = ?
                UNION ALL
                SELECT child.id
                FROM orders child
                JOIN order_family parent ON child.split_from_order_id = parent.id
            )
            SELECT COUNT(*) AS count
            FROM orders
            WHERE id IN (SELECT id FROM order_family)
              AND status = 'OPEN_CHECK'
              AND payment_status = 'UNPAID'
        `).get(rootOrderId) as { count: number };
        return Number(row?.count || 0);
    }

    private releaseManagedTableForOrder(orderId: string, userId: number, notes: string): void {
        const rootOrderId = this.getOrderFamilyRootId(orderId);
        const session = this.getOpenTableSessionForOrder(orderId);
        if (!session) return;

        // A split check still represents one occupied table. Paying or voiding
        // one bill must never release the table while a sibling bill is open.
        if (this.countUnpaidOpenChecksInFamily(rootOrderId) > 0) return;

        this.db.prepare(`
            UPDATE table_sessions
            SET status = 'CLOSED', closed_by = ?, closed_at = datetime('now'),
                notes = COALESCE(?, notes)
            WHERE id = ? AND status = 'OPEN'
        `).run(userId || null, notes || null, session.id);
        this.db.prepare(`
            UPDATE restaurant_tables
            SET status = 'FREE', updated_at = datetime('now')
            WHERE id = ?
        `).run(session.table_id);
        this.recordTableSessionEvent({
            tableSessionId: session.id,
            eventType: 'CLOSE',
            oldTableId: session.table_id,
            orderId,
            userId,
            notes
        });
    }

    private syncPosOrderDocument(input: {
        orderId: string;
        orderNumber: string;
        branchId: number;
        status: DocumentStatus;
        currencyCode?: string;
        exchangeRate?: number;
        totalBeforeDiscount: number;
        discountAmount: number;
        taxAmount?: number;
        totalAmount: number;
        journalEntryId?: string | null;
        postedBy?: number | null;
        createdBy?: number | null;
    }): void {
        const currency = this.currencyService.resolve(input.currencyCode, input.exchangeRate);
        this.documentService.upsertDocument({
            documentTypeCode: 'POS_ORDER',
            sourceTable: 'orders',
            sourceId: input.orderId,
            documentNumber: input.orderNumber,
            status: input.status,
            branchId: input.branchId,
            currencyCode: currency.currencyCode,
            exchangeRate: currency.exchangeRate,
            totalBeforeDiscount: input.totalBeforeDiscount,
            discountAmount: input.discountAmount,
            taxAmount: input.taxAmount || 0,
            totalAmount: input.totalAmount,
            journalEntryId: input.journalEntryId ?? null,
            postedBy: input.postedBy ?? null,
            postedAt: input.status === 'POSTED' ? new Date().toISOString() : null,
            createdBy: input.createdBy ?? null
        });
    }

    private syncCashMovementDocument(input: {
        id: string;
        type: 'CASH_IN' | 'CASH_OUT';
        branchId?: number | null;
        currencyCode?: string;
        exchangeRate?: number;
        amount: number;
        userId: number;
    }): void {
        const currency = this.currencyService.resolve(input.currencyCode, input.exchangeRate);
        this.documentService.upsertDocument({
            documentTypeCode: input.type,
            sourceTable: 'cash_movements',
            sourceId: input.id,
            status: 'POSTED',
            branchId: input.branchId ?? null,
            currencyCode: currency.currencyCode,
            exchangeRate: currency.exchangeRate,
            totalBeforeDiscount: input.amount,
            totalAmount: input.amount,
            postedBy: input.userId,
            postedAt: new Date().toISOString(),
            createdBy: input.userId
        });
    }

    openSession(data: OpenSessionDTO) {
        const openingCash = Number(data.openingCash);
        if (!Number.isFinite(openingCash) || openingCash < 0) {
            throw new AppError('VALIDATION_ERROR', 422, { reason: 'invalid_opening_cash' });
        }
        const branchId = this.accessScope.resolveRequiredBranch(data.userId, data.branchId);
        this.currencyService.assertPosBaseCurrencyCompatible();

        const open = this.db.transaction(() => {
            if (data.stationId) {
                const ownStationSession = this.db.prepare(`
                    SELECT id, user_id, branch_id, station_id
                    FROM pos_sessions
                    WHERE station_id = ? AND user_id = ? AND status = 'OPEN'
                    ORDER BY start_time DESC
                    LIMIT 1
                `).get(data.stationId, data.userId) as { id: string; user_id: number; branch_id: number; station_id: string } | undefined;
                if (ownStationSession) {
                    if (Number(ownStationSession.branch_id) !== branchId) {
                        throw new AppError('BRANCH_ACCESS_DENIED', 403, {
                            sessionBranchId: ownStationSession.branch_id,
                            requestedBranchId: branchId
                        });
                    }
                    return { id: ownStationSession.id, status: 'OPEN' as const, resumed: true, branchId: Number(ownStationSession.branch_id) };
                }

                const otherStationSession = this.db.prepare(`
                    SELECT id, user_id, branch_id
                    FROM pos_sessions
                    WHERE station_id = ? AND user_id != ? AND status = 'OPEN'
                    LIMIT 1
                `).get(data.stationId, data.userId) as { id: string; user_id: number; branch_id: number } | undefined;
                if (otherStationSession) {
                    throw new AppError('SESSION_OCCUPIED_BY_OTHER_USER', 409, {
                        stationId: data.stationId
                    });
                }
            }

            this.policyService.validateOpenSession({
                userId: data.userId,
                openingCash,
                stationId: data.stationId
            });

            const id = randomUUID();
            this.db.prepare(`
                INSERT INTO pos_sessions (id, user_id, branch_id, start_time, opening_cash, status, station_id)
                VALUES (?, ?, ?, datetime('now'), ?, 'OPEN', ?)
            `).run(id, data.userId, branchId, openingCash, data.stationId || null);

            this.policyService.writeAuditLog({
                userId: data.userId,
                action: 'POS.SESSION_OPEN',
                entityType: 'POS_SESSION',
                entityId: id,
                newValue: { openingCash, stationId: data.stationId, branchId }
            });

            return { id, status: 'OPEN' as const, resumed: false, branchId };
        });

        try {
            return open();
        } catch (error: any) {
            if (data.stationId && String(error?.code || '').includes('SQLITE_CONSTRAINT')) {
                const existing = this.db.prepare(`
                    SELECT id, user_id, branch_id
                    FROM pos_sessions
                    WHERE station_id = ? AND status = 'OPEN'
                    LIMIT 1
                `).get(data.stationId) as { id: string; user_id: number; branch_id: number } | undefined;
                if (existing && Number(existing.user_id) === Number(data.userId)) {
                    if (Number(existing.branch_id) !== branchId) {
                        throw new AppError('BRANCH_ACCESS_DENIED', 403);
                    }
                    return { id: existing.id, status: 'OPEN' as const, resumed: true, branchId: Number(existing.branch_id) };
                }
                if (existing) {
                    throw new AppError('SESSION_OCCUPIED_BY_OTHER_USER', 409, { stationId: data.stationId });
                }
            }
            throw error;
        }
    }

    async closeSession(data: CloseSessionDTO) {
        if (!Number.isFinite(Number(data.closingCash)) || Number(data.closingCash) < 0) {
            throw new AppError('VALIDATION_ERROR', 422, { reason: 'invalid_closing_cash' });
        }
        this.accessScope.assertSessionAccess(data.userId, data.sessionId, {
            action: 'CLOSE',
            allowAdminClosePermission: true,
            requireOpen: true
        });

        const initialPending = this.db.prepare(`
            SELECT COUNT(*) as count
            FROM orders
            WHERE session_id = ? AND status = 'PENDING_DELIVERY'
        `).get(data.sessionId) as { count: number };

        const initialValidation = await this.policyService.validateCloseSession({
            sessionId: data.sessionId,
            actualCash: data.closingCash,
            pendingDeliveryCount: initialPending.count,
            managerUsername: data.managerUsername,
            managerPassword: data.managerPassword,
            reason: data.reason,
            userId: data.userId
        });

        const closeTxn = this.db.transaction(() => {
            const { session: freshSession } = this.accessScope.assertSessionAccess(data.userId, data.sessionId, {
                action: 'CLOSE',
                allowAdminClosePermission: true,
                requireOpen: true
            });

            const freshPending = this.db.prepare(`
                SELECT COUNT(*) as count
                FROM orders
                WHERE session_id = ? AND status = 'PENDING_DELIVERY'
            `).get(data.sessionId) as { count: number };

            const freshPolicy = this.policyService.evaluateCloseSessionPolicy({
                sessionId: data.sessionId,
                actualCash: data.closingCash,
                pendingDeliveryCount: freshPending.count,
                reason: data.reason,
                userId: data.userId
            });

            if (freshPolicy.blockingReason) {
                const stateChangedIntoBlock =
                    (freshPolicy.requiresReason && !initialValidation.requiresReason)
                    || (freshPolicy.requiresPendingDeliveryApproval && !initialValidation.requiresPendingDeliveryApproval);
                if (stateChangedIntoBlock) {
                    throw new AppError('SESSION_STATE_CHANGED', 409, {
                        expectedCash: freshPolicy.expectedCash,
                        cashDifference: freshPolicy.cashDifference,
                        pendingDeliveryCount: freshPending.count
                    });
                }
                throw new Error(freshPolicy.blockingReason);
            }

            const freshNeedsApproval =
                freshPolicy.requiresCashDifferenceApproval || freshPolicy.requiresPendingDeliveryApproval;

            if (freshNeedsApproval) {
                const approvalNowNeededWithoutGrant = !initialValidation.closeApprovedBy;
                const cashApprovalNewlyTriggered =
                    freshPolicy.requiresCashDifferenceApproval && !initialValidation.requiresCashDifferenceApproval;
                const pendingApprovalNewlyTriggered =
                    freshPolicy.requiresPendingDeliveryApproval && !initialValidation.requiresPendingDeliveryApproval;
                const approvedCashDiffChanged =
                    freshPolicy.requiresCashDifferenceApproval
                    && Math.abs(freshPolicy.cashDifference - initialValidation.cashDifference) > 0.001;
                const approvedPendingCountChanged =
                    freshPolicy.requiresPendingDeliveryApproval
                    && freshPending.count !== initialPending.count;

                if (
                    approvalNowNeededWithoutGrant
                    || cashApprovalNewlyTriggered
                    || pendingApprovalNewlyTriggered
                    || approvedCashDiffChanged
                    || approvedPendingCountChanged
                ) {
                    throw new AppError('SESSION_STATE_CHANGED', 409, {
                        expectedCash: freshPolicy.expectedCash,
                        cashDifference: freshPolicy.cashDifference,
                        pendingDeliveryCount: freshPending.count
                    });
                }
            }

            const finalApprovedBy = freshPolicy.adminApprover
                ? data.userId
                : (freshNeedsApproval ? initialValidation.closeApprovedBy : undefined);

            if (freshNeedsApproval && !freshPolicy.adminApprover) {
                if (!initialValidation.approvalToken) {
                    throw new AppError('SESSION_STATE_CHANGED', 409, {
                        expectedCash: freshPolicy.expectedCash,
                        cashDifference: freshPolicy.cashDifference,
                        pendingDeliveryCount: freshPending.count
                    });
                }
                this.policyService.assertApprovalStillValid(initialValidation.approvalToken, {
                    action: initialValidation.requiresCashDifferenceApproval
                        ? 'CLOSE_SESSION_CASH_DIFF'
                        : 'CLOSE_SESSION_PENDING_DELIVERY',
                    entityType: 'POS_SESSION',
                    entityId: data.sessionId,
                    targetBranchId: freshSession.branch_id,
                    amount: freshPolicy.cashDifference,
                    requestedBy: data.userId
                });
            }

            const info = this.db.prepare(`
                UPDATE pos_sessions
                SET
                    end_time = datetime('now'),
                    closing_cash = ?,
                    actual_cash = ?,
                    expected_cash = ?,
                    cash_difference = ?,
                    cash_difference_reason = ?,
                    status = 'CLOSED',
                    notes = ?,
                    closed_by = ?,
                    close_approved_by = ?
                WHERE id = ? AND status = 'OPEN'
            `).run(
                data.closingCash,
                data.closingCash,
                freshPolicy.expectedCash,
                freshPolicy.cashDifference,
                data.reason || null,
                data.notes || null,
                data.userId,
                finalApprovedBy || null,
                data.sessionId
            );

            if (info.changes === 0) {
                throw new AppError('SESSION_CLOSED', 409, { sessionId: data.sessionId });
            }

            if (this.hasTable('z_report_requests')) {
                const closeRecon = this.cashReconciliationService.getSession(data.sessionId);
                const salesSnap = this.db.prepare(`
                    SELECT COALESCE(SUM(total_amount), 0) AS total
                    FROM orders
                    WHERE session_id = ? AND status IN ('COMPLETED', 'RETURNED')
                `).get(data.sessionId) as { total: number } | undefined;
                const returnsSnap = this.db.prepare(`
                    SELECT COALESCE(SUM(r.total_refund), 0) AS total
                    FROM returns r
                    JOIN orders o ON o.id = r.original_order_id
                    WHERE o.session_id = ?
                `).get(data.sessionId) as { total: number } | undefined;
                const pendingDelSnap = this.db.prepare(`
                    SELECT COALESCE(SUM(total_amount), 0) AS total
                    FROM orders
                    WHERE session_id = ? AND status = 'PENDING_DELIVERY' AND payment_status = 'UNPAID'
                `).get(data.sessionId) as { total: number } | undefined;
                const cashierRow = this.db.prepare(`
                    SELECT s.end_time, u.username AS cashier, b.name AS branch_name
                    FROM pos_sessions s
                    LEFT JOIN users u ON u.id = s.user_id
                    LEFT JOIN branches b ON b.id = s.branch_id
                    WHERE s.id = ?
                `).get(data.sessionId) as { end_time?: string; cashier?: string; branch_name?: string } | undefined;

                const zSnapshot = {
                    sessionId: data.sessionId,
                    branchId: freshSession.branch_id ?? null,
                    branchName: cashierRow?.branch_name || '',
                    stationId: freshSession.station_id ?? null,
                    currencyCode: this.currencyService.getConfiguration().currencyCode,
                    cashier: cashierRow?.cashier || '',
                    openingCash: closeRecon.openingCash,
                    expectedCash: freshPolicy.expectedCash,
                    actualCash: data.closingCash,
                    cashDifference: freshPolicy.cashDifference,
                    cashIn: closeRecon.cashIn,
                    cashOut: closeRecon.cashOut,
                    cashSales: closeRecon.cashSales,
                    cashRefunds: closeRecon.cashRefunds,
                    salesTotal: Number(salesSnap?.total || 0),
                    returnsTotal: Number(returnsSnap?.total || 0),
                    pendingDeliveryTotal: Number(pendingDelSnap?.total || 0),
                    closedAt: cashierRow?.end_time || new Date().toISOString()
                };

                if (this.hasColumn('z_report_requests', 'snapshot_json')) {
                    this.db.prepare(`
                        INSERT OR IGNORE INTO z_report_requests (id, session_id, branch_id, station_id, status, snapshot_json)
                        VALUES (?, ?, ?, ?, 'PENDING', ?)
                    `).run(randomUUID(), data.sessionId, freshSession.branch_id ?? null, freshSession.station_id ?? null, JSON.stringify(zSnapshot));
                } else {
                    this.db.prepare(`
                        INSERT OR IGNORE INTO z_report_requests (id, session_id, branch_id, station_id, status)
                        VALUES (?, ?, ?, ?, 'PENDING')
                    `).run(randomUUID(), data.sessionId, freshSession.branch_id ?? null, freshSession.station_id ?? null);
                }
            }

            this.policyService.writeAuditLog({
                userId: data.userId,
                action: 'POS.SESSION_CLOSE',
                entityType: 'POS_SESSION',
                entityId: data.sessionId,
                newValue: {
                    actualCash: data.closingCash,
                    expectedCash: freshPolicy.expectedCash,
                    cashDifference: freshPolicy.cashDifference,
                    reason: data.reason,
                    approvedBy: finalApprovedBy,
                    requiresApproval: freshNeedsApproval
                },
                approvedBy: finalApprovedBy,
                reason: data.reason
            });

            return {
                expectedCash: freshPolicy.expectedCash,
                cashDifference: freshPolicy.cashDifference,
                approvedBy: finalApprovedBy,
                requiresApproval: freshNeedsApproval
            };
        });

        const committed = closeTxn();
        const reportPrint = this.queueZReport(data.sessionId);
        return {
            success: true,
            expectedCash: committed.expectedCash,
            cashDifference: committed.cashDifference,
            approvedBy: committed.approvedBy,
            requiresApproval: committed.requiresApproval,
            printJobs: reportPrint.job ? [{ id: reportPrint.job.id, type: 'REPORT' }] : [],
            printErrors: reportPrint.error ? [{ type: 'REPORT', message: reportPrint.error }] : []
        };
    }

    getActiveSession(userId: number, stationId?: string, strictStation = false, requestedBranchId?: number) {
        const scopedBranchId = this.accessScope.resolveBranch(userId, requestedBranchId);
        const branchClause = scopedBranchId !== undefined ? ' AND branch_id = ?' : '';
        const branchParams = scopedBranchId !== undefined ? [scopedBranchId] : [];

        if (strictStation && stationId) {
            return this.db.prepare(
                `SELECT id, status, branch_id, start_time, station_id, user_id FROM pos_sessions WHERE station_id = ? AND user_id = ? AND status = 'OPEN'${branchClause} ORDER BY start_time DESC LIMIT 1`
            ).get(stationId, userId, ...branchParams) || null;
        }

        let sql = `SELECT id, status, branch_id, start_time, station_id, user_id FROM pos_sessions WHERE user_id = ? AND status = 'OPEN'${branchClause}`;
        const params: any[] = [userId, ...branchParams];

        if (stationId) {
            sql += " ORDER BY CASE WHEN station_id = ? THEN 0 ELSE 1 END, start_time DESC LIMIT 1";
            params.push(stationId);
        } else {
            sql += " ORDER BY start_time DESC LIMIT 1";
        }

        return this.db.prepare(sql).get(...params);
    }

    getStationStatus(userId: number, stationId: string) {
        const actorScope = this.accessScope.resolveUserScope(userId);
        const openOnStation = this.db.prepare(`
            SELECT s.id, s.user_id, s.branch_id, s.start_time, s.station_id
            FROM pos_sessions s
            WHERE s.station_id = ? AND s.status = 'OPEN'
            ORDER BY s.start_time DESC
            LIMIT 1
        `).get(stationId) as { id: string; user_id: number; branch_id: number; start_time: string; station_id: string } | undefined;

        if (!openOnStation) {
            return { state: 'AVAILABLE' as const, stationId };
        }
        if (Number(openOnStation.user_id) === Number(actorScope.userId)) {
            if (!actorScope.isAdmin && Number(openOnStation.branch_id) !== Number(actorScope.branchId)) {
                return { state: 'OCCUPIED_BY_OTHER' as const, stationId };
            }
            return { state: 'OWN_SESSION' as const, stationId, session: openOnStation };
        }
        return { state: 'OCCUPIED_BY_OTHER' as const, stationId };
    }

    getSessionStats(sessionId: string, actorUserId?: number) {
        if (actorUserId !== undefined) {
            this.accessScope.assertSessionAccess(actorUserId, sessionId, {
                action: 'VIEW',
                allowViewAllPermission: true,
                requireOpen: false
            });
        }
        const session = this.db.prepare('SELECT opening_cash FROM pos_sessions WHERE id = ?').get(sessionId) as { opening_cash: number } | undefined;
        const sessionInfo = this.db.prepare(`
            SELECT s.id, s.user_id, u.username as user_name, s.branch_id, b.name as branch_name,
                   s.start_time, s.end_time, s.status, s.station_id, s.opening_cash, s.closing_cash,
                   s.actual_cash, s.expected_cash, s.cash_difference, s.cash_difference_reason, s.notes
            FROM pos_sessions s
            LEFT JOIN users u ON u.id = s.user_id
            LEFT JOIN branches b ON b.id = s.branch_id
            WHERE s.id = ?
        `).get(sessionId) as any;
        const cashMovements = this.db.prepare(`
            SELECT id, type, amount, reason, created_at
            FROM cash_movements
            WHERE session_id = ?
            ORDER BY created_at ASC
        `).all(sessionId) as Array<{ id: string; type: string; amount: number; reason: string; created_at: string }>;

        const sales = this.db.prepare(`
            SELECT COUNT(*) as count, COALESCE(SUM(total_amount), 0) as total, COALESCE(SUM(discount_amount), 0) as total_discounts
            FROM orders
            WHERE session_id = ? AND status IN ('COMPLETED', 'RETURNED')
        `).get(sessionId) as { count: number; total: number; total_discounts: number } | undefined;

        const openTableChecks = this.db.prepare(`
            SELECT COUNT(*) as count, COALESCE(SUM(total_amount), 0) as total
            FROM orders
            WHERE session_id = ?
              AND order_type = 'DINE_IN'
              AND status = 'OPEN_CHECK'
              AND payment_status = 'UNPAID'
        `).get(sessionId) as { count: number; total: number } | undefined;

        const returns = this.db.prepare(`
            SELECT COUNT(*) as count, COALESCE(SUM(r.total_refund), 0) as total
            FROM returns r
            JOIN orders o ON o.id = r.original_order_id
            WHERE o.session_id = ?
        `).get(sessionId) as { count: number; total: number } | undefined;

        const collectionsByMethod = this.db.prepare(`
            SELECT p.method, COALESCE(SUM(COALESCE(p.base_total_amount, p.amount)), 0) as total
            FROM payments p
            LEFT JOIN orders o ON o.id = p.order_id
            WHERE COALESCE(p.session_id, o.session_id) = ?
              AND p.type IN ('PAYMENT', 'DELIVERY_COLLECTION')
              AND p.status = 'COMPLETED'
            GROUP BY p.method
        `).all(sessionId) as Array<{ method: string; total: number }>;

        const refundsByMethod = this.db.prepare(`
            SELECT p.method, COALESCE(SUM(COALESCE(p.base_total_amount, p.amount)), 0) as total
            FROM payments p
            LEFT JOIN orders o ON o.id = p.order_id
            WHERE COALESCE(p.session_id, o.session_id) = ?
              AND p.type = 'REFUND'
              AND p.status = 'REFUNDED'
            GROUP BY p.method
        `).all(sessionId) as Array<{ method: string; total: number }>;

        const paymentSummary = collectionsByMethod.reduce((summary, row) => {
            summary[String(row.method || '').toLowerCase()] = Number(row.total || 0);
            return summary;
        }, {} as Record<string, number>);

        const refundSummary = refundsByMethod.reduce((summary, row) => {
            summary[String(row.method || '').toLowerCase()] = Number(row.total || 0);
            return summary;
        }, {} as Record<string, number>);

        const pendingDelivery = this.db.prepare(`
            SELECT COUNT(*) as count, COALESCE(SUM(total_amount), 0) as total
            FROM orders
            WHERE session_id = ?
              AND status = 'PENDING_DELIVERY'
              AND payment_status = 'UNPAID'
        `).get(sessionId) as { count: number; total: number };

        const cogs = this.db.prepare(`
            SELECT SUM(ol.quantity * COALESCE(ol.cost_at_time, p.cost, 0)) as total
            FROM order_lines ol
            JOIN orders o ON o.id = ol.order_id
            JOIN products p ON p.id = ol.product_id
            WHERE o.session_id = ?
              AND o.status IN ('COMPLETED', 'RETURNED')
        `).get(sessionId) as { total: number };

        const totalSales = Number(sales?.total || 0);
        const totalReturns = Number(returns?.total || 0);
        const totalDiscounts = Number(sales?.total_discounts || 0);
        const netAmount = totalSales - totalReturns;

        const cashReconciliation = this.cashReconciliationService.getSession(sessionId);
        const openingCash = cashReconciliation.openingCash;
        const cashInTotal = cashReconciliation.cashIn;
        const cashOutTotal = cashReconciliation.cashOut;
        const netCashFlow = cashReconciliation.cashSales + cashInTotal - cashReconciliation.cashRefunds - cashOutTotal;

        const isClosed = String(sessionInfo?.status || '').toUpperCase() === 'CLOSED';
        const storedActual = sessionInfo?.actual_cash ?? sessionInfo?.closing_cash;
        const hasStoredCloseSnapshot = isClosed
            && sessionInfo?.expected_cash !== null
            && sessionInfo?.expected_cash !== undefined
            && storedActual !== null
            && storedActual !== undefined;

        const expectedCash: number | null = isClosed
            ? (hasStoredCloseSnapshot ? Number(sessionInfo.expected_cash) : null)
            : cashReconciliation.expectedCash;
        const actualCash: number | null = storedActual !== null && storedActual !== undefined
            ? Number(storedActual)
            : null;
        const cashDifference: number | null = isClosed
            ? (hasStoredCloseSnapshot
                ? (sessionInfo.cash_difference !== null && sessionInfo.cash_difference !== undefined
                    ? Number(sessionInfo.cash_difference)
                    : Number(actualCash) - Number(expectedCash))
                : null)
            : null;
        const snapshotStatus = isClosed
            ? (hasStoredCloseSnapshot ? ('STORED' as const) : ('HISTORICAL_SNAPSHOT_UNAVAILABLE' as const))
            : ('LIVE' as const);

        return {
            sessionInfo,
            snapshotStatus,
            actualCash,
            cashDifference,
            cashMovements,
            totalSales,
            completedSalesTotal: totalSales,
            completedSalesCount: sales?.count || 0,
            salesCount: sales?.count || 0,
            totalReturns,
            returnedSalesTotal: totalReturns,
            totalDiscounts,
            returnsCount: returns?.count || 0,
            netAmount,
            openingCash,
            cashIn: cashInTotal,
            cashOut: cashOutTotal,
            netCashFlow,
            expectedCash,
            cashCollections: cashReconciliation.cashSales,
            cashPayments: paymentSummary.cash || 0,
            cardPayments: paymentSummary.card || 0,
            transferPayments: paymentSummary.transfer || 0,
            creditSales: paymentSummary.credit || 0,
            creditPayments: paymentSummary.credit || 0,
            refundsByMethod: refundSummary,
            openTableChecksCount: Number(openTableChecks?.count || 0),
            openTableChecksAmount: Number(openTableChecks?.total || 0),
            pendingDeliveryCount: pendingDelivery?.count || 0,
            pendingDeliveryAmount: pendingDelivery?.total || 0,
            cogs: cogs?.total || 0,
            grossMargin: netAmount - (cogs?.total || 0),
            closeReport: {
                cash: paymentSummary.cash || 0,
                card: paymentSummary.card || 0,
                transfer: paymentSummary.transfer || 0,
                credit: paymentSummary.credit || 0,
                pendingDelivery: pendingDelivery?.total || 0,
                openTableChecks: Number(openTableChecks?.total || 0),
                returns: totalReturns,
                refunds: Object.values(refundSummary).reduce((sum, val) => sum + val, 0),
                discounts: totalDiscounts,
                cogs: cogs?.total || 0,
                grossMargin: netAmount - (cogs?.total || 0)
            }
        };
    }

    private async recordCashMovement(type: 'CASH_IN' | 'CASH_OUT', data: CashMovementDTO, userId: number) {
        const amount = Number(data.amount);
        if (!Number.isFinite(amount) || amount <= 0) {
            throw new AppError('VALIDATION_ERROR', 422, { reason: 'invalid_cash_movement_amount' });
        }
        const reason = String(data.reason || '').trim();
        if (!reason) {
            throw new AppError('VALIDATION_ERROR', 422, { reason: 'cash_movement_reason_required' });
        }
        if (data.method && data.method !== 'CASH') {
            throw new AppError('VALIDATION_ERROR', 422, { reason: 'cash_only_movement' });
        }

        const { session } = this.accessScope.assertSessionAccess(userId, data.sessionId, {
            action: 'CASH_MOVEMENT'
        });
        if (session.branch_id === null || session.branch_id === undefined) {
            throw new AppError('BRANCH_ACCESS_DENIED', 403, { reason: 'session_branch_missing' });
        }

        const operationType = `POS_${type}`;
        const opScope = {
            operationType,
            userId,
            branchId: Number(session.branch_id),
            sessionId: data.sessionId,
            stationId: session.station_id ?? undefined
        };
        const payloadV1 = {
            sessionId: data.sessionId,
            type,
            amount,
            reason,
            method: data.method || 'CASH'
        };
        const legacyHash = hashOperationPayload(payloadV1);
        const payloadHash = hashOperationPayload({
            ...payloadV1,
            userId,
            branchId: Number(session.branch_id)
        });

        const cached = this.operationIdempotency.lookup<any>(opScope, data.clientOperationUuid, payloadHash, {
            legacyHashes: [legacyHash]
        });
        if (cached.hit) {
            return { ...cached.response, idempotent: true };
        }

        if (session.status !== 'OPEN') {
            throw new AppError('SESSION_CLOSED', 409, { sessionId: data.sessionId });
        }

        const currency = this.currencyService.assertPosBaseCurrencyCompatible();

        let approvalToken: import('./policy.service').ManagerApprovalToken | undefined;
        const posSettings = this.settingsService.getSettings('pos') || {};
        const cashOutThreshold = Number(posSettings.managerRequiredCashOutAmount || 0);
        if (type === 'CASH_OUT' && cashOutThreshold > 0 && amount >= cashOutThreshold) {
            if (!data.managerUsername) {
                throw new Error('إخراج نقدي بهذا المبلغ يتطلب موافقة مدير.');
            }
            const approval = await this.policyService.requireManagerApproval(
                data.managerUsername,
                data.managerPassword,
                'POS_CASH_OUT',
                'POS_SESSION',
                data.sessionId,
                userId,
                reason,
                PERMISSIONS.POS_CASH_OUT_APPROVE,
                { targetBranchId: Number(session.branch_id), amount }
            );
            approvalToken = approval.token;
        }

        const txn = this.db.transaction(() => {
            const replayed = this.operationIdempotency.lookup<any>(opScope, data.clientOperationUuid, payloadHash, {
                legacyHashes: [legacyHash]
            });
            if (replayed.hit) {
                return { ...replayed.response, idempotent: true };
            }

            const { session: freshSession } = this.accessScope.assertSessionAccess(userId, data.sessionId, {
                action: 'CASH_MOVEMENT',
                requireOpen: true
            });

            // Re-evaluate currency and manager approval limits inside the transaction right before INSERT.
            const freshCurrency = this.currencyService.assertPosBaseCurrencyCompatible();
            const freshPosSettings = this.settingsService.getSettings('pos') || {};
            const freshThreshold = Number(freshPosSettings.managerRequiredCashOutAmount || 0);
            let finalApprovedBy: number | undefined;
            if (type === 'CASH_OUT' && freshThreshold > 0 && amount >= freshThreshold) {
                if (!approvalToken) {
                    throw new AppError('SESSION_STATE_CHANGED', 409, {
                        reason: 'cash_out_approval_threshold_changed'
                    });
                }
                const validated = this.policyService.assertApprovalStillValid(approvalToken, {
                    action: 'POS_CASH_OUT',
                    entityType: 'POS_SESSION',
                    entityId: data.sessionId,
                    targetBranchId: freshSession.branch_id,
                    amount,
                    requestedBy: userId
                });
                finalApprovedBy = validated.managerId;
            }

            const id = randomUUID();
            this.db.prepare(`
                INSERT INTO cash_movements (id, session_id, branch_id, type, method, amount, reason, status, approved_by, created_by)
                VALUES (?, ?, ?, ?, 'CASH', ?, ?, 'COMPLETED', ?, ?)
            `).run(id, data.sessionId, freshSession.branch_id ?? null, type, amount, reason, finalApprovedBy || null, userId);

            this.syncCashMovementDocument({
                id,
                type,
                branchId: freshSession.branch_id ?? null,
                currencyCode: freshCurrency.currencyCode,
                exchangeRate: freshCurrency.exchangeRate,
                amount,
                userId
            });

            this.policyService.writeAuditLog({
                userId,
                action: type === 'CASH_IN' ? 'POS.CASH_IN' : 'POS.CASH_OUT',
                entityType: 'CASH_MOVEMENT',
                entityId: id,
                newValue: { sessionId: data.sessionId, type, amount, reason },
                reason,
                approvedBy: finalApprovedBy
            });

            const response = { id, sessionId: data.sessionId, type, amount, reason, approvedBy: finalApprovedBy || null };
            this.operationIdempotency.save(opScope, data.clientOperationUuid, payloadHash, 'CASH_MOVEMENT', id, response, 2);
            return response;
        });

        return txn();
    }

    cashIn(data: CashMovementDTO, userId: number) {
        return this.recordCashMovement('CASH_IN', data, userId);
    }

    cashOut(data: CashMovementDTO, userId: number) {
        return this.recordCashMovement('CASH_OUT', data, userId);
    }

    listAllOpenSessions(actorUserId?: number) {
        const params: Array<number> = [];
        let scope = '';
        if (actorUserId !== undefined) {
            const actorScope = this.accessScope.resolveUserScope(actorUserId);
            const mayViewAll = new PermissionService(this.db).hasPermission(
                actorScope.userId,
                actorScope.roleId,
                PERMISSIONS.POS_SESSION_VIEW_ALL
            );
            if (!mayViewAll) {
                scope = ' AND s.user_id = ?';
                params.push(actorScope.userId);
                if (!actorScope.isAdmin && actorScope.branchId !== null) {
                    scope += ' AND s.branch_id = ?';
                    params.push(Number(actorScope.branchId));
                }
            } else if (!actorScope.isAdmin) {
                scope = ' AND s.branch_id = ?';
                params.push(Number(actorScope.branchId));
            }
        }
        const sessions = this.db.prepare(`
            WITH order_totals AS (
                SELECT
                    session_id,
                    COALESCE(SUM(CASE WHEN status <> 'VOID' THEN total_amount ELSE 0 END), 0) AS total_sales,
                    COALESCE(SUM(CASE WHEN status <> 'VOID' THEN discount_amount ELSE 0 END), 0) AS total_discounts
                FROM orders
                GROUP BY session_id
            ), return_totals AS (
                SELECT o.session_id, COALESCE(SUM(r.total_refund), 0) AS total_returns
                FROM returns r
                JOIN orders o ON o.id = r.original_order_id
                GROUP BY o.session_id
            )
            SELECT s.id, s.user_id, u.username as user_name, s.branch_id, b.name as branch_name, 
                   s.start_time, s.opening_cash, s.station_id,
                   COALESCE(ot.total_sales, 0) AS total_sales,
                   COALESCE(ot.total_discounts, 0) AS total_discounts,
                   COALESCE(rt.total_returns, 0) AS total_returns
            FROM pos_sessions s
            JOIN users u ON u.id = s.user_id
            LEFT JOIN branches b ON b.id = s.branch_id
            LEFT JOIN order_totals ot ON ot.session_id = s.id
            LEFT JOIN return_totals rt ON rt.session_id = s.id
            WHERE s.status = 'OPEN'${scope}
            ORDER BY s.start_time DESC
        `).all(...params) as any[];

        const cashMap = this.cashReconciliationService.getSessionsCashMap(sessions.map(s => String(s.id)));

        return sessions.map(s => {
            const totalSales = Number(s.total_sales || 0);
            const totalReturns = Number(s.total_returns || 0);
            const totalDiscounts = Number(s.total_discounts || 0);
            const cash = cashMap.get(String(s.id));
            const expectedCash = cash ? cash.expectedCash : Number(s.opening_cash || 0);
            const {
                total_sales: _totalSales,
                total_returns: _totalReturns,
                total_discounts: _totalDiscounts,
                ...session
            } = s;
            return {
                ...session,
                stats: {
                    totalSales,
                    totalReturns,
                    totalDiscounts,
                    netAmount: totalSales - totalReturns,
                    expectedCash
                }
            };
        });
    }

    getOperationStatusForActor(clientOperationUuid: string, userId: number, operationType?: string) {
        const actor = this.accessScope.resolveUserScope(userId);
        const key = String(clientOperationUuid || '').trim();
        if (!key) {
            throw new AppError('VALIDATION_ERROR', 422, { reason: 'client_operation_uuid_required' });
        }
        const opType = String(operationType || '').trim();
        if (!opType) {
            throw new AppError('VALIDATION_ERROR', 422, { reason: 'operation_type_required' });
        }

        if (opType === 'POS_ORDER') {
            const hasCreatedBy = this.hasColumn('orders', 'created_by');
            const orderRow = this.db.prepare(
                hasCreatedBy
                    ? `SELECT o.id, o.session_id, COALESCE(o.branch_id, s.branch_id) AS branch_id,
                              COALESCE(o.created_by, s.user_id) AS owner_user_id
                       FROM orders o
                       LEFT JOIN pos_sessions s ON s.id = o.session_id
                       WHERE o.client_order_uuid = ?`
                    : `SELECT o.id, o.session_id, COALESCE(o.branch_id, s.branch_id) AS branch_id,
                              s.user_id AS owner_user_id
                       FROM orders o
                       LEFT JOIN pos_sessions s ON s.id = o.session_id
                       WHERE o.client_order_uuid = ?`
            ).get(key) as { id: string; session_id: string | null; branch_id: number | null; owner_user_id: number | null } | undefined;

            if (orderRow) {
                if (orderRow.owner_user_id === null || orderRow.branch_id === null) {
                    throw new AppError('IDEMPOTENCY_OWNERSHIP_REVIEW_REQUIRED', 403);
                }
                if (!actor.isAdmin && actor.branchId !== null && Number(orderRow.branch_id) !== Number(actor.branchId)) {
                    throw new AppError('BRANCH_ACCESS_DENIED', 403);
                }
                if (!actor.isAdmin && Number(orderRow.owner_user_id) !== Number(actor.userId)) {
                    throw new AppError('FORBIDDEN', 403, { reason: 'idempotency_owner_mismatch' });
                }
                return {
                    found: true as const,
                    status: 'COMMITTED' as const,
                    operationType: 'POS_ORDER',
                    resourceType: 'ORDER',
                    resourceId: orderRow.id,
                    branchId: Number(orderRow.branch_id),
                    result: this.mapStoredOrderResult(orderRow.id)
                };
            }
        }

        return this.operationIdempotency.findByKeyForActor(opType, key, {
            userId: actor.userId,
            branchId: actor.branchId,
            isAdmin: actor.isAdmin
        });
    }

    private safeEmitRealtime(type: string, payload: Record<string, unknown>): void {
        try {
            RealtimeService.emitAfterCommit(this.db, type, payload);
        } catch (err) {
            console.error(`[RealtimeService] Failed to emit ${type}:`, err);
        }
    }

    private resolveRecognitionKind(productId: number, productType?: string | null): 'DIRECT' | 'RECIPE' | 'NON_STOCK' {
        if (String(productType || '').toUpperCase() === 'SERVICE') {
            return 'NON_STOCK';
        }
        const hasRecipe = this.db.prepare('SELECT 1 FROM recipes WHERE product_id = ? LIMIT 1').get(productId);
        return hasRecipe ? 'RECIPE' : 'DIRECT';
    }

    private resolveAccountsFromOriginalJournals(
        orderRow?: { id?: string | null; branch_id?: number | null } | null,
        requirements?: { requireSalesAccount?: boolean; requireInventoryAccounts?: boolean }
    ) {
        const orderId = orderRow?.id ? String(orderRow.id) : '';
        if (!orderId) {
            throw new AppError('HISTORICAL_ACCOUNT_RECONCILIATION_REQUIRED', 409, {
                reason: 'missing_order_id_for_historical_account_lookup'
            });
        }

        const authoritativeOrder = this.db.prepare(`
            SELECT o.*, ps.branch_id AS session_branch_id
            FROM orders o
            LEFT JOIN pos_sessions ps ON ps.id = o.session_id
            WHERE o.id = ?
        `).get(orderId) as {
            id: string;
            branch_id: number | null;
            session_branch_id: number | null;
            service_charge?: number | null;
            base_service_charge?: number | null;
        } | undefined;
        const orderBranchId = authoritativeOrder?.branch_id ?? authoritativeOrder?.session_branch_id ?? null;
        if (orderBranchId === null || orderBranchId === undefined) {
            throw new AppError('HISTORICAL_ACCOUNT_RECONCILIATION_REQUIRED', 409, {
                orderId,
                reason: 'unproven_order_branch'
            });
        }

        const cancelledClause = this.hasColumn('journal_entries', 'cancelled_at')
            ? 'AND je.cancelled_at IS NULL'
            : '';
        const hasEntryBranch = this.hasColumn('journal_entries', 'branch_id');
        const entries = this.db.prepare(`
            SELECT je.id${hasEntryBranch ? ', je.branch_id' : ''}
            FROM journal_entries je
            WHERE je.source_id = ?
              AND je.source_type IN ('POS_SALES', 'POS_DELIVERY_COLLECTION')
              AND COALESCE(je.posted, 1) = 1
              ${cancelledClause}
        `).all(orderId) as Array<{ id: string; branch_id?: number | null }>;

        // Original stock movements are the structural evidence linking journals to this order.
        const movements = this.db.prepare(`
            SELECT branch_id, COALESCE(base_quantity, quantity) AS qty, unit_cost
            FROM inventory_movements
            WHERE reference_id = ?
              AND type IN ('SALE', 'RECIPE_CONSUMPTION', 'OUT')
              AND quantity < 0
        `).all(orderId) as Array<{ branch_id: number | null; qty: number | null; unit_cost: number | null }>;
        const movementsInBranch = movements.length > 0
            && movements.every(m => m.branch_id !== null && Number(m.branch_id) === Number(orderBranchId));
        const movementCost = movementsInBranch
            && movements.every(m => m.qty !== null && m.unit_cost !== null && Number(m.unit_cost) >= 0)
            ? movements.reduce((sum, m) => sum + Math.abs(Number(m.qty)) * Number(m.unit_cost), 0)
            : null;

        // A journal without a branch is only in scope when the order's own movements prove it.
        const branchMatchedEntries = entries.filter((entry) => {
            if (entry.branch_id === null || entry.branch_id === undefined) return movementsInBranch;
            return Number(entry.branch_id) === Number(orderBranchId);
        });

        if (branchMatchedEntries.length === 0) {
            throw new AppError('HISTORICAL_ACCOUNT_RECONCILIATION_REQUIRED', 409, {
                orderId,
                reason: entries.length > 0
                    ? 'historical_journal_branch_mismatch'
                    : 'missing_original_journal_entries'
            });
        }

        const entryPlaceholders = branchMatchedEntries.map(() => '?').join(', ');
        const lines = this.db.prepare(`
            SELECT jl.entry_id, jl.account_id, jl.debit, jl.credit, jl.description,
                   a.type AS account_type, a.branch_id AS account_branch_id
            FROM journal_lines jl
            JOIN accounts a ON a.id = jl.account_id
            WHERE jl.entry_id IN (${entryPlaceholders})
        `).all(...branchMatchedEntries.map(e => e.id)) as Array<{
            entry_id: string;
            account_id: number;
            debit: number;
            credit: number;
            description: string | null;
            account_type: string;
            account_branch_id: number | null;
        }>;

        // General (branch-less) accounts are legitimate; another branch's account is not.
        if (lines.some(l => l.account_branch_id !== null && Number(l.account_branch_id) !== Number(orderBranchId))) {
            throw new AppError('HISTORICAL_ACCOUNT_RECONCILIATION_REQUIRED', 409, {
                orderId,
                reason: 'historical_account_branch_mismatch'
            });
        }

        const uniqueIds = (rows: Array<{ account_id: number }>) =>
            Array.from(new Set(rows.map(r => Number(r.account_id)).filter(Boolean)));

        const revenueCreditLines = lines.filter(l => Number(l.credit || 0) > 0 && String(l.account_type).toUpperCase() === 'REVENUE');
        let salesCandidates = uniqueIds(revenueCreditLines);
        if (salesCandidates.length > 1) {
            // A service charge account is excluded only when its label AND the order's recorded amount agree.
            const recorded = [authoritativeOrder?.service_charge, authoritativeOrder?.base_service_charge]
                .map(value => Number(value || 0))
                .filter(value => value > 0);
            const remaining = salesCandidates.filter(accountId => {
                const own = revenueCreditLines.filter(l => Number(l.account_id) === accountId);
                const labelled = own.every(l => String(l.description || '').toLowerCase().includes('service charge'));
                const total = own.reduce((sum, l) => sum + Number(l.credit || 0), 0);
                return !(labelled && recorded.some(value => Math.abs(value - total) <= 0.01));
            });
            salesCandidates = remaining;
        }
        if (salesCandidates.length > 1 || (requirements?.requireSalesAccount !== false && salesCandidates.length !== 1)) {
            throw new AppError('HISTORICAL_ACCOUNT_RECONCILIATION_REQUIRED', 409, {
                orderId,
                reason: salesCandidates.length > 1
                    ? 'ambiguous_historical_sales_account'
                    : 'missing_historical_sales_account'
            });
        }
        const salesId = salesCandidates.length === 1 ? salesCandidates[0] : null;

        // COGS/Inventory proof: every equal-amount EXPENSE-debit/ASSET-credit pairing is a candidate, and a
        // candidate is accepted only when its total reproduces the cost of the original stock movements.
        const linesByEntry = new Map<string, typeof lines>();
        for (const line of lines) {
            const group = linesByEntry.get(line.entry_id) || [];
            group.push(line);
            linesByEntry.set(line.entry_id, group);
        }

        const candidatePairs = new Map<string, { cogsId: number; inventoryId: number; total: number }>();
        for (const entryLines of linesByEntry.values()) {
            const expenseDebits = entryLines.filter(l => Number(l.debit || 0) > 0 && String(l.account_type).toUpperCase() === 'EXPENSE');
            const assetCredits = entryLines.filter(l => Number(l.credit || 0) > 0 && String(l.account_type).toUpperCase() === 'ASSET');
            const matchedInEntry = new Map<string, number>();
            for (const exp of expenseDebits) {
                for (const asset of assetCredits) {
                    if (Math.abs(Number(exp.debit) - Number(asset.credit)) > 0.000001) continue;
                    const key = `${exp.account_id}:${asset.account_id}`;
                    matchedInEntry.set(key, Number(exp.debit));
                }
            }
            for (const [key, amount] of matchedInEntry) {
                const [cogsAccount, inventoryAccount] = key.split(':').map(Number);
                const pair = candidatePairs.get(key) || { cogsId: cogsAccount, inventoryId: inventoryAccount, total: 0 };
                pair.total += amount;
                candidatePairs.set(key, pair);
            }
        }

        const provenPairs = movementCost === null
            ? []
            : [...candidatePairs.values()].filter(pair => Math.abs(pair.total - movementCost) <= 0.01);
        const proven = provenPairs.length === 1 ? provenPairs[0] : null;

        if (!proven && Boolean(requirements?.requireInventoryAccounts)) {
            throw new AppError('HISTORICAL_ACCOUNT_RECONCILIATION_REQUIRED', 409, {
                orderId,
                reason: provenPairs.length > 1
                    ? 'ambiguous_historical_inventory_account'
                    : (candidatePairs.size > 0 ? 'unproven_historical_inventory_role' : 'missing_historical_inventory_account')
            });
        }

        const inventoryId = proven?.inventoryId ?? null;
        const cogsId = proven?.cogsId ?? null;

        const accountingSettings = this.settingsService.getSettings('accounting') || {};
        return {
            cashId: null,
            bankId: null,
            inventoryId,
            salesId,
            cogsId,
            discountsId: null,
            taxPayableId: null,
            serviceChargeId: null,
            tipsPayableId: null,
            deliveryReceivableId: null,
            postingPolicy: accountingSettings.postingPolicy || 'IMMEDIATE'
        } as unknown as ReturnType<POSService['getAccountIds']>;
    }

    private resolveOrderAccountSnapshot(
        orderRow?: { id?: string | null; branch_id?: number | null; account_snapshot_json?: string | null } | null,
        mode: AccountResolutionMode = 'FIRST_RECOGNITION',
        requirements?: { requireSalesAccount?: boolean; requireInventoryAccounts?: boolean }
    ) {
        if (orderRow?.account_snapshot_json) {
            try {
                const parsed = JSON.parse(orderRow.account_snapshot_json);
                if (parsed && typeof parsed === 'object') {
                    const needSales = requirements?.requireSalesAccount !== false;
                    const needInventory = Boolean(requirements?.requireInventoryAccounts);
                    const hasRequiredSales = !needSales || Boolean(parsed.salesId);
                    const hasRequiredInventory = !needInventory || (Boolean(parsed.inventoryId) && Boolean(parsed.cogsId));
                    if (hasRequiredSales && hasRequiredInventory) {
                        return parsed as ReturnType<POSService['getAccountIds']>;
                    }
                }
            } catch {
                // Fall through to mode-specific historical or initial lookup
            }
        }
        if (mode === 'HISTORICAL_REVERSAL') {
            return this.resolveAccountsFromOriginalJournals(orderRow, requirements);
        }
        return this.getAccountIds();
    }

    private persistOrderAccountSnapshot(orderId: string, accounts: ReturnType<POSService['getAccountIds']>): void {
        if (!this.hasColumn('orders', 'account_snapshot_json')) return;
        this.db.prepare('UPDATE orders SET account_snapshot_json = ? WHERE id = ?')
            .run(JSON.stringify(accounts), orderId);
    }

    private getAccountIds() {
        const accountingSettings = this.settingsService.getSettings('accounting') || {};
        const mapping = accountingSettings.chartOfAccountsMapping || {
            posCash: '1010',
            posBank: '1020',
            revenue: '4100',
            discounts: '4200',
            taxPayable: '2200',
            serviceCharge: '4300',
            tipsPayable: '2300',
            inventory: '1200',
            cogs: '5100',
            deliveryReceivable: '1110'
        };

        const getAccountId = (code: string, required = true) => {
            const row = this.db.prepare('SELECT id FROM accounts WHERE code = ?').get(code) as { id: number } | undefined;
            if (!row) {
                if (required) throw new Error(`Account not found for code ${code}. حساب غير موجود برقم ${code}`);
                return null;
            }
            return row.id;
        };

        return {
            cashId: getAccountId(mapping.posCash || '1010'),
            bankId: getAccountId(mapping.posBank || '1020'),
            inventoryId: getAccountId(mapping.inventory || '1200'),
            salesId: getAccountId(mapping.revenue || '4100'),
            cogsId: getAccountId(mapping.cogs || '5100'),
            discountsId: getAccountId(mapping.discounts || '4200', false),
            taxPayableId: getAccountId(mapping.taxPayable || '2200', false),
            serviceChargeId: getAccountId(mapping.serviceCharge || '4300', false),
            tipsPayableId: getAccountId(mapping.tipsPayable || '2300', false),
            deliveryReceivableId: getAccountId(mapping.deliveryReceivable || mapping.receivables || '1110', false),
            postingPolicy: accountingSettings.postingPolicy || 'IMMEDIATE'
        };
    }

    private getDeliveryAccountingPolicy(): DeliveryAccountingPolicy {
        const posSettings = this.settingsService.getSettings('pos') || {};
        const policy = posSettings.deliveryAccountingPolicy;
        if (
            policy === 'RECOGNIZE_ON_ORDER' ||
            policy === 'RECOGNIZE_ON_COLLECTION' ||
            policy === 'RECOGNIZE_ON_DELIVERY'
        ) {
            return policy;
        }
        return 'RECOGNIZE_ON_COLLECTION';
    }

    private resolveDeliveryReceivableAccountId(customerId: number | null | undefined, accounts: ReturnType<POSService['getAccountIds']>) {
        if (customerId) {
            const customer = this.db.prepare('SELECT receivable_account_id FROM customers WHERE id = ?')
                .get(customerId) as { receivable_account_id?: number | null } | undefined;
            if (customer?.receivable_account_id) {
                return customer.receivable_account_id;
            }
        }
        if (!accounts.deliveryReceivableId) {
            throw new Error('Delivery receivable account code 1110 not found.');
        }
        return accounts.deliveryReceivableId;
    }

    private hasInventoryDeduction(orderId: string) {
        const row = this.db.prepare(`
            SELECT 1
            FROM inventory_movements
            WHERE reference_id = ?
              AND quantity < 0
            LIMIT 1
        `).get(orderId);
        return Boolean(row);
    }

    private getOrderSubtotal(orderId: string) {
        const row = this.db.prepare(`
            SELECT SUM(total_price) as total
            FROM order_lines
            WHERE order_id = ?
        `).get(orderId) as { total?: number | null } | undefined;
        return Number(row?.total || 0);
    }

    private roundOperationalMoney(value: number): number {
        return Math.round((Number(value) + Number.EPSILON) * 1_000_000) / 1_000_000;
    }

    private getOrderOperationTotals(orderId: string) {
        const order = this.db.prepare(`
            SELECT discount_amount, service_charge, tips_amount, exchange_rate
            FROM orders
            WHERE id = ?
        `).get(orderId) as any;
        if (!order) throw new Error('الطلب غير موجود.');
        const subtotal = this.roundOperationalMoney(this.getOrderSubtotal(orderId));
        const discount = this.roundOperationalMoney(Math.min(Number(order.discount_amount || 0), subtotal));
        const serviceCharge = this.roundOperationalMoney(Number(order.service_charge || 0));
        const tips = this.roundOperationalMoney(Number(order.tips_amount || 0));
        const total = this.roundOperationalMoney(subtotal - discount + serviceCharge + tips);
        return {
            subtotal,
            discount,
            serviceCharge,
            tips,
            total,
            exchangeRate: Number(order.exchange_rate || 1)
        };
    }

    private assertOrderHasNoCompletedPayments(orderId: string): void {
        const payment = this.db.prepare(`
            SELECT 1
            FROM payments
            WHERE order_id = ?
              AND status = 'COMPLETED'
              AND amount > 0
            LIMIT 1
        `).get(orderId);
        if (payment) {
            throw new Error('لا يمكن تقسيم أو دمج فاتورة تحتوي على تحصيل سابق.');
        }
    }

    private writeOrderOperationTotals(orderId: string, totals: {
        subtotal: number;
        discount: number;
        serviceCharge: number;
        tips: number;
        total: number;
        exchangeRate: number;
    }): void {
        this.db.prepare(`
            UPDATE orders
            SET total_before_discount = ?, discount_amount = ?, service_charge = ?,
                tips_amount = ?, total_amount = ?, base_total_amount = ?
            WHERE id = ?
        `).run(
            totals.subtotal,
            totals.discount,
            totals.serviceCharge,
            totals.tips,
            totals.total,
            this.roundOperationalMoney(totals.total * totals.exchangeRate),
            orderId
        );
    }

    private mapStoredOrderResult(orderId: string) {
        const order = this.db.prepare(`
            SELECT id, order_number, status, total_amount, total_before_discount,
                   discount_amount, discount_type, service_charge, tips_amount,
                   order_type, payment_status, payment_method, delivery_status,
                   currency_code, base_currency_code, exchange_rate,
                   client_order_uuid, created_at
            FROM orders
            WHERE id = ?
        `).get(orderId) as any;
        if (!order) throw new Error('الطلب المحفوظ غير موجود.');

        const rawLines = this.db.prepare(`
            SELECT ol.id, ol.product_id, ol.quantity, ol.unit_price, ol.total_price,
                   ol.cost_at_time, ol.cost_recognition_status, ol.notes,
                   p.name AS product_name
            FROM order_lines ol
            JOIN products p ON p.id = ol.product_id
            WHERE ol.order_id = ?
            ORDER BY ol.id
        `).all(orderId) as any[];
        const lines = this.attachOrderLineAddons(rawLines).map(line => ({
            id: Number(line.id),
            productId: Number(line.product_id),
            productName: line.product_name,
            quantity: Number(line.quantity),
            unitPrice: Number(line.unit_price),
            totalPrice: Number(line.total_price),
            costAtTime: Number(line.cost_at_time || 0),
            costRecognitionStatus: line.cost_recognition_status || 'POSTED',
            note: line.notes || null,
            addons: line.addons
        }));
        const notes = (this.db.prepare(
            'SELECT content FROM order_notes WHERE order_id = ? ORDER BY id'
        ).all(orderId) as Array<{ content: string }>).map(row => row.content);
        const printJobs = this.db.prepare(`
            SELECT id, type
            FROM print_jobs
            WHERE json_extract(payload, '$.order_id') = ?
               OR json_extract(payload, '$.order_number') = ?
            ORDER BY created_at, id
        `).all(orderId, order.order_number) as Array<{ id: string; type: string }>;
        const tickets = this.db.prepare(`
            SELECT kt.id, kt.station_id AS stationId, ks.name AS stationName, kt.status
            FROM kitchen_tickets kt
            LEFT JOIN kitchen_stations ks ON ks.id = kt.station_id
            WHERE kt.order_id = ?
            ORDER BY kt.created_at, kt.id
        `).all(orderId) as any[];
        const warnings = lines.some(line => line.costRecognitionStatus === 'DEFERRED')
            ? ['تكلفة هذا البيع مؤجلة لأن خصم المخزون التلقائي متوقف أو لأن الطلب لم يصل إلى مرحلة الاستهلاك.']
            : [];

        return {
            orderId: order.id,
            orderNumber: order.order_number,
            status: order.status,
            totalAmount: Number(order.total_amount || 0),
            subtotalAmount: Number(order.total_before_discount ?? this.getOrderSubtotal(orderId)),
            discountAmount: Number(order.discount_amount || 0),
            discountType: order.discount_type || null,
            serviceCharge: Number(order.service_charge || 0),
            tipsAmount: Number(order.tips_amount || 0),
            discountClamped: false,
            warnings,
            orderType: order.order_type,
            paymentStatus: order.payment_status,
            paymentMethod: order.payment_method,
            deliveryStatus: order.delivery_status ?? null,
            currencyCode: order.currency_code || null,
            baseCurrencyCode: order.base_currency_code || null,
            exchangeRate: Number(order.exchange_rate || 1),
            clientOrderUuid: order.client_order_uuid || null,
            createdAt: order.created_at,
            items: lines,
            notes,
            kds: { tickets },
            printJobs,
            printErrors: []
        };
    }

    private calculateOrderTotals(orderId: string): {
        subtotal: number;
        discountAmount: number;
        serviceCharge: number;
        tipsAmount: number;
        total: number;
        exchangeRate: number;
        baseTotalAmount: number;
    } {
        const order = this.db.prepare(`
            SELECT discount_amount, service_charge, tips_amount, exchange_rate
            FROM orders
            WHERE id = ?
        `).get(orderId) as { discount_amount?: number; service_charge?: number; tips_amount?: number; exchange_rate?: number } | undefined;
        if (!order) throw new Error('الطلب غير موجود.');
        const subtotal = this.roundOperationalMoney(this.getOrderSubtotal(orderId));
        const discountAmount = this.roundOperationalMoney(Math.min(Number(order.discount_amount || 0), subtotal));
        const serviceCharge = this.roundOperationalMoney(Number(order.service_charge || 0));
        const tipsAmount = this.roundOperationalMoney(Number(order.tips_amount || 0));
        const total = this.roundOperationalMoney(subtotal - discountAmount + serviceCharge + tipsAmount);
        const exchangeRate = Number(order.exchange_rate || 1);
        return {
            subtotal,
            discountAmount,
            serviceCharge,
            tipsAmount,
            total,
            exchangeRate,
            baseTotalAmount: this.roundOperationalMoney(total * exchangeRate)
        };
    }

    private persistOrderTotals(orderId: string, totals: {
        subtotal: number;
        discountAmount: number;
        serviceCharge: number;
        tipsAmount: number;
        total: number;
        baseTotalAmount: number;
    }): number {
        this.db.prepare(`
            UPDATE orders
            SET total_before_discount = ?, discount_amount = ?, service_charge = ?,
                tips_amount = ?, total_amount = ?, base_total_amount = ?
            WHERE id = ?
        `).run(
            totals.subtotal,
            totals.discountAmount,
            totals.serviceCharge,
            totals.tipsAmount,
            totals.total,
            totals.baseTotalAmount,
            orderId
        );
        return totals.total;
    }

    private recalculateOrderTotal(orderId: string): number {
        const computed = this.calculateOrderTotals(orderId);
        return this.persistOrderTotals(orderId, computed);
    }

    private hasSalesRevenueRecognition(orderId: string, salesAccountId: number) {
        const row = this.db.prepare(`
            SELECT 1
            FROM journal_entries je
            JOIN journal_lines jl ON jl.entry_id = je.id
            WHERE je.source_id = ?
              AND jl.account_id = ?
              AND jl.credit > 0
            LIMIT 1
        `).get(orderId, salesAccountId);
        return Boolean(row);
    }

    private buildPosSaleJournalLines(accounts: ReturnType<POSService['getAccountIds']>, input: {
        paymentAccountId: number;
        paymentDescription: string;
        finalAmount: number;
        discountAmount: number;
        subtotal: number;
        taxAmount?: number;
        serviceCharge: number;
        tipsAmount: number;
        totalCogs: number;
    }) {
        const tax = Number(input.taxAmount || 0);
        const hasTaxAccount = tax > 0 && accounts.taxPayableId;
        const netSales = hasTaxAccount ? Math.max(0, input.subtotal - tax) : input.subtotal;

        return [
            { account_id: input.paymentAccountId, debit: input.finalAmount, credit: 0, description: input.paymentDescription },
            ...(input.discountAmount > 0 && accounts.discountsId ? [{ account_id: accounts.discountsId, debit: input.discountAmount, credit: 0, description: 'Sale discount' }] : []),
            {
                account_id: accounts.salesId!,
                debit: 0,
                credit: netSales
                    + (!accounts.serviceChargeId ? input.serviceCharge : 0)
                    + (!accounts.tipsPayableId ? input.tipsAmount : 0)
                    + (!hasTaxAccount ? tax : 0),
                description: 'Sales revenue'
            },
            ...(hasTaxAccount ? [{ account_id: accounts.taxPayableId!, debit: 0, credit: tax, description: 'Tax payable (VAT)' }] : []),
            ...(input.serviceCharge > 0 && accounts.serviceChargeId ? [{ account_id: accounts.serviceChargeId, debit: 0, credit: input.serviceCharge, description: 'Service charge' }] : []),
            ...(input.tipsAmount > 0 && accounts.tipsPayableId ? [{ account_id: accounts.tipsPayableId, debit: 0, credit: input.tipsAmount, description: 'Tips payable' }] : []),
            ...(input.totalCogs > 0 ? [
                { account_id: accounts.cogsId!, debit: input.totalCogs, credit: 0, description: 'COGS' },
                { account_id: accounts.inventoryId!, debit: 0, credit: input.totalCogs, description: 'Inventory reduction' }
            ] : [])
        ].filter(line => line.account_id !== null && line.account_id !== undefined);
    }

    private recognizeDeliveryInventory(order: any, userId: number) {
        if (this.hasInventoryDeduction(order.id)) {
            const row = this.db.prepare(`
                SELECT ABS(SUM(quantity * unit_cost)) as total
                FROM inventory_movements
                WHERE reference_id = ?
                  AND quantity < 0
            `).get(order.id) as { total?: number | null } | undefined;
            return Number(row?.total || 0);
        }

        const inventorySettings = this.settingsService.getSettings('inventory') || {};
        if (inventorySettings.autoDeductStockOnSale === false) {
            this.db.prepare(`
                UPDATE order_lines
                SET cost_recognition_status = 'DEFERRED'
                WHERE order_id = ?
            `).run(order.id);
            return 0;
        }
        const lines = this.db.prepare(`
            SELECT id, product_id, quantity
            FROM order_lines
            WHERE order_id = ?
        `).all(order.id) as Array<{ id: number; product_id: number; quantity: number }>;

        let totalCogs = 0;
        const hasRecognitionKindCol = this.hasColumn('order_lines', 'inventory_recognition_kind');
        for (const line of lines) {
            const stockResult = this.inventoryService.processSale(
                line.product_id,
                line.quantity,
                order.id,
                order.effective_branch_id ?? order.branch_id ?? null,
                userId,
                inventorySettings.allowNegativeStock === true
            );
            totalCogs += stockResult.totalCost;
            if (hasRecognitionKindCol && (stockResult as any).recognitionKind) {
                this.db.prepare("UPDATE order_lines SET cost_at_time = ?, cost_recognition_status = 'POSTED', inventory_recognition_kind = ? WHERE id = ?")
                    .run(stockResult.unitCost, (stockResult as any).recognitionKind, line.id);
            } else {
                this.db.prepare("UPDATE order_lines SET cost_at_time = ?, cost_recognition_status = 'POSTED' WHERE id = ?")
                    .run(stockResult.unitCost, line.id);
            }
            this.inventoryService.recordOrderLineInventoryAllocations(line.id, stockResult.movements || []);
        }
        return totalCogs;
    }

    private assertTxnDatabaseEpoch(expectedEpoch?: string): string {
        const currentEpoch = getOrCreateDatabaseEpoch();
        if (expectedEpoch !== undefined) {
            assertOperationDatabaseEpoch(expectedEpoch, currentEpoch);
        }
        return currentEpoch;
    }

    private getSequenceDateKey(now = new Date()): string {
        const year = now.getFullYear();
        const month = String(now.getMonth() + 1).padStart(2, '0');
        const day = String(now.getDate()).padStart(2, '0');
        return `${year}${month}${day}`;
    }

    private buildOrderNumber(branchId: number, sequenceDate: string, value: number): string {
        return `BR${branchId}-${sequenceDate}-${String(value).padStart(6, '0')}`;
    }

    private nextOrderNumber(branchId: number): string {
        const sequenceDate = this.getSequenceDateKey();
        const scope = 'ORDER';

        this.db.prepare(`
            INSERT OR IGNORE INTO sequences (scope, sequence_date, branch_id, current_value)
            VALUES (?, ?, ?, 0)
        `).run(scope, sequenceDate, branchId);

        for (let attempt = 0; attempt < 100; attempt += 1) {
            this.db.prepare(`
                UPDATE sequences
                SET current_value = current_value + 1
                WHERE scope = ? AND sequence_date = ? AND branch_id = ?
            `).run(scope, sequenceDate, branchId);

            const row = this.db.prepare(`
                SELECT current_value
                FROM sequences
                WHERE scope = ? AND sequence_date = ? AND branch_id = ?
            `).get(scope, sequenceDate, branchId) as { current_value: number } | undefined;

            if (!row) {
                throw new Error('Order sequence is not available.');
            }

            const orderNumber = this.buildOrderNumber(branchId, sequenceDate, row.current_value);
            const existing = this.db.prepare('SELECT 1 FROM orders WHERE order_number = ?').get(orderNumber);
            if (!existing) {
                return orderNumber;
            }
        }

        throw new Error('Unable to generate a unique order number.');
    }

    private buildCreateOrderHashPair(data: CreateOrderDTO) {
        const legacyHash = hashOperationPayload({
            sessionId: data.sessionId,
            orderType: data.orderType || 'DINE_IN',
            paymentMode: data.paymentMode || 'PAY_NOW',
            paymentMethod: data.paymentMethod || 'CASH',
            customerId: data.customerId || null,
            tableId: data.tableId || null,
            tableNumber: data.tableNumber || null,
            discountAmount: Number(data.discountAmount || 0),
            discountType: data.discountType || 'PERCENTAGE',
            serviceCharge: Number(data.serviceCharge || 0),
            tipsAmount: Number(data.tipsAmount || 0),
            items: data.items.map(item => ({
                productId: Number(item.productId),
                quantity: Number(item.quantity),
                addons: (item.addons || []).map(a => ({ addonId: Number(a.addonId), quantity: Number(a.quantity || 1) }))
            }))
        });

        const v2Payload = {
            sessionId: data.sessionId,
            orderType: data.orderType || 'DINE_IN',
            paymentMode: data.paymentMode || 'PAY_NOW',
            paymentMethod: data.paymentMethod || 'CASH',
            customerId: data.customerId || null,
            customerName: data.customerName ?? null,
            customerPhone: data.customerPhone ?? null,
            tableId: data.tableId || null,
            tableNumber: data.tableNumber || null,
            items: data.items.map(item => ({
                productId: Number(item.productId),
                quantity: Number(item.quantity),
                note: item.note ?? null,
                addons: (item.addons || []).map(a => ({ addonId: Number(a.addonId), quantity: Number(a.quantity || 1) }))
            })),
            notes: Array.isArray(data.notes) ? data.notes : [],
            discountAmount: Number(data.discountAmount || 0),
            discountType: data.discountType || 'PERCENTAGE',
            discountRuleId: data.discountRuleId || null,
            couponCode: data.couponCode ?? null,
            discountReason: data.discountReason ?? null,
            serviceCharge: Number(data.serviceCharge || 0),
            tipsAmount: Number(data.tipsAmount || 0),
            deliveryAddress: data.deliveryAddress ?? null,
            deliveryPhone: data.deliveryPhone ?? null,
            deliveryCourierPhone: data.deliveryCourierPhone ?? null,
            deliveryCourierId: data.deliveryCourierId || null,
            deliveryPersonName: data.deliveryPersonName ?? null,
            deliveryNotes: data.deliveryNotes ?? null,
            deliveryCommissionAmount: data.deliveryCommissionAmount ?? null,
            deliveryCommissionType: data.deliveryCommissionType ?? null,
            deliveryCourierOneTime: Boolean(data.deliveryCourierOneTime),
            printNow: data.printNow ?? null,
            printTypes: data.printTypes ?? null,
            receiptIntent: data.receiptIntent ?? null,
            kitchenIntent: data.kitchenIntent ?? null
        };
        const v2Hash = hashOperationPayload(v2Payload);
        const v3Hash = hashOperationPayload({
            ...v2Payload,
            sourceDocumentType: data.sourceDocumentType ?? null,
            sourceDocumentId: data.sourceDocumentId ?? null
        });

        return { legacyHash, v2Hash, v3Hash };
    }

    private resolveExistingOrderByClientUuid(
        clientOrderUuid: string,
        actorScope: { userId: number; isAdmin: boolean; branchId: number | null },
        hashes: { legacyHash: string; v2Hash: string; v3Hash: string },
        hasOrderPayloadHash: boolean,
        hasOrderPayloadHashVersion: boolean,
        hasOrderCreatedBy: boolean,
        targetSessionId?: string
    ) {
        const payloadCol = hasOrderPayloadHash ? 'o.payload_hash' : 'NULL AS payload_hash';
        const versionCol = hasOrderPayloadHashVersion ? 'COALESCE(o.payload_hash_version, 1) AS payload_hash_version' : '1 AS payload_hash_version';
        const ownerCol = hasOrderCreatedBy ? 'COALESCE(o.created_by, s.user_id) AS owner_user_id' : 's.user_id AS owner_user_id';
        const existing = this.db.prepare(`
            SELECT o.id, o.session_id, COALESCE(o.branch_id, s.branch_id) AS branch_id,
                   ${ownerCol}, ${payloadCol}, ${versionCol}
            FROM orders o
            LEFT JOIN pos_sessions s ON s.id = o.session_id
            WHERE o.client_order_uuid = ?
        `).get(clientOrderUuid) as {
            id: string;
            session_id: string | null;
            branch_id: number | null;
            owner_user_id: number | null;
            payload_hash?: string | null;
            payload_hash_version?: number | null;
        } | undefined;

        if (!existing) return null;

        if (existing.owner_user_id === null || existing.owner_user_id === undefined || existing.branch_id === null || existing.branch_id === undefined) {
            throw new AppError('IDEMPOTENCY_OWNERSHIP_REVIEW_REQUIRED', 403, {
                reason: 'order_ownership_unverified'
            });
        }
        if (!actorScope.isAdmin && Number(existing.branch_id) !== Number(actorScope.branchId)) {
            throw new AppError('BRANCH_ACCESS_DENIED', 403, {
                reason: 'idempotency_branch_mismatch'
            });
        }
        if (Number(existing.owner_user_id) !== Number(actorScope.userId)) {
            throw new AppError('FORBIDDEN', 403, {
                reason: 'idempotency_owner_mismatch'
            });
        }
        if (targetSessionId && existing.session_id && String(existing.session_id) !== String(targetSessionId)) {
            throw new AppError('IDEMPOTENCY_SCOPE_MISMATCH', 409, {
                reason: 'idempotency_session_mismatch',
                clientOrderUuid
            });
        }

        if (!existing.payload_hash || String(existing.payload_hash).trim().length === 0) {
            throw new AppError('IDEMPOTENCY_OWNERSHIP_REVIEW_REQUIRED', 409, {
                clientOrderUuid,
                reason: 'missing_legacy_payload_hash'
            });
        }

        const version = Number(existing.payload_hash_version || 1);
        const matches = version >= 3
            ? existing.payload_hash === hashes.v3Hash
            : version === 2
                ? (existing.payload_hash === hashes.v3Hash || existing.payload_hash === hashes.v2Hash)
                : (existing.payload_hash === hashes.v3Hash || existing.payload_hash === hashes.v2Hash || existing.payload_hash === hashes.legacyHash);
        if (!matches) {
            throw new AppError('IDEMPOTENCY_CONFLICT', 409, { clientOrderUuid });
        }

        return { ...this.mapStoredOrderResult(existing.id), idempotent: true };
    }

    createOrder(data: CreateOrderDTO, userId: number) {
        const committed = this.createOrderInternal(data, userId, data);
        return this.finalizeCommittedOrderEffects(committed, userId);
    }

    private toReplayedCommittedOrderResult(replayed: any, branchId = 0): CommittedOrderResult {
        return {
            orderId: String(replayed.orderId),
            orderNumber: String(replayed.orderNumber || ''),
            branchId,
            totalAmount: Number(replayed.totalAmount || 0),
            subtotalAmount: Number(replayed.subtotalAmount || 0),
            discountAmount: Number(replayed.discountAmount || 0),
            discountClamped: Boolean(replayed.discountClamped),
            warnings: Array.isArray(replayed.warnings) ? replayed.warnings : [],
            orderType: String(replayed.orderType || 'DINE_IN'),
            paymentStatus: String(replayed.paymentStatus || 'PAID'),
            deliveryStatus: String(replayed.deliveryStatus || ''),
            requestedPrintTypes: [],
            idempotent: true,
            shouldEmitCreatedEvent: false
        };
    }

    private createOrderInternal(
        data: CreateOrderDTO,
        userId: number,
        canonicalRequestForHash: CreateOrderDTO = data,
        editContext?: EditOrderContext
    ): CommittedOrderResult {
        if (!data.items || data.items.length === 0) {
            throw new AppError('VALIDATION_ERROR', 422, { reason: 'empty_order_items' });
        }
        this.validateCreateOrderContract(data);

        const preCommitEpoch = this.assertTxnDatabaseEpoch((data as any).expectedDatabaseEpoch);
        const actorScope = this.accessScope.resolveUserScope(userId);
        const hashes = this.buildCreateOrderHashPair(canonicalRequestForHash);
        const orderPayloadHash = hashes.v3Hash;
        const hasOrderPayloadHash = this.hasColumn('orders', 'payload_hash');
        const hasOrderPayloadHashVersion = this.hasColumn('orders', 'payload_hash_version');
        const hasOrderCreatedBy = this.hasColumn('orders', 'created_by');

        if (data.clientOrderUuid) {
            const replayed = this.resolveExistingOrderByClientUuid(
                data.clientOrderUuid,
                actorScope,
                hashes,
                hasOrderPayloadHash,
                hasOrderPayloadHashVersion,
                hasOrderCreatedBy,
                data.sessionId
            );
            if (replayed) return this.toReplayedCommittedOrderResult(replayed);
        }

        const { session } = this.accessScope.assertSessionAccess(userId, data.sessionId, {
            action: 'SALE',
            requireOpen: true,
            requireOwner: true
        });
        if (session.branch_id === null || session.branch_id === undefined) {
            throw new Error('فرع جلسة البيع مطلوب لإنشاء رقم الطلب.');
        }
        const branchId = Number(session.branch_id);
        if (!Number.isInteger(branchId) || branchId <= 0) {
            throw new Error('فرع جلسة البيع غير صحيح.');
        }
        if (Number(data.discountAmount || 0) < 0 || Number(data.serviceCharge || 0) < 0 || Number(data.tipsAmount || 0) < 0) {
            throw new AppError('VALIDATION_ERROR', 422, { reason: 'negative_order_charge_or_discount' });
        }
        this.currencyService.assertPosBaseCurrencyCompatible();

        // --- Policy Validation ---
        this.policyService.validateOrderSave({
            sessionId: data.sessionId,
            itemsCount: data.items.length,
            orderType: data.orderType || 'DINE_IN',
            isPaid: data.paymentMode !== 'PAY_LATER',
            paymentsTotal: 0, // Calculated later
            orderTotal: 0 // Calculated later
        });

        this.policyService.validateInventoryAvailability(data.items, branchId);

        const txn = this.db.transaction(() => {
            assertOperationDatabaseEpoch(preCommitEpoch, getOrCreateDatabaseEpoch());
            const orderId = randomUUID();
            const orderNumber = this.nextOrderNumber(branchId);
            const currency = this.currencyService.assertPosBaseCurrencyCompatible();

            let totalAmount = 0;
            let totalCogs = 0;
            const warnings: string[] = [];
            const productStmt = this.db.prepare('SELECT id, price, cost, type FROM products WHERE id = ? AND is_active = 1');
            const inventorySettings = this.settingsService.getSettings('inventory') || {};
            const autoDeduct = inventorySettings.autoDeductStockOnSale !== false;

            // 1. Determine order type and delivery status
            const orderType = data.orderType || 'DINE_IN';
            const isDeliveryPending = orderType === 'DELIVERY' && data.paymentMode === 'PAY_LATER';
            const isPhonePickupPending = orderType === 'PHONE_PICKUP';
            const isDeferredPending = isDeliveryPending || isPhonePickupPending;
            // Dine-in hall check: food is served now, money collected later at the
            // table. It must never look paid: no payment row, no receipt journal.
            const isDineInPending = orderType === 'DINE_IN' && data.paymentMode === 'PAY_LATER';
            const isUnpaidPending = isDeferredPending || isDineInPending;
            const deliveryAccountingPolicy = this.getDeliveryAccountingPolicy();
            const recognizePendingDeliveryOnOrder = isDeliveryPending && deliveryAccountingPolicy === 'RECOGNIZE_ON_ORDER';
            const shouldDeductInventoryNow = !isDeferredPending || recognizePendingDeliveryOnOrder || isDineInPending;
            const paymentMethod = (isDeferredPending ? 'CASH' : (data.paymentMethod || 'CASH')) as PaymentMethod;
            if (!['CASH', 'CARD', 'TRANSFER', 'CREDIT'].includes(paymentMethod)) {
                throw new Error('وسيلة الدفع غير مدعومة.');
            }

            // For Credit payments, we MUST have a customer and they MUST have a receivable account
            let customerAccountId: number | null = null;
            if (paymentMethod === 'CREDIT') {
                if (!data.customerId) {
                    throw new Error('اختيار العميل مطلوب عند البيع على الحساب.');
                }
                const customer = this.db.prepare('SELECT receivable_account_id FROM customers WHERE id = ?').get(data.customerId) as { receivable_account_id: number } | undefined;
                if (!customer?.receivable_account_id) {
                    throw new Error('العميل المحدد غير مرتبط بحساب ذمم محاسبي.');
                }
                customerAccountId = customer.receivable_account_id;
            }

            const orderStatus = isDeferredPending ? 'PENDING_DELIVERY' : (isDineInPending ? 'OPEN_CHECK' : 'COMPLETED');
            const paymentStatus = isUnpaidPending ? 'UNPAID' : 'PAID';
            // Payment and fulfilment are independent: a prepaid delivery is still out for delivery
            // until the handover is confirmed.
            const deliveryStatus = orderType === 'DELIVERY'
                ? 'OUT_FOR_DELIVERY'
                : orderType === 'PHONE_PICKUP'
                    ? 'AWAITING_PICKUP'
                    : null;

            const linkedCustomer = data.customerId
                ? this.db.prepare('SELECT name, phone, address FROM customers WHERE id = ?').get(data.customerId) as { name?: string; phone?: string; address?: string } | undefined
                : undefined;
            if (data.customerId && !linkedCustomer) throw new AppError('CUSTOMER_NOT_FOUND', 404);
            const courierHasActive = this.hasColumn('delivery_couriers', 'is_active');
            const linkedCourier = orderType === 'DELIVERY' && data.deliveryCourierId
                ? this.db.prepare(
                    `SELECT id, name, phone, ${courierHasActive ? 'COALESCE(is_active, 1)' : '1'} AS is_active FROM delivery_couriers WHERE id = ?`
                ).get(data.deliveryCourierId) as { id: number; name?: string; phone?: string; is_active?: number } | undefined
                : undefined;
            if (orderType === 'DELIVERY' && data.deliveryCourierId) {
                if (!linkedCourier) {
                    throw new AppError('COURIER_NOT_FOUND', 404, { deliveryCourierId: data.deliveryCourierId });
                }
                if (Number(linkedCourier.is_active ?? 1) !== 1) {
                    throw new AppError('VALIDATION_ERROR', 422, { reason: 'delivery_courier_inactive', deliveryCourierId: data.deliveryCourierId });
                }
            }
            const resolvedCourierName = linkedCourier
                ? (this.trimmedText(linkedCourier.name) || null)
                : (this.trimmedText(data.deliveryPersonName) || null);
            const resolvedCourierPhone = orderType === 'DELIVERY'
                ? (linkedCourier
                    ? (this.trimmedText(linkedCourier.phone) || null)
                    : (this.trimmedText(data.deliveryCourierPhone) || null))
                : null;
            const customerNameSnapshot = this.trimmedText(data.customerName)
                || this.trimmedText(linkedCustomer?.name)
                || null;
            const customerPhoneSnapshot = this.trimmedText(data.customerPhone)
                || this.trimmedText(linkedCustomer?.phone)
                || (orderType === 'DELIVERY' ? this.trimmedText(data.deliveryPhone) : '')
                || null;
            const deliveryPhone = this.trimmedText(data.deliveryPhone)
                || ((orderType === 'DELIVERY' || orderType === 'PHONE_PICKUP')
                    ? (this.trimmedText(data.customerPhone) || this.trimmedText(linkedCustomer?.phone))
                    : '')
                || null;
            const deliveryAddress = this.trimmedText(data.deliveryAddress)
                || (orderType === 'DELIVERY' ? this.trimmedText(linkedCustomer?.address) : '')
                || null;

            // 1. Create Order
            let deliveryCommissionAmount = 0;
            let deliveryCommissionStatus = 'NOT_APPLICABLE';
            let deliveryCommissionType = data.deliveryCommissionType || 'NONE';

            if (orderType === 'DELIVERY' && (data.deliveryCourierId || resolvedCourierName)) {
                deliveryCommissionStatus = 'EARNED';
                // Calculate commission if not manually provided
                if (data.deliveryCommissionAmount !== undefined) {
                    deliveryCommissionAmount = data.deliveryCommissionAmount;
                } else {
                    // This is a placeholder total, we'll update it later if it's percentage based
                    // but for now we calculate based on the current data
                    // Wait, total_amount is not yet final here. 
                    // Actually, most systems calculate commission on the final total.
                    // I'll calculate it after finalAmount is known.
                }
            }

            this.db.prepare(`
                INSERT INTO orders (
                    id, session_id, customer_id, branch_id, order_number, status, total_amount, 
                    table_number, payment_method, order_type, payment_status, delivery_status, 
                    delivery_person_name, delivery_phone, delivery_address, delivery_notes,
                    delivery_courier_id, delivery_courier_name, delivery_courier_phone, 
                    delivery_courier_one_time, delivery_commission_amount, 
                    delivery_commission_type, delivery_commission_status,
                    source_document_type, source_document_id,
                    client_order_uuid, client_submitted_at,
                    currency_code, base_currency_code, exchange_rate, base_total_amount,
                    customer_name_snapshot, customer_phone_snapshot
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            `).run(
                orderId, data.sessionId, data.customerId || null, branchId, orderNumber, 
                orderStatus, 0, data.tableNumber || null, paymentMethod, orderType, 
                paymentStatus, deliveryStatus, resolvedCourierName, 
                deliveryPhone || null, deliveryAddress || null, 
                data.deliveryNotes || null,
                data.deliveryCourierId || null,
                resolvedCourierName,
                resolvedCourierPhone,
                data.deliveryCourierOneTime ? 1 : 0,
                0, // delivery_commission_amount (update later)
                deliveryCommissionType,
                deliveryCommissionStatus,
                data.sourceDocumentType || null,
                data.sourceDocumentId || null,
                data.clientOrderUuid || null,
                data.clientSubmittedAt || null,
                currency.currencyCode,
                currency.baseCurrencyCode,
                1,
                0,
                customerNameSnapshot,
                customerPhoneSnapshot
            );

            const hasRecognitionKindCol = this.hasColumn('order_lines', 'inventory_recognition_kind');
            const insertLine = this.db.prepare(
                hasRecognitionKindCol
                    ? `
                        INSERT INTO order_lines (
                            order_id, product_id, quantity, unit_price, cost_at_time,
                            total_price, notes, cost_recognition_status, inventory_recognition_kind
                        )
                        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                    `
                    : `
                        INSERT INTO order_lines (
                            order_id, product_id, quantity, unit_price, cost_at_time,
                            total_price, notes, cost_recognition_status
                        )
                        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                    `
            );
            const addonForProductStmt = this.db.prepare(`
                SELECT a.id, a.name, a.price
                FROM pos_addons a
                JOIN pos_addon_products pap ON pap.addon_id = a.id
                WHERE a.id = ? AND pap.product_id = ? AND a.is_active = 1
            `);
            const insertLineAddon = this.db.prepare(`
                INSERT INTO order_line_addons (
                    order_line_id, addon_id, addon_name, quantity, unit_price, total_price
                ) VALUES (?, ?, ?, ?, ?, ?)
            `);

            for (const [itemIndex, item] of data.items.entries()) {
                if (!Number.isFinite(Number(item.quantity)) || Number(item.quantity) <= 0) {
                    throw new Error('كمية الصنف يجب أن تكون أكبر من صفر.');
                }
                const historic = editContext?.pricing.get(itemIndex);
                const product = productStmt.get(item.productId) as { id: number; price: number; cost: number; type: string } | undefined;
                if (!product) {
                    const inactiveExists = this.db.prepare('SELECT 1 FROM products WHERE id = ?').get(item.productId);
                    if (inactiveExists) {
                        throw new AppError('PRODUCT_INACTIVE', 409, { productId: item.productId });
                    }
                    throw new Error(`الصنف رقم ${item.productId} غير موجود.`);
                }
                if (String(product.type).toUpperCase() === 'RAW_MATERIAL') {
                    throw new Error(`لا يمكن بيع المادة الخام رقم ${item.productId} من نقطة البيع.`);
                }
                const seenAddonIds = new Set<number>();
                const selectedAddons = (item.addons || []).map(selection => {
                    const addonId = Number(selection.addonId);
                    const addonQuantity = Number(selection.quantity || 1);
                    if (seenAddonIds.has(addonId)) {
                        throw new Error('لا يمكن تكرار الإضافة نفسها على الصنف أكثر من مرة.');
                    }
                    seenAddonIds.add(addonId);
                    if (!Number.isFinite(addonQuantity) || addonQuantity <= 0) {
                        throw new Error('كمية الإضافة يجب أن تكون أكبر من صفر.');
                    }
                    const keptAddon = historic?.addons.get(addonId);
                    const addon = keptAddon
                        ? { id: addonId, name: keptAddon.name, price: keptAddon.unitPrice }
                        : addonForProductStmt.get(addonId, item.productId) as { id: number; name: string; price: number } | undefined;
                    if (!addon) {
                        throw new Error('إحدى الإضافات غير فعالة أو غير مرتبطة بهذا المنتج.');
                    }
                    return {
                        id: Number(addon.id),
                        name: addon.name,
                        quantity: addonQuantity,
                        unitPrice: Number(addon.price || 0)
                    };
                });
                const addonsPerUnit = selectedAddons.reduce(
                    (sum, addon) => sum + addon.unitPrice * addon.quantity,
                    0
                );
                const unitPrice = Number(historic ? historic.baseUnitPrice : (product.price || 0)) + addonsPerUnit;
                const lineTotal = unitPrice * item.quantity;
                let lineUnitCost = product.cost || 0;
                let recognitionKind: 'DIRECT' | 'RECIPE' | 'NON_STOCK' = this.resolveRecognitionKind(item.productId, product.type);
                let stockMovements: Array<{
                    movementId: string;
                    productId: number;
                    quantity: number;
                    issuedCost: number;
                    unitCost: number;
                    type: 'SALE' | 'RECIPE_CONSUMPTION';
                }> = [];
                totalAmount += lineTotal;
                if (autoDeduct && shouldDeductInventoryNow) {
                    const stockResult = this.inventoryService.processSale(
                        item.productId, 
                        item.quantity, 
                        orderId, 
                        branchId, 
                        userId,
                        inventorySettings.allowNegativeStock === true
                    );
                    lineUnitCost = stockResult.unitCost;
                    totalCogs += stockResult.totalCost;
                    stockMovements = stockResult.movements || [];
                    if ((stockResult as any).recognitionKind) {
                        recognitionKind = (stockResult as any).recognitionKind;
                    }
                } else {
                    const stock = this.inventoryService.getStockLevel({ branchId, productId: item.productId });
                    lineUnitCost = stock.averageCost || lineUnitCost;
                    if (shouldDeductInventoryNow && !autoDeduct) {
                        warnings.push('تكلفة هذا البيع مؤجلة لأن خصم المخزون التلقائي متوقف.');
                    }
                }
                const costRecognitionStatus = autoDeduct && shouldDeductInventoryNow ? 'POSTED' : 'DEFERRED';
                const insertedLine = hasRecognitionKindCol
                    ? insertLine.run(
                        orderId,
                        item.productId,
                        item.quantity,
                        unitPrice,
                        lineUnitCost,
                        lineTotal,
                        item.note || null,
                        costRecognitionStatus,
                        recognitionKind
                    )
                    : insertLine.run(
                        orderId,
                        item.productId,
                        item.quantity,
                        unitPrice,
                        lineUnitCost,
                        lineTotal,
                        item.note || null,
                        costRecognitionStatus
                    );
                const orderLineId = Number(insertedLine.lastInsertRowid);
                this.inventoryService.recordOrderLineInventoryAllocations(orderLineId, stockMovements);
                for (const addon of selectedAddons) {
                    insertLineAddon.run(
                        orderLineId,
                        addon.id,
                        addon.name,
                        addon.quantity,
                        addon.unitPrice,
                        addon.unitPrice * addon.quantity * item.quantity
                    );
                }
            }

            if (editContext) {
                // The original discount rule is re-applied to the corrected total.
                const resolved = editContext.resolveDiscount(totalAmount);
                data.discountAmount = resolved ? resolved.value : 0;
                if (resolved) data.discountType = resolved.type;
            }
            let actualDiscount = 0;
            if (data.discountAmount) {
                if (data.discountType === 'PERCENTAGE') {
                    actualDiscount = totalAmount * (data.discountAmount / 100);
                } else {
                    actualDiscount = data.discountAmount;
                }
                if (actualDiscount > totalAmount) {
                    actualDiscount = totalAmount;
                    warnings.push('تم تخفيض الخصم إلى قيمة إجمالي الأصناف قبل الإضافات.');
                }
            }

            if (editContext?.authorizeDiscount) {
                editContext.authorizeDiscount({
                    subtotal: totalAmount,
                    actualDiscount,
                    percent: totalAmount > 0 ? (actualDiscount / totalAmount) * 100 : 0
                });
            }

            const serviceCharge = Number(data.serviceCharge || 0);
            const tipsAmount = Number(data.tipsAmount || 0);
            const finalAmount = totalAmount - actualDiscount + serviceCharge + tipsAmount;

            // Update commission based on final total
            let commissionTypeToStore = deliveryCommissionType;
            let commissionSnapshotValue: number | null = null;
            if (deliveryCommissionStatus === 'EARNED') {
                if (data.deliveryCommissionAmount !== undefined && data.deliveryCommissionAmount !== null) {
                    // An explicit amount (including a deliberate 0) is kept as entered.
                    const explicit = Number(data.deliveryCommissionAmount);
                    if (!Number.isFinite(explicit) || explicit < 0) {
                        throw new AppError('VALIDATION_ERROR', 422, { reason: 'invalid_delivery_commission' });
                    }
                    deliveryCommissionAmount = this.roundOperationalMoney(explicit);
                    // The contract check refused rate/fixed types with an amount, so an amount is a manual commission.
                    commissionSnapshotValue = deliveryCommissionAmount;
                    commissionTypeToStore = 'MANUAL';
                } else {
                    const policy = this.deliveryCourierService.resolveCommissionPolicy({
                        courierId: data.deliveryCourierId,
                        commissionType: data.deliveryCommissionType,
                        commissionValue: data.deliveryCommissionValue
                    });
                    deliveryCommissionAmount = this.roundOperationalMoney(this.deliveryCourierService.calculateCommission({
                        courierId: data.deliveryCourierId,
                        orderTotal: finalAmount,
                        commissionType: policy.type,
                        commissionValue: policy.value
                    }));
                    commissionTypeToStore = policy.type as typeof deliveryCommissionType;
                    commissionSnapshotValue = policy.value;
                }
            }

            this.db.prepare(`
                UPDATE orders 
                SET total_amount = ?, 
                    discount_amount = ?, 
                    discount_type = ?, 
                    service_charge = ?, 
                    tips_amount = ?,
                    delivery_commission_amount = ?,
                    total_before_discount = ?,
                    base_total_amount = ?
                WHERE id = ?
            `).run(
                finalAmount, 
                actualDiscount, 
                data.discountType || 'PERCENTAGE', 
                serviceCharge, 
                tipsAmount, 
                deliveryCommissionAmount,
                totalAmount,
                finalAmount * currency.exchangeRate,
                orderId
            );
            if (this.hasColumn('orders', 'discount_input_value')) {
                this.db.prepare(
                    'UPDATE orders SET discount_input_value = ?, delivery_commission_value = ?, delivery_commission_type = ? WHERE id = ?'
                ).run(
                    data.discountAmount ? Number(data.discountAmount) : null,
                    commissionSnapshotValue,
                    commissionTypeToStore,
                    orderId
                );
            }
            if (hasOrderPayloadHash && data.clientOrderUuid) {
                if (hasOrderPayloadHashVersion) {
                    this.db.prepare('UPDATE orders SET payload_hash = ?, payload_hash_version = 3 WHERE id = ?').run(orderPayloadHash, orderId);
                } else {
                    this.db.prepare('UPDATE orders SET payload_hash = ? WHERE id = ?').run(orderPayloadHash, orderId);
                }
            }
            if (hasOrderCreatedBy) {
                this.db.prepare('UPDATE orders SET created_by = ? WHERE id = ?').run(userId, orderId);
            }

            // 2. Notes
            if (Array.isArray(data.notes) && data.notes.length > 0) {
                const insertNote = this.db.prepare('INSERT INTO order_notes (order_id, content, created_by) VALUES (?, ?, ?)');
                for (const note of data.notes) {
                    insertNote.run(orderId, note, userId);
                }
            }

            if (orderType === 'DINE_IN' && (data.tableId || data.tableNumber)) {
                this.attachOrderToManagedTable(orderId, data.tableId, data.tableNumber, userId);
            }

            // 3. Accounting Entry — skip cash debit for pending delivery AND for
            // unpaid dine-in checks (OPEN_CHECK posts nothing until settlement).
            const accounts = this.getAccountIds();
            this.persistOrderAccountSnapshot(orderId, accounts);
            if (!isUnpaidPending) {
                const paymentAccountId = paymentMethod === 'CREDIT' 
                    ? customerAccountId! 
                    : (paymentMethod === 'CASH' ? accounts.cashId! : accounts.bankId!);
                
                const paymentDescription = paymentMethod === 'CASH'
                    ? 'Cash sale receipt'
                    : paymentMethod === 'CARD'
                        ? 'Card sale settlement'
                        : paymentMethod === 'TRANSFER'
                            ? 'Transfer sale settlement'
                            : 'Credit sale (On Account)';
                // Normal paid order — cash enters drawer
                const entry = this.accountingService.createJournalEntry({
                    date: new Date().toISOString(),
                    description: `POS Sale ${orderNumber}`,
                    source_type: 'POS_SALES',
                    source_id: orderId,
                    branch_id: branchId,
                    lines: this.buildPosSaleJournalLines(accounts, {
                        paymentAccountId,
                        paymentDescription,
                        finalAmount,
                        discountAmount: actualDiscount,
                        subtotal: totalAmount,
                        taxAmount: Number((data as any).taxAmount || (data as any).tax || 0),
                        serviceCharge,
                        tipsAmount,
                        totalCogs
                    })
                });
                if (accounts.postingPolicy === 'IMMEDIATE') {
                    this.accountingService.postEntry(entry.id!);
                }
                this.db.prepare('UPDATE orders SET journal_entry_id = ? WHERE id = ?').run(entry.id, orderId);

                // Create payment record
                const hasPaymentLedgerAccount = this.hasColumn('payments', 'ledger_account_id');
                if (hasPaymentLedgerAccount) {
                    this.db.prepare(`
                        INSERT INTO payments (
                            id, order_id, session_id, type, method, amount, status, created_by,
                            currency_code, exchange_rate, base_currency_code, base_total_amount, total_before_discount, ledger_account_id
                        )
                        VALUES (?, ?, ?, 'PAYMENT', ?, ?, 'COMPLETED', ?, ?, ?, ?, ?, ?, ?)
                    `).run(
                        randomUUID(), orderId, data.sessionId, paymentMethod, finalAmount, userId,
                        currency.currencyCode, currency.exchangeRate, currency.baseCurrencyCode, finalAmount * currency.exchangeRate, finalAmount, paymentAccountId
                    );
                } else {
                    this.db.prepare(`
                        INSERT INTO payments (
                            id, order_id, session_id, type, method, amount, status, created_by,
                            currency_code, exchange_rate, base_currency_code, base_total_amount, total_before_discount
                        )
                        VALUES (?, ?, ?, 'PAYMENT', ?, ?, 'COMPLETED', ?, ?, ?, ?, ?, ?)
                    `).run(
                        randomUUID(), orderId, data.sessionId, paymentMethod, finalAmount, userId,
                        currency.currencyCode, currency.exchangeRate, currency.baseCurrencyCode, finalAmount * currency.exchangeRate, finalAmount
                    );
                }

                this.syncPosOrderDocument({
                    orderId,
                    orderNumber,
                    branchId,
                    status: accounts.postingPolicy === 'IMMEDIATE' ? 'POSTED' : 'DRAFT',
                    currencyCode: currency.currencyCode,
                    exchangeRate: currency.exchangeRate,
                    totalBeforeDiscount: totalAmount,
                    discountAmount: actualDiscount,
                    totalAmount: finalAmount,
                    journalEntryId: entry.id ?? null,
                    postedBy: accounts.postingPolicy === 'IMMEDIATE' ? userId : null,
                    createdBy: userId
                });
            } else if (recognizePendingDeliveryOnOrder) {
                const deliveryReceivableId = this.resolveDeliveryReceivableAccountId(data.customerId, accounts);
                const entry = this.accountingService.createJournalEntry({
                    date: new Date().toISOString(),
                    description: `POS Delivery Sale ${orderNumber}`,
                    source_type: 'POS_SALES',
                    source_id: orderId,
                    branch_id: branchId,
                    lines: this.buildPosSaleJournalLines(accounts, {
                        paymentAccountId: deliveryReceivableId,
                        paymentDescription: 'Delivery receivable',
                        finalAmount,
                        discountAmount: actualDiscount,
                        subtotal: totalAmount,
                        taxAmount: Number((data as any).taxAmount || (data as any).tax || 0),
                        serviceCharge,
                        tipsAmount,
                        totalCogs
                    })
                });
                if (accounts.postingPolicy === 'IMMEDIATE') {
                    this.accountingService.postEntry(entry.id!);
                }
                this.db.prepare('UPDATE orders SET journal_entry_id = ? WHERE id = ?').run(entry.id, orderId);

                this.syncPosOrderDocument({
                    orderId,
                    orderNumber,
                    branchId,
                    status: accounts.postingPolicy === 'IMMEDIATE' ? 'POSTED' : 'DRAFT',
                    currencyCode: currency.currencyCode,
                    exchangeRate: currency.exchangeRate,
                    totalBeforeDiscount: totalAmount,
                    discountAmount: actualDiscount,
                    totalAmount: finalAmount,
                    journalEntryId: entry.id ?? null,
                    postedBy: accounts.postingPolicy === 'IMMEDIATE' ? userId : null,
                    createdBy: userId
                });
            } else {
                this.syncPosOrderDocument({
                    orderId,
                    orderNumber,
                    branchId,
                    status: 'DRAFT',
                    currencyCode: currency.currencyCode,
                    exchangeRate: currency.exchangeRate,
                    totalBeforeDiscount: totalAmount,
                    discountAmount: actualDiscount,
                    totalAmount: finalAmount,
                    journalEntryId: null,
                    postedBy: null,
                    createdBy: userId
                });
            }

            this.kdsService.createTicketsForOrder(orderId);

            if (orderType === 'DINE_IN' && paymentStatus === 'PAID' && this.autoFreeTableAfterPaymentEnabled()) {
                this.releaseManagedTableForOrder(orderId, userId, 'تحرير تلقائي للطاولة بعد الدفع');
            }

            const printDecisions = this.resolvePrintDecisions(data);
            const requestedPrintTypes: Array<'RECEIPT' | 'KOT'> = [];
            if (printDecisions.receipt === 'PRINT') requestedPrintTypes.push('RECEIPT');
            if (printDecisions.kitchen === 'PRINT') requestedPrintTypes.push('KOT');
            if (requestedPrintTypes.length > 0 && this.hasTable('order_print_intents')) {
                this.db.prepare(`
                    INSERT OR IGNORE INTO order_print_intents (
                        id, order_id, order_number, branch_id, station_id, requested_types_json, status
                    ) VALUES (?, ?, ?, ?, ?, ?, 'PENDING')
                `).run(
                    randomUUID(),
                    orderId,
                    orderNumber,
                    branchId,
                    session.station_id ?? null,
                    JSON.stringify(requestedPrintTypes)
                );
            }

            const committedSummary = {
                orderId,
                orderNumber,
                branchId,
                stationId: session.station_id ?? undefined,
                totalAmount: finalAmount,
                subtotalAmount: totalAmount,
                discountAmount: actualDiscount,
                discountClamped: warnings.length > 0,
                warnings,
                orderType,
                paymentStatus,
                deliveryStatus,
                requestedPrintTypes,
                idempotent: false,
                shouldEmitCreatedEvent: true
            };
            this.policyService.writeAuditLog({
                userId,
                action: 'POS.ORDER_CREATE',
                entityType: 'ORDER',
                entityId: orderId,
                newValue: {
                    orderId,
                    orderNumber,
                    totalAmount: finalAmount,
                    subtotalAmount: totalAmount,
                    discountAmount: actualDiscount,
                    discountClamped: warnings.length > 0,
                    warnings,
                    orderType,
                    paymentStatus,
                    deliveryStatus,
                    requestedPrintTypes
                }
            });

            return committedSummary;
        });

        try {
            return txn();
        } catch (error: any) {
            if (!this.db.inTransaction) {
                RealtimeService.discardPendingForDb(this.db);
            }
            if (data.clientOrderUuid) {
                const replayed = this.resolveExistingOrderByClientUuid(
                    data.clientOrderUuid,
                    actorScope,
                    hashes,
                    hasOrderPayloadHash,
                    hasOrderPayloadHashVersion,
                    hasOrderCreatedBy
                );
                if (replayed) return this.toReplayedCommittedOrderResult(replayed, branchId);
            }
            throw error;
        }
    }

    private finalizeCommittedOrderEffects(
        committed: CommittedOrderResult,
        _userId: number,
        options?: {
            emitCreatedEvent?: boolean;
            printTypesOverride?: Array<'RECEIPT' | 'KOT'>;
            skipPrinting?: boolean;
        }
    ) {
        if (this.db.inTransaction) {
            throw new Error('POST_COMMIT_EFFECT_INSIDE_TRANSACTION');
        }
        if (committed.idempotent) {
            RealtimeService.discardPendingForDb(this.db);
            return { ...this.mapStoredOrderResult(committed.orderId), idempotent: true };
        }

        RealtimeService.flushPendingForDb(this.db);

        if (options?.emitCreatedEvent !== false && committed.shouldEmitCreatedEvent) {
            this.safeEmitRealtime('order.created', {
                orderId: committed.orderId,
                orderNumber: committed.orderNumber,
                branchId: committed.branchId
            });
        }

        const requestedPrintTypes = options?.skipPrinting
            ? []
            : (options?.printTypesOverride ?? committed.requestedPrintTypes ?? []);
        let printJobs: Array<{ id: string; type: string }> = [];
        let printErrors: Array<{ type: 'RECEIPT' | 'KOT'; message: string }> = [];
        if (requestedPrintTypes.length > 0) {
            const hasIntentsTable = this.hasTable('order_print_intents');
            const existingIntent = hasIntentsTable
                ? (this.db.prepare('SELECT id, status FROM order_print_intents WHERE order_id = ?').get(committed.orderId) as { id: string; status: string } | undefined)
                : undefined;
            if (!existingIntent || existingIntent.status !== 'DISPATCHED') {
                const detailed = this.queueOrderPrintJobsDetailed(
                    committed.orderId,
                    committed.branchId ?? null,
                    requestedPrintTypes,
                    committed.stationId
                );
                printJobs = detailed.jobs;
                printErrors = detailed.errors;
                if (hasIntentsTable && existingIntent) {
                    this.recordOrderPrintIntentOutcome(existingIntent.id, requestedPrintTypes, printErrors);
                }
            }
        }

        return {
            ...this.mapStoredOrderResult(committed.orderId),
            printJobs,
            printErrors,
            idempotent: false
        };
    }

    private safePrintingSettings(): Record<string, any> {
        try {
            return this.settingsService.getSettings('printing') || {};
        } catch {
            return {};
        }
    }

    private resolveSinglePrintDecision(
        intent: 'NONE' | 'PRINT' | 'DEFAULT' | undefined,
        printNow: boolean | undefined,
        printTypes: Array<'RECEIPT' | 'KOT'> | undefined,
        type: 'RECEIPT' | 'KOT',
        policyPrint: boolean
    ): 'PRINT' | 'NONE' {
        if (intent === 'PRINT') return 'PRINT';
        if (intent === 'NONE') return 'NONE';
        // DEFAULT / unspecified: honor the legacy explicit contract first, then policy.
        // (Legacy printNow:true without types behaves like policy, as before.)
        if (printNow === true) {
            if (!printTypes) return policyPrint ? 'PRINT' : 'NONE';
            return printTypes.includes(type) ? 'PRINT' : 'NONE';
        }
        if (printNow === false) return 'NONE';
        return policyPrint ? 'PRINT' : 'NONE';
    }

    private resolvePrintDecisions(data: CreateOrderDTO): { receipt: 'PRINT' | 'NONE'; kitchen: 'PRINT' | 'NONE' } {
        const printingSettings = this.safePrintingSettings();
        // Legacy keys stay readable so old databases keep known behavior; no migration involved.
        const receiptMode = printingSettings.receiptAfterSale
            || (printingSettings.autoPrintReceipt === true ? 'AUTO' : 'ASK');
        const kitchenMode = printingSettings.kitchenPrintMode
            || (printingSettings.autoPrintKOT === true ? 'AUTO' : 'NONE');
        return {
            // ASK has no server-side question: the client asks the user for the
            // receipt alone, then sends an explicit intent here.
            receipt: this.resolveSinglePrintDecision(data.receiptIntent, data.printNow, data.printTypes, 'RECEIPT', receiptMode === 'AUTO'),
            kitchen: this.resolveSinglePrintDecision(data.kitchenIntent, data.printNow, data.printTypes, 'KOT', kitchenMode === 'AUTO')
        };
    }

    private queueAutoPrintJobs(orderId: string, branchId: number | null, workstationKey?: string) {
        try {
            const printingSettings = this.settingsService.getSettings('printing') || {};
            const types: Array<'RECEIPT' | 'KOT'> = [];
            const receiptMode = printingSettings.receiptAfterSale
                || (printingSettings.autoPrintReceipt === true ? 'AUTO' : 'ASK');
            const kitchenMode = printingSettings.kitchenPrintMode
                || (printingSettings.autoPrintKOT === true ? 'AUTO' : 'NONE');
            if (receiptMode === 'AUTO') types.push('RECEIPT');
            if (kitchenMode === 'AUTO') types.push('KOT');
            if (!types.length) return;
            this.queueOrderPrintJobs(orderId, branchId, false, types, workstationKey);
        } catch (error) {
            // Intentionally swallow: sale is already committed
        }
    }

    private warnOnUnexpectedPrintError(context: string, error: unknown) {
        const message = error instanceof Error ? error.message : String(error || 'Unknown printing error');
        if (message.includes('لا توجد طابعة مهيأة')) return;
        console.warn(`${context}: ${message}`);
    }

    async submitOrder(data: CreateOrderDTO, userId: number) {
        const originalRequest: CreateOrderDTO = structuredClone(data);
        const preCommitEpoch = this.assertTxnDatabaseEpoch((originalRequest as any).expectedDatabaseEpoch);

        const hasOrderPayloadHash = this.hasColumn('orders', 'payload_hash');
        const hasOrderPayloadHashVersion = this.hasColumn('orders', 'payload_hash_version');
        const hasOrderCreatedBy = this.hasColumn('orders', 'created_by');
        const originalHashes = this.buildCreateOrderHashPair(originalRequest);

        if (originalRequest.clientOrderUuid) {
            const actorScope = this.accessScope.resolveUserScope(userId);
            const replayed = this.resolveExistingOrderByClientUuid(
                originalRequest.clientOrderUuid,
                actorScope,
                originalHashes,
                hasOrderPayloadHash,
                hasOrderPayloadHashVersion,
                hasOrderCreatedBy,
                originalRequest.sessionId
            );
            if (replayed) return replayed;
        }

        const { session } = this.accessScope.assertSessionAccess(userId, originalRequest.sessionId, {
            action: 'SALE',
            requireOpen: true,
            requireOwner: true
        });
        // Pre-transaction validation for async policies without mutating originalRequest
        const effectiveData: CreateOrderDTO = structuredClone(originalRequest);
        const totalRaw = this.calculateOrderSubtotal(effectiveData.items);

        const couponValidation = effectiveData.couponCode
            ? this.discountService.validateCouponForOrder(effectiveData.couponCode, totalRaw, effectiveData.customerId ?? null)
            : null;
        const ruleValidation = !couponValidation && effectiveData.discountRuleId
            ? this.discountService.validateRuleForOrder(effectiveData.discountRuleId, totalRaw, effectiveData.customerId ?? null)
            : null;
        if (couponValidation) {
            effectiveData.discountAmount = couponValidation.discountAmount;
            effectiveData.discountType = 'FIXED';
            effectiveData.discountRuleId = couponValidation.discountRuleId;
        } else if (ruleValidation) {
            effectiveData.discountAmount = ruleValidation.discountAmount;
            effectiveData.discountType = 'FIXED';
            effectiveData.discountRuleId = ruleValidation.discountRuleId;
        }

        let actualDiscount = 0;
        if (effectiveData.discountAmount) {
            if (effectiveData.discountType === 'PERCENTAGE') {
                actualDiscount = totalRaw * (effectiveData.discountAmount / 100);
            } else {
                actualDiscount = effectiveData.discountAmount;
            }
        }
        if (actualDiscount > totalRaw) {
            actualDiscount = totalRaw;
        }

        const discPercent = totalRaw > 0 ? (actualDiscount / totalRaw) * 100 : 0;
        const discountFingerprint = hashOperationPayload({
            subtotal: totalRaw,
            discountAmount: actualDiscount,
            discountRuleId: effectiveData.discountRuleId ?? null,
            couponCode: effectiveData.couponCode ?? null
        });
        const { approvedBy, approvalToken: discountApprovalToken } = await this.policyService.validateDiscount({
            discountPercent: discPercent,
            discountAmount: actualDiscount,
            totalAmount: totalRaw,
            managerUsername: effectiveData.managerUsername,
            managerPassword: effectiveData.managerPassword,
            userId,
            reason: effectiveData.discountReason,
            targetBranchId: session.branch_id ?? null,
            payloadFingerprint: discountFingerprint
        });
        let couponApprovalToken: Awaited<ReturnType<PolicyService['requireManagerApproval']>>['token'] | undefined;
        if ((couponValidation?.requiresManagerApproval || ruleValidation?.requiresManagerApproval) && !approvedBy) {
            const couponApproval = await this.policyService.requireManagerApproval(
                effectiveData.managerUsername,
                effectiveData.managerPassword,
                'POS_COUPON_APPROVAL',
                'COUPON',
                String(couponValidation?.couponId || ruleValidation?.discountRuleId),
                userId,
                effectiveData.discountReason || 'تطبيق خصم يتطلب موافقة مدير',
                PERMISSIONS.POS_DISCOUNT_APPROVE,
                { targetBranchId: session.branch_id ?? null }
            );
            couponApprovalToken = couponApproval.token;
        }

        const persistOrder = this.db.transaction(() => {
            assertOperationDatabaseEpoch(preCommitEpoch, getOrCreateDatabaseEpoch());

            if (originalRequest.clientOrderUuid) {
                const actorScope = this.accessScope.resolveUserScope(userId);
                const replayed = this.resolveExistingOrderByClientUuid(
                    originalRequest.clientOrderUuid,
                    actorScope,
                    originalHashes,
                    hasOrderPayloadHash,
                    hasOrderPayloadHashVersion,
                    hasOrderCreatedBy,
                    originalRequest.sessionId
                );
                if (replayed) return this.toReplayedCommittedOrderResult(replayed, Number(session.branch_id || 0));
            }

            const freshSession = this.accessScope.assertSessionAccess(userId, originalRequest.sessionId, {
                action: 'SALE',
                requireOpen: true,
                requireOwner: true
            }).session;

            const freshEffectiveData: CreateOrderDTO = structuredClone(originalRequest);
            const freshTotalRaw = this.calculateOrderSubtotal(freshEffectiveData.items);
            const freshCouponValidation = freshEffectiveData.couponCode
                ? this.discountService.validateCouponForOrder(freshEffectiveData.couponCode, freshTotalRaw, freshEffectiveData.customerId ?? null)
                : null;
            const freshRuleValidation = !freshCouponValidation && freshEffectiveData.discountRuleId
                ? this.discountService.validateRuleForOrder(freshEffectiveData.discountRuleId, freshTotalRaw, freshEffectiveData.customerId ?? null)
                : null;
            if (freshCouponValidation) {
                freshEffectiveData.discountAmount = freshCouponValidation.discountAmount;
                freshEffectiveData.discountType = 'FIXED';
                freshEffectiveData.discountRuleId = freshCouponValidation.discountRuleId;
            } else if (freshRuleValidation) {
                freshEffectiveData.discountAmount = freshRuleValidation.discountAmount;
                freshEffectiveData.discountType = 'FIXED';
                freshEffectiveData.discountRuleId = freshRuleValidation.discountRuleId;
            }

            let freshActualDiscount = 0;
            if (freshEffectiveData.discountAmount) {
                if (freshEffectiveData.discountType === 'PERCENTAGE') {
                    freshActualDiscount = freshTotalRaw * (freshEffectiveData.discountAmount / 100);
                } else {
                    freshActualDiscount = freshEffectiveData.discountAmount;
                }
            }
            if (freshActualDiscount > freshTotalRaw) {
                freshActualDiscount = freshTotalRaw;
            }
            const freshDiscPercent = freshTotalRaw > 0 ? (freshActualDiscount / freshTotalRaw) * 100 : 0;
            const freshDiscountFingerprint = hashOperationPayload({
                subtotal: freshTotalRaw,
                discountAmount: freshActualDiscount,
                discountRuleId: freshEffectiveData.discountRuleId ?? null,
                couponCode: freshEffectiveData.couponCode ?? null
            });
            const posSettings = this.settingsService.getSettings('pos') || {};
            const freshRequiresDiscountApproval =
                (Number(posSettings.maxCashierDiscountPercent || 0) > 0 && freshDiscPercent > Number(posSettings.maxCashierDiscountPercent))
                || (Number(posSettings.maxCashierDiscountAmount || 0) > 0 && freshActualDiscount > Number(posSettings.maxCashierDiscountAmount));

            if (freshRequiresDiscountApproval && !discountApprovalToken) {
                throw new AppError('SESSION_STATE_CHANGED', 409, { reason: 'discount_reapproval_required' });
            }
            if ((freshCouponValidation?.requiresManagerApproval || freshRuleValidation?.requiresManagerApproval) && !approvedBy && !couponApprovalToken) {
                throw new AppError('SESSION_STATE_CHANGED', 409, { reason: 'coupon_reapproval_required' });
            }

            if (discountApprovalToken) {
                this.policyService.assertApprovalStillValid(discountApprovalToken, {
                    action: 'APPLY_DISCOUNT',
                    entityType: 'ORDER',
                    targetBranchId: freshSession.branch_id ?? null,
                    amount: freshActualDiscount,
                    requestedBy: userId,
                    payloadFingerprint: freshDiscountFingerprint
                });
            }
            if (couponApprovalToken) {
                this.policyService.assertApprovalStillValid(couponApprovalToken, {
                    action: 'POS_COUPON_APPROVAL',
                    entityType: 'COUPON',
                    entityId: String(freshCouponValidation?.couponId || freshRuleValidation?.discountRuleId),
                    targetBranchId: freshSession.branch_id ?? null,
                    requestedBy: userId
                });
            }

            const result = this.createOrderInternal(freshEffectiveData, userId, originalRequest);
            if (result.idempotent) return result;
            this.db.prepare(`
                UPDATE orders
                SET discount_rule_id = ?, discount_approved_by = ?, discount_reason = ?
                WHERE id = ?
            `).run(freshEffectiveData.discountRuleId || null, approvedBy || null, freshEffectiveData.discountReason || null, result.orderId);
            if (freshCouponValidation) {
                this.discountService.redeemCoupon(freshCouponValidation.couponId, result.orderId, freshEffectiveData.customerId ?? null, userId);
                this.db.prepare('UPDATE orders SET coupon_id = ?, coupon_code = ? WHERE id = ?')
                    .run(freshCouponValidation.couponId, freshCouponValidation.code, result.orderId);
            }
            return result;
        });

        let committed: CommittedOrderResult;
        try {
            committed = persistOrder();
        } catch (error) {
            if (!this.db.inTransaction) {
                RealtimeService.discardPendingForDb(this.db);
            }
            throw error;
        }
        return this.finalizeCommittedOrderEffects(committed, userId);
    }

    private calculateOrderSubtotal(items: CreateOrderDTO['items']): number {
        const productStatement = this.db.prepare('SELECT id, price, type FROM products WHERE id = ? AND is_active = 1');
        const addonStatement = this.db.prepare(`
            SELECT a.price
            FROM pos_addons a
            JOIN pos_addon_products pap ON pap.addon_id = a.id
            WHERE a.id = ? AND pap.product_id = ? AND a.is_active = 1
        `);
        let subtotal = 0;
        for (const item of items) {
            const quantity = Number(item.quantity);
            if (!Number.isFinite(quantity) || quantity <= 0) throw new Error('كمية الصنف يجب أن تكون أكبر من صفر.');
            const product = productStatement.get(item.productId) as { id: number; price: number; type: string } | undefined;
            if (!product) throw new Error(`الصنف رقم ${item.productId} غير موجود أو غير فعال.`);
            if (String(product.type).toUpperCase() === 'RAW_MATERIAL') {
                throw new Error(`لا يمكن بيع المادة الخام رقم ${item.productId} من نقطة البيع.`);
            }
            const seen = new Set<number>();
            let unitPrice = Number(product.price || 0);
            for (const selected of item.addons || []) {
                const addonId = Number(selected.addonId);
                const addonQuantity = Number(selected.quantity || 1);
                if (seen.has(addonId)) throw new Error('لا يمكن تكرار الإضافة نفسها على الصنف أكثر من مرة.');
                seen.add(addonId);
                if (!Number.isFinite(addonQuantity) || addonQuantity <= 0) throw new Error('كمية الإضافة يجب أن تكون أكبر من صفر.');
                const addon = addonStatement.get(addonId, item.productId) as { price: number } | undefined;
                if (!addon) throw new Error('إحدى الإضافات غير فعالة أو غير مرتبطة بهذا المنتج.');
                unitPrice += Number(addon.price || 0) * addonQuantity;
            }
            subtotal += unitPrice * quantity;
        }
        return subtotal;
    }

    // ---- Refundable-amount policy (financial, unified) ----
    // Refundable base = per-line NET values only: line gross (unit_price ×
    // quantity, addons included) minus the order-level discount/coupon spread
    // pro-rata over eligible lines by gross value. Service charge, tips and tax
    // are NEVER refundable (no project setting makes them refundable; the sale
    // keeps charging them via finalAmount and refunds never include them).
    // Eligibility: the current discount/coupon schema has no per-item scoping
    // (rules bind to customers, not categories/products), so every order line
    // qualifies; lineEligibleGross is the explicit hook if scoping is added.
    // All allocation math runs in integer minor units of the order currency
    // (decimal_places from currencies, default 2) with deterministic
    // largest-remainder distribution, so line nets sum EXACTLY to the eligible
    // total. Allocation is derived purely from the original invoice snapshot
    // (order_lines + orders.discount_amount) — never from current product
    // prices — and no new snapshot columns are required.
    private refundCurrencyScale(currencyCode?: string | null): number {
        try {
            const code = String(currencyCode || '').trim().toUpperCase();
            if (code) {
                const row = this.db.prepare('SELECT decimal_places FROM currencies WHERE code = ?').get(code) as { decimal_places?: number } | undefined;
                const dp = Number(row?.decimal_places);
                if (Number.isInteger(dp) && dp >= 0 && dp <= 3) return dp;
            }
        } catch {
            // Fall through to the default scale.
        }
        return 2;
    }

    private toMinorUnits(amount: number, scale: number): number {
        const factor = 10 ** scale;
        return Math.round((Number(amount || 0) + Number.EPSILON) * factor);
    }

    private fromMinorUnits(minor: number, scale: number): number {
        return minor / (10 ** scale);
    }

    private lineEligibleGross(line: { quantity: number; unit_price: number }): number {
        return Number(line.quantity || 0) * Number(line.unit_price || 0);
    }

    private allocateOrderDiscount(orderId: string): {
        scale: number;
        eligibleMinor: number;
        discountMinor: number;
        netTotalMinor: number;
        lines: Array<{ lineId: number; quantity: number; grossMinor: number; discountMinor: number; netMinor: number }>;
    } {
        const order = this.db.prepare('SELECT id, discount_amount, currency_code FROM orders WHERE id = ?').get(orderId) as
            { id: string; discount_amount?: number; currency_code?: string } | undefined;
        if (!order) throw new Error('Original order not found');
        const rows = this.db.prepare('SELECT id, quantity, unit_price FROM order_lines WHERE order_id = ? ORDER BY id').all(orderId) as
            Array<{ id: number; quantity: number; unit_price: number }>;
        const scale = this.refundCurrencyScale(order.currency_code);
        const grossMinor = rows.map(row => this.toMinorUnits(this.lineEligibleGross(row), scale));
        const eligibleMinor = grossMinor.reduce((sum, value) => sum + value, 0);
        const discountMinor = Math.min(this.toMinorUnits(Number(order.discount_amount || 0), scale), Math.max(0, eligibleMinor));
        const shares = new Array<number>(rows.length).fill(0);
        if (eligibleMinor > 0 && discountMinor > 0) {
            // Largest-remainder: floor every share, then hand the leftover minor
            // units to the largest fractional remainders (ties → smaller line id).
            const exact = grossMinor.map(gross => (gross * discountMinor) / eligibleMinor);
            let distributed = 0;
            const remainders = exact.map((value, index) => {
                const floored = Math.floor(value + Number.EPSILON);
                shares[index] = floored;
                distributed += floored;
                return { index, fraction: value - floored };
            });
            let leftover = discountMinor - distributed;
            remainders.sort((a, b) => (b.fraction - a.fraction) || (rows[a.index].id - rows[b.index].id));
            for (const entry of remainders) {
                if (leftover <= 0) break;
                shares[entry.index] += 1;
                leftover -= 1;
            }
        }
        const lines = rows.map((row, index) => ({
            lineId: row.id,
            quantity: Number(row.quantity || 0),
            grossMinor: grossMinor[index],
            discountMinor: shares[index],
            netMinor: grossMinor[index] - shares[index]
        }));
        return {
            scale,
            eligibleMinor,
            discountMinor,
            netTotalMinor: lines.reduce((sum, line) => sum + line.netMinor, 0),
            lines
        };
    }

    private refundedMinorByLine(orderId: string, scale: number): Map<number, number> {
        // Previously refunded minor totals per order line. Rows written before the
        // net-allocation policy stored gross values, which can only overstate what
        // was refunded and therefore can only shrink (never inflate) balances.
        const rows = this.db.prepare(`
            SELECT rl.order_line_id, SUM(rl.total_price) as refunded_total
            FROM return_lines rl
            JOIN returns r ON r.id = rl.return_id
            WHERE r.original_order_id = ?
            GROUP BY rl.order_line_id
        `).all(orderId) as Array<{ order_line_id: number; refunded_total: number }>;
        const map = new Map<number, number>();
        for (const row of rows) {
            map.set(row.order_line_id, this.toMinorUnits(Number(row.refunded_total || 0), scale));
        }
        return map;
    }

    getRefundableBalance(orderId: string): {
        scale: number;
        eligible: number;
        discount: number;
        netTotal: number;
        refundedTotal: number;
        balanceTotal: number;
        lines: Array<{ orderLineId: number; quantity: number; gross: number; discountShare: number; net: number; refunded: number; refundedQuantity: number; balance: number }>;
    } {
        const allocation = this.allocateOrderDiscount(orderId);
        const refundedMinor = this.refundedMinorByLine(orderId, allocation.scale);
        const refundedQty = this.db.prepare(`
            SELECT rl.order_line_id, SUM(rl.quantity) as refunded_quantity
            FROM return_lines rl
            JOIN returns r ON r.id = rl.return_id
            WHERE r.original_order_id = ?
            GROUP BY rl.order_line_id
        `).all(orderId) as Array<{ order_line_id: number; refunded_quantity: number }>;
        const qtyMap = new Map<number, number>();
        for (const row of refundedQty) qtyMap.set(row.order_line_id, Number(row.refunded_quantity || 0));
        const fromMinor = (minor: number) => this.fromMinorUnits(minor, allocation.scale);
        const lines = allocation.lines.map(line => {
            const refunded = Math.max(0, refundedMinor.get(line.lineId) || 0);
            const balance = Math.max(0, line.netMinor - refunded);
            return {
                orderLineId: line.lineId,
                quantity: line.quantity,
                gross: fromMinor(line.grossMinor),
                discountShare: fromMinor(line.discountMinor),
                net: fromMinor(line.netMinor),
                refunded: fromMinor(Math.min(refunded, line.netMinor)),
                refundedQuantity: qtyMap.get(line.lineId) || 0,
                balance: fromMinor(balance)
            };
        });
        const refundedTotal = lines.reduce((sum, line) => sum + this.toMinorUnits(line.refunded, allocation.scale), 0);
        const balanceTotal = lines.reduce((sum, line) => sum + this.toMinorUnits(line.balance, allocation.scale), 0);
        return {
            scale: allocation.scale,
            eligible: fromMinor(allocation.eligibleMinor),
            discount: fromMinor(allocation.discountMinor),
            netTotal: fromMinor(allocation.netTotalMinor),
            refundedTotal: fromMinor(refundedTotal),
            balanceTotal: fromMinor(balanceTotal),
            lines
        };
    }

    private prepareReturnLines(orderId: string, items: CreateReturnDTO['items']): PreparedReturn {
        const requested = new Map<number, number>();
        for (const item of items) {
            const lineId = Number(item.orderLineId);
            const quantity = Number(item.quantity);
            requested.set(lineId, (requested.get(lineId) || 0) + quantity);
        }

        const orderLines = this.db.prepare(`
            SELECT
                ol.id,
                ol.product_id,
                ol.quantity,
                ol.unit_price,
                COALESCE(ol.cost_at_time, p.cost) as product_cost,
                COALESCE(ol.cost_recognition_status, 'POSTED') as cost_recognition_status,
                p.name as product_name,
                CASE WHEN EXISTS (
                    SELECT 1 FROM recipes r WHERE r.product_id = ol.product_id
                ) THEN 1 ELSE 0 END as has_recipe
            FROM order_lines ol
            JOIN products p ON p.id = ol.product_id
            WHERE ol.order_id = ?
        `).all(orderId) as PreparedOrderLine[];

        const returnedQuantities = this.db.prepare(`
            SELECT rl.order_line_id, SUM(rl.quantity) as returned_quantity
            FROM return_lines rl
            JOIN returns r ON r.id = rl.return_id
            WHERE r.original_order_id = ?
            GROUP BY rl.order_line_id
        `).all(orderId) as { order_line_id: number; returned_quantity: number }[];

        const returnedMap = new Map<number, number>();
        returnedQuantities.forEach(row => returnedMap.set(row.order_line_id, row.returned_quantity || 0));

        // Net allocation derived deterministically from the original invoice
        // snapshot (never from current product prices). Per-unit refunds draw
        // against the line balance, so split/partial returns can never exceed
        // the line net no matter how the return is chunked.
        const allocation = this.allocateOrderDiscount(orderId);
        const allocationByLine = new Map(allocation.lines.map(line => [line.lineId, line]));
        const refundedMinor = this.refundedMinorByLine(orderId, allocation.scale);

        let totalRefundMinor = 0;
        let totalCogs = 0;
        const lineItems: PreparedReturnLine[] = [];

        for (const [lineId, quantity] of requested.entries()) {
            const line = orderLines.find(orderLine => orderLine.id === lineId);
            if (!line) {
                throw new Error('Return line not found for order');
            }

            const alreadyReturned = returnedMap.get(line.id) || 0;
            const availableQty = line.quantity - alreadyReturned;
            if (quantity <= 0 || quantity > availableQty) {
                throw new Error(`Invalid return quantity for ${line.product_name}`);
            }

            const alloc = allocationByLine.get(line.id);
            const lineNetMinor = alloc ? alloc.netMinor : this.toMinorUnits(quantity * line.unit_price, allocation.scale);
            const lineQty = alloc && alloc.quantity > 0 ? alloc.quantity : line.quantity;
            const previouslyRefundedMinor = Math.max(0, refundedMinor.get(line.id) || 0);
            const balanceMinor = Math.max(0, lineNetMinor - previouslyRefundedMinor);
            // Ideal pro-rata share of the line net for the requested quantity,
            // capped by the remaining balance so the last unit absorbs rounding.
            const idealMinor = lineQty > 0 ? (lineNetMinor * quantity) / lineQty : 0;
            const payableMinor = Math.abs(quantity - availableQty) < 0.000001
                ? balanceMinor
                : Math.max(0, Math.min(Math.round(idealMinor), balanceMinor));
            const lineTotal = this.fromMinorUnits(payableMinor, allocation.scale);
            const inventoryRecognized = line.cost_recognition_status === 'POSTED';
            const lineCogs = inventoryRecognized ? (line.product_cost || 0) * quantity : 0;
            totalRefundMinor += payableMinor;
            totalCogs += lineCogs;
            lineItems.push({
                lineId: line.id,
                productId: line.product_id,
                quantity,
                unitPrice: line.unit_price,
                totalPrice: lineTotal,
                productCost: inventoryRecognized ? (line.product_cost || 0) : 0,
                productName: line.product_name,
                inventoryRecognized
            });
        }

        if (lineItems.length === 0) {
            throw new Error('Return must include at least one valid line');
        }

        const totalRefund = this.fromMinorUnits(totalRefundMinor, allocation.scale);
        return { orderLines, lineItems, totalRefund, totalCogs };
    }

    private resolveCreditReturnAccountId(orderId: string, accounts: ReturnType<POSService['getAccountIds']>): number {
        const cancelledClause = this.hasColumn('journal_entries', 'cancelled_at')
            ? 'AND je.cancelled_at IS NULL'
            : '';
        const candidateRows = this.db.prepare(`
            SELECT DISTINCT jl.account_id
            FROM journal_lines jl
            JOIN journal_entries je ON je.id = jl.entry_id
            JOIN accounts a ON a.id = jl.account_id
            WHERE je.source_id = ?
              AND je.source_type IN ('POS_SALES', 'POS_DELIVERY_COLLECTION')
              ${cancelledClause}
              AND jl.debit > 0
              AND COALESCE(a.is_active, 1) = 1
              AND a.type = 'ASSET'
              AND jl.account_id NOT IN (?, ?, ?, ?, ?)
        `).all(
            orderId,
            accounts.cashId ?? -1,
            accounts.bankId ?? -1,
            accounts.inventoryId ?? -1,
            accounts.cogsId ?? -1,
            accounts.salesId ?? -1
        ) as Array<{ account_id: number }>;

        if (candidateRows.length > 1) {
            throw new AppError('RETURN_PAYMENT_RECONCILIATION_REQUIRED', 409, {
                orderId,
                reason: 'ambiguous_credit_receivable_account'
            });
        }
        if (candidateRows.length === 1 && candidateRows[0].account_id) {
            return Number(candidateRows[0].account_id);
        }

        throw new AppError('RETURN_PAYMENT_RECONCILIATION_REQUIRED', 409, {
            orderId,
            reason: 'missing_credit_receivable_account'
        });
    }

    private resolveJournalPaymentAccountId(
        orderId: string,
        method: PaymentMethod,
        accounts: ReturnType<POSService['getAccountIds']>
    ): number {
        if (method === 'CREDIT') {
            return this.resolveCreditReturnAccountId(orderId, accounts);
        }
        const cancelledClause = this.hasColumn('journal_entries', 'cancelled_at')
            ? 'AND je.cancelled_at IS NULL'
            : '';
        const candidateRows = this.db.prepare(`
            SELECT DISTINCT jl.account_id
            FROM journal_lines jl
            JOIN journal_entries je ON je.id = jl.entry_id
            JOIN accounts a ON a.id = jl.account_id
            WHERE je.source_id = ?
              AND je.source_type IN ('POS_SALES', 'POS_DELIVERY_COLLECTION')
              ${cancelledClause}
              AND jl.debit > 0
              AND COALESCE(a.is_active, 1) = 1
              AND a.type = 'ASSET'
              AND jl.account_id NOT IN (?, ?, ?)
        `).all(
            orderId,
            accounts.inventoryId ?? -1,
            accounts.cogsId ?? -1,
            accounts.salesId ?? -1
        ) as Array<{ account_id: number }>;

        if (candidateRows.length === 1 && candidateRows[0].account_id) {
            return Number(candidateRows[0].account_id);
        }

        throw new AppError('RETURN_PAYMENT_RECONCILIATION_REQUIRED', 409, {
            orderId,
            method,
            reason: candidateRows.length > 1
                ? 'ambiguous_payment_ledger_account'
                : 'missing_payment_ledger_account'
        });
    }

    private resolveRefundAllocations(orderId: string, totalRefund: number, _fallbackMethod?: PaymentMethod): RefundAllocation[] {
        const hasLedgerCol = this.hasColumn('payments', 'ledger_account_id');
        const hasReturnIdCol = this.hasColumn('payments', 'return_id');
        const ledgerExpr = hasLedgerCol ? 'ledger_account_id' : 'NULL';
        const paidRows = this.db.prepare(`
            SELECT id, method, ${ledgerExpr} AS ledger_account_id, amount
            FROM payments
            WHERE order_id = ? AND type IN ('PAYMENT', 'DELIVERY_COLLECTION') AND status = 'COMPLETED'
            ORDER BY created_at ASC, id ASC
        `).all(orderId) as Array<{ id: string; method: PaymentMethod; ledger_account_id: number | null; amount: number }>;
        if (paidRows.length === 0) {
            throw new AppError('RETURN_PAYMENT_RECONCILIATION_REQUIRED', 409, { orderId });
        }

        const usedByPaymentId = new Map<string, number>();
        const hasReturnAllocTable = this.hasTable('return_payment_allocations');
        if (hasReturnAllocTable) {
            const allocUsedRows = this.db.prepare(`
                SELECT rpa.original_payment_id, COALESCE(SUM(rpa.amount), 0) AS used_amount
                FROM return_payment_allocations rpa
                JOIN returns r ON r.id = rpa.return_id
                WHERE r.original_order_id = ?
                GROUP BY rpa.original_payment_id
            `).all(orderId) as Array<{ original_payment_id: string; used_amount: number }>;
            for (const row of allocUsedRows) {
                usedByPaymentId.set(row.original_payment_id, Number(row.used_amount || 0));
            }
        }

        const legacyNotTrackedClause = hasReturnAllocTable && hasReturnIdCol
            ? 'AND (return_id IS NULL OR NOT EXISTS (SELECT 1 FROM return_payment_allocations rpa WHERE rpa.return_id = payments.return_id))'
            : '';
        const legacyRefunded = this.db.prepare(`
            SELECT method, ${ledgerExpr} AS ledger_account_id, SUM(amount) AS amount
            FROM payments
            WHERE order_id = ? AND type = 'REFUND' AND status = 'REFUNDED'
            ${legacyNotTrackedClause}
            GROUP BY method, ${ledgerExpr}
        `).all(orderId) as Array<{ method: PaymentMethod; ledger_account_id: number | null; amount: number }>;

        const exactLegacyRefunded = new Map<string, number>();
        const unlinkedLegacyMethodRefunded = new Map<PaymentMethod, number>();
        const completedCountByMethod = new Map<PaymentMethod, number>();
        for (const source of paidRows) {
            completedCountByMethod.set(source.method, (completedCountByMethod.get(source.method) || 0) + 1);
        }
        for (const row of legacyRefunded) {
            const amt = this.roundOperationalMoney(Number(row.amount || 0));
            if (row.ledger_account_id !== null && row.ledger_account_id !== undefined) {
                const key = `${row.method}:${row.ledger_account_id}`;
                exactLegacyRefunded.set(key, this.roundOperationalMoney((exactLegacyRefunded.get(key) || 0) + amt));
            } else {
                if ((completedCountByMethod.get(row.method) || 0) > 1 && amt > 0.000001) {
                    throw new AppError('RETURN_PAYMENT_RECONCILIATION_REQUIRED', 409, {
                        orderId,
                        method: row.method,
                        reason: 'ambiguous_legacy_unlinked_refund'
                    });
                }
                unlinkedLegacyMethodRefunded.set(
                    row.method,
                    this.roundOperationalMoney((unlinkedLegacyMethodRefunded.get(row.method) || 0) + amt)
                );
            }
        }

        const orderRow = this.db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId) as any;
        const accounts = this.resolveOrderAccountSnapshot(orderRow, 'HISTORICAL_REVERSAL', {
            requireSalesAccount: true,
            requireInventoryAccounts: false
        });
        const moneyPolicy = resolveCurrencyPolicy(orderRow?.currency_code || undefined, { moneyScale: 6 });
        let remaining = Number(quantize(totalRefund, moneyPolicy));
        const allocations: RefundAllocation[] = [];
        for (const source of paidRows) {
            const alreadyTracked = usedByPaymentId.get(source.id) || 0;
            let remainingSource = this.roundOperationalMoney(Math.max(0, Number(source.amount || 0) - alreadyTracked));
            if (source.ledger_account_id !== null && source.ledger_account_id !== undefined) {
                const key = `${source.method}:${source.ledger_account_id}`;
                const legacyExactPool = exactLegacyRefunded.get(key) || 0;
                const appliedExact = Math.min(remainingSource, legacyExactPool);
                if (appliedExact > 0) {
                    exactLegacyRefunded.set(key, this.roundOperationalMoney(legacyExactPool - appliedExact));
                    remainingSource = this.roundOperationalMoney(Math.max(0, remainingSource - appliedExact));
                }
            }
            const legacyPool = unlinkedLegacyMethodRefunded.get(source.method) || 0;
            const appliedLegacy = Math.min(remainingSource, legacyPool);
            if (appliedLegacy > 0) {
                unlinkedLegacyMethodRefunded.set(source.method, this.roundOperationalMoney(legacyPool - appliedLegacy));
                remainingSource = this.roundOperationalMoney(Math.max(0, remainingSource - appliedLegacy));
            }
            const amount = this.roundOperationalMoney(Math.min(remaining, remainingSource));
            if (amount > 0.000001) {
                const resolvedAccountId = source.ledger_account_id !== null && source.ledger_account_id !== undefined
                    ? Number(source.ledger_account_id)
                    : this.resolveJournalPaymentAccountId(orderId, source.method, accounts);
                allocations.push({
                    originalPaymentId: source.id,
                    method: source.method,
                    amount,
                    ledgerAccountId: resolvedAccountId
                });
            }
            remaining = this.roundOperationalMoney(remaining - amount);
            if (remaining <= 0.000001) break;
        }
        if (remaining > 0.001) {
            throw new Error('قيمة المرتجع تتجاوز الرصيد المتاح من دفعات الطلب الأصلي.');
        }
        return allocations;
    }

    async createReturn(data: CreateReturnDTO, userId: number) {
        if (!data.reason || !data.reason.trim()) {
            throw new AppError('VALIDATION_ERROR', 422, { reason: 'return_reason_required' });
        }
        if (!data.items || data.items.length === 0) {
            throw new AppError('VALIDATION_ERROR', 422, { reason: 'return_items_required' });
        }

        const { order: orderAccess } = this.accessScope.assertOrderAccess(userId, data.orderId);
        if (orderAccess.branch_id === null || orderAccess.branch_id === undefined) {
            throw new AppError('BRANCH_ACCESS_DENIED', 403, { reason: 'order_branch_missing' });
        }

        let targetSessionStationId: string | undefined;
        let targetSessionStatus: string | undefined;
        if (data.sessionId) {
            const { session: cashSession } = this.accessScope.assertSessionAccess(userId, data.sessionId, {
                action: 'CASH_MOVEMENT',
                requireOwner: true
            });
            if (Number(cashSession.branch_id) !== Number(orderAccess.branch_id)) {
                throw new AppError('BRANCH_ACCESS_DENIED', 403, {
                    sessionBranchId: cashSession.branch_id,
                    orderBranchId: orderAccess.branch_id
                });
            }
            targetSessionStationId = cashSession.station_id ?? undefined;
            targetSessionStatus = cashSession.status;
        }

        const opScope = {
            operationType: 'POS_RETURN',
            userId,
            branchId: Number(orderAccess.branch_id),
            sessionId: data.sessionId || orderAccess.session_id || undefined,
            stationId: targetSessionStationId
        };
        const payloadV1 = {
            orderId: data.orderId,
            reason: data.reason.trim(),
            sessionId: data.sessionId || null,
            items: data.items.map(i => ({ orderLineId: Number(i.orderLineId), quantity: Number(i.quantity) }))
        };
        const legacyHash = hashOperationPayload(payloadV1);
        const payloadHash = hashOperationPayload({
            ...payloadV1,
            userId,
            branchId: Number(orderAccess.branch_id)
        });

        const cached = this.operationIdempotency.lookup<any>(opScope, data.clientOperationUuid, payloadHash, {
            legacyHashes: [legacyHash]
        });
        if (cached.hit) {
            return { ...cached.response, idempotent: true };
        }

        if (data.sessionId && targetSessionStatus !== 'OPEN') {
            throw new AppError('SESSION_CLOSED', 409, { sessionId: data.sessionId });
        }
        const preCommitEpoch = this.assertTxnDatabaseEpoch();

        const order = this.db.prepare(`
            SELECT o.*, COALESCE(o.branch_id, s.branch_id) AS branch_id
            FROM orders o
            JOIN pos_sessions s ON s.id = o.session_id
            WHERE o.id = ?
        `).get(data.orderId) as any;
        if (!order) {
            throw new Error('Original order not found');
        }
        if (order.status === 'VOID') {
            throw new AppError('CONFLICT', 409, { reason: 'cannot_return_void_order' });
        }
        if (order.payment_status === 'UNPAID') {
            throw new AppError('CONFLICT', 409, { reason: 'cannot_return_unpaid_order' });
        }

        this.currencyService.resolveStoredTransactionCurrency(order);

        const previewReturn = this.prepareReturnLines(order.id, data.items);
        const previewAllocations = this.resolveRefundAllocations(
            order.id,
            previewReturn.totalRefund,
            (order.payment_method || 'CASH') as PaymentMethod
        );
        const previewIsCashRefund = previewAllocations.some(allocation => allocation.method === 'CASH');
        const { approvedBy, approvalToken, requiresManagerApproval: previewRequiresApproval } = await this.policyService.validateReturn({
            originalOrderId: data.orderId,
            returnTotal: previewReturn.totalRefund,
            reason: data.reason,
            sessionId: data.sessionId,
            isCashRefund: previewIsCashRefund,
            managerUsername: data.managerUsername,
            managerPassword: data.managerPassword,
            userId
        });

        const txn = this.db.transaction(() => {
            assertOperationDatabaseEpoch(preCommitEpoch, getOrCreateDatabaseEpoch());
            const replayed = this.operationIdempotency.lookup<any>(opScope, data.clientOperationUuid, payloadHash, {
                legacyHashes: [legacyHash]
            });
            if (replayed.hit) {
                return { ...replayed.response, _idempotentReplay: true };
            }

            const { order: freshOrderScope } = this.accessScope.assertOrderAccess(userId, data.orderId);
            const freshOrder = this.db.prepare(`
                SELECT o.*, COALESCE(o.branch_id, s.branch_id) AS branch_id
                FROM orders o
                JOIN pos_sessions s ON s.id = o.session_id
                WHERE o.id = ?
            `).get(data.orderId) as any;
            if (!freshOrder) {
                throw new AppError('ORDER_NOT_FOUND', 404);
            }
            if (freshOrder.status === 'VOID') {
                throw new AppError('CONFLICT', 409, { reason: 'cannot_return_void_order' });
            }
            if (freshOrder.payment_status === 'UNPAID') {
                throw new AppError('CONFLICT', 409, { reason: 'cannot_return_unpaid_order' });
            }
            if (data.sessionId) {
                const { session: freshCashSession } = this.accessScope.assertSessionAccess(userId, data.sessionId, {
                    action: 'CASH_MOVEMENT',
                    requireOpen: true,
                    requireOwner: true
                });
                if (Number(freshCashSession.branch_id) !== Number(freshOrderScope.branch_id)) {
                    throw new AppError('BRANCH_ACCESS_DENIED', 403, {
                        sessionBranchId: freshCashSession.branch_id,
                        orderBranchId: freshOrderScope.branch_id
                    });
                }
            }

            const currency = this.currencyService.resolveStoredTransactionCurrency(freshOrder);
            const preparedReturn = this.prepareReturnLines(freshOrder.id, data.items);
            const returnId = randomUUID();
            const refundAllocations = this.resolveRefundAllocations(
                freshOrder.id,
                preparedReturn.totalRefund,
                (freshOrder.payment_method || 'CASH') as PaymentMethod
            );
            const freshIsCashRefund = refundAllocations.some(allocation => allocation.method === 'CASH');
            const freshPolicy = this.policyService.evaluateReturnPolicy({
                originalOrderId: data.orderId,
                returnTotal: preparedReturn.totalRefund,
                reason: data.reason,
                sessionId: data.sessionId,
                isCashRefund: freshIsCashRefund,
                userId
            });

            if (freshPolicy.requiresManagerApproval) {
                const approvalMissing = !approvedBy || !previewRequiresApproval || !approvalToken;
                const valueChanged = Math.abs(preparedReturn.totalRefund - previewReturn.totalRefund) > 0.001;
                const methodChanged = freshIsCashRefund !== previewIsCashRefund;
                if (approvalMissing || valueChanged || methodChanged) {
                    throw new AppError('SESSION_STATE_CHANGED', 409, {
                        reason: 'return_reapproval_required',
                        totalRefund: preparedReturn.totalRefund
                    });
                }
                this.policyService.assertApprovalStillValid(approvalToken, {
                    action: 'RETURN_ORDER',
                    entityType: 'ORDER',
                    entityId: data.orderId,
                    targetBranchId: freshOrderScope.branch_id,
                    amount: preparedReturn.totalRefund,
                    requestedBy: userId
                });
            }

            const hasStrictLineage = this.hasColumn('returns', 'strict_lineage_version');
            const insertReturn = this.db.prepare(hasStrictLineage
                ? `
                    INSERT INTO returns (
                        id, original_order_id, reason, total_refund, created_by,
                        refund_method, document_status, document_type_code,
                        currency_code, base_currency_code, exchange_rate,
                        total_before_discount, base_total_amount, strict_lineage_version
                    )
                    VALUES (?, ?, ?, ?, ?, ?, 'POSTED', 'SALES_RETURN', ?, ?, ?, ?, ?, 2)
                `
                : `
                    INSERT INTO returns (
                        id, original_order_id, reason, total_refund, created_by,
                        refund_method, document_status, document_type_code,
                        currency_code, base_currency_code, exchange_rate,
                        total_before_discount, base_total_amount
                    )
                    VALUES (?, ?, ?, ?, ?, ?, 'POSTED', 'SALES_RETURN', ?, ?, ?, ?, ?)
                `);

            const insertReturnLine = this.db.prepare(`
                INSERT INTO return_lines (return_id, order_line_id, quantity, unit_price, total_price)
                VALUES (?, ?, ?, ?, ?)
            `);

            insertReturn.run(
                returnId,
                freshOrder.id,
                data.reason,
                preparedReturn.totalRefund,
                userId,
                refundAllocations.length === 1 ? refundAllocations[0].method : 'MIXED',
                currency.currencyCode,
                currency.baseCurrencyCode,
                currency.exchangeRate,
                preparedReturn.totalRefund,
                preparedReturn.totalRefund * currency.exchangeRate
            );
            const hasPaymentReturnId = this.hasColumn('payments', 'return_id');
            const hasPaymentLedgerAccount = this.hasColumn('payments', 'ledger_account_id');
            const insertRefundCols = [
                'id', 'order_id', 'session_id', 'type', 'method', 'amount', 'status', 'notes', 'created_by',
                'currency_code', 'exchange_rate', 'base_currency_code', 'total_before_discount', 'base_total_amount',
                ...(hasPaymentReturnId ? ['return_id'] : []),
                ...(hasPaymentLedgerAccount ? ['ledger_account_id'] : [])
            ];
            const insertRefund = this.db.prepare(`
                INSERT INTO payments (${insertRefundCols.join(', ')})
                VALUES (${insertRefundCols.map((_, idx) => (idx === 3 ? "'REFUND'" : idx === 6 ? "'REFUNDED'" : '?')).slice(0, insertRefundCols.length).join(', ')})
            `);
            for (const allocation of refundAllocations) {
                const refundParams: Array<string | number | null> = [
                    randomUUID(), freshOrder.id, data.sessionId || freshOrder.session_id, allocation.method, allocation.amount,
                    data.reason, userId, currency.currencyCode, currency.exchangeRate,
                    currency.baseCurrencyCode, allocation.amount, allocation.amount * currency.exchangeRate,
                    ...(hasPaymentReturnId ? [returnId] : []),
                    ...(hasPaymentLedgerAccount ? [allocation.ledgerAccountId ?? null] : [])
                ];
                insertRefund.run(...refundParams);
            }

            if (this.hasTable('return_payment_allocations')) {
                const insertReturnPaymentAllocation = this.db.prepare(`
                    INSERT INTO return_payment_allocations (
                        id, return_id, original_payment_id, method, ledger_account_id, amount
                    ) VALUES (?, ?, ?, ?, ?, ?)
                `);
                for (const allocation of refundAllocations) {
                    if (allocation.originalPaymentId) {
                        insertReturnPaymentAllocation.run(
                            randomUUID(),
                            returnId,
                            allocation.originalPaymentId,
                            allocation.method,
                            allocation.ledgerAccountId ?? null,
                            allocation.amount
                        );
                    }
                }
            }

            let actualRestoredCost = 0;
            for (const line of preparedReturn.lineItems) {
                insertReturnLine.run(returnId, line.lineId, line.quantity, line.unitPrice, line.totalPrice);
                if (line.inventoryRecognized) {
                    const invResult = this.inventoryService.processReturn(
                        line.productId,
                        line.quantity,
                        returnId,
                        freshOrder.branch_id ?? null,
                        userId,
                        line.productCost,
                        { originalOrderId: freshOrder.id, orderLineId: line.lineId }
                    );
                    const restoredLineCost = Number(invResult.totalCost || 0);
                    actualRestoredCost += restoredLineCost;
                    line.productCost = line.quantity > 0 ? restoredLineCost / line.quantity : 0;
                }
            }

            const accounts = this.resolveOrderAccountSnapshot(freshOrder, 'HISTORICAL_REVERSAL', {
                requireSalesAccount: true,
                requireInventoryAccounts: actualRestoredCost > 0.000001
            });
            if (this.hasColumn('returns', 'account_snapshot_json')) {
                this.db.prepare('UPDATE returns SET account_snapshot_json = ? WHERE id = ?')
                    .run(JSON.stringify(accounts), returnId);
            }
            const tenderLines = refundAllocations.map(allocation => ({
                account_id: allocation.ledgerAccountId!,
                debit: 0,
                credit: allocation.amount,
                description: allocation.method === 'CASH'
                    ? 'Cash refund'
                    : allocation.method === 'CARD'
                        ? 'Card refund'
                        : allocation.method === 'TRANSFER'
                            ? 'Transfer refund'
                            : 'Customer receivable reduction'
            }));
            const returnLines = [
                { account_id: accounts.salesId!, debit: preparedReturn.totalRefund, credit: 0, description: 'Return revenue reversal' },
                ...tenderLines,
                ...(actualRestoredCost > 0.000001 ? [
                    { account_id: accounts.inventoryId!, debit: actualRestoredCost, credit: 0, description: 'Inventory restored' },
                    { account_id: accounts.cogsId!, debit: 0, credit: actualRestoredCost, description: 'COGS reversal' }
                ] : [])
            ];
            const entry = this.accountingService.createJournalEntry({
                date: new Date().toISOString(),
                description: `POS Return ${freshOrder.order_number}`,
                source_type: 'POS_RETURNS',
                source_id: returnId,
                branch_id: freshOrder.branch_id ?? null,
                currency_code: currency.currencyCode,
                base_currency_code: currency.baseCurrencyCode,
                exchange_rate: currency.exchangeRate,
                lines: returnLines
            });

            if (accounts.postingPolicy === 'IMMEDIATE') {
                this.accountingService.postEntry(entry.id!);
            }

            const updatedReturns = this.db.prepare(`
                SELECT rl.order_line_id, SUM(rl.quantity) as returned_quantity
                FROM return_lines rl
                JOIN returns r ON r.id = rl.return_id
                WHERE r.original_order_id = ?
                GROUP BY rl.order_line_id
            `).all(freshOrder.id) as { order_line_id: number; returned_quantity: number }[];

            const updatedMap = new Map<number, number>();
            updatedReturns.forEach(row => updatedMap.set(row.order_line_id, row.returned_quantity || 0));

            const fullyReturned = preparedReturn.orderLines.every(line => (updatedMap.get(line.id) || 0) >= line.quantity);
            if (fullyReturned) {
                this.db.prepare('UPDATE orders SET status = ? WHERE id = ?').run('RETURNED', freshOrder.id);
            }

            const responsePayload = {
                returnId,
                totalRefund: preparedReturn.totalRefund,
                refundMethods: refundAllocations.map(({ method, amount }) => ({ method, amount })),
                lineItems: preparedReturn.lineItems
            };
            this.operationIdempotency.save(opScope, data.clientOperationUuid, payloadHash, 'RETURN', returnId, responsePayload, 2);
            return responsePayload;
        });

        const committed = txn();
        if ((committed as any)._idempotentReplay) {
            const { _idempotentReplay, ...clean } = committed as any;
            return { ...clean, idempotent: true };
        }
        // The sale/return is already committed: a printing problem never undoes it.
        let printJobs: Array<{ id: string; type: string }> = [];
        let printErrors: Array<{ type: 'RETURN'; message: string }> = [];
        try {
            const returnSession = this.db.prepare('SELECT branch_id, station_id FROM pos_sessions WHERE id = ?')
                .get(data.sessionId || order.session_id) as { branch_id?: number | null; station_id?: string | null } | undefined;
            printJobs = this.queueReturnSlip({
                returnId: committed.returnId,
                order,
                reason: data.reason,
                lines: committed.lineItems,
                totalRefund: committed.totalRefund,
                refundMethods: committed.refundMethods as Array<{ method: string; amount: number }>,
                userId,
                branchId: returnSession?.branch_id ?? order.branch_id ?? null,
                workstationKey: returnSession?.station_id || undefined
            });
        } catch (error: any) {
            printErrors = [{ type: 'RETURN', message: String(error?.message || error) }];
            this.warnOnUnexpectedPrintError('Failed to queue return slip', error);
        }

        return {
            returnId: committed.returnId,
            totalRefund: committed.totalRefund,
            refundMethods: committed.refundMethods,
            printJobs,
            printErrors
        };
    }

    // Prints a "إيصال مرتجع" paper on the receipt printer(s) right after a return is posted.
    private queueReturnSlip(input: {
        returnId: string;
        order: any;
        reason: string;
        lines: PreparedReturnLine[];
        totalRefund: number;
        refundMethods: Array<{ method: string; amount: number }>;
        userId: number;
        branchId: number | null;
        workstationKey?: string;
    }): Array<{ id: string; type: string }> {
        const printingSettings = this.safePrintingSettings();
        const currency = String(input.order.currency_code || printingSettings.currencyCode || 'SYP');
        const escapeHtml = (value: unknown) => String(value ?? '')
            .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
        const money = (value: unknown) => {
            const num = Number(value || 0);
            return Number.isInteger(num)
                ? num.toLocaleString('en-US', { maximumFractionDigits: 0 })
                : num.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
        };
        const methodLabels: Record<string, string> = {
            CASH: 'نقدي', CARD: 'بطاقة', TRANSFER: 'تحويل مصرفي', BANK: 'تحويل مصرفي', CREDIT: 'تخفيض الذمة'
        };
        const cashier = (this.db.prepare('SELECT username FROM users WHERE id = ?').get(input.userId) as any)?.username || '';
        const now = toLocalDateTimeParts(new Date());
        const center = (text: unknown, style = '') => String(text ?? '').trim()
            ? `<div style="text-align:center; overflow-wrap:anywhere; unicode-bidi:plaintext;${style}">${escapeHtml(text)}</div>`
            : '';
        const row = (label: string, value: unknown, ltr = false, bold = false) => String(value ?? '').trim()
            ? `<div style="display:flex; flex-wrap:wrap; justify-content:space-between; gap:0.5mm 1.5mm;${bold ? ' font-weight:900; font-size:11pt;' : ''}"><span>${escapeHtml(label)}</span><bdi${ltr ? ' dir="ltr"' : ''} style="font-weight:700; overflow-wrap:anywhere; unicode-bidi:${ltr ? 'isolate' : 'plaintext'};">${escapeHtml(value)}</bdi></div>`
            : '';
        const lineHtml = input.lines.map(line => (
            `<article style="box-sizing:border-box; width:100%; border:0.25mm solid #000; padding:1mm; margin:0 0 1mm;">`
            + `<div style="font-weight:800; overflow-wrap:anywhere; unicode-bidi:plaintext;">${escapeHtml(line.productName)}</div>`
            + `<div dir="ltr" style="display:flex; flex-wrap:wrap; justify-content:space-between; gap:0.5mm 2mm; margin-top:0.6mm;">`
            + `<span>${escapeHtml(Number(line.quantity).toLocaleString('en-US', { maximumFractionDigits: 3 }))} × ${escapeHtml(money(line.unitPrice))}</span>`
            + `<strong>${escapeHtml(money(line.totalPrice))} ${escapeHtml(currency)}</strong></div></article>`
        )).join('');
        const methods = input.refundMethods
            .map(allocation => `${methodLabels[String(allocation.method).toUpperCase()] || allocation.method}: ${money(allocation.amount)} ${currency}`)
            .join(' / ');
        const divider = (kind: 'dashed' | 'solid') => `<div style="border-top:${kind === 'dashed' ? '0.25mm dashed' : '0.45mm solid'} #000; margin:1.5mm 0;"></div>`;
        const content = [
            '<section dir="rtl" style="box-sizing:border-box; width:100%; max-width:72mm; margin:0 auto; color:#000; background:#fff; font-family:Tahoma,Arial,sans-serif; font-size:9.5pt; line-height:1.35;">',
            center(printingSettings.businessName || 'DMS Restaurant', 'font-size:14pt; font-weight:900;'),
            center(printingSettings.receiptHeader, 'font-size:9pt;'),
            center(printingSettings.receiptAddress, 'font-size:8.5pt;'),
            printingSettings.receiptPhone ? center(`هاتف: ${printingSettings.receiptPhone}`, 'font-size:8.5pt;') : '',
            divider('solid'),
            '<div style="text-align:center; font-size:13pt; font-weight:900; border:0.4mm solid #000; padding:1mm 0; margin-bottom:1.2mm;">إيصال مرتجع</div>',
            row('رقم الطلب الأصلي:', input.order.order_number, true),
            row('التاريخ:', now.date, true),
            row('الوقت:', now.time, true),
            row('الكاشير:', cashier),
            row('سبب الإرجاع:', input.reason),
            divider('dashed'),
            lineHtml,
            divider('dashed'),
            row('إجمالي المرتجع:', `${money(input.totalRefund)} ${currency}`, true, true),
            row('طريقة الإرجاع:', methods),
            divider('solid'),
            center('تم تسجيل الإرجاع', 'font-size:9pt;'),
            '</section>'
        ].filter(Boolean).join('');

        const payload = {
            document_title: 'إيصال مرتجع',
            return_id: input.returnId,
            original_order_number: String(input.order.order_number || ''),
            total_refund: input.totalRefund
        };
        let printerIds = this.resolveConfiguredReceiptPrinters(input.branchId, input.workstationKey);
        if (printerIds.length === 0) {
            printerIds = [this.printingService.resolveDestination({
                type: 'RECEIPT',
                branchId: input.branchId,
                workstationKey: input.workstationKey
            }).printerId];
        }
        return printerIds.map(printerId => {
            const job = this.printingService.enqueueDirectJob({ printerId, type: 'RECEIPT', payload, content });
            return { id: job.id, type: 'RECEIPT' };
        });
    }

    // ---- Dine-in open-check lifecycle (TABLE_SERVICE) ----
    // An open check is a DINE_IN order with status OPEN_CHECK + payment UNPAID,
    // bound to exactly one OPEN table session. It posts no payment row and no
    // receipt journal until settleTableCheck collects it in full, once.
    getOpenCheckByTable(tableId: number) {
        const session = this.db.prepare(
            "SELECT * FROM table_sessions WHERE table_id = ? AND status = 'OPEN'"
        ).get(tableId) as any;
        if (!session) return { session: null, order: null, balance: 0 };
        const order = session.order_id
            ? this.db.prepare('SELECT * FROM orders WHERE id = ?').get(session.order_id) as any
            : null;
        if (!order) return { session, order: null, bills: [], balance: 0 };

        const bills = this.db.prepare(`
            WITH RECURSIVE order_family(id) AS (
                SELECT id FROM orders WHERE id = ?
                UNION ALL
                SELECT child.id
                FROM orders child
                JOIN order_family parent ON child.split_from_order_id = parent.id
            )
            SELECT id, order_number, status, payment_status, total_before_discount,
                   discount_amount, service_charge, tips_amount, total_amount, created_at
            FROM orders
            WHERE id IN (SELECT id FROM order_family)
            ORDER BY created_at, id
        `).all(order.id) as any[];
        const openBills = bills.filter(bill => bill.status === 'OPEN_CHECK' && bill.payment_status === 'UNPAID');
        const primaryOpenBill = openBills.find(bill => bill.id === order.id) || openBills[0] || null;
        const balance = this.roundOperationalMoney(openBills.reduce(
            (sum, bill) => sum + Number(bill.total_amount || 0),
            0
        ));
        return {
            session,
            order: primaryOpenBill,
            bills,
            balance
        };
    }

    private requireOpenCheck(orderId: string) {
        const order = this.db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId) as any;
        if (!order) throw new Error('الطلب غير موجود.');
        if (order.order_type !== 'DINE_IN' || order.status !== 'OPEN_CHECK' || order.payment_status !== 'UNPAID') {
            throw new Error('هذه العملية مخصصة لحساب صالة مفتوح غير مدفوع.');
        }
        const session = this.getOpenTableSessionForOrder(orderId);
        if (!session) throw new Error('الحساب غير مرتبط بجلسة طاولة مفتوحة.');
        return { order, tableSession: session };
    }

    private assertUserOrderBranch(userId: number, orderId: string) {
        return this.accessScope.assertOrderAccess(userId, orderId);
    }

    addItemsToCheck(
        orderId: string,
        items: Array<{ productId: number; quantity: number; note?: string; addons?: Array<{ addonId: number; quantity: number }> }>,
        userId: number,
        opts: { clientOperationUuid?: string; notes?: string[]; sessionId?: string } = {}
    ) {
        const { order: orderAccess } = this.assertUserOrderBranch(userId, orderId);
        if (!items || items.length === 0) {
            throw new Error('يجب إضافة صنف واحد على الأقل إلى الحساب.');
        }
        if (!opts.sessionId || !String(opts.sessionId).trim()) {
            throw new AppError('SESSION_SCOPE_MISMATCH', 409, { reason: 'session_id_required' });
        }
        const operationUuid = opts.clientOperationUuid ? String(opts.clientOperationUuid) : null;
        const orderBranchId = Number(orderAccess.branch_id);
        if (!Number.isInteger(orderBranchId) || orderBranchId <= 0) {
            throw new AppError('BRANCH_ACCESS_DENIED', 403, { reason: 'order_branch_missing' });
        }

        const { session: accessSession } = this.accessScope.assertSessionAccess(userId, opts.sessionId, {
            action: 'SALE',
            requireOwner: true
        });
        if (Number(accessSession.branch_id) !== orderBranchId) {
            throw new AppError('BRANCH_ACCESS_DENIED', 403, {
                reason: 'cross_branch_add_items_forbidden',
                orderBranchId,
                sessionBranchId: Number(accessSession.branch_id)
            });
        }

        const opScope = {
            operationType: 'POS_ADD_ITEMS' as const,
            userId,
            branchId: orderBranchId,
            sessionId: accessSession.id,
            stationId: accessSession.station_id ?? undefined
        };
        const payloadHash = hashOperationPayload({
            orderId,
            items: items.map(item => ({
                productId: Number(item.productId),
                quantity: Number(item.quantity),
                note: item.note || null,
                addons: (item.addons || []).map(a => ({ addonId: Number(a.addonId), quantity: Number(a.quantity || 1) }))
            })),
            notes: (opts.notes || []).map(n => String(n || '').trim()).filter(Boolean),
            sessionId: accessSession.id
        });

        const cached = this.operationIdempotency.lookup<any>(opScope, operationUuid || undefined, payloadHash);
        if (cached.hit) {
            return { ...cached.response, replayed: true };
        }

        this.accessScope.assertSessionAccess(userId, opts.sessionId, {
            action: 'SALE',
            requireOpen: true,
            requireOwner: true
        });
        const preCommitEpoch = this.assertTxnDatabaseEpoch();

        const txn = this.db.transaction(() => {
            assertOperationDatabaseEpoch(preCommitEpoch, getOrCreateDatabaseEpoch());
            const replayedOp = this.operationIdempotency.lookup<any>(opScope, operationUuid || undefined, payloadHash);
            if (replayedOp.hit) {
                return { ...replayedOp.response, replayed: true };
            }

            const { session: freshSession } = this.accessScope.assertSessionAccess(userId, opts.sessionId!, {
                action: 'SALE',
                requireOpen: true,
                requireOwner: true
            });
            if (Number(freshSession.branch_id) !== orderBranchId) {
                throw new AppError('BRANCH_ACCESS_DENIED', 403, {
                    reason: 'cross_branch_add_items_forbidden',
                    orderBranchId,
                    sessionBranchId: Number(freshSession.branch_id)
                });
            }

            const { order, tableSession } = this.requireOpenCheck(orderId);
            const branchId = Number(order.branch_id);
            if (!Number.isInteger(branchId) || branchId <= 0) {
                throw new Error('فرع الطلب غير صحيح.');
            }

            if (operationUuid) {
                const legacyRows = this.db.prepare(
                    'SELECT id FROM order_lines WHERE order_id = ? AND client_operation_uuid = ? ORDER BY id'
                ).all(orderId, operationUuid) as Array<{ id: number }>;
                if (legacyRows.length > 0) {
                    throw new AppError('IDEMPOTENCY_OWNERSHIP_REVIEW_REQUIRED', 409, {
                        reason: 'legacy_add_items_missing_idempotency_hash',
                        orderId,
                        clientOperationUuid: operationUuid
                    });
                }
            }

            if (Array.isArray(opts.notes) && opts.notes.length > 0) {
                const insertOrderNote = this.db.prepare(
                    'INSERT INTO order_notes (order_id, content, created_by) VALUES (?, ?, ?)'
                );
                for (const rawNote of opts.notes) {
                    const note = String(rawNote || '').trim();
                    if (note) insertOrderNote.run(orderId, note, userId);
                }
            }

            const inventorySettings = this.settingsService.getSettings('inventory') || {};
            const allowNegative = inventorySettings.allowNegativeStock === true;
            const productStmt = this.db.prepare('SELECT id, price, cost, type FROM products WHERE id = ? AND is_active = 1');
            const addonForProductStmt = this.db.prepare(`
                SELECT a.id, a.name, a.price
                FROM pos_addons a
                JOIN pos_addon_products pap ON pap.addon_id = a.id
                WHERE a.id = ? AND pap.product_id = ? AND a.is_active = 1
            `);
            const hasRecognitionKindCol = this.hasColumn('order_lines', 'inventory_recognition_kind');
            const insertLine = this.db.prepare(
                hasRecognitionKindCol
                    ? `
                        INSERT INTO order_lines (
                            order_id, product_id, quantity, unit_price, cost_at_time,
                            total_price, notes, client_operation_uuid, cost_recognition_status, inventory_recognition_kind
                        )
                        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    `
                    : `
                        INSERT INTO order_lines (
                            order_id, product_id, quantity, unit_price, cost_at_time,
                            total_price, notes, client_operation_uuid, cost_recognition_status
                        )
                        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                    `
            );
            const insertLineAddon = this.db.prepare(`
                INSERT INTO order_line_addons (order_line_id, addon_id, addon_name, quantity, unit_price, total_price)
                VALUES (?, ?, ?, ?, ?, ?)
            `);

            const addedLineIds: number[] = [];
            let addedSubtotal = 0;
            for (const item of items) {
                const quantity = Number(item.quantity);
                if (!Number.isFinite(quantity) || quantity <= 0) {
                    throw new Error('كمية الصنف يجب أن تكون أكبر من صفر.');
                }
                const product = productStmt.get(item.productId) as { id: number; price: number; cost: number; type: string } | undefined;
                if (!product) {
                    const inactiveExists = this.db.prepare('SELECT 1 FROM products WHERE id = ?').get(item.productId);
                    if (inactiveExists) {
                        throw new AppError('PRODUCT_INACTIVE', 409, { productId: item.productId });
                    }
                    throw new Error(`الصنف رقم ${item.productId} غير موجود.`);
                }
                if (String(product.type).toUpperCase() === 'RAW_MATERIAL') {
                    throw new Error(`لا يمكن بيع المادة الخام رقم ${item.productId} من نقطة البيع.`);
                }
                const seenAddonIds = new Set<number>();
                const selectedAddons = (item.addons || []).map(selection => {
                    const addonId = Number(selection.addonId);
                    const addonQuantity = Number(selection.quantity || 1);
                    if (seenAddonIds.has(addonId)) throw new Error('لا يمكن تكرار الإضافة نفسها على الصنف أكثر من مرة.');
                    seenAddonIds.add(addonId);
                    if (!Number.isFinite(addonQuantity) || addonQuantity <= 0) {
                        throw new Error('كمية الإضافة يجب أن تكون أكبر من صفر.');
                    }
                    const addon = addonForProductStmt.get(addonId, item.productId) as { id: number; name: string; price: number } | undefined;
                    if (!addon) throw new Error('إحدى الإضافات غير فعالة أو غير مرتبطة بهذا المنتج.');
                    return { id: Number(addon.id), name: addon.name, quantity: addonQuantity, unitPrice: Number(addon.price || 0) };
                });
                const addonsPerUnit = selectedAddons.reduce((sum, addon) => sum + addon.unitPrice * addon.quantity, 0);
                const unitPrice = Number(product.price || 0) + addonsPerUnit;
                const lineTotal = unitPrice * quantity;
                let lineUnitCost = product.cost || 0;
                let recognitionKind: 'DIRECT' | 'RECIPE' | 'NON_STOCK' = this.resolveRecognitionKind(item.productId, product.type);
                let stockMovements: Array<{
                    movementId: string;
                    productId: number;
                    quantity: number;
                    issuedCost: number;
                    unitCost: number;
                    type: 'SALE' | 'RECIPE_CONSUMPTION';
                }> = [];
                if (inventorySettings.autoDeductStockOnSale !== false) {
                    const stockResult = this.inventoryService.processSale(
                        item.productId, quantity, orderId, branchId, userId, allowNegative
                    );
                    lineUnitCost = stockResult.unitCost;
                    stockMovements = stockResult.movements || [];
                    if ((stockResult as any).recognitionKind) {
                        recognitionKind = (stockResult as any).recognitionKind;
                    }
                }
                const inserted = hasRecognitionKindCol
                    ? insertLine.run(
                        orderId, item.productId, quantity, unitPrice, lineUnitCost, lineTotal,
                        item.note || null, operationUuid,
                        inventorySettings.autoDeductStockOnSale !== false ? 'POSTED' : 'DEFERRED',
                        recognitionKind
                    )
                    : insertLine.run(
                        orderId, item.productId, quantity, unitPrice, lineUnitCost, lineTotal,
                        item.note || null, operationUuid,
                        inventorySettings.autoDeductStockOnSale !== false ? 'POSTED' : 'DEFERRED'
                    );
                const orderLineId = Number(inserted.lastInsertRowid);
                this.inventoryService.recordOrderLineInventoryAllocations(orderLineId, stockMovements);
                addedLineIds.push(orderLineId);
                for (const addon of selectedAddons) {
                    insertLineAddon.run(
                        orderLineId, addon.id, addon.name, addon.quantity,
                        addon.unitPrice, addon.unitPrice * addon.quantity * quantity
                    );
                }
                addedSubtotal += lineTotal;
            }

            // Recompute the check total with the SAME discount rule as the sale:
            // a FIXED discount stays fixed, a PERCENTAGE discount is re-derived
            // from its original ratio over the new subtotal (both stored).
            const stored = this.db.prepare(
                'SELECT discount_amount, discount_type, service_charge, tips_amount, currency_code, COALESCE(exchange_rate, 1) AS exchange_rate, journal_entry_id FROM orders WHERE id = ?'
            ).get(orderId) as any;
            const newSubtotal = this.getOrderSubtotal(orderId);
            let newDiscount = Number(stored.discount_amount || 0);
            if (String(stored.discount_type || '').toUpperCase() === 'PERCENTAGE') {
                const before = this.getOrderSubtotal(orderId) - addedSubtotal;
                const percent = before > 0 ? Number(stored.discount_amount || 0) / before : 0;
                newDiscount = newSubtotal * percent;
            }
            newDiscount = Math.min(newDiscount, newSubtotal);
            const newTotal = this.roundOperationalMoney(newSubtotal - newDiscount + Number(stored.service_charge || 0) + Number(stored.tips_amount || 0));
            const newBaseTotal = this.roundOperationalMoney(newTotal * Number(stored.exchange_rate || 1));
            this.db.prepare(
                'UPDATE orders SET total_before_discount = ?, discount_amount = ?, total_amount = ?, base_total_amount = ? WHERE id = ?'
            ).run(newSubtotal, newDiscount, newTotal, newBaseTotal, orderId);
            this.syncPosOrderDocument({
                orderId,
                orderNumber: order.order_number,
                branchId,
                status: 'DRAFT',
                currencyCode: stored.currency_code || undefined,
                exchangeRate: Number(stored.exchange_rate || 1),
                totalBeforeDiscount: newSubtotal,
                discountAmount: newDiscount,
                totalAmount: newTotal,
                journalEntryId: stored.journal_entry_id ?? null,
                createdBy: userId
            });

            // KDS delta: tickets for the NEW lines only (existing tickets stay).
            this.kdsService.createTicketsForOrder(orderId, addedLineIds);

            this.recordTableSessionEvent({
                tableSessionId: tableSession.id,
                eventType: 'OPEN',
                newTableId: tableSession.table_id,
                orderId,
                userId,
                notes: `إضافة ${addedLineIds.length} سطر للحساب`
            });
            const response = {
                orderId, orderNumber: order.order_number,
                addedLineIds, replayed: false,
                addedSubtotal, totalAmount: newTotal,
                tableSessionId: tableSession.id
            };
            this.operationIdempotency.save(
                opScope,
                operationUuid || undefined,
                payloadHash,
                'ORDER',
                orderId,
                response,
                2
            );
            return response;
        });

        const result = txn();
        if (!result.replayed) {
            this.safeEmitRealtime('order.updated', { orderId: result.orderId });
        }
        return result;
    }

    settleTableCheck(input: {
        orderId?: string; tableSessionId?: string;
        paymentMethod: 'CASH' | 'CARD' | 'TRANSFER' | 'CREDIT';
        amount?: number; sessionId?: string; customerId?: number; notes?: string | null;
        clientOperationUuid?: string;
    }, userId: number) {
        const method = input.paymentMethod;
        if (!['CASH', 'CARD', 'TRANSFER', 'CREDIT'].includes(method)) {
            throw new Error('وسيلة الدفع غير مدعومة.');
        }
        const orderRow = input.orderId
            ? this.db.prepare(`
                SELECT o.*, COALESCE(o.branch_id, s.branch_id) AS effective_branch_id
                FROM orders o
                LEFT JOIN pos_sessions s ON s.id = o.session_id
                WHERE o.id = ?
            `).get(input.orderId) as any
            : input.tableSessionId
                ? this.db.prepare(`
                    SELECT o.*, COALESCE(o.branch_id, ps.branch_id) AS effective_branch_id
                    FROM orders o
                    JOIN table_sessions ts ON ts.order_id = o.id
                    LEFT JOIN pos_sessions ps ON ps.id = o.session_id
                    WHERE ts.id = ?
                `).get(input.tableSessionId) as any
                : null;
        if (!orderRow) throw new Error('الحساب غير موجود.');
        this.accessScope.assertOrderAccess(userId, orderRow.id);
        this.assertUserOrderBranch(userId, orderRow.id);
        const orderBranchId = orderRow.effective_branch_id ?? orderRow.branch_id;
        if (orderBranchId === null || orderBranchId === undefined) {
            throw new AppError('BRANCH_ACCESS_DENIED', 403, { reason: 'order_branch_missing' });
        }
        const targetPosSessionId = input.sessionId || orderRow.session_id;
        if (!targetPosSessionId) {
            throw new AppError('SESSION_SCOPE_MISMATCH', 409, { reason: 'missing_pos_session' });
        }
        const { session: targetSession } = this.accessScope.assertSessionAccess(userId, targetPosSessionId, {});
        if (Number(orderBranchId) !== Number(targetSession.branch_id)) {
            throw new AppError('BRANCH_ACCESS_DENIED', 403, {
                reason: 'cross_branch_settlement_forbidden',
                orderBranchId: Number(orderBranchId),
                sessionBranchId: Number(targetSession.branch_id)
            });
        }
        this.currencyService.resolveStoredTransactionCurrency(orderRow);

        const opScope = {
            operationType: 'POS_TABLE_SETTLEMENT' as const,
            userId,
            branchId: Number(orderBranchId),
            sessionId: targetPosSessionId,
            stationId: targetSession.station_id ?? undefined
        };
        const payloadHash = hashOperationPayload({
            orderId: orderRow.id,
            paymentMethod: method,
            amount: input.amount ?? null,
            sessionId: targetPosSessionId,
            customerId: input.customerId ?? orderRow.customer_id ?? null,
            notes: input.notes ?? null
        });
        const cached = this.operationIdempotency.lookup<any>(opScope, input.clientOperationUuid, payloadHash);
        if (cached.hit) {
            return { ...cached.response, idempotent: true };
        }

        this.accessScope.assertSessionAccess(userId, targetPosSessionId, {
            requireOpen: true
        });
        const preCommitEpoch = this.assertTxnDatabaseEpoch();

        if (orderRow.order_type !== 'DINE_IN' || orderRow.status !== 'OPEN_CHECK' || orderRow.payment_status !== 'UNPAID') {
            throw new Error('لا يوجد حساب صالة مفتوح قابل للتحصيل.');
        }
        const session = this.getOpenTableSessionForOrder(orderRow.id);
        if (!session) throw new Error('الحساب غير مرتبط بجلسة طاولة مفتوحة.');

        // Single-tender full settlement only: no sham split support (read-only pre-check).
        const total = this.calculateOrderTotals(orderRow.id).total;
        const amount = input.amount === undefined ? total : Number(input.amount);
        if (!Number.isFinite(amount) || Math.abs(amount - total) > 0.01) {
            throw new Error(`التحصيل يجب أن يغطي كامل الحساب (${total}). لا يدعم النظام التقسيط الجزئي هنا.`);
        }

        let customerAccountId: number | null = null;
        const customerId = input.customerId || orderRow.customer_id;
        if (method === 'CREDIT') {
            if (!customerId) throw new Error('اختيار العميل مطلوب عند البيع على الحساب.');
            const customer = this.db.prepare('SELECT receivable_account_id FROM customers WHERE id = ?').get(customerId) as any;
            if (!customer?.receivable_account_id) throw new Error('العميل المحدد غير مرتبط بحساب ذمم محاسبي.');
            customerAccountId = customer.receivable_account_id;
        }

        const txn = this.db.transaction(() => {
            assertOperationDatabaseEpoch(preCommitEpoch, getOrCreateDatabaseEpoch());
            const replayedOp = this.operationIdempotency.lookup<any>(opScope, input.clientOperationUuid, payloadHash);
            if (replayedOp.hit) {
                return { ...replayedOp.response, _idempotentReplay: true };
            }

            const freshOrder = this.db.prepare(`
                SELECT o.*, COALESCE(o.branch_id, s.branch_id) AS effective_branch_id
                FROM orders o
                LEFT JOIN pos_sessions s ON s.id = o.session_id
                WHERE o.id = ?
            `).get(orderRow.id) as any;
            if (!freshOrder || freshOrder.order_type !== 'DINE_IN' || freshOrder.status !== 'OPEN_CHECK' || freshOrder.payment_status !== 'UNPAID') {
                throw new AppError('CONFLICT', 409, { reason: 'table_check_already_settled' });
            }
            const { session: freshTargetSession } = this.accessScope.assertSessionAccess(userId, targetPosSessionId, {
                requireOpen: true
            });
            const freshOrderBranchId = freshOrder.effective_branch_id ?? freshOrder.branch_id;
            if (Number(freshOrderBranchId) !== Number(freshTargetSession.branch_id)) {
                throw new AppError('BRANCH_ACCESS_DENIED', 403, {
                    reason: 'cross_branch_settlement_forbidden',
                    orderBranchId: Number(freshOrderBranchId),
                    sessionBranchId: Number(freshTargetSession.branch_id)
                });
            }

            const linkedCustomer = customerId
                ? (this.db.prepare('SELECT id, name, phone, receivable_account_id FROM customers WHERE id = ?').get(customerId) as {
                    id: number;
                    name?: string | null;
                    phone?: string | null;
                    receivable_account_id?: number | null;
                } | undefined)
                : undefined;
            if (customerId && !linkedCustomer) {
                throw new AppError('CUSTOMER_NOT_FOUND', 404);
            }
            if (method === 'CREDIT' && !linkedCustomer?.receivable_account_id) {
                throw new Error('العميل المحدد غير مرتبط بحساب ذمم محاسبي.');
            }
            const resolvedCustomerAccountId = method === 'CREDIT' ? linkedCustomer!.receivable_account_id! : customerAccountId;

            const currency = this.currencyService.resolveStoredTransactionCurrency(freshOrder);
            const freshTotal = this.recalculateOrderTotal(orderRow.id);
            const requestedAmount = input.amount === undefined ? freshTotal : Number(input.amount);
            if (!Number.isFinite(requestedAmount) || Math.abs(requestedAmount - freshTotal) > 0.01) {
                throw new Error(`التحصيل يجب أن يغطي كامل الحساب (${freshTotal}). لا يدعم النظام التقسيط الجزئي هنا.`);
            }

            const accounts = this.resolveOrderAccountSnapshot(freshOrder, 'FIRST_RECOGNITION');
            this.persistOrderAccountSnapshot(orderRow.id, accounts);
            const paymentAccountId = method === 'CREDIT'
                ? resolvedCustomerAccountId!
                : (method === 'CASH' ? accounts.cashId! : accounts.bankId!);
            const stored = this.db.prepare(
                'SELECT discount_amount, tax_amount, service_charge, tips_amount FROM orders WHERE id = ?'
            ).get(orderRow.id) as any;
            const subtotal = this.getOrderSubtotal(orderRow.id);
            const totalCogs = Number((this.db.prepare(
                "SELECT SUM(cost_at_time * quantity) as total FROM order_lines WHERE order_id = ? AND COALESCE(cost_recognition_status, 'POSTED') = 'POSTED'"
            ).get(orderRow.id) as any)?.total || 0);
            const paymentId = randomUUID();
            const hasPaymentLedgerAccount = this.hasColumn('payments', 'ledger_account_id');
            if (hasPaymentLedgerAccount) {
                this.db.prepare(`
                    INSERT INTO payments (
                        id, order_id, session_id, type, method, amount, status, notes, created_by,
                        currency_code, exchange_rate, base_currency_code, base_total_amount, total_before_discount, ledger_account_id
                    )
                    VALUES (?, ?, ?, 'PAYMENT', ?, ?, 'COMPLETED', ?, ?, ?, ?, ?, ?, ?, ?)
                `).run(
                    paymentId, orderRow.id, targetPosSessionId, method, freshTotal,
                    input.notes || null, userId, currency.currencyCode, currency.exchangeRate,
                    currency.baseCurrencyCode, freshTotal * currency.exchangeRate, subtotal, paymentAccountId
                );
            } else {
                this.db.prepare(`
                    INSERT INTO payments (
                        id, order_id, session_id, type, method, amount, status, notes, created_by,
                        currency_code, exchange_rate, base_currency_code, base_total_amount, total_before_discount
                    )
                    VALUES (?, ?, ?, 'PAYMENT', ?, ?, 'COMPLETED', ?, ?, ?, ?, ?, ?, ?)
                `).run(
                    paymentId, orderRow.id, targetPosSessionId, method, freshTotal,
                    input.notes || null, userId, currency.currencyCode, currency.exchangeRate,
                    currency.baseCurrencyCode, freshTotal * currency.exchangeRate, subtotal
                );
            }

            const entry = this.accountingService.createJournalEntry({
                date: new Date().toISOString(),
                description: `POS Table Settle ${freshOrder.order_number}`,
                source_type: 'POS_SALES',
                source_id: orderRow.id,
                branch_id: Number(freshOrderBranchId),
                currency_code: currency.currencyCode,
                base_currency_code: currency.baseCurrencyCode,
                exchange_rate: currency.exchangeRate,
                lines: this.buildPosSaleJournalLines(accounts, {
                    paymentAccountId,
                    paymentDescription: method === 'CASH' ? 'Table check cash settlement'
                        : method === 'CREDIT' ? 'Table check on account'
                        : 'Table check settlement',
                    finalAmount: freshTotal,
                    discountAmount: Number(stored.discount_amount || 0),
                    subtotal,
                    taxAmount: Number(stored.tax_amount || 0),
                    serviceCharge: Number(stored.service_charge || 0),
                    tipsAmount: Number(stored.tips_amount || 0),
                    totalCogs
                })
            });
            if (accounts.postingPolicy === 'IMMEDIATE') {
                this.accountingService.postEntry(entry.id!);
            }
            const settleUpdate = this.db.prepare(`
                UPDATE orders
                SET status = 'COMPLETED', payment_status = 'PAID', payment_method = ?,
                    journal_entry_id = ?, collected_at = datetime('now'), collected_by = ?
                WHERE id = ? AND status = 'OPEN_CHECK' AND payment_status = 'UNPAID'
            `).run(method, entry.id, userId, orderRow.id);
            if (settleUpdate.changes !== 1) {
                throw new AppError('CONFLICT', 409, { reason: 'table_check_already_settled' });
            }
            if (linkedCustomer) {
                this.db.prepare(`
                    UPDATE orders
                    SET customer_id = ?,
                        customer_name_snapshot = ?,
                        customer_phone_snapshot = ?
                    WHERE id = ?
                `).run(
                    linkedCustomer.id,
                    this.trimmedText(linkedCustomer.name) || null,
                    this.trimmedText(linkedCustomer.phone) || null,
                    orderRow.id
                );
            }
            this.syncPosOrderDocument({
                orderId: orderRow.id,
                orderNumber: freshOrder.order_number,
                branchId: Number(freshOrderBranchId),
                status: accounts.postingPolicy === 'IMMEDIATE' ? 'POSTED' : 'DRAFT',
                currencyCode: currency.currencyCode,
                exchangeRate: currency.exchangeRate,
                totalBeforeDiscount: subtotal,
                discountAmount: Number(stored.discount_amount || 0),
                totalAmount: freshTotal,
                journalEntryId: entry.id ?? null,
                postedBy: accounts.postingPolicy === 'IMMEDIATE' ? userId : null,
                createdBy: userId
            });
            if (this.autoFreeTableAfterPaymentEnabled()) {
                this.releaseManagedTableForOrder(orderRow.id, userId, 'تحرير تلقائي للطاولة بعد تحصيل الحساب');
            }
            this.policyService.writeAuditLog({
                userId,
                action: 'POS.TABLE_SETTLE',
                entityType: 'ORDER',
                entityId: orderRow.id,
                newValue: { totalAmount: freshTotal, paymentMethod: method, sessionId: targetPosSessionId }
            });
            const response = {
                orderId: orderRow.id,
                orderNumber: freshOrder.order_number,
                totalAmount: freshTotal,
                paymentId,
                paymentMethod: method
            };
            this.operationIdempotency.save(opScope, input.clientOperationUuid, payloadHash, 'ORDER', orderRow.id, response, 2);
            return response;
        });

        const result = txn();
        if ((result as any)._idempotentReplay) {
            const { _idempotentReplay, ...clean } = result as any;
            return { ...clean, idempotent: true };
        }
        this.safeEmitRealtime('order.updated', { orderId: result.orderId });
        return result;
    }

    getProducts(search: string = '', page: number = 1, pageSize: number = 20, categoryId?: number) {
        const pagination = normalizePagination({ page, pageSize }, { defaultPageSize: 20, maxPageSize: 200 });
        page = pagination.page;
        pageSize = pagination.pageSize;
        const offset = pagination.offset;
        const clauses: string[] = [
            "p.is_active = 1",
            "p.type <> 'RAW_MATERIAL'",
            `(p.category_id IS NULL OR EXISTS (
                SELECT 1 FROM categories pc
                WHERE pc.id = p.category_id AND pc.is_active = 1
            ))`
        ];
        const params: any[] = [];
        const stockJoin = `
            LEFT JOIN (
                SELECT product_id, SUM(quantity_on_hand) as stock_quantity
                FROM inventory_stock
                GROUP BY product_id
            ) stock ON stock.product_id = p.id
        `;
        const selectPOSProductColumns = `
            SELECT p.id, p.name, p.sku, p.type, p.description, p.price,
                   p.category_id, p.is_active, p.min_stock_level, p.pos_sort_order,
                   p.image_url, p.thumbnail_url,
                   c.name as category_name,
                   COALESCE(stock.stock_quantity, p.stock_quantity, 0) as stock_quantity,
                   CASE WHEN EXISTS (
                       SELECT 1 FROM recipes r WHERE r.product_id = p.id
                   ) THEN 1 ELSE 0 END as has_recipe
            FROM products p
        `;

        if (categoryId) {
            clauses.push('p.category_id = ?');
            params.push(categoryId);
        }

        if (search && search.trim().length >= 2) {
            // Sanitize: remove characters that have special meaning in FTS5 syntax
            // to prevent crashes, then add wildcard to each term.
            const sanitized = search.replace(/[*\-"'()]/g, ' ').trim();
            const query = sanitized.split(/\s+/).filter(t => t.length > 0).map(term => `${term}*`).join(' ');
            
            if (query) {
                clauses.push('products_fts MATCH ?');
                params.push(query);
            }

            const countRow = this.db.prepare(`
                SELECT COUNT(*) as count
                FROM products p
                JOIN products_fts ON p.id = products_fts.rowid
                WHERE ${clauses.join(' AND ')}
            `).get(...params) as { count: number };

            const items = this.db.prepare(`
                ${selectPOSProductColumns}
                JOIN products_fts ON p.id = products_fts.rowid
                LEFT JOIN categories c ON c.id = p.category_id
                ${stockJoin}
                WHERE ${clauses.join(' AND ')}
                ORDER BY p.pos_sort_order, p.name COLLATE NOCASE, p.id
                LIMIT ? OFFSET ?
            `).all(...params, pageSize, offset) as any[];

            return {
                items: items.map(row => this.toPOSProductDTO(row)),
                total: countRow.count || 0,
                page,
                pageSize
            };
        }

        const whereClause = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
        const countRow = this.db.prepare(`SELECT COUNT(*) as count FROM products p ${whereClause}`).get(...params) as { count: number };
        const items = this.db.prepare(`
            ${selectPOSProductColumns}
            LEFT JOIN categories c ON c.id = p.category_id
            ${stockJoin}
            ${whereClause}
            ORDER BY p.pos_sort_order, p.name COLLATE NOCASE, p.id
            LIMIT ? OFFSET ?
        `).all(...params, pageSize, offset) as any[];
        return { items: items.map(row => this.toPOSProductDTO(row)), total: countRow.count || 0, page, pageSize };
    }

    getCategories() {
        return this.db.prepare(`
            SELECT c.*
            FROM categories c
            WHERE c.is_active = 1
              AND EXISTS (
                  SELECT 1
                  FROM products p
                  WHERE p.category_id = c.id
                    AND p.is_active = 1
                    AND p.type <> 'RAW_MATERIAL'
              )
            ORDER BY c.name COLLATE NOCASE, c.id
        `).all();
    }

    reorderProduct(productId: number, targetProductId: number, userId?: number) {
        if (!Number.isInteger(productId) || productId <= 0 || !Number.isInteger(targetProductId) || targetProductId <= 0) {
            throw new Error('معرفات المنتجات غير صالحة.');
        }

        const rows = this.db.prepare(`
            SELECT id
            FROM products
            WHERE is_active = 1
              AND type <> 'RAW_MATERIAL'
            ORDER BY pos_sort_order, name COLLATE NOCASE, id
        `).all() as Array<{ id: number }>;
        const orderedIds = rows.map(row => Number(row.id));
        const sourceIndex = orderedIds.indexOf(productId);
        const originalTargetIndex = orderedIds.indexOf(targetProductId);
        if (sourceIndex < 0 || originalTargetIndex < 0) {
            throw new Error('المنتج المراد ترتيبه غير موجود أو غير فعال.');
        }
        if (productId === targetProductId) {
            return { orderedIds };
        }

        orderedIds.splice(sourceIndex, 1);
        const targetIndex = orderedIds.indexOf(targetProductId);
        orderedIds.splice(targetIndex, 0, productId);

        const update = this.db.prepare(`
            UPDATE products
            SET pos_sort_order = ?, updated_by = ?, updated_at = datetime('now')
            WHERE id = ?
        `);
        this.db.transaction(() => {
            orderedIds.forEach((id, index) => update.run((index + 1) * 10, userId ?? null, id));
        })();

        return { orderedIds };
    }

    private buildOrderPrintPayload(
        orderId: string,
        options: { onlyLineIds?: number[]; additionMark?: boolean } = {}
    ) {
        const order = this.db.prepare(`
            SELECT o.*, s.branch_id, b.name as branch_name, u.username as cashier_name,
                   c.name as customer_name, c.phone as customer_phone, c.address as customer_address
            FROM orders o
            LEFT JOIN pos_sessions s ON s.id = o.session_id
            LEFT JOIN branches b ON b.id = s.branch_id
            LEFT JOIN users u ON u.id = COALESCE(o.collected_by, s.user_id)
            LEFT JOIN customers c ON c.id = o.customer_id
            WHERE o.id = ?
        `).get(orderId) as any;

        if (!order) return null;

        // Delta printing (table-check additions): restrict item lists to the new
        // lines only, keep order-level totals intact, and mark the sections as an
        // addition so the kitchen never mistakes them for a resend.
        const onlyLineIds = Array.isArray(options.onlyLineIds) && options.onlyLineIds.length > 0
            ? options.onlyLineIds.map(Number).filter(id => Number.isInteger(id) && id > 0)
            : null;
        const additionPrefix = options.additionMark ? 'إضافة جديدة: ' : '';
        const rawLines = this.db.prepare(`
            SELECT ol.id as order_line_id, ol.quantity, ol.unit_price, ol.total_price as total, ol.notes as line_note,
                   p.name as product_name, p.category_id, c.name as category_name
            FROM order_lines ol
            JOIN products p ON p.id = ol.product_id
            LEFT JOIN categories c ON c.id = p.category_id
            WHERE ol.order_id = ?
            ORDER BY ol.id
        `).all(orderId) as any[];
        const lines = onlyLineIds
            ? rawLines
                .filter(line => onlyLineIds.includes(Number(line.order_line_id)))
                .map(line => ({
                    ...line,
                    category_name: `${additionPrefix}${line.category_name || 'بدون تصنيف'}`
                }))
            : rawLines;

        const addonRows = this.db.prepare(`
            SELECT ola.order_line_id, ola.addon_name, ola.quantity, ola.unit_price, ola.total_price
            FROM order_line_addons ola
            JOIN order_lines ol ON ol.id = ola.order_line_id
            WHERE ol.order_id = ?
            ORDER BY ola.order_line_id, ola.id
        `).all(orderId) as any[];
        const addonsByLine = new Map<number, any[]>();
        for (const addon of addonRows) {
            const list = addonsByLine.get(Number(addon.order_line_id)) || [];
            list.push(addon);
            addonsByLine.set(Number(addon.order_line_id), list);
        }

        const notes = this.db.prepare(`
            SELECT n.content, n.created_at, u.username as created_by_name
            FROM order_notes n
            LEFT JOIN users u ON u.id = n.created_by
            WHERE n.order_id = ?
            ORDER BY n.created_at ASC, n.id ASC
        `).all(orderId) as any[];

        const printingSettings = this.settingsService.getSettings('printing') || {};
        const restaurantName = printingSettings.businessName || 'DMS Restaurant';
        const receiptHeader = printingSettings.receiptHeader || '';
        const businessSettings = this.settingsService.getSettings('business') || {};
        const receiptPhone = String(printingSettings.receiptPhone || businessSettings.phone || '').trim();
        const receiptAddress = String(printingSettings.receiptAddress || businessSettings.address || '').trim();
        const receiptFooter = printingSettings.receiptFooter || 'شكراً لزيارتكم';
        const currencyCode = String(order.currency_code || printingSettings.currencyCode || 'SYP');

        const formatMoney = (value: unknown) => {
            const num = Number(value || 0);
            if (Number.isInteger(num)) return num.toLocaleString('en-US', { useGrouping: true, maximumFractionDigits: 0 });
            return num.toLocaleString('en-US', { useGrouping: true, minimumFractionDigits: 2, maximumFractionDigits: 2 });
        };
        const formatQuantity = (value: unknown) => Number(value || 0).toLocaleString('en-US', {
            useGrouping: false,
            minimumFractionDigits: 0,
            maximumFractionDigits: 3
        });

        const orderTypeLabels: Record<string, string> = {
            DINE_IN: 'صالة',
            TAKEAWAY: 'سفري',
            DELIVERY: 'توصيل',
            PHONE_PICKUP: 'طلب هاتفي للاستلام'
        };
        const paymentStatusLabels: Record<string, string> = {
            PAID: 'مدفوع',
            PARTIALLY_PAID: 'مدفوع جزئياً',
            UNPAID: 'غير مدفوع',
            REFUNDED: 'مسترد'
        };
        const paymentMethodLabels: Record<string, string> = {
            CASH: 'نقدي',
            CARD: 'بطاقة',
            BANK: 'تحويل مصرفي',
            BANK_TRANSFER: 'تحويل مصرفي',
            MIXED: 'دفع مختلط',
            CREDIT: 'آجل',
            ON_ACCOUNT: 'على الحساب'
        };

        const escapeHtml = (str: string) => String(str).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
        const inlineMoney = (value: unknown, currency: string) => (
            `<bdi dir="ltr" style="unicode-bidi:isolate; white-space:nowrap;">${escapeHtml(formatMoney(value))} ${escapeHtml(currency)}</bdi>`
        );
        const receiptItems = lines.map(line => {
            const qty = Number(line.quantity || 0);
            const unitPrice = Number(line.unit_price || 0);
            const total = Number(line.total || 0);
            const quantityText = formatQuantity(qty);
            const note = line.line_note ? `  ملاحظة: ${line.line_note}` : '';
            const lineAddons = addonsByLine.get(Number(line.order_line_id)) || [];
            const addonText = lineAddons
                .map(addon => `  + ${formatQuantity(addon.quantity)} × ${addon.addon_name} (${formatMoney(addon.unit_price)} ${currencyCode})`)
                .join('\n');
            const addonsHtml = lineAddons.map(addon => (
                `<div style="margin-top:0.6mm; font-size:8pt; overflow-wrap:anywhere; unicode-bidi:plaintext;">` +
                `+ ${escapeHtml(formatQuantity(addon.quantity))} × ${escapeHtml(addon.addon_name)} — ${inlineMoney(addon.unit_price, currencyCode)}` +
                '</div>'
            )).join('');
            const noteHtml = line.line_note
                ? `<div style="margin-top:0.7mm; padding:0.5mm 0.8mm; border-right:0.7mm solid #000; font-weight:700; overflow-wrap:anywhere; white-space:pre-wrap; unicode-bidi:plaintext;">ملاحظة: ${escapeHtml(line.line_note)}</div>`
                : '';
            const itemName = `<div style="font-weight:800; font-size:10pt; text-align:right; overflow-wrap:anywhere; word-break:normal; white-space:normal; unicode-bidi:plaintext;">${escapeHtml(line.product_name)}</div>`;
            const amount80 = [
                '<div dir="ltr" style="display:flex; flex-wrap:wrap; align-items:baseline; justify-content:space-between; gap:0.8mm 2mm; margin-top:0.8mm;">',
                `<span style="white-space:nowrap;">${escapeHtml(quantityText)} × ${escapeHtml(formatMoney(unitPrice))}</span>`,
                `<strong style="white-space:nowrap;">${escapeHtml(formatMoney(total))} ${escapeHtml(currencyCode)}</strong>`,
                '</div>'
            ].join('');
            const amount58 = [
                '<div dir="ltr" style="display:flex; flex-wrap:wrap; align-items:baseline; justify-content:space-between; gap:0.5mm 1mm; margin-top:0.6mm; font-size:8.2pt;">',
                `<span style="white-space:nowrap;">${escapeHtml(quantityText)} × ${escapeHtml(formatMoney(unitPrice))}</span>`,
                `<strong style="white-space:nowrap;">${escapeHtml(formatMoney(total))} ${escapeHtml(currencyCode)}</strong>`,
                '</div>'
            ].join('');
            return {
                quantity: qty,
                product_name: line.product_name,
                unit_price: unitPrice,
                total: total,
                line: `${line.product_name}\n${quantityText} × ${formatMoney(unitPrice)} = ${formatMoney(total)} ${currencyCode}${addonText ? '\n' + addonText : ''}${note ? '\n' + note : ''}`,
                html80: `<article style="box-sizing:border-box; width:100%; border:0.25mm solid #000; padding:1.2mm; margin:0 0 1.2mm;">${itemName}${amount80}${addonsHtml}${noteHtml}</article>`,
                html58: `<article style="box-sizing:border-box; width:100%; border:0.25mm solid #000; padding:0.9mm; margin:0 0 0.9mm;">${itemName}${amount58}${addonsHtml}${noteHtml}</article>`
            };
        });
        const receiptItemsTable = lines.map(line => {
            const qty = Number(line.quantity || 0);
            const unitPrice = Number(line.unit_price || 0);
            const total = Number(line.total || 0);
            const noteHtml = line.line_note ? `<br><small style="color:#555; font-size:8pt;">${escapeHtml(line.line_note)}</small>` : '';
            const addonsHtml = (addonsByLine.get(Number(line.order_line_id)) || [])
                .map(addon => `<br><small style="color:#333; font-size:8pt;">+ ${escapeHtml(formatQuantity(addon.quantity))} × ${escapeHtml(addon.addon_name)} (${escapeHtml(formatMoney(addon.unit_price))})</small>`)
                .join('');
            return `<tr><td style="border:1px solid #000; border-radius:0; padding:5px 3px; text-align:right; vertical-align:top; overflow-wrap:anywhere;">${escapeHtml(line.product_name)}${addonsHtml}${noteHtml}</td><td style="border:1px solid #000; border-radius:0; padding:5px 2px; text-align:center; vertical-align:top;">${escapeHtml(formatQuantity(qty))}</td><td style="border:1px solid #000; border-radius:0; padding:5px 2px; text-align:center; vertical-align:top;">${escapeHtml(formatMoney(unitPrice))}</td><td style="border:1px solid #000; border-radius:0; padding:5px 2px; text-align:center; vertical-align:top;">${escapeHtml(formatMoney(total))}</td></tr>`;
        }).join('');

        const kitchenItems = lines.map(line => {
            const qty = Number(line.quantity || 0);
            const note = line.line_note ? `  ! ${line.line_note}` : '';
            const lineAddons = addonsByLine.get(Number(line.order_line_id)) || [];
            const addonText = lineAddons
                .map(addon => `  + ${formatQuantity(addon.quantity)} × ${addon.addon_name}`)
                .join('\n');
            const addonsHtml = lineAddons.map(addon => (
                `<div style="margin-top:0.7mm; font-weight:700; overflow-wrap:anywhere; unicode-bidi:plaintext;">+ ${escapeHtml(formatQuantity(addon.quantity))} × ${escapeHtml(addon.addon_name)}</div>`
            )).join('');
            const noteHtml = line.line_note
                ? `<div style="margin-top:0.8mm; padding:0.7mm; border:0.3mm solid #000; font-weight:800; overflow-wrap:anywhere; white-space:pre-wrap; unicode-bidi:plaintext;">ملاحظة: ${escapeHtml(line.line_note)}</div>`
                : '';
            return {
                quantity: qty,
                product_name: line.product_name,
                line: `${formatQuantity(qty)} × ${line.product_name}${addonText ? '\n' + addonText : ''}${note ? '\n' + note : ''}`,
                tableRow: `<tr><td style="border:1px solid #000; padding:5px; text-align:right; overflow-wrap:anywhere; unicode-bidi:plaintext;">${escapeHtml(line.product_name)}${addonText ? `<br><small>${escapeHtml(addonText).replace(/\n/g, '<br>')}</small>` : ''}${note ? `<br><strong>${escapeHtml(note)}</strong>` : ''}</td><td style="border:1px solid #000; padding:5px; text-align:center;">${escapeHtml(formatQuantity(qty))}</td></tr>`,
                card: `<article style="box-sizing:border-box; width:100%; border:0.35mm solid #000; padding:1mm; margin:0 0 1.1mm;"><div style="display:flex; align-items:flex-start; gap:1.2mm;"><strong dir="ltr" style="flex:0 0 auto; min-width:8mm; border:0.35mm solid #000; padding:0.4mm; text-align:center; font-size:12pt;">${escapeHtml(formatQuantity(qty))}×</strong><strong style="min-width:0; flex:1; font-size:11pt; overflow-wrap:anywhere; white-space:normal; unicode-bidi:plaintext;">${escapeHtml(line.product_name)}</strong></div>${addonsHtml}${noteHtml}</article>`
            };
        });

        const kitchenGroupsByCategory = new Map<string, {
            categoryId: number | null;
            categoryName: string;
            itemLines: string[];
            itemTableRows: string[];
            itemCards: string[];
        }>();
        lines.forEach((line, index) => {
            const categoryId = line.category_id === null || line.category_id === undefined
                ? null
                : Number(line.category_id);
            const key = categoryId === null ? 'UNCATEGORIZED' : String(categoryId);
            const group = kitchenGroupsByCategory.get(key) || {
                categoryId,
                categoryName: String(line.category_name || 'بدون تصنيف'),
                itemLines: [],
                itemTableRows: [],
                itemCards: []
            };
            group.itemLines.push(kitchenItems[index].line);
            group.itemTableRows.push(kitchenItems[index].tableRow);
            group.itemCards.push(kitchenItems[index].card);
            kitchenGroupsByCategory.set(key, group);
        });

        const notesText = notes.map(n => n.content).join('\n');

        const paymentNotice = ['DELIVERY', 'PHONE_PICKUP'].includes(order.order_type) && order.payment_status === 'UNPAID'
            ? (order.order_type === 'PHONE_PICKUP'
                ? 'طلب هاتفي معلق — غير مدفوع\nيتم التحصيل عند الاستلام'
                : 'طلب ديلفري — غير مدفوع\nيتم التحصيل عند التسليم')
            : '';

        const discountAmount = Number(order.discount_amount || 0);
        const serviceCharge = Number(order.service_charge || 0);
        const tipsAmount = Number(order.tips_amount || 0);
        const totalAmount = Number(order.total_amount || 0);
        const subtotal = order.total_before_discount === null || order.total_before_discount === undefined
            ? this.getOrderSubtotal(orderId)
            : Number(order.total_before_discount);
        const taxAmount = Number(order.tax_amount || 0);

        const customerName = String(order.customer_name_snapshot || order.customer_name || '').trim();
        const customerPhone = String(order.customer_phone_snapshot || order.customer_phone || order.delivery_phone || '').trim();
        const deliveryAddress = String(order.delivery_address || order.customer_address || '').trim();
        const deliveryPhone = String(order.delivery_phone || customerPhone || '').trim();
        const courierName = String(order.delivery_courier_name || order.delivery_person_name || '').trim();
        const courierPhone = String(order.delivery_courier_phone || '').trim();
        const deliveryStatus = order.delivery_status || '';
        const orderTypeLabel = orderTypeLabels[order.order_type] || order.order_type || '—';
        const paymentStatusLabel = paymentStatusLabels[order.payment_status] || order.payment_status || '—';
        const paymentMethodLabel = paymentMethodLabels[order.payment_method]
            || String(order.payment_method || '').trim();
        const localCreated = toLocalDateTimeParts(order.created_at);
        const orderDate = localCreated.date;
        const orderTime = localCreated.time;

        const centeredLine = (value: unknown, style = '') => {
            const text = String(value || '').trim();
            return text
                ? `<div style="text-align:center; overflow-wrap:anywhere; unicode-bidi:plaintext;${style}">${escapeHtml(text)}</div>`
                : '';
        };
        const metaRow = (label: string, value: unknown, ltr = false) => {
            const text = String(value || '').trim();
            if (!text) return '';
            return `<div style="display:flex; flex-wrap:wrap; justify-content:space-between; gap:0.5mm 1.5mm;"><span>${escapeHtml(label)}</span><bdi${ltr ? ' dir="ltr"' : ''} style="font-weight:700; unicode-bidi:${ltr ? 'isolate' : 'plaintext'}; overflow-wrap:anywhere;">${escapeHtml(text)}</bdi></div>`;
        };
        const receiptConfirmationBlock = '';
        const receiptIdentityBlock = [
            receiptConfirmationBlock,
            centeredLine(restaurantName, 'font-size:14pt; font-weight:900;'),
            centeredLine(receiptHeader, 'font-size:9pt;'),
            centeredLine(order.branch_name, 'font-size:9pt; font-weight:700;'),
            centeredLine(receiptAddress, 'font-size:8.5pt;'),
            receiptPhone ? centeredLine(`هاتف: ${receiptPhone}`, 'font-size:8.5pt; direction:rtl;') : ''
        ].filter(Boolean).join('');
        const receiptMetaBlock = [
            metaRow('رقم الطلب:', order.order_number, true),
            metaRow('التاريخ:', orderDate, true),
            metaRow('الوقت:', orderTime, true),
            metaRow('الكاشير:', order.cashier_name || 'الموظف'),
            metaRow('نوع الطلب:', orderTypeLabel),
            order.table_number ? metaRow('الطاولة:', order.table_number, true) : '',
            courierName ? metaRow('سائق التوصيل:', courierName) : ''
        ].filter(Boolean).join('');
        const receiptCustomerBlock = (customerName || customerPhone || deliveryAddress)
            ? [
                '<div style="border-top:0.25mm dashed #000; margin:1.2mm 0 0.8mm;"></div>',
                '<div style="font-weight:800; text-align:center;">بيانات الزبون</div>',
                customerName ? metaRow('الاسم:', customerName) : '',
                customerPhone ? metaRow('الهاتف:', customerPhone, true) : '',
                deliveryAddress ? metaRow('العنوان:', deliveryAddress) : ''
            ].filter(Boolean).join('')
            : '';
        const receiptOrderNotesBlock = notesText
            ? `<div style="border-top:0.25mm dashed #000; margin-top:1.2mm; padding-top:0.8mm;"><strong>ملاحظات الطلب:</strong><div style="margin-top:0.5mm; font-weight:800; white-space:pre-wrap; overflow-wrap:anywhere; unicode-bidi:plaintext;">${escapeHtml(notesText)}</div></div>`
            : '';
        const totalRow = (label: string, amount: number, options: { strong?: boolean; showWhenZero?: boolean } = {}) => {
            if (!options.showWhenZero && amount === 0) return '';
            const weight = options.strong ? 'font-size:11.5pt; font-weight:900; border-top:0.3mm solid #000; margin-top:0.8mm; padding-top:0.8mm;' : '';
            return `<div style="display:flex; flex-wrap:wrap; align-items:baseline; justify-content:space-between; gap:0.7mm 1.5mm; padding:0.35mm 0;${weight}"><span>${escapeHtml(label)}</span>${inlineMoney(amount, currencyCode)}</div>`;
        };
        const receiptTotalsBlock = [
            totalRow('المجموع الفرعي:', subtotal, { showWhenZero: true }),
            totalRow('الخصم:', discountAmount),
            totalRow('الخدمة:', serviceCharge),
            totalRow('الضريبة:', taxAmount),
            totalRow('الإكرامية:', tipsAmount),
            totalRow('الإجمالي النهائي:', totalAmount, { strong: true, showWhenZero: true })
        ].filter(Boolean).join('');
        const receiptPaymentBlock = [
            '<div style="border-top:0.25mm dashed #000; margin:1mm 0 0.7mm;"></div>',
            metaRow('حالة الدفع:', paymentStatusLabel),
            paymentMethodLabel ? metaRow('طريقة الدفع:', paymentMethodLabel) : '',
            paymentNotice
                ? `<div style="margin-top:0.8mm; font-weight:800; text-align:center; white-space:pre-wrap; overflow-wrap:anywhere; unicode-bidi:plaintext;">${escapeHtml(paymentNotice)}</div>`
                : '',
            receiptCustomerBlock
        ].filter(Boolean).join('');
        const receiptFooterBlock = receiptFooter
            ? centeredLine(receiptFooter, 'font-size:9pt; white-space:pre-wrap;')
            : '';
        const kotHeaderBlock = [
            centeredLine('تذكرة المطبخ', 'font-size:15pt; font-weight:900;'),
            centeredLine(restaurantName, 'font-size:9pt; font-weight:700;'),
            centeredLine(order.branch_name, 'font-size:8.5pt;')
        ].filter(Boolean).join('');
        const kotMetaBlock = [
            metaRow('رقم الطلب:', order.order_number, true),
            metaRow('الوقت:', orderTime, true),
            metaRow('نوع الطلب:', orderTypeLabel),
            order.table_number ? metaRow('الطاولة:', order.table_number, true) : '',
            customerName ? metaRow('الزبون:', customerName) : '',
            customerPhone ? metaRow('الهاتف:', customerPhone, true) : '',
            deliveryAddress ? metaRow('عنوان التوصيل:', deliveryAddress) : ''
        ].filter(Boolean).join('');
        const kotOrderNotesBlock = notesText
            ? `<div style="margin-top:1.2mm; padding-top:1mm; border-top:0.3mm dashed #000;"><strong>ملاحظات الطلب:</strong><div style="margin-top:0.5mm; font-weight:800; white-space:pre-wrap; overflow-wrap:anywhere; unicode-bidi:plaintext;">${escapeHtml(notesText)}</div></div>`
            : '';

        return {
            payload: {
                restaurant_name: escapeHtml(restaurantName),
                branch_name: escapeHtml(order.branch_name || ''),
                order_id: order.id,
                order_number: escapeHtml(order.order_number),
                created_at: escapeHtml([orderDate, orderTime].filter(Boolean).join(' ')),
                order_date: escapeHtml(orderDate),
                order_time: escapeHtml(orderTime),
                cashier: escapeHtml(order.cashier_name || 'الموظف'),
                table_number: escapeHtml(order.table_number || ''),
                order_type: escapeHtml(orderTypeLabel),
                order_type_code: order.order_type || '',
                payment_status: escapeHtml(paymentStatusLabel),
                payment_status_code: order.payment_status || '',
                payment_method: escapeHtml(paymentMethodLabel),
                payment_method_code: order.payment_method || '',
                delivery_status: deliveryStatus,
                delivery_phone: escapeHtml(deliveryPhone),
                delivery_courier_phone: escapeHtml(courierPhone),
                delivery_address: escapeHtml(deliveryAddress),
                customer_name: escapeHtml(customerName),
                customer_phone: escapeHtml(customerPhone),
                receipt_header: escapeHtml(receiptHeader),
                receipt_phone: escapeHtml(receiptPhone),
                receipt_address: escapeHtml(receiptAddress),
                items: escapeHtml(receiptItems.map(i => i.line).join('\n')),
                receipt_items: escapeHtml(receiptItems.map(i => i.line).join('\n')),
                receipt_items_table: receiptItemsTable,
                receipt_items_80: receiptItems.map(i => i.html80).join(''),
                receipt_items_58: receiptItems.map(i => i.html58).join(''),
                kitchen_items: escapeHtml(kitchenItems.map(i => i.line).join('\n')),
                kitchen_items_table: kitchenItems.map(i => i.tableRow).join(''),
                kitchen_items_compact: kitchenItems.map(i => i.card).join(''),
                shared_items: '',
                shared_items_table: '',
                shared_items_block: '',
                shared_sections_block: '',
                kitchen_section_block: '',
                notes: escapeHtml(notesText),
                subtotal: formatMoney(subtotal),
                discount: formatMoney(discountAmount),
                service_charge: formatMoney(serviceCharge),
                tips: formatMoney(tipsAmount),
                tax: formatMoney(taxAmount),
                total: formatMoney(totalAmount),
                payment_notice: paymentNotice,
                footer_message: escapeHtml(receiptFooter),
                currency_code: escapeHtml(currencyCode),
                receipt_identity_block: receiptIdentityBlock,
                receipt_meta_block: receiptMetaBlock,
                receipt_totals_block: receiptTotalsBlock,
                receipt_payment_block: receiptPaymentBlock,
                receipt_order_notes_block: receiptOrderNotesBlock,
                receipt_footer_block: receiptFooterBlock,
                receipt_confirmation_block: receiptConfirmationBlock,
                document_title: 'إيصال بيع',
                handover_copy: false,
                kot_header_block: kotHeaderBlock,
                kot_meta_block: kotMetaBlock,
                kot_order_notes_block: kotOrderNotesBlock
            },
            branchId: order.branch_id ?? null,
            categoryIds: Array.from(new Set(lines.map(l => l.category_id).filter(Boolean))) as number[],
            kitchenGroups: Array.from(kitchenGroupsByCategory.values())
        };
    }

    printOrder(
        orderId: string,
        types: Array<'RECEIPT' | 'KOT'> = ['RECEIPT'],
        workstationKey?: string,
        filters?: { onlyLineIds?: number[]; additionMark?: boolean },
        userId?: number
    ) {
        if (userId) this.assertUserOrderBranch(userId, orderId);
        const order = this.db.prepare(`
            SELECT o.id, s.branch_id, s.station_id
            FROM orders o
            LEFT JOIN pos_sessions s ON s.id = o.session_id
            WHERE o.id = ?
        `).get(orderId) as { id: string; branch_id?: number; station_id?: string } | undefined;

        if (!order) throw new Error('Order not found');

        return this.queueOrderPrintJobs(
            orderId,
            order.branch_id ?? null,
            true,
            types,
            workstationKey || order.station_id,
            filters
        );
    }

    processPrintQueue() {
        return this.printingService.processQueue();
    }

    getPrintJobs(jobIds: string[]) {
        return jobIds.map(id => this.printingService.getJobStatus(id)).filter(Boolean);
    }

    private queueOrderPrintJobs(
        orderId: string,
        branchId: number | null,
        failOnError = false,
        types: Array<'RECEIPT' | 'KOT'> = ['RECEIPT', 'KOT'],
        workstationKey?: string,
        filters?: { onlyLineIds?: number[]; additionMark?: boolean }
    ) {
        const jobs: { id: string; type: string }[] = [];
        const data = this.buildOrderPrintPayload(orderId, filters);
        if (!data) return jobs;

        const enqueue = () => {
            // Customer copy first: the receipt is created before any department
            // ticket so the queue (ordered by rowid) physically prints it first.
            if (types.includes('RECEIPT')) this.enqueueReceiptJobInner(data, branchId, workstationKey, jobs);
            if (types.includes('KOT')) {
                this.enqueueKitchenJobsInner(data, branchId, workstationKey, jobs);
                // The handover station receives one complete copy of every item
                // so it can verify the order before handing it to the customer.
                this.enqueueHandoverCopyInner(data, branchId, workstationKey, jobs);
            }
        };

        const enqueueAtomically = this.db.transaction(enqueue);
        try {
            enqueueAtomically();
        } catch (error) {
            jobs.length = 0;
            if (failOnError) throw error;
            this.warnOnUnexpectedPrintError('Failed to queue print jobs', error);
        }

        return jobs;
    }

    // What the kitchen has already received for an order. SUCCESS means the paper was printed; a job that is
    // locked, printing or of unknown outcome might or might not have reached the kitchen, so it is never
    // assumed "not sent".
    private getKitchenBaseline(orderId: string): 'SENT' | 'UNKNOWN' | 'NOT_SENT' {
        const rows = this.db.prepare(`
            SELECT status FROM print_jobs
            WHERE type = 'KOT' AND json_extract(payload, '$.order_id') = ?
        `).all(orderId) as Array<{ status: string }>;
        if (rows.some(row => row.status === 'SUCCESS')) return 'SENT';
        if (rows.some(row => ['LOCKED', 'PRINTING', 'UNKNOWN_OUTCOME'].includes(String(row.status)))) return 'UNKNOWN';
        return 'NOT_SENT';
    }

    // Finds the order a replacement came from (and what the kitchen had by then) from the edit's audit record.
    private resolveKitchenAmendment(newOrderId: string): { originalOrderId: string; baseline: 'SENT' | 'UNKNOWN' } | null {
        try {
            const row = this.db.prepare(`
                SELECT entity_id, new_value FROM audit_logs
                WHERE action = 'POS.ORDER_EDIT' AND new_value LIKE ?
                ORDER BY id DESC LIMIT 1
            `).get(`%"replacedBy":"${newOrderId}"%`) as { entity_id: string; new_value: string } | undefined;
            if (!row) return null;
            const parsed = JSON.parse(String(row.new_value || '{}'));
            const baseline = parsed?.kitchenBaseline;
            if (baseline !== 'SENT' && baseline !== 'UNKNOWN') return null;
            return { originalOrderId: String(row.entity_id), baseline };
        } catch {
            return null;
        }
    }

    // Compares two orders line by line (product + add-ons + note) and describes only what changed.
    private buildKitchenAmendmentGroups(originalOrderId: string, newOrderId: string): {
        groups: Array<{ categoryId: number | null; categoryName: string; itemLines: string[]; itemTableRows: string[]; itemCards: string[] }>;
        changeCount: number;
    } {
        const load = (orderId: string) => {
            const lines = this.db.prepare(`
                SELECT ol.id, ol.product_id, ol.quantity, ol.notes, p.name AS product_name, p.category_id, c.name AS category_name
                FROM order_lines ol
                JOIN products p ON p.id = ol.product_id
                LEFT JOIN categories c ON c.id = p.category_id
                WHERE ol.order_id = ? ORDER BY ol.id
            `).all(orderId) as any[];
            const addons = this.db.prepare(`
                SELECT ola.order_line_id, ola.addon_name, ola.quantity
                FROM order_line_addons ola JOIN order_lines ol ON ol.id = ola.order_line_id
                WHERE ol.order_id = ? ORDER BY ola.id
            `).all(orderId) as any[];
            const byLine = new Map<number, string[]>();
            for (const addon of addons) {
                const list = byLine.get(Number(addon.order_line_id)) || [];
                list.push(`${addon.addon_name}${Number(addon.quantity) > 1 ? ` ×${Number(addon.quantity)}` : ''}`);
                byLine.set(Number(addon.order_line_id), list);
            }
            const entries = new Map<string, { productId: number; name: string; categoryId: number | null; categoryName: string; qty: number; addons: string; note: string }>();
            for (const line of lines) {
                const addonText = (byLine.get(Number(line.id)) || []).sort().join('، ');
                const note = String(line.notes || '').trim();
                const key = `${line.product_id}|${addonText}|${note}`;
                const existing = entries.get(key);
                if (existing) existing.qty += Number(line.quantity);
                else entries.set(key, {
                    productId: Number(line.product_id),
                    name: String(line.product_name),
                    categoryId: line.category_id === null || line.category_id === undefined ? null : Number(line.category_id),
                    categoryName: String(line.category_name || 'بدون تصنيف'),
                    qty: Number(line.quantity),
                    addons: addonText,
                    note
                });
            }
            return entries;
        };
        const before = load(originalOrderId);
        const after = load(newOrderId);
        type Entry = ReturnType<typeof load> extends Map<string, infer V> ? V : never;
        const added: Entry[] = [];
        const removed: Entry[] = [];
        const changed: Array<{ entry: Entry; from: number }> = [];
        for (const [key, entry] of after) {
            const old = before.get(key);
            if (!old) added.push(entry);
            else if (old.qty !== entry.qty) changed.push({ entry, from: old.qty });
        }
        for (const [key, entry] of before) {
            if (!after.has(key)) removed.push(entry);
        }
        // A removed and an added line of the same product are one line whose add-ons or note changed.
        const modified: Array<{ from: Entry; to: Entry }> = [];
        for (const gone of [...removed]) {
            const match = added.find(candidate => candidate.productId === gone.productId);
            if (match) {
                modified.push({ from: gone, to: match });
                removed.splice(removed.indexOf(gone), 1);
                added.splice(added.indexOf(match), 1);
            }
        }

        const escapeHtml = (value: string) => value
            .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
        const q = (n: number) => String(Number.isInteger(n) ? n : Math.round(n * 1000) / 1000);
        const describe = (entry: Entry) => `${entry.name}${entry.addons ? ` (+ ${entry.addons})` : ''}${entry.note ? ` — ملاحظة: ${entry.note}` : ''}`;
        const groups = new Map<string, { categoryId: number | null; categoryName: string; itemLines: string[]; itemTableRows: string[]; itemCards: string[] }>();
        const push = (entry: Entry, text: string, kind: 'add' | 'remove' | 'change') => {
            const key = entry.categoryId === null ? 'UNCATEGORIZED' : String(entry.categoryId);
            const group = groups.get(key) || { categoryId: entry.categoryId, categoryName: entry.categoryName, itemLines: [], itemTableRows: [], itemCards: [] };
            const label = kind === 'add' ? 'أضيف' : kind === 'remove' ? 'حذف' : 'تعديل';
            group.itemLines.push(`${label}: ${text}`);
            group.itemTableRows.push(`<tr><td colspan="2" style="border:1px solid #000; padding:5px; text-align:right; overflow-wrap:anywhere; unicode-bidi:plaintext;"><strong>${label}:</strong> ${escapeHtml(text)}</td></tr>`);
            group.itemCards.push(`<article style="box-sizing:border-box; width:100%; border:0.35mm ${kind === 'remove' ? 'dashed' : 'solid'} #000; padding:1mm; margin:0 0 1.1mm; overflow-wrap:anywhere; unicode-bidi:plaintext;"><strong>${label}:</strong> ${escapeHtml(text)}</article>`);
            groups.set(key, group);
        };
        for (const entry of added) push(entry, `+ ${q(entry.qty)} × ${describe(entry)}`, 'add');
        for (const entry of removed) push(entry, `− ${q(entry.qty)} × ${describe(entry)}`, 'remove');
        for (const { entry, from } of changed) push(entry, `${describe(entry)}: من ${q(from)} إلى ${q(entry.qty)}`, 'change');
        for (const { from, to } of modified) {
            push(to, `${describe(from)} (${q(from.qty)}) ← ${describe(to)} (${q(to.qty)})`, 'change');
        }
        const changeCount = added.length + removed.length + changed.length + modified.length;
        return { groups: Array.from(groups.values()), changeCount };
    }

    private enqueueKitchenAmendmentInner(
        data: NonNullable<ReturnType<POSService['buildOrderPrintPayload']>>,
        amendment: { originalOrderId: string; baseline: 'SENT' | 'UNKNOWN' },
        branchId: number | null,
        workstationKey: string | undefined,
        jobs: Array<{ id: string; type: string }>,
        newOrderId: string
    ) {
        const diff = this.buildKitchenAmendmentGroups(amendment.originalOrderId, newOrderId);
        if (diff.changeCount === 0) return; // Nothing the kitchen needs to know.
        const originalNumber = (this.db.prepare('SELECT order_number FROM orders WHERE id = ?').get(amendment.originalOrderId) as any)?.order_number ?? '';
        const escapeHtml = (value: string) => value
            .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
        const when = toLocalDateTimeParts(new Date());
        const header = [
            'تعديل طلب مطبخ',
            `الطلب الأصلي: ${originalNumber}`,
            `الطلب البديل: ${data.payload.order_number ?? ''}`,
            `وقت التعديل: ${when.date} ${when.time}`,
            ...(amendment.baseline === 'UNKNOWN' ? ['تنبيه: حالة طباعة الطلب الأصلي غير مؤكدة — تحقق قبل التجهيز'] : [])
        ];
        const headerLines = header.join('\n');
        const headerRow = `<tr><td colspan="2" style="border:2px solid #000; padding:5px; text-align:center; font-weight:900; overflow-wrap:anywhere; unicode-bidi:plaintext;">${header.map(escapeHtml).join('<br>')}</td></tr>`;
        const headerCard = `<article style="box-sizing:border-box; width:100%; border:0.6mm solid #000; padding:1mm; margin:0 0 1.2mm; text-align:center; font-weight:900; overflow-wrap:anywhere; unicode-bidi:plaintext;">${header.map(escapeHtml).join('<br>')}</article>`;
        const amendedData = {
            ...data,
            kitchenGroups: diff.groups.map(group => ({
                ...group,
                itemLines: [headerLines, ...group.itemLines],
                itemTableRows: [headerRow, ...group.itemTableRows],
                itemCards: [headerCard, ...group.itemCards]
            })),
            payload: { ...data.payload, document_title: 'تعديل طلب مطبخ' }
        } as typeof data;
        this.enqueueKitchenJobsInner(amendedData, branchId, workstationKey, jobs, `${newOrderId}:AMEND`);
    }

    // Same routing as queueOrderPrintJobs, but each paper type is enqueued in
    // its own transaction with its own error capture: a failed receipt must not
    // cancel an already-queued KOT (and vice versa). The sale itself is already
    // committed before either runs.
    private queueOrderPrintJobsDetailed(
        orderId: string,
        branchId: number | null,
        types: Array<'RECEIPT' | 'KOT'>,
        workstationKey?: string
    ): { jobs: Array<{ id: string; type: string }>; errors: Array<{ type: 'RECEIPT' | 'KOT'; message: string }> } {
        const jobs: Array<{ id: string; type: string }> = [];
        const errors: Array<{ type: 'RECEIPT' | 'KOT'; message: string }> = [];
        const data = this.buildOrderPrintPayload(orderId);
        if (!data) return { jobs, errors };
        const runType = (type: 'RECEIPT' | 'KOT', enqueue: () => void) => {
            try {
                this.db.transaction(enqueue)();
            } catch (error) {
                const message = error instanceof Error ? error.message : String(error || 'Unknown printing error');
                errors.push({ type, message });
                this.warnOnUnexpectedPrintError(`Failed to queue ${type} print jobs`, error);
            }
        };
        if (types.includes('RECEIPT')) {
            runType('RECEIPT', () => this.enqueueReceiptJobInner(data, branchId, workstationKey, jobs, orderId));
        }
        if (types.includes('KOT')) {
            const amendment = this.resolveKitchenAmendment(orderId);
            if (amendment) {
                // The kitchen already has (or may have) the original: send only what changed.
                runType('KOT', () => this.enqueueKitchenAmendmentInner(data, amendment, branchId, workstationKey, jobs, orderId));
            } else {
                runType('KOT', () => {
                    this.enqueueKitchenJobsInner(data, branchId, workstationKey, jobs, orderId);
                    this.enqueueHandoverCopyInner(data, branchId, workstationKey, jobs, orderId);
                });
            }
        }
        return { jobs, errors };
    }

    private enqueueReceiptJobInner(
        data: NonNullable<ReturnType<POSService['buildOrderPrintPayload']>>,
        branchId: number | null,
        workstationKey: string | undefined,
        jobs: Array<{ id: string; type: string }>,
        dedupOrderId?: string
    ) {
        const configuredPrinters = this.resolveConfiguredReceiptPrinters(data.branchId ?? branchId, workstationKey);
        if (configuredPrinters.length > 0) {
            // Explicit operator selection wins over route resolution. Each chosen
            // printer gets its own job (and its own bound template), which is what
            // makes "print the customer receipt on these printers" predictable.
            for (const printerId of configuredPrinters) {
                const jobResult = this.printingService.enqueueDirectJob({
                    printerId,
                    type: 'RECEIPT',
                    payload: data.payload,
                    dedupKey: dedupOrderId ? `ORDER_PRINT:${dedupOrderId}:RECEIPT:PRINTER:${printerId}` : undefined
                });
                jobs.push({ id: jobResult.id, type: 'RECEIPT' });
            }
            return;
        }

        const jobResult = this.printingService.enqueueJob({
            type: 'RECEIPT',
            payload: data.payload,
            branchId: data.branchId ?? branchId,
            station: 'CASHIER',
            workstationKey,
            dedupKey: dedupOrderId
                ? `ORDER_PRINT:${dedupOrderId}:RECEIPT:ROUTE:${(workstationKey || 'DEFAULT').trim()}`
                : undefined
        });
        jobs.push({ id: jobResult.id, type: 'RECEIPT' });
    }

    private resolveConfiguredReceiptPrinters(branchId: number | null, workstationKey?: string): number[] {
        return this.resolveConfiguredPrintersForTarget(
            this.safePrintingSettings().receiptPrinterIds,
            'CASHIER',
            branchId,
            workstationKey
        );
    }

    // Handover printers need no manual route: every active printer whose target is HANDOVER
    // (in this branch) receives the handover copy. A non-empty selection in the printing
    // settings narrows it to those printers. Local printers are served by the station that
    // owns them, so the submitting station does not matter.
    private resolveConfiguredHandoverPrinters(branchId: number | null, _workstationKey?: string): number[] {
        const settingIds = this.safePrintingSettings().handoverPrinterIds;
        const selected = Array.isArray(settingIds)
            ? (settingIds as unknown[]).map(id => Number(id)).filter(id => Number.isInteger(id) && id > 0)
            : [];
        const rows = this.db.prepare(`
            SELECT id, branch_id
            FROM printers
            WHERE is_active = 1 AND target = 'HANDOVER'
            ORDER BY id
        `).all() as Array<{ id: number; branch_id: number | null }>;
        return rows
            .filter(printer => selected.length === 0 || selected.includes(Number(printer.id)))
            .filter(printer => printer.branch_id == null || branchId == null || Number(printer.branch_id) === Number(branchId))
            .map(printer => Number(printer.id));
    }

    private resolveConfiguredPrintersForTarget(
        settingIds: unknown,
        target: 'CASHIER' | 'HANDOVER',
        branchId: number | null,
        workstationKey?: string
    ): number[] {
        const configured = Array.isArray(settingIds)
            ? (settingIds as unknown[])
                .map(id => Number(id))
                .filter(id => Number.isInteger(id) && id > 0)
            : [];
        if (configured.length === 0) return [];

        const placeholders = configured.map(() => '?').join(', ');
        const printers = this.db.prepare(`
            SELECT id, type, device_id, branch_id
            FROM printers
            WHERE is_active = 1
              AND target = ?
              AND id IN (${placeholders})
        `).all(target, ...configured) as Array<{ id: number; type: string; device_id: string | null; branch_id: number | null }>;
        const byId = new Map(printers.map(printer => [Number(printer.id), printer]));

        return configured.filter((printerId) => {
            const printer = byId.get(printerId);
            if (!printer) return false;
            if (printer.branch_id != null && branchId != null && Number(printer.branch_id) !== Number(branchId)) {
                return false;
            }
            if (String(printer.type || '').toUpperCase() !== 'NETWORK') {
                if (!workstationKey || !printer.device_id) return false;
                if (String(printer.device_id) !== workstationKey) return false;
            }
            return true;
        });
    }

    private enqueueHandoverCopyInner(
        data: NonNullable<ReturnType<POSService['buildOrderPrintPayload']>>,
        branchId: number | null,
        workstationKey: string | undefined,
        jobs: Array<{ id: string; type: string }>,
        dedupOrderId?: string
    ) {
        const printerIds = this.resolveConfiguredHandoverPrinters(data.branchId ?? branchId, workstationKey);
        if (printerIds.length === 0) return;

        // Whole order, every category together: product + quantity (+ addons/notes) only.
        const groups = data.kitchenGroups;
        const escapeHtml = (value: string) => value
            .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
        const itemLines = groups.flatMap(group => group.itemLines);
        const title = 'نسخة التسليم — كامل الطلب';
        const payload = {
            ...data.payload,
            items: escapeHtml(itemLines.join('\n')),
            kitchen_items: escapeHtml(itemLines.join('\n')),
            kitchen_items_table: groups.flatMap(group => group.itemTableRows).join(''),
            kitchen_items_compact: groups.flatMap(group => group.itemCards).join(''),
            kitchen_section: escapeHtml(title),
            kitchen_section_block: `<div style="margin-top:0.8mm; text-align:center; font-size:12pt; font-weight:900; border:0.4mm solid #000; padding:1mm 0; overflow-wrap:anywhere; unicode-bidi:plaintext;">${escapeHtml(title)}</div>`,
            shared_items: '',
            shared_items_table: '',
            shared_items_block: '',
            shared_sections_block: '',
            shared_order: '',
            handover_copy: true,
            document_title: 'نسخة التسليم',
            // No prices anywhere on the handover paper.
            subtotal: '', discount: '', service_charge: '', tips: '', total: '',
            payment_status: '', payment_method: '', payment_notice: '',
            receipt_items: '', receipt_items_table: '', receipt_items_80: '', receipt_items_58: ''
        };

        for (const printerId of printerIds) {
            const jobResult = this.printingService.enqueueDirectJob({
                printerId,
                type: 'KOT',
                payload,
                dedupKey: dedupOrderId ? `ORDER_PRINT:${dedupOrderId}:HANDOVER:PRINTER:${printerId}` : undefined
            });
            jobs.push({ id: jobResult.id, type: 'KOT' });
        }
    }

    private enqueueKitchenJobsInner(
        data: NonNullable<ReturnType<POSService['buildOrderPrintPayload']>>,
        branchId: number | null,
        workstationKey: string | undefined,
        jobs: Array<{ id: string; type: string }>,
        dedupOrderId?: string
    ) {
        const escapePrintHtml = (value: unknown) => String(value ?? '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;');
        {
                const routedGroups = new Map<string, {
                    printerId: number;
                    templateId: number | null;
                    categoryNames: Set<string>;
                    itemLines: string[];
                    itemTableRows: string[];
                    itemCards: string[];
                }>();

                for (const categoryGroup of data.kitchenGroups) {
                    const destination = this.printingService.resolveDestination({
                        type: 'KOT',
                        branchId: data.branchId ?? branchId,
                        station: 'KITCHEN',
                        categoryIds: categoryGroup.categoryId === null ? [] : [categoryGroup.categoryId],
                        workstationKey
                    });
                    const destinationKey = `${destination.printerId}:${destination.templateId ?? 'DEFAULT'}`;
                    const routedGroup = routedGroups.get(destinationKey) || {
                        printerId: destination.printerId,
                        templateId: destination.templateId ?? null,
                        categoryNames: new Set<string>(),
                        itemLines: [] as string[],
                        itemTableRows: [] as string[],
                        itemCards: [] as string[]
                    };
                    routedGroup.categoryNames.add(categoryGroup.categoryName);
                    routedGroup.itemLines.push(...categoryGroup.itemLines);
                    routedGroup.itemTableRows.push(...categoryGroup.itemTableRows);
                    routedGroup.itemCards.push(...categoryGroup.itemCards);
                    routedGroups.set(destinationKey, routedGroup);
                }

                const allRoutedGroups = Array.from(routedGroups.values());
                for (const routedGroup of allRoutedGroups) {
                    const kitchenItems = escapePrintHtml(routedGroup.itemLines.join('\n'));
                    const kitchenItemsTable = routedGroup.itemTableRows.join('');
                    const kitchenItemsCompact = routedGroup.itemCards.join('');
                    const sectionNames = Array.from(routedGroup.categoryNames);
                    const kitchenSection = sectionNames.join(' / ');
                    const otherGroups = allRoutedGroups.filter(candidate => candidate !== routedGroup);
                    const sharedSectionNames = otherGroups.flatMap(group => Array.from(group.categoryNames));
                    const sharedItems = sharedSectionNames.length > 0
                        ? `مشترك مع أقسام: ${sharedSectionNames.join(' / ')}`
                        : '';
                    const sharedSectionsBlock = sharedSectionNames.length > 0
                        ? `<div style="margin-top:1mm; padding:0.8mm; border:0.3mm dashed #000; text-align:center; font-weight:800; overflow-wrap:anywhere; unicode-bidi:plaintext;">مشترك مع: ${sharedSectionNames.map(escapePrintHtml).join(' / ')}</div>`
                        : '';
                    const jobResult = this.printingService.enqueueDirectJob({
                        printerId: routedGroup.printerId,
                        type: 'KOT',
                        templateId: routedGroup.templateId,
                        dedupKey: dedupOrderId
                            ? `ORDER_PRINT:${dedupOrderId}:KOT:PRINTER:${routedGroup.printerId}:TPL:${routedGroup.templateId ?? 'DEFAULT'}`
                            : undefined,
                        payload: {
                            ...data.payload,
                            items: kitchenItems,
                            kitchen_items: kitchenItems,
                            kitchen_items_table: kitchenItemsTable,
                            kitchen_items_compact: kitchenItemsCompact,
                            kitchen_section: escapePrintHtml(kitchenSection),
                            kitchen_section_block: `<div style="margin-top:0.8mm; text-align:center; font-size:12pt; font-weight:900; overflow-wrap:anywhere; unicode-bidi:plaintext;">${escapePrintHtml(kitchenSection)}</div>`,
                            shared_items: escapePrintHtml(sharedItems),
                            shared_items_table: '',
                            shared_items_block: escapePrintHtml(sharedItems),
                            shared_sections_block: sharedSectionsBlock,
                            shared_order: sharedItems ? 'مشترك' : ''
                        }
                    });
                    jobs.push({ id: jobResult.id, type: 'KOT' });
                }
            }
    }

    private queueZReport(sessionId: string): {
        job?: { id: string };
        error?: string;
    } {
        const hasZTable = this.hasTable('z_report_requests');
        const hasSnapshotCol = hasZTable && this.hasColumn('z_report_requests', 'snapshot_json');
        const hasNextAttemptCol = hasZTable && this.hasColumn('z_report_requests', 'next_attempt_at');
        let sessionRow: any;
        let storedSnapshot: Record<string, any> | null = null;

        try {
            sessionRow = this.db.prepare(`
                SELECT s.*, u.username as user_name, b.name as branch_name
                FROM pos_sessions s
                LEFT JOIN users u ON u.id = s.user_id
                LEFT JOIN branches b ON b.id = s.branch_id
                WHERE s.id = ?
            `).get(sessionId) as any;

            if (!sessionRow) return { error: 'تعذر العثور على جلسة الإغلاق لطباعة التقرير.' };

            if (hasSnapshotCol) {
                const existingReq = this.db.prepare(
                    'SELECT snapshot_json FROM z_report_requests WHERE session_id = ?'
                ).get(sessionId) as { snapshot_json?: string | null } | undefined;
                if (existingReq?.snapshot_json) {
                    try {
                        storedSnapshot = JSON.parse(existingReq.snapshot_json);
                    } catch {
                        storedSnapshot = null;
                    }
                }
            }

            const completedOrders = this.db.prepare(`
                SELECT COUNT(*) as count, COALESCE(SUM(total_amount), 0) as total
                FROM orders
                WHERE session_id = ?
                  AND status IN ('COMPLETED', 'RETURNED')
            `).get(sessionId) as { count: number; total: number } | undefined;

            const salesTotal = storedSnapshot && Number.isFinite(Number(storedSnapshot.salesTotal))
                ? Number(storedSnapshot.salesTotal)
                : Number(completedOrders?.total || 0);
            const ordersCount = storedSnapshot && Number.isFinite(Number(storedSnapshot.ordersCount))
                ? Number(storedSnapshot.ordersCount)
                : Number(completedOrders?.count || 0);
            const openingCash = storedSnapshot && Number.isFinite(Number(storedSnapshot.openingCash))
                ? Number(storedSnapshot.openingCash)
                : Number(sessionRow.opening_cash || 0);
            const expectedCash = storedSnapshot && Number.isFinite(Number(storedSnapshot.expectedCash))
                ? Number(storedSnapshot.expectedCash)
                : Number(sessionRow.expected_cash || 0);
            const actualCash = storedSnapshot && Number.isFinite(Number(storedSnapshot.actualCash))
                ? Number(storedSnapshot.actualCash)
                : Number(sessionRow.actual_cash ?? sessionRow.closing_cash ?? 0);
            const cashDifference = storedSnapshot && Number.isFinite(Number(storedSnapshot.cashDifference))
                ? Number(storedSnapshot.cashDifference)
                : Number(sessionRow.cash_difference || 0);
            const fallbackCurrency = storedSnapshot?.currencyCode || this.currencyService.getConfiguration().currencyCode;

            const payload = {
                session_id: sessionRow.id,
                start_time: formatLocalDateTime(sessionRow.start_time),
                end_time: formatLocalDateTime(sessionRow.end_time),
                orders_count: ordersCount,
                total_sales: salesTotal.toFixed(2),
                opening_cash: openingCash.toFixed(2),
                expected_cash: expectedCash.toFixed(2),
                actual_cash: actualCash.toFixed(2),
                closing_cash: Number(sessionRow.closing_cash ?? actualCash).toFixed(2),
                cash_difference: cashDifference.toFixed(2),
                cash_difference_reason: String(sessionRow.cash_difference_reason || ''),
                notes: String(sessionRow.notes || ''),
                branch_name: sessionRow.branch_name || '',
                cashier: storedSnapshot?.cashier || sessionRow.user_name || '',
                currency_code: fallbackCurrency
            };

            const job = this.printingService.enqueueJob({
                type: 'REPORT',
                payload,
                branchId: sessionRow.branch_id ?? null,
                reportName: 'Z_REPORT',
                workstationKey: sessionRow.station_id || undefined,
                dedupKey: `Z_REPORT:${sessionId}`
            });
            if (hasZTable) {
                const snapshotJsonStr = storedSnapshot
                    ? JSON.stringify(storedSnapshot)
                    : (hasSnapshotCol
                        ? JSON.stringify({
                            sessionId: sessionRow.id,
                            branchId: sessionRow.branch_id ?? null,
                            currencyCode: fallbackCurrency,
                            cashier: sessionRow.user_name || '',
                            openingCash,
                            expectedCash,
                            actualCash,
                            cashDifference,
                            salesTotal,
                            ordersCount
                        })
                        : null);
                const nextAttemptClause = hasNextAttemptCol ? ', next_attempt_at = NULL' : '';
                const snapshotCol = hasSnapshotCol ? ', snapshot_json' : '';
                const snapshotVal = hasSnapshotCol ? ', ?' : '';
                const snapshotUpdate = hasSnapshotCol
                    ? ', snapshot_json = COALESCE(z_report_requests.snapshot_json, excluded.snapshot_json)'
                    : '';
                const params: any[] = [randomUUID(), sessionId, sessionRow.branch_id ?? null, sessionRow.station_id ?? null, job.id];
                if (hasSnapshotCol) params.push(snapshotJsonStr);
                this.db.prepare(`
                    INSERT INTO z_report_requests (id, session_id, branch_id, station_id, status, print_job_id, attempts, last_error, updated_at${snapshotCol})
                    VALUES (?, ?, ?, ?, 'QUEUED', ?, 1, NULL, datetime('now')${snapshotVal})
                    ON CONFLICT(session_id) DO UPDATE SET
                        status = 'QUEUED',
                        print_job_id = excluded.print_job_id,
                        attempts = z_report_requests.attempts + 1,
                        last_error = NULL${nextAttemptClause}${snapshotUpdate},
                        updated_at = datetime('now')
                `).run(...params);
            }
            return { job: { id: job.id } };
        } catch (error) {
            const errorMessage = error instanceof Error ? error.message : String(error || 'تعذر إنشاء مهمة تقرير الإغلاق.');
            if (hasZTable) {
                try {
                    const nextAttemptInsertCol = hasNextAttemptCol ? ', next_attempt_at' : '';
                    const nextAttemptInsertVal = hasNextAttemptCol ? ", datetime('now', '+30 seconds')" : '';
                    const nextAttemptUpdate = hasNextAttemptCol
                        ? ", next_attempt_at = datetime('now', '+' || MIN(900, 30 * (1 << MIN(z_report_requests.attempts, 5))) || ' seconds')"
                        : '';
                    this.db.prepare(`
                        INSERT INTO z_report_requests (id, session_id, branch_id, station_id, status, print_job_id, attempts, last_error, updated_at${nextAttemptInsertCol})
                        VALUES (?, ?, ?, ?, 'FAILED', NULL, 1, ?, datetime('now')${nextAttemptInsertVal})
                        ON CONFLICT(session_id) DO UPDATE SET
                            status = 'FAILED',
                            attempts = z_report_requests.attempts + 1,
                            last_error = excluded.last_error${nextAttemptUpdate},
                            updated_at = datetime('now')
                    `).run(randomUUID(), sessionId, sessionRow?.branch_id ?? null, sessionRow?.station_id ?? null, errorMessage);
                } catch {
                    // Best-effort status tracking without masking original error
                }
            }
            this.warnOnUnexpectedPrintError('Failed to queue Z report', error);
            return { error: errorMessage };
        }
    }

    private parseOrderPrintTypesJson(raw: unknown): Array<'RECEIPT' | 'KOT'> {
        try {
            const parsed = JSON.parse(String(raw || '[]'));
            if (!Array.isArray(parsed)) return [];
            return Array.from(new Set(
                parsed.filter((item): item is 'RECEIPT' | 'KOT' => item === 'RECEIPT' || item === 'KOT')
            ));
        } catch {
            return [];
        }
    }

    private recordOrderPrintIntentOutcome(
        intentId: string,
        attemptedTypes: Array<'RECEIPT' | 'KOT'>,
        printErrors: Array<{ type: 'RECEIPT' | 'KOT'; message: string }>
    ): void {
        if (!this.hasTable('order_print_intents')) return;
        const hasAttempts = this.hasColumn('order_print_intents', 'attempts');
        const hasNextAttempt = this.hasColumn('order_print_intents', 'next_attempt_at');
        const hasUpdatedAt = this.hasColumn('order_print_intents', 'updated_at');
        const hasDispatchedTargets = this.hasColumn('order_print_intents', 'dispatched_targets_json');

        const existing = this.db.prepare(
            `SELECT requested_types_json${hasAttempts ? ', attempts' : ''}${hasDispatchedTargets ? ', dispatched_targets_json' : ''} FROM order_print_intents WHERE id = ?`
        ).get(intentId) as { requested_types_json?: string; attempts?: number; dispatched_targets_json?: string | null } | undefined;
        if (!existing) return;

        const requestedTypes = this.parseOrderPrintTypesJson(existing.requested_types_json);
        const failedTypeSet = new Set(printErrors.map(e => e.type));
        const dispatchedSet = new Set<'RECEIPT' | 'KOT'>(this.parseOrderPrintTypesJson(existing.dispatched_targets_json));
        for (const t of attemptedTypes) {
            if (!failedTypeSet.has(t)) dispatchedSet.add(t);
        }

        const allDispatched = requestedTypes.every(t => dispatchedSet.has(t)) && printErrors.length === 0;
        const nextStatus = allDispatched ? 'DISPATCHED' : 'FAILED';
        const lastErr = printErrors.length > 0
            ? printErrors.map(e => `${e.type}: ${e.message}`).join('; ').slice(0, 500)
            : null;
        const nextAttempts = Number(existing.attempts || 0) + 1;
        const backoffSeconds = Math.min(300, 15 * Math.pow(2, Math.max(0, nextAttempts - 1)));

        const setClauses = [
            'status = ?',
            'last_error = ?',
            "completed_at = CASE WHEN ? = 'DISPATCHED' THEN datetime('now') ELSE completed_at END"
        ];
        const params: any[] = [nextStatus, lastErr, nextStatus];

        if (hasDispatchedTargets) {
            setClauses.push('dispatched_targets_json = ?');
            params.push(JSON.stringify(Array.from(dispatchedSet)));
        }
        if (hasAttempts) {
            setClauses.push('attempts = ?');
            params.push(nextAttempts);
        }
        if (hasNextAttempt) {
            if (nextStatus === 'DISPATCHED') {
                setClauses.push('next_attempt_at = NULL');
            } else {
                setClauses.push("next_attempt_at = datetime('now', '+' || ? || ' seconds')");
                params.push(backoffSeconds);
            }
        }
        if (hasUpdatedAt) {
            setClauses.push("updated_at = datetime('now')");
        }
        params.push(intentId);

        this.db.prepare(`
            UPDATE order_print_intents
            SET ${setClauses.join(', ')}
            WHERE id = ?
        `).run(...params);
    }

    processPendingOrderPrintIntents(limit = 20): { attempted: number; dispatched: number; failed: number; skipped: number } {
        if (!this.hasTable('order_print_intents')) {
            return { attempted: 0, dispatched: 0, failed: 0, skipped: 0 };
        }
        const hasAttempts = this.hasColumn('order_print_intents', 'attempts');
        const hasNextAttempt = this.hasColumn('order_print_intents', 'next_attempt_at');
        const hasDispatchedTargets = this.hasColumn('order_print_intents', 'dispatched_targets_json');
        const hasUpdatedAt = this.hasColumn('order_print_intents', 'updated_at');

        const attemptsClause = hasAttempts ? 'AND COALESCE(opi.attempts, 0) < 10' : '';
        const backoffClause = hasNextAttempt
            ? "AND (opi.next_attempt_at IS NULL OR datetime(opi.next_attempt_at) <= datetime('now'))"
            : '';

        const pending = this.db.prepare(`
            SELECT opi.id, opi.order_id, opi.branch_id, opi.station_id, opi.requested_types_json,
                   ${hasDispatchedTargets ? 'opi.dispatched_targets_json' : 'NULL AS dispatched_targets_json'},
                   o.status AS order_status
            FROM order_print_intents opi
            LEFT JOIN orders o ON o.id = opi.order_id
            WHERE opi.status IN ('PENDING', 'FAILED')
              ${attemptsClause}
              ${backoffClause}
            ORDER BY opi.created_at ASC
            LIMIT ?
        `).all(limit) as Array<{
            id: string;
            order_id: string;
            branch_id: number | null;
            station_id: string | null;
            requested_types_json: string;
            dispatched_targets_json: string | null;
            order_status: string | null;
        }>;

        let dispatched = 0;
        let failed = 0;
        let skipped = 0;
        for (const row of pending) {
            if (!row.order_status || String(row.order_status).toUpperCase() === 'VOID') {
                const updatedClause = hasUpdatedAt ? ", updated_at = datetime('now')" : '';
                this.db.prepare(`
                    UPDATE order_print_intents
                    SET status = 'CANCELLED',
                        last_error = ?
                        ${updatedClause}
                    WHERE id = ?
                `).run(row.order_status ? 'Order was voided' : 'Order not found', row.id);
                skipped += 1;
                continue;
            }

            const requestedTypes = this.parseOrderPrintTypesJson(row.requested_types_json);
            const dispatchedSet = new Set(this.parseOrderPrintTypesJson(row.dispatched_targets_json));
            const remainingTypes = requestedTypes.filter(type => !dispatchedSet.has(type));
            if (remainingTypes.length === 0) {
                this.recordOrderPrintIntentOutcome(row.id, [], []);
                dispatched += 1;
                continue;
            }

            const detailed = this.queueOrderPrintJobsDetailed(
                row.order_id,
                row.branch_id ?? null,
                remainingTypes,
                row.station_id ?? undefined
            );
            this.recordOrderPrintIntentOutcome(row.id, remainingTypes, detailed.errors);
            if (detailed.errors.length === 0) {
                dispatched += 1;
            } else {
                failed += 1;
            }
        }

        return {
            attempted: pending.length,
            dispatched,
            failed,
            skipped
        };
    }

    processPendingZReportRequests(limit = 20): { attempted: number; queued: number; failed: number } {
        if (!this.hasTable('z_report_requests')) {
            return { attempted: 0, queued: 0, failed: 0 };
        }
        const hasNextAttemptCol = this.hasColumn('z_report_requests', 'next_attempt_at');
        const backoffClause = hasNextAttemptCol
            ? "AND (next_attempt_at IS NULL OR datetime(next_attempt_at) <= datetime('now'))"
            : '';
        const pending = this.db.prepare(`
            SELECT session_id
            FROM z_report_requests
            WHERE status IN ('PENDING', 'FAILED')
              AND print_job_id IS NULL
              AND attempts < 10
              ${backoffClause}
            ORDER BY created_at ASC
            LIMIT ?
        `).all(limit) as Array<{ session_id: string }>;

        let queued = 0;
        let failed = 0;
        for (const row of pending) {
            const res = this.queueZReport(row.session_id);
            if (res.job?.id) queued += 1;
            else failed += 1;
        }
        return { attempted: pending.length, queued, failed };
    }

    private attachOrderLineAddons(lines: any[]) {
        const lineIds = lines.map(line => Number(line.id)).filter(id => Number.isInteger(id) && id > 0);
        if (!lineIds.length) return lines.map(line => ({ ...line, addons: [] }));
        const placeholders = lineIds.map(() => '?').join(', ');
        const addonRows = this.db.prepare(`
            SELECT order_line_id, addon_id, addon_name, quantity, unit_price, total_price
            FROM order_line_addons
            WHERE order_line_id IN (${placeholders})
            ORDER BY order_line_id, id
        `).all(...lineIds) as any[];
        const byLine = new Map<number, any[]>();
        for (const addon of addonRows) {
            const list = byLine.get(Number(addon.order_line_id)) || [];
            list.push({
                addon_id: addon.addon_id === null ? null : Number(addon.addon_id),
                name: addon.addon_name,
                quantity: Number(addon.quantity || 0),
                unit_price: Number(addon.unit_price || 0),
                total_price: Number(addon.total_price || 0)
            });
            byLine.set(Number(addon.order_line_id), list);
        }
        return lines.map(line => ({ ...line, addons: byLine.get(Number(line.id)) || [] }));
    }

    getOrder(orderId: string) {
        const order = this.db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId) as any;
        if (!order) return null;

        const lines = this.db.prepare(`
            SELECT ol.id, ol.product_id, ol.quantity, ol.unit_price, ol.total_price as total, ol.notes, p.name as product_name
            FROM order_lines ol
            JOIN products p ON p.id = ol.product_id
            WHERE ol.order_id = ?
        `).all(orderId) as any[];

        const returned = this.db.prepare(`
            SELECT rl.order_line_id, SUM(rl.quantity) as returned_quantity
            FROM return_lines rl
            JOIN returns r ON r.id = rl.return_id
            WHERE r.original_order_id = ?
            GROUP BY rl.order_line_id
        `).all(orderId) as { order_line_id: number; returned_quantity: number }[];

        const returnedMap = new Map<number, number>();
        returned.forEach(row => returnedMap.set(row.order_line_id, row.returned_quantity || 0));

        const enrichedLines = this.attachOrderLineAddons(lines.map(line => ({
            ...line,
            returned_quantity: returnedMap.get(line.id) || 0
        })));

        const notes = this.db.prepare('SELECT content, created_at FROM order_notes WHERE order_id = ? ORDER BY created_at ASC').all(orderId);

        return { ...order, lines: enrichedLines, notes, edit: this.getOrderEditState(order) };
    }

    listOrders(orderNumber?: string, page: number = 1, pageSize: number = 20, sessionId?: string, branchId?: number) {
        const pagination = normalizePagination({ page, pageSize }, { defaultPageSize: 20, maxPageSize: 200 });
        page = pagination.page;
        pageSize = pagination.pageSize;
        const offset = pagination.offset;

        if (orderNumber) {
            const order = this.db.prepare('SELECT * FROM orders WHERE order_number = ? AND (? IS NULL OR branch_id = ?)').get(orderNumber, branchId ?? null, branchId ?? null) as any;
            if (!order) return { items: [], total: 0, page, pageSize };

            const lines = this.db.prepare(`
                SELECT ol.id, ol.product_id, ol.quantity, ol.unit_price, ol.total_price as total, p.name as product_name
                FROM order_lines ol
                JOIN products p ON p.id = ol.product_id
                WHERE ol.order_id = ?
            `).all(order.id) as any[];

            const returned = this.db.prepare(`
                SELECT rl.order_line_id, SUM(rl.quantity) as returned_quantity
                FROM return_lines rl
                JOIN returns r ON r.id = rl.return_id
                WHERE r.original_order_id = ?
                GROUP BY rl.order_line_id
            `).all(order.id) as { order_line_id: number; returned_quantity: number }[];

            const returnedMap = new Map<number, number>();
            returned.forEach(row => returnedMap.set(row.order_line_id, row.returned_quantity || 0));

            const enrichedLines = this.attachOrderLineAddons(lines.map(line => ({
                ...line,
                returned_quantity: returnedMap.get(line.id) || 0
            })));

            return { items: [{ ...order, lines: enrichedLines }], total: 1, page, pageSize };
        }

        const conditions: string[] = [];
        const params: any[] = [];

        if (sessionId) {
            conditions.push('session_id = ?');
            params.push(sessionId);
        }
        if (branchId) {
            conditions.push('branch_id = ?');
            params.push(branchId);
        }
        const whereClause = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';

        const countRow = this.db.prepare(`SELECT COUNT(*) as count FROM orders ${whereClause}`).get(...params) as { count: number };
        const items = this.db.prepare(`
            SELECT id, order_number, status, total_amount, discount_amount, discount_type,
                   order_type, payment_status, delivery_status, delivery_person_name, branch_id, created_at
            FROM orders
            ${whereClause}
            ORDER BY created_at DESC
            LIMIT ? OFFSET ?
        `).all(...params, pageSize, offset);

        const total = countRow.count || 0;
        return { items, total, page, pageSize, meta: paginationMeta(total, { page, pageSize, offset: (page - 1) * pageSize }) };
    }

    updateLineNote(orderId: string, lineId: number, note: string, userId: number) {
        this.assertUserOrderBranch(userId, orderId);
        // Validate order exists
        const order = this.db.prepare(`
            SELECT o.id, o.status, s.branch_id
            FROM orders o
            LEFT JOIN pos_sessions s ON s.id = o.session_id
            WHERE o.id = ?
        `).get(orderId) as { id: string; status: string; branch_id?: number } | undefined;

        if (!order) {
            throw new Error('Order not found');
        }

        // Validate line exists and belongs to order
        const line = this.db.prepare(`
            SELECT id FROM order_lines WHERE id = ? AND order_id = ?
        `).get(lineId, orderId) as { id: number } | undefined;

        if (!line) {
            throw new Error('Order line not found');
        }

        // Update the note
        this.db.prepare(`
            UPDATE order_lines SET notes = ? WHERE id = ?
        `).run(note || null, lineId);

        return { success: true, lineId, note };
    }

    getOrderLine(orderId: string, lineId: number) {
        return this.db.prepare(`
            SELECT ol.*, p.name as product_name
            FROM order_lines ol
            JOIN products p ON p.id = ol.product_id
            WHERE ol.id = ? AND ol.order_id = ?
        `).get(lineId, orderId);
    }

    // Prepaid deliveries (payment complete) that the courier has not handed over yet. They are never
    // part of the collection lists: nothing is owed on them, only the handover is pending.
    listAwaitingDeliveryOrders(filters: { branchId?: number; sessionId?: string } = {}) {
        let sql = `
            SELECT o.id, o.order_number, o.created_at, o.total_amount AS total, o.currency_code,
                   o.payment_method, o.payment_status, o.delivery_status,
                   COALESCE(o.customer_name_snapshot, c.name) AS customer_name,
                   COALESCE(o.customer_phone_snapshot, c.phone) AS customer_phone,
                   COALESCE(o.delivery_courier_name, o.delivery_person_name) AS delivery_person_name,
                   o.delivery_address
            FROM orders o
            LEFT JOIN pos_sessions s ON s.id = o.session_id
            LEFT JOIN customers c ON c.id = o.customer_id
            WHERE o.order_type = 'DELIVERY' AND o.status = 'COMPLETED'
              AND o.payment_status = 'PAID' AND o.delivery_status = 'OUT_FOR_DELIVERY'
        `;
        const params: (string | number)[] = [];
        if (filters.sessionId) { sql += ' AND o.session_id = ?'; params.push(filters.sessionId); }
        if (filters.branchId) { sql += ' AND COALESCE(o.branch_id, s.branch_id) = ?'; params.push(filters.branchId); }
        sql += ' ORDER BY o.created_at ASC';
        const items = this.db.prepare(sql).all(...params) as any[];
        return { items, count: items.length };
    }

    // Records the handover of a prepaid delivery. Fulfilment only: no payment, no journal entry and
    // no stock movement are created, and repeating it is harmless.
    confirmDeliveryHandover(orderId: string, userId: number) {
        this.accessScope.assertOrderAccess(userId, orderId);
        const outcome = this.db.transaction(() => {
            const order = this.db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId) as any;
            if (!order) throw new AppError('ORDER_NOT_FOUND', 404);
            if (order.order_type !== 'DELIVERY' || order.status !== 'COMPLETED' || order.payment_status !== 'PAID') {
                throw new AppError('CONFLICT', 409, { reason: 'handover_requires_paid_delivery' });
            }
            if (order.delivery_status === 'DELIVERED') return { alreadyDelivered: true };
            const changed = this.db.prepare(
                "UPDATE orders SET delivery_status = 'DELIVERED' WHERE id = ? AND delivery_status = 'OUT_FOR_DELIVERY'"
            ).run(orderId);
            if (changed.changes !== 1) throw new AppError('CONFLICT', 409, { reason: 'delivery_status_changed' });
            return { alreadyDelivered: false };
        })();
        if (!outcome.alreadyDelivered) {
            this.policyService.writeAuditLog({
                userId, action: 'POS.DELIVERY_HANDOVER', entityType: 'ORDER', entityId: orderId,
                newValue: { deliveryStatus: 'DELIVERED' }
            });
        }
        return { orderId, deliveryStatus: 'DELIVERED', alreadyDelivered: outcome.alreadyDelivered };
    }

    listPendingDeliveryOrders(filters: { branchId?: number; sessionId?: string } = {}) {
        let sql = `
            SELECT o.id, o.order_number, o.created_at, o.total_amount as total,
                   o.order_type, o.payment_status, o.delivery_status,
                   COALESCE(o.customer_name_snapshot, c.name) as customer_name,
                   COALESCE(o.customer_phone_snapshot, c.phone) as customer_phone,
                   COALESCE(o.delivery_courier_name, o.delivery_person_name) as delivery_person_name,
                   o.delivery_phone as delivery_phone,
                   o.delivery_courier_phone as delivery_courier_phone,
                   o.delivery_address,
                   o.delivery_courier_id,
                   o.currency_code as currency_code,
                   COALESCE((
                       SELECT SUM(p.amount) FROM payments p
                       WHERE p.order_id = o.id AND p.status = 'COMPLETED'
                         AND p.type IN ('PAYMENT', 'DELIVERY_COLLECTION')
                   ), 0) as paid_amount,
                   (SELECT COUNT(*) FROM order_lines ol WHERE ol.order_id = o.id) as items_count
            FROM orders o
            LEFT JOIN pos_sessions s ON s.id = o.session_id
            LEFT JOIN customers c ON c.id = o.customer_id
            WHERE o.status = 'PENDING_DELIVERY' AND o.payment_status = 'UNPAID'
        `;
        const params: (string | number)[] = [];

        if (filters.branchId) {
            sql += ' AND COALESCE(o.branch_id, s.branch_id) = ?';
            params.push(filters.branchId);
        }
        if (filters.sessionId) {
            sql += ' AND o.session_id = ?';
            params.push(filters.sessionId);
        }

        sql += ' ORDER BY o.created_at DESC';
        const rows = this.db.prepare(sql).all(...params) as any[];
        let activeCurrency: string | null = null;
        // `total` stays the original order value (and `total` the order count) for older clients;
        // `outstanding_amount` is what is still owed and is what collection compares against.
        const items = rows.map(row => {
            if (!row.currency_code && activeCurrency === null) {
                activeCurrency = this.currencyService.assertPosBaseCurrencyCompatible().currencyCode;
            }
            const currencyCode = String(row.currency_code || activeCurrency).trim().toUpperCase();
            const policy = resolveCurrencyPolicy(currencyCode);
            const { paid_amount: paidAmount, ...rest } = row;
            return {
                ...rest,
                currency_code: currencyCode,
                outstanding_amount: Number(quantize(Number(row.total || 0) - Number(paidAmount || 0), policy))
            };
        });
        const totalsByCurrency = this.totalsByCurrency(items.map(item => ({
            currencyCode: item.currency_code,
            amount: item.outstanding_amount
        })));
        return {
            items,
            total: items.length,
            summary: {
                orderCount: items.length,
                // Mixed currencies are never added together: the single figure exists only for one currency.
                totalOutstanding: totalsByCurrency.length <= 1 ? (totalsByCurrency[0]?.totalOutstanding ?? 0) : null,
                totalsByCurrency
            }
        };
    }

    async collectDeliveryOrder(orderId: string, payload: { amount: number; paymentMethod?: string; notes?: string; sessionId?: string; clientOperationUuid?: string }, userId: number) {
        this.accessScope.assertOrderAccess(userId, orderId);
        this.assertUserOrderBranch(userId, orderId);

        const order = this.db.prepare(`
            SELECT o.*, COALESCE(o.branch_id, s.branch_id) as effective_branch_id
            FROM orders o
            LEFT JOIN pos_sessions s ON s.id = o.session_id
            WHERE o.id = ?
        `).get(orderId) as any;
        if (!order) {
            throw new Error('Order not found.');
        }

        const targetSessionId = payload.sessionId || order.session_id;
        if (!targetSessionId) {
            throw new AppError('SESSION_SCOPE_MISMATCH', 409, { reason: 'missing_pos_session' });
        }
        const { session: accessSession } = this.accessScope.assertSessionAccess(userId, targetSessionId, {});
        if (Number(order.effective_branch_id) !== Number(accessSession.branch_id)) {
            throw new AppError('BRANCH_ACCESS_DENIED', 403, {
                reason: 'cross_branch_collection_forbidden',
                orderBranchId: order.effective_branch_id,
                sessionBranchId: accessSession.branch_id
            });
        }

        const paymentMethod = payload.paymentMethod || 'CASH';
        if (!['CASH', 'CARD', 'TRANSFER'].includes(paymentMethod)) {
            throw new Error('Unsupported payment method.');
        }

        const opScope = {
            operationType: 'POS_DELIVERY_COLLECTION' as const,
            userId,
            branchId: Number(order.effective_branch_id),
            sessionId: targetSessionId,
            stationId: accessSession.station_id ?? undefined
        };
        const payloadHash = hashOperationPayload({
            orderId,
            amount: Number(payload.amount),
            paymentMethod,
            sessionId: targetSessionId,
            notes: payload.notes ?? null
        });
        const cached = this.operationIdempotency.lookup<any>(opScope, payload.clientOperationUuid, payloadHash);
        if (cached.hit) {
            return { ...cached.response, idempotent: true };
        }

        this.accessScope.assertSessionAccess(userId, targetSessionId, {
            requireOpen: true
        });
        const preCommitEpoch = this.assertTxnDatabaseEpoch();
        this.currencyService.resolveStoredTransactionCurrency(order);

        // 1. Policy Validation
        this.policyService.validateDeliveryCollection({
            orderId,
            sessionId: targetSessionId,
            amount: payload.amount,
            userId
        });

        const txn = this.db.transaction(() => {
            assertOperationDatabaseEpoch(preCommitEpoch, getOrCreateDatabaseEpoch());
            const replayedOp = this.operationIdempotency.lookup<any>(opScope, payload.clientOperationUuid, payloadHash);
            if (replayedOp.hit) {
                return { ...replayedOp.response, _idempotentReplay: true };
            }

            const freshOrder = this.db.prepare(`
                SELECT o.*, COALESCE(o.branch_id, s.branch_id) as effective_branch_id
                FROM orders o
                LEFT JOIN pos_sessions s ON s.id = o.session_id
                WHERE o.id = ?
            `).get(orderId) as any;
            if (!freshOrder) {
                throw new AppError('ORDER_NOT_FOUND', 404);
            }
            const { session: freshSession } = this.accessScope.assertSessionAccess(userId, targetSessionId, {
                requireOpen: true
            });
            if (Number(freshOrder.effective_branch_id) !== Number(freshSession.branch_id)) {
                throw new AppError('BRANCH_ACCESS_DENIED', 403, {
                    reason: 'cross_branch_collection_forbidden',
                    orderBranchId: freshOrder.effective_branch_id,
                    sessionBranchId: freshSession.branch_id
                });
            }

            this.applyDeliveryCollection(freshOrder, {
                orderId,
                amount: payload.amount,
                paymentMethod,
                notes: payload.notes,
                userId,
                sessionId: targetSessionId
            });

            const response = {
                success: true,
                orderId,
                orderNumber: freshOrder.order_number,
                collectedAmount: payload.amount,
                collectedAt: new Date().toISOString()
            };
            this.operationIdempotency.save(opScope, payload.clientOperationUuid, payloadHash, 'ORDER', orderId, response, 2);
            return response;
        });

        const result = txn();
        if ((result as any)._idempotentReplay) {
            const { _idempotentReplay, ...clean } = result as any;
            return { ...clean, idempotent: true };
        }

        this.policyService.writeAuditLog({
            userId,
            action: 'POS.DELIVERY_COLLECT',
            entityType: 'ORDER',
            entityId: orderId,
            newValue: { amount: payload.amount, paymentMethod: payload.paymentMethod || 'CASH', sessionId: payload.sessionId }
        });

        return { ...result };
    }

    /**
     * The accounting and stock effects of collecting ONE pending order, shared by the single and the
     * bulk path so neither can drift. Synchronous on purpose: it runs inside a SQLite transaction owned
     * by the caller, which also owns idempotency, session/branch checks and the audit trail.
     */
    private applyDeliveryCollection(
        freshOrder: any,
        input: { orderId: string; amount: number; paymentMethod: string; notes?: string; userId: number; sessionId: string }
    ): void {
        const { orderId, paymentMethod, userId } = input;
        const targetSessionId = input.sessionId;
        const payload = { amount: input.amount, notes: input.notes };
        const paymentCurrency = this.currencyService.resolveStoredTransactionCurrency(freshOrder);
        const paid = this.db.prepare(`
            SELECT COALESCE(SUM(amount), 0) as total
            FROM payments
            WHERE order_id = ?
              AND status = 'COMPLETED'
              AND type IN ('PAYMENT', 'DELIVERY_COLLECTION')
        `).get(orderId) as { total: number };
        const remainingAmount = Number(freshOrder.total_amount || 0) - Number(paid?.total || 0);
        if (remainingAmount <= 0.001) {
            throw new Error('هذا الطلب تم تحصيله مسبقاً.');
        }
        if (Math.abs(Number(payload.amount) - remainingAmount) > 0.001) {
            throw new Error('المبلغ المحصل لا يطابق المبلغ المطلوب للطلب.');
        }

        const completedFulfillmentStatus = freshOrder.order_type === 'PHONE_PICKUP' ? 'PICKED_UP' : 'DELIVERED';
        // 4. Update order status
        const updateInfo = this.db.prepare(`
            UPDATE orders
            SET status = 'COMPLETED', payment_status = 'PAID', delivery_status = ?, payment_method = ?,
                collected_at = datetime('now'), collected_by = ?
            WHERE id = ?
              AND status = 'PENDING_DELIVERY'
              AND payment_status = 'UNPAID'
        `).run(completedFulfillmentStatus, paymentMethod, userId, orderId);

        if (updateInfo.changes === 0) {
            throw new Error('هذا الطلب تم تحصيله مسبقاً.');
        }

        // 5. Resolve accounting accounts and create payment record with ledger_account_id
        const accounts = this.resolveOrderAccountSnapshot(freshOrder, 'FIRST_RECOGNITION');
        this.persistOrderAccountSnapshot(orderId, accounts);
        const paymentAccountId = paymentMethod === 'CASH' ? accounts.cashId! : accounts.bankId!;
        const hasPaymentLedgerAccount = this.hasColumn('payments', 'ledger_account_id');
        if (hasPaymentLedgerAccount) {
            this.db.prepare(`
                INSERT INTO payments (
                    id, order_id, session_id, type, method, amount, status, notes, created_by,
                    currency_code, exchange_rate, base_currency_code, total_before_discount, base_total_amount, ledger_account_id
                ) VALUES (?, ?, ?, 'DELIVERY_COLLECTION', ?, ?, 'COMPLETED', ?, ?, ?, ?, ?, ?, ?, ?)
            `).run(
                randomUUID(), orderId, targetSessionId, paymentMethod, payload.amount,
                payload.notes || null, userId, paymentCurrency.currencyCode,
                paymentCurrency.exchangeRate, paymentCurrency.baseCurrencyCode, payload.amount, payload.amount * paymentCurrency.exchangeRate, paymentAccountId
            );
        } else {
            this.db.prepare(`
                INSERT INTO payments (
                    id, order_id, session_id, type, method, amount, status, notes, created_by,
                    currency_code, exchange_rate, base_currency_code, total_before_discount, base_total_amount
                ) VALUES (?, ?, ?, 'DELIVERY_COLLECTION', ?, ?, 'COMPLETED', ?, ?, ?, ?, ?, ?, ?)
            `).run(
                randomUUID(), orderId, targetSessionId, paymentMethod, payload.amount,
                payload.notes || null, userId, paymentCurrency.currencyCode,
                paymentCurrency.exchangeRate, paymentCurrency.baseCurrencyCode, payload.amount, payload.amount * paymentCurrency.exchangeRate
            );
        }

        // 6. Create accounting entry
        const hasRecognizedRevenue = this.hasSalesRevenueRecognition(orderId, accounts.salesId!);
        const totalCogs = hasRecognizedRevenue ? 0 : this.recognizeDeliveryInventory(freshOrder, userId);
        const subtotal = this.getOrderSubtotal(orderId);
        const discountAmount = Number(freshOrder.discount_amount || 0);
        const serviceCharge = Number(freshOrder.service_charge || 0);
        const tipsAmount = Number(freshOrder.tips_amount || 0);
        const effectiveBranchId = Number(freshOrder.effective_branch_id ?? freshOrder.branch_id ?? 1);
        const lines = hasRecognizedRevenue
            ? [
                {
                    account_id: paymentAccountId,
                    debit: payload.amount,
                    credit: 0,
                    description: paymentMethod === 'CASH' ? 'Pending order cash collected' : 'Pending order non-cash collected'
                },
                {
                    account_id: this.resolveDeliveryReceivableAccountId(freshOrder.customer_id, accounts),
                    debit: 0,
                    credit: payload.amount,
                    description: 'Pending order receivable collected'
                }
            ]
            : this.buildPosSaleJournalLines(accounts, {
                paymentAccountId,
                paymentDescription: paymentMethod === 'CASH' ? 'Pending order cash collected' : 'Pending order non-cash collected',
                finalAmount: Number(freshOrder.total_amount || payload.amount),
                discountAmount,
                subtotal,
                taxAmount: Number(freshOrder.tax_amount || 0),
                serviceCharge,
                tipsAmount,
                totalCogs
            });
        const entry = this.accountingService.createJournalEntry({
            date: new Date().toISOString(),
            description: `Pending Order Collection ${freshOrder.order_number}`,
            source_type: 'POS_DELIVERY_COLLECTION',
            source_id: orderId,
            branch_id: effectiveBranchId,
            currency_code: paymentCurrency.currencyCode,
            base_currency_code: paymentCurrency.baseCurrencyCode,
            exchange_rate: paymentCurrency.exchangeRate,
            lines
        });
        if (accounts.postingPolicy === 'IMMEDIATE') {
            this.accountingService.postEntry(entry.id!);
        }
        if (!freshOrder.journal_entry_id && !hasRecognizedRevenue) {
            this.db.prepare('UPDATE orders SET journal_entry_id = ? WHERE id = ?').run(entry.id, orderId);
        }
        this.syncPosOrderDocument({
            orderId,
            orderNumber: freshOrder.order_number,
            branchId: effectiveBranchId,
            status: accounts.postingPolicy === 'IMMEDIATE' ? 'POSTED' : 'DRAFT',
            currencyCode: paymentCurrency.currencyCode,
            exchangeRate: paymentCurrency.exchangeRate,
            totalBeforeDiscount: subtotal,
            discountAmount,
            totalAmount: Number(freshOrder.total_amount || payload.amount),
            journalEntryId: freshOrder.journal_entry_id || entry.id || null,
            postedBy: accounts.postingPolicy === 'IMMEDIATE' ? userId : null,
            createdBy: userId
        });
    }

    private outstandingDeliveryAmount(orderId: string, totalAmount: number): number {
        const paid = this.db.prepare(`
            SELECT COALESCE(SUM(amount), 0) as total
            FROM payments
            WHERE order_id = ?
              AND status = 'COMPLETED'
              AND type IN ('PAYMENT', 'DELIVERY_COLLECTION')
        `).get(orderId) as { total: number };
        return Number(totalAmount || 0) - Number(paid?.total || 0);
    }

    /**
     * Collects several pending delivery/phone-pickup orders in one atomic SQLite transaction. Every
     * order keeps its own payment row and journal entry (the single-order rules, reused). The batch is
     * all-or-nothing: if any order changed since the client listed it, nothing is collected.
     */
    collectDeliveryOrdersBulk(payload: {
        orderIds: string[];
        expectedTotals: Array<{ orderId: string; amount: number; currencyCode: string }>;
        sessionId: string;
        paymentMethod?: string;
        clientOperationUuid: string;
    }, userId: number) {
        const MAX_BULK_ORDERS = 100;
        const orderIds = Array.isArray(payload.orderIds) ? payload.orderIds.map(id => String(id)) : [];
        if (orderIds.length === 0) {
            throw new AppError('VALIDATION_ERROR', 422, { reason: 'bulk_collection_empty' });
        }
        if (orderIds.length > MAX_BULK_ORDERS) {
            throw new AppError('VALIDATION_ERROR', 422, { reason: 'bulk_collection_too_large', max: MAX_BULK_ORDERS });
        }
        if (new Set(orderIds).size !== orderIds.length) {
            throw new AppError('VALIDATION_ERROR', 422, { reason: 'bulk_collection_duplicate_orders' });
        }
        const expectedByOrder = new Map<string, { amount: number; currencyCode: string }>();
        for (const entry of payload.expectedTotals || []) {
            const key = String(entry.orderId);
            if (expectedByOrder.has(key)) {
                throw new AppError('VALIDATION_ERROR', 422, { reason: 'bulk_collection_duplicate_expected_total' });
            }
            expectedByOrder.set(key, { amount: Number(entry.amount), currencyCode: String(entry.currencyCode).trim().toUpperCase() });
        }
        if (expectedByOrder.size !== orderIds.length || orderIds.some(id => !expectedByOrder.has(id))) {
            throw new AppError('VALIDATION_ERROR', 422, { reason: 'bulk_collection_expected_totals_mismatch' });
        }
        const paymentMethod = payload.paymentMethod || 'CASH';
        if (!['CASH', 'CARD', 'TRANSFER'].includes(paymentMethod)) {
            throw new AppError('VALIDATION_ERROR', 422, { reason: 'unsupported_payment_method' });
        }
        if (!payload.clientOperationUuid) {
            throw new AppError('VALIDATION_ERROR', 422, { reason: 'client_operation_uuid_required' });
        }

        const { session: accessSession } = this.accessScope.assertSessionAccess(userId, payload.sessionId, { requireOpen: true });
        const branchId = Number(accessSession.branch_id);
        for (const orderId of orderIds) {
            this.accessScope.assertOrderAccess(userId, orderId);
        }

        const opScope = {
            operationType: 'POS_DELIVERY_BULK_COLLECTION' as const,
            userId,
            branchId,
            sessionId: payload.sessionId,
            stationId: accessSession.station_id ?? undefined
        };
        const payloadHash = hashOperationPayload({
            orderIds: [...orderIds].sort(),
            expectedTotals: [...orderIds].sort().map(id => ({ orderId: id, ...expectedByOrder.get(id)! })),
            paymentMethod,
            sessionId: payload.sessionId
        });
        const cached = this.operationIdempotency.lookup<any>(opScope, payload.clientOperationUuid, payloadHash);
        if (cached.hit) {
            return { ...cached.response, idempotent: true };
        }

        const preCommitEpoch = this.assertTxnDatabaseEpoch();

        const txn = this.db.transaction(() => {
            assertOperationDatabaseEpoch(preCommitEpoch, getOrCreateDatabaseEpoch());
            const replayedOp = this.operationIdempotency.lookup<any>(opScope, payload.clientOperationUuid, payloadHash);
            if (replayedOp.hit) {
                return { ...replayedOp.response, _idempotentReplay: true };
            }
            const { session: freshSession } = this.accessScope.assertSessionAccess(userId, payload.sessionId, { requireOpen: true });

            // Phase 1 - re-read and verify every order against the database before changing anything.
            const verified: Array<{ order: any; amount: number; currencyCode: string; currencyPolicy: ReturnType<typeof resolveCurrencyPolicy> }> = [];
            const stale: string[] = [];
            for (const orderId of orderIds) {
                const order = this.db.prepare(`
                    SELECT o.*, COALESCE(o.branch_id, s.branch_id) as effective_branch_id
                    FROM orders o
                    LEFT JOIN pos_sessions s ON s.id = o.session_id
                    WHERE o.id = ?
                `).get(orderId) as any;
                if (!order) {
                    stale.push(orderId);
                    continue;
                }
                if (Number(order.effective_branch_id) !== Number(freshSession.branch_id)) {
                    throw new AppError('BRANCH_ACCESS_DENIED', 403, {
                        reason: 'cross_branch_collection_forbidden',
                        orderBranchId: order.effective_branch_id,
                        sessionBranchId: freshSession.branch_id
                    });
                }
                if (order.status !== 'PENDING_DELIVERY' || order.payment_status !== 'UNPAID') {
                    stale.push(orderId);
                    continue;
                }
                const currency = this.currencyService.resolveStoredTransactionCurrency(order);
                const policy = resolveCurrencyPolicy(currency.currencyCode);
                const outstanding = Number(quantize(this.outstandingDeliveryAmount(orderId, order.total_amount), policy));
                const expected = expectedByOrder.get(orderId)!;
                if (
                    outstanding <= 0
                    || expected.currencyCode !== currency.currencyCode
                    || quantize(expected.amount, policy) !== quantize(outstanding, policy)
                ) {
                    stale.push(orderId);
                    continue;
                }
                this.policyService.validateDeliveryCollection({
                    orderId,
                    sessionId: payload.sessionId,
                    amount: outstanding,
                    userId
                });
                verified.push({ order, amount: outstanding, currencyCode: currency.currencyCode, currencyPolicy: policy });
            }
            if (stale.length > 0) {
                // Aborts the whole batch; the client reloads the current list and asks again.
                throw new AppError('BULK_COLLECTION_STALE', 409, {
                    reason: 'orders_changed_since_listing',
                    staleCount: stale.length,
                    firstStaleOrderId: stale[0]
                });
            }

            // Phase 2 - collect each order with the single-order rules, in one transaction.
            for (const entry of verified) {
                this.applyDeliveryCollection(entry.order, {
                    orderId: entry.order.id,
                    amount: entry.amount,
                    paymentMethod,
                    notes: undefined,
                    userId,
                    sessionId: payload.sessionId
                });
            }

            const totalsByCurrency = this.totalsByCurrency(verified.map(entry => ({
                currencyCode: entry.currencyCode,
                amount: entry.amount
            })));
            const batchId = randomUUID();
            const response = {
                success: true,
                batchId,
                collectedCount: verified.length,
                totalCollected: totalsByCurrency.length === 1 ? totalsByCurrency[0].totalOutstanding : null,
                totalsByCurrency,
                paymentMethod,
                sessionId: payload.sessionId,
                collectedAt: new Date().toISOString(),
                orders: verified.map(entry => ({
                    orderId: entry.order.id,
                    orderNumber: entry.order.order_number,
                    amount: entry.amount,
                    currencyCode: entry.currencyCode
                }))
            };
            this.operationIdempotency.save(opScope, payload.clientOperationUuid, payloadHash, 'ORDER_BATCH', batchId, response, 2);
            return response;
        });

        const result = txn();
        if ((result as any)._idempotentReplay) {
            const { _idempotentReplay, ...clean } = result as any;
            return { ...clean, idempotent: true };
        }

        this.policyService.writeAuditLog({
            userId,
            action: 'POS.DELIVERY_BULK_COLLECT',
            entityType: 'ORDER_BATCH',
            entityId: (result as any).batchId,
            newValue: {
                orderCount: (result as any).collectedCount,
                totalsByCurrency: (result as any).totalsByCurrency,
                paymentMethod,
                sessionId: payload.sessionId
            }
        });
        return { ...result };
    }

    private totalsByCurrency(rows: Array<{ currencyCode: string; amount: number }>) {
        const grouped = new Map<string, { policy: ReturnType<typeof resolveCurrencyPolicy>; orderCount: number; amounts: string[] }>();
        for (const row of rows) {
            const code = String(row.currencyCode).toUpperCase();
            const entry = grouped.get(code) ?? { policy: resolveCurrencyPolicy(code), orderCount: 0, amounts: [] };
            entry.orderCount += 1;
            entry.amounts.push(quantize(row.amount, entry.policy));
            grouped.set(code, entry);
        }
        return Array.from(grouped.entries()).map(([currencyCode, entry]) => ({
            currencyCode,
            orderCount: entry.orderCount,
            totalOutstanding: Number(sumMoney(entry.amounts, entry.policy))
        }));
    }

    splitOrder(data: SplitOrderDTO, userId: number) {
        this.assertUserOrderBranch(userId, data.orderId);
        if (!data.lines?.length) throw new Error('يجب اختيار سطر واحد على الأقل لتقسيم الفاتورة.');
        const txn = this.db.transaction(() => {
            const order = this.db.prepare('SELECT * FROM orders WHERE id = ?').get(data.orderId) as any;
            if (!order) throw new Error('الطلب غير موجود.');
            if (order.order_type !== 'DINE_IN' || order.status !== 'OPEN_CHECK' || order.payment_status !== 'UNPAID') {
                throw new Error('التقسيم متاح فقط لحساب صالة مفتوح وغير مدفوع.');
            }
            this.assertOrderHasNoCompletedPayments(order.id);
            const tableSession = this.getOpenTableSessionForOrder(order.id);
            if (!tableSession) throw new Error('الحساب غير مرتبط بجلسة طاولة مفتوحة.');
            const before = this.getOrderOperationTotals(order.id);
            const beforeQuantity = Number((this.db.prepare(
                'SELECT COALESCE(SUM(quantity), 0) AS quantity FROM order_lines WHERE order_id = ?'
            ).get(order.id) as any)?.quantity || 0);

            const newOrderId = randomUUID();
            const newOrderNumber = this.nextOrderNumber(order.branch_id);
            const hasOrderAccountSnapshot = this.hasColumn('orders', 'account_snapshot_json');
            this.db.prepare(
                hasOrderAccountSnapshot
                    ? `
                        INSERT INTO orders (
                            id, session_id, customer_id, branch_id, order_number, status, total_amount,
                            table_number, payment_method, order_type, payment_status, delivery_status,
                            split_from_order_id, customer_name_snapshot, customer_phone_snapshot,
                            discount_amount, discount_type, service_charge, tips_amount,
                            total_before_discount, currency_code, base_currency_code, exchange_rate,
                            base_total_amount, discount_rule_id, account_snapshot_json
                        )
                        VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, 0, 0, 0, ?, ?, ?, 0, ?, ?)
                    `
                    : `
                        INSERT INTO orders (
                            id, session_id, customer_id, branch_id, order_number, status, total_amount,
                            table_number, payment_method, order_type, payment_status, delivery_status,
                            split_from_order_id, customer_name_snapshot, customer_phone_snapshot,
                            discount_amount, discount_type, service_charge, tips_amount,
                            total_before_discount, currency_code, base_currency_code, exchange_rate,
                            base_total_amount, discount_rule_id
                        )
                        VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, 0, 0, 0, ?, ?, ?, 0, ?)
                    `
            ).run(...[
                newOrderId,
                order.session_id,
                order.customer_id || null,
                order.branch_id || null,
                newOrderNumber,
                order.status,
                order.table_number || null,
                order.payment_method || 'CASH',
                order.order_type || 'DINE_IN',
                order.payment_status || 'UNPAID',
                order.delivery_status || null,
                data.orderId,
                order.customer_name_snapshot || null,
                order.customer_phone_snapshot || null,
                order.discount_type || 'PERCENTAGE',
                order.currency_code || null,
                order.base_currency_code || null,
                Number(order.exchange_rate || 1),
                order.discount_rule_id || null,
                ...(hasOrderAccountSnapshot ? [order.account_snapshot_json ?? null] : [])
            ]);

            const selected = new Set<number>();
            let movedQuantity = 0;
            const hasRecognitionKindCol = this.hasColumn('order_lines', 'inventory_recognition_kind');
            for (const item of data.lines) {
                const lineId = Number(item.orderLineId);
                const quantity = Number(item.quantity);
                if (!lineId || quantity <= 0) throw new Error('كمية التقسيم يجب أن تكون أكبر من صفر.');
                if (selected.has(lineId)) throw new Error('لا يمكن تكرار نفس السطر في عملية التقسيم.');
                selected.add(lineId);

                const line = this.db.prepare('SELECT * FROM order_lines WHERE id = ? AND order_id = ?').get(lineId, data.orderId) as any;
                if (!line) throw new Error('سطر الطلب غير موجود.');
                if (quantity - Number(line.quantity) > 0.000001) throw new Error('كمية التقسيم أكبر من كمية السطر.');
                movedQuantity += quantity;

                const unitPrice = Number(line.unit_price || 0);
                if (Math.abs(quantity - Number(line.quantity)) < 0.000001) {
                    this.db.prepare('UPDATE order_lines SET order_id = ? WHERE id = ?').run(newOrderId, lineId);
                } else {
                    const remaining = Number(line.quantity) - quantity;
                    this.db.prepare('UPDATE order_lines SET quantity = ?, total_price = ? WHERE id = ?')
                        .run(remaining, remaining * unitPrice, lineId);
                    this.db.prepare(`
                        UPDATE order_line_addons
                        SET total_price = unit_price * quantity * ?
                        WHERE order_line_id = ?
                    `).run(remaining, lineId);
                    const insertedLine = this.db.prepare(
                        hasRecognitionKindCol
                            ? `
                                INSERT INTO order_lines (
                                    order_id, product_id, quantity, unit_price, cost_at_time,
                                    total_price, notes, cost_recognition_status, inventory_recognition_kind
                                )
                                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                            `
                            : `
                                INSERT INTO order_lines (
                                    order_id, product_id, quantity, unit_price, cost_at_time,
                                    total_price, notes, cost_recognition_status
                                )
                                VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                            `
                    ).run(...[
                        newOrderId,
                        line.product_id,
                        quantity,
                        unitPrice,
                        Number(line.cost_at_time || 0),
                        quantity * unitPrice,
                        line.notes || null,
                        line.cost_recognition_status || 'POSTED',
                        ...(hasRecognitionKindCol ? [line.inventory_recognition_kind ?? null] : [])
                    ]);
                    const newLineId = Number(insertedLine.lastInsertRowid);
                    this.inventoryService.splitOrderLineAllocations(lineId, newLineId, quantity, Number(line.quantity));
                    this.db.prepare(`
                        INSERT INTO order_line_addons (
                            order_line_id, addon_id, addon_name, quantity, unit_price, total_price
                        )
                        SELECT ?, addon_id, addon_name, quantity, unit_price, unit_price * quantity * ?
                        FROM order_line_addons
                        WHERE order_line_id = ?
                    `).run(newLineId, quantity, lineId);
                }
            }

            const remainingLineCount = Number((this.db.prepare(
                'SELECT COUNT(*) AS count FROM order_lines WHERE order_id = ?'
            ).get(data.orderId) as any)?.count || 0);
            if (remainingLineCount === 0) {
                throw new Error('لا يمكن نقل كامل الفاتورة بالتقسيم؛ اترك صنفاً واحداً على الأقل في الفاتورة الأصلية.');
            }

            const sourceSubtotal = this.roundOperationalMoney(this.getOrderSubtotal(data.orderId));
            const createdSubtotal = this.roundOperationalMoney(this.getOrderSubtotal(newOrderId));
            const ratio = before.subtotal > 0
                ? createdSubtotal / before.subtotal
                : (beforeQuantity > 0 ? movedQuantity / beforeQuantity : 0);
            const allocated = (value: number) => this.roundOperationalMoney(value * ratio);

            const createdDiscount = Math.min(allocated(before.discount), createdSubtotal);
            const sourceDiscount = Math.min(
                this.roundOperationalMoney(before.discount - createdDiscount),
                sourceSubtotal
            );
            const createdService = allocated(before.serviceCharge);
            const sourceService = this.roundOperationalMoney(before.serviceCharge - createdService);
            const createdTips = allocated(before.tips);
            const sourceTips = this.roundOperationalMoney(before.tips - createdTips);
            const sourceTotals = {
                subtotal: sourceSubtotal,
                discount: sourceDiscount,
                serviceCharge: sourceService,
                tips: sourceTips,
                total: this.roundOperationalMoney(sourceSubtotal - sourceDiscount + sourceService + sourceTips),
                exchangeRate: before.exchangeRate
            };
            const createdTotals = {
                subtotal: createdSubtotal,
                discount: createdDiscount,
                serviceCharge: createdService,
                tips: createdTips,
                total: this.roundOperationalMoney(createdSubtotal - createdDiscount + createdService + createdTips),
                exchangeRate: before.exchangeRate
            };
            this.writeOrderOperationTotals(data.orderId, sourceTotals);
            this.writeOrderOperationTotals(newOrderId, createdTotals);
            if (order.branch_id) {
                this.syncPosOrderDocument({
                    orderId: data.orderId,
                    orderNumber: order.order_number,
                    branchId: Number(order.branch_id),
                    status: 'DRAFT',
                    currencyCode: order.currency_code || undefined,
                    exchangeRate: Number(order.exchange_rate || 1),
                    totalBeforeDiscount: sourceTotals.subtotal,
                    discountAmount: sourceTotals.discount,
                    totalAmount: sourceTotals.total,
                    journalEntryId: order.journal_entry_id ?? null,
                    createdBy: userId
                });
                this.syncPosOrderDocument({
                    orderId: newOrderId,
                    orderNumber: newOrderNumber,
                    branchId: Number(order.branch_id),
                    status: 'DRAFT',
                    currencyCode: order.currency_code || undefined,
                    exchangeRate: Number(order.exchange_rate || 1),
                    totalBeforeDiscount: createdTotals.subtotal,
                    discountAmount: createdTotals.discount,
                    totalAmount: createdTotals.total,
                    createdBy: userId
                });
            }

            // General order notes remain visible on both resulting bills. Item
            // notes move with their line. KDS tickets are deliberately untouched:
            // the kitchen already received these items before the billing split.
            this.db.prepare(`
                INSERT INTO order_notes (order_id, content, created_by)
                SELECT ?, content, created_by
                FROM order_notes
                WHERE order_id = ?
            `).run(newOrderId, data.orderId);
            this.recordTableSessionEvent({
                tableSessionId: tableSession.id,
                eventType: 'SPLIT',
                newTableId: tableSession.table_id,
                orderId: newOrderId,
                userId,
                notes: data.reason || `تقسيم الفاتورة ${order.order_number}`
            });

            this.policyService.writeAuditLog({
                userId,
                action: 'POS.ORDER_SPLIT',
                entityType: 'ORDER',
                entityId: data.orderId,
                reason: data.reason,
                newValue: {
                    splitOrderId: newOrderId,
                    lines: data.lines,
                    beforeTotal: before.total,
                    originalTotal: sourceTotals.total,
                    splitTotal: createdTotals.total
                }
            });
            return {
                orderId: newOrderId,
                orderNumber: newOrderNumber,
                original: {
                    subtotal: sourceTotals.subtotal,
                    discount: sourceTotals.discount,
                    serviceCharge: sourceTotals.serviceCharge,
                    tips: sourceTotals.tips,
                    total: sourceTotals.total
                },
                created: {
                    subtotal: createdTotals.subtotal,
                    discount: createdTotals.discount,
                    serviceCharge: createdTotals.serviceCharge,
                    tips: createdTotals.tips,
                    total: createdTotals.total
                }
            };
        });
        const splitResult = txn();
        this.safeEmitRealtime('order.updated', { orderId: data.orderId, operation: 'split', splitOrderId: splitResult.orderId });
        this.safeEmitRealtime('order.updated', { orderId: splitResult.orderId, operation: 'created-by-split', sourceOrderId: data.orderId });
        return splitResult;
    }

    mergeOrders(data: MergeOrdersDTO, userId: number) {
        this.assertUserOrderBranch(userId, data.targetOrderId);
        for (const sourceOrderId of data.sourceOrderIds || []) this.assertUserOrderBranch(userId, sourceOrderId);
        if (!data.targetOrderId || !data.sourceOrderIds?.length) throw new Error('يجب تحديد الطلبات المراد دمجها.');
        const txn = this.db.transaction(() => {
            const target = this.db.prepare('SELECT * FROM orders WHERE id = ?').get(data.targetOrderId) as any;
            if (!target) throw new Error('الطلب الرئيسي غير موجود.');
            if (target.order_type !== 'DINE_IN' || target.status !== 'OPEN_CHECK' || target.payment_status !== 'UNPAID') {
                throw new Error('الدمج متاح فقط بين حسابات صالة مفتوحة وغير مدفوعة.');
            }
            this.assertOrderHasNoCompletedPayments(target.id);
            const targetSession = this.getOpenTableSessionForOrder(target.id);
            if (!targetSession) throw new Error('الفاتورة الرئيسية غير مرتبطة بجلسة طاولة مفتوحة.');
            const targetTotals = this.getOrderOperationTotals(target.id);
            const combined = { ...targetTotals };

            const sourceIds = [...new Set(data.sourceOrderIds.filter(id => id && id !== data.targetOrderId))];
            if (!sourceIds.length) throw new Error('يجب اختيار طلب إضافي واحد على الأقل للدمج.');

            for (const sourceId of sourceIds) {
                const source = this.db.prepare('SELECT * FROM orders WHERE id = ?').get(sourceId) as any;
                if (!source) throw new Error('أحد الطلبات المراد دمجها غير موجود.');
                if (source.branch_id !== target.branch_id) throw new Error('لا يمكن دمج طلبات من فروع مختلفة.');
                if (source.order_type !== 'DINE_IN' || source.status !== 'OPEN_CHECK' || source.payment_status !== 'UNPAID') {
                    throw new Error('كل الفواتير المراد دمجها يجب أن تكون حسابات صالة مفتوحة وغير مدفوعة.');
                }
                if (String(source.currency_code || '') !== String(target.currency_code || '') ||
                    String(source.base_currency_code || '') !== String(target.base_currency_code || '') ||
                    Math.abs(Number(source.exchange_rate || 1) - Number(target.exchange_rate || 1)) > 0.000001) {
                    throw new Error('لا يمكن دمج فواتير بعملات أو أسعار صرف مختلفة.');
                }
                this.assertOrderHasNoCompletedPayments(source.id);
                const sourceTotals = this.getOrderOperationTotals(source.id);
                combined.subtotal = this.roundOperationalMoney(combined.subtotal + sourceTotals.subtotal);
                combined.discount = this.roundOperationalMoney(combined.discount + sourceTotals.discount);
                combined.serviceCharge = this.roundOperationalMoney(combined.serviceCharge + sourceTotals.serviceCharge);
                combined.tips = this.roundOperationalMoney(combined.tips + sourceTotals.tips);
                combined.total = this.roundOperationalMoney(combined.total + sourceTotals.total);

                this.db.prepare('UPDATE order_lines SET order_id = ? WHERE order_id = ?').run(data.targetOrderId, sourceId);
                this.db.prepare(`
                    INSERT INTO order_notes (order_id, content, created_by)
                    SELECT ?, '[' || ? || '] ' || content, created_by
                    FROM order_notes
                    WHERE order_id = ?
                `).run(data.targetOrderId, source.order_number || sourceId, sourceId);
                this.db.prepare(`
                    UPDATE orders
                    SET status = 'VOID', payment_status = 'VOID', merged_into_order_id = ?
                    WHERE id = ?
                `).run(data.targetOrderId, sourceId);
                this.documentService.markCancelled({
                    documentTypeCode: 'POS_ORDER',
                    sourceId,
                    cancelledBy: userId,
                    cancellationReason: data.reason || `Merged into ${target.order_number || data.targetOrderId}`
                });
                this.kdsService.reassignTicketsToOrder(sourceId, data.targetOrderId);
            }

            // The exact stored components are summed, so the resulting bill is
            // financially identical to all source bills without new revenue.
            combined.total = this.roundOperationalMoney(
                combined.subtotal - combined.discount + combined.serviceCharge + combined.tips
            );
            this.writeOrderOperationTotals(data.targetOrderId, combined);
            if (target.branch_id) {
                this.syncPosOrderDocument({
                    orderId: data.targetOrderId,
                    orderNumber: target.order_number,
                    branchId: Number(target.branch_id),
                    status: 'DRAFT',
                    currencyCode: target.currency_code || undefined,
                    exchangeRate: Number(target.exchange_rate || 1),
                    totalBeforeDiscount: combined.subtotal,
                    discountAmount: combined.discount,
                    totalAmount: combined.total,
                    journalEntryId: target.journal_entry_id ?? null,
                    createdBy: userId
                });
            }
            const tableSessions = this.db.prepare(`
                SELECT id, order_id
                FROM table_sessions
                WHERE order_id IN (${sourceIds.map(() => '?').join(',')}, ?)
                  AND status = 'OPEN'
            `).all(...sourceIds, data.targetOrderId) as Array<{ id: string; order_id: string }>;
            const directTargetSession = tableSessions.find(session => session.order_id === data.targetOrderId);
            if (directTargetSession && tableSessions.length > 1) {
                const tableService = new TableService(this.db);
                tableService.mergeSessions(tableSessions.map(session => session.id), directTargetSession.id, userId, data.reason || 'دمج طلبات مطعم');
            }

            this.policyService.writeAuditLog({
                userId,
                action: 'POS.ORDER_MERGE',
                entityType: 'ORDER',
                entityId: data.targetOrderId,
                reason: data.reason,
                newValue: { sourceOrderIds: sourceIds, resultingTotal: combined.total }
            });
            return {
                orderId: data.targetOrderId,
                mergedOrderIds: sourceIds,
                totals: {
                    subtotal: combined.subtotal,
                    discount: combined.discount,
                    serviceCharge: combined.serviceCharge,
                    tips: combined.tips,
                    total: combined.total
                }
            };
        });
        const mergeResult = txn();
        this.safeEmitRealtime('order.updated', { orderId: data.targetOrderId, operation: 'merge', sourceOrderIds: mergeResult.mergedOrderIds });
        for (const sourceId of mergeResult.mergedOrderIds) {
            this.safeEmitRealtime('order.updated', { orderId: sourceId, operation: 'merged-into', targetOrderId: data.targetOrderId });
        }
        return mergeResult;
    }

    transferOrderTable(orderId: string, tableId: number, userId: number, notes?: string | null) {
        this.assertUserOrderBranch(userId, orderId);
        const tableService = new TableService(this.db);
        const result = tableService.assignOrderToTable(orderId, tableId, userId, notes || null);
        this.policyService.writeAuditLog({
            userId,
            action: 'POS.ORDER_TRANSFER_TABLE',
            entityType: 'ORDER',
            entityId: orderId,
            newValue: { tableId, sessionId: result.id }
        });
        this.safeEmitRealtime('order.updated', { orderId, operation: 'transfer-table', tableId });
        return result;
    }

    // An order may be corrected only during the first ORDER_EDIT_WINDOW_MINUTES after it was
    // created. The window is enforced on the server clock for everyone (managers included).
    private static readonly ORDER_EDIT_WINDOW_MINUTES = 20;

    getOrderEditState(order: any): {
        editable: boolean;
        windowMinutes: number;
        remainingSeconds: number;
        reason: string | null;
    } {
        const windowMinutes = POSService.ORDER_EDIT_WINDOW_MINUTES;
        const raw = String(order?.created_at || '').trim().replace(' ', 'T');
        const createdMs = Date.parse(/(?:[zZ]|[+-]\d\d:?\d\d)$/.test(raw) ? raw : `${raw}Z`);
        const remainingSeconds = Number.isFinite(createdMs)
            ? Math.max(0, Math.floor((createdMs + windowMinutes * 60_000 - Date.now()) / 1000))
            : 0;
        const state = (reason: string | null) => ({
            editable: reason === null,
            windowMinutes,
            remainingSeconds: reason === null ? remainingSeconds : 0,
            reason
        });

        if (!order) return state('الطلب غير موجود.');
        if (String(order.status || '') === 'VOID') return state('الطلب ملغى ولا يمكن تعديله.');
        if (String(order.delivery_commission_status || '') === 'PAID') return state('لا يمكن تعديل الطلب لأن عمولة المندوب المرتبطة به مسددة. يجب تسوية العمولة أولاً.');
        if (remainingSeconds <= 0) {
            return state(`انتهت مهلة تعديل الطلب (${windowMinutes} دقيقة). لا يمكن تعديله بعد الآن.`);
        }
        const session = this.db.prepare('SELECT status FROM pos_sessions WHERE id = ?').get(order.session_id) as any;
        if (!session || session.status !== 'OPEN') return state('جلسة البيع مغلقة، لا يمكن تعديل الطلب.');
        const discountPlan = this.resolveEditDiscountPlan(order);
        if (!discountPlan.ok) return state(discountPlan.reason);
        if (String(order.order_type || '') === 'DINE_IN' && String(order.table_number || '').trim()) {
            return state('طلب الصالة المرتبط بطاولة يُعدَّل بإضافة الأصناف إلى حساب الطاولة.');
        }
        const hasReturns = this.db.prepare('SELECT 1 FROM returns WHERE original_order_id = ? LIMIT 1').get(order.id);
        if (hasReturns) return state('الطلب عليه مرتجعات ولا يمكن تعديله.');
        return state(null);
    }

    // Decides how an order's discount is carried into its corrected replacement. The original
    // terms (percentage, fixed amount, rule or coupon) are re-applied to the new total; nothing is
    // guessed when the stored data is not enough, and no discount can grow beyond its own rule.
    private resolveEditDiscountPlan(order: any): EditDiscountPlan {
        const originalAmount = Number(order?.discount_amount || 0);
        const couponId = order?.coupon_id ? Number(order.coupon_id) : null;
        if (originalAmount <= 0 && !couponId) {
            return { ok: true, resolve: () => null, couponId: null, couponCode: null };
        }
        if (couponId) {
            const rule = this.db.prepare(`
                SELECT c.code, c.is_active AS coupon_active, dr.type, dr.value, dr.max_discount_amount,
                       dr.min_order_amount, dr.is_active AS rule_active
                FROM coupons c JOIN discount_rules dr ON dr.id = c.discount_rule_id
                WHERE c.id = ?
            `).get(couponId) as any;
            if (!rule) return { ok: false, reason: 'الكوبون المستخدم في الطلب لم يعد موجوداً؛ ألغِ الطلب بموافقة المدير وأنشئ طلباً جديداً.' };
            return {
                ok: true,
                couponId,
                couponCode: String(rule.code),
                resolve: subtotal => {
                    if (subtotal < Number(rule.min_order_amount || 0)) {
                        throw new AppError('CONFLICT', 409, { reason: 'coupon_not_eligible_after_edit', message: 'قيمة الطلب بعد التعديل لا تحقق الحد الأدنى للكوبون.' });
                    }
                    const amount = this.discountService.calculateDiscount(rule.type, rule.value, subtotal, rule.max_discount_amount);
                    return { value: amount, type: 'FIXED' as const };
                }
            };
        }
        if (order?.discount_rule_id) {
            const ruleId = Number(order.discount_rule_id);
            const customerId = order.customer_id ?? null;
            return {
                ok: true,
                couponId: null,
                couponCode: null,
                resolve: subtotal => {
                    // Throws when the rule is no longer valid for the corrected total.
                    const validation = this.discountService.validateRuleForOrder(ruleId, subtotal, customerId);
                    return { value: Number(validation.discountAmount), type: 'FIXED' as const };
                }
            };
        }
        const type = order.discount_type === 'PERCENTAGE' ? 'PERCENTAGE' : 'FIXED';
        const stored = order.discount_input_value;
        if (stored !== null && stored !== undefined && Number(stored) > 0) {
            return { ok: true, couponId: null, couponCode: null, resolve: () => ({ value: Number(stored), type }) };
        }
        if (type === 'FIXED') {
            // A fixed discount's stored amount is its entered value.
            return { ok: true, couponId: null, couponCode: null, resolve: () => ({ value: originalAmount, type: 'FIXED' as const }) };
        }
        return { ok: false, reason: 'الطلب عليه خصم نسبي قديم لا تتوفر نسبته الأصلية؛ ألغِه بموافقة المدير وأنشئ طلباً جديداً.' };
    }

    private buildEditDiscountFingerprint(orderId: string, order: any, subtotal: number, actualDiscount: number): string {
        return hashOperationPayload({
            kind: 'POS_ORDER_EDIT_DISCOUNT',
            orderId,
            subtotal: this.roundOperationalMoney(subtotal),
            discountAmount: this.roundOperationalMoney(actualDiscount),
            discountRuleId: order.discount_rule_id ?? null,
            couponId: order.coupon_id ?? null
        });
    }

    // Verifies the manager's credentials for a discount the edit would exceed the cashier's authority with.
    // Runs before the synchronous edit transaction; the transaction re-validates the returned token.
    async authorizeEditDiscount(
        orderId: string,
        details: { discountAmount: number; fingerprint: string },
        credentials: { managerUsername?: string; managerPassword?: string },
        userId: number
    ) {
        const order = this.db.prepare('SELECT session_id FROM orders WHERE id = ?').get(orderId) as any;
        const session = order
            ? this.db.prepare('SELECT branch_id FROM pos_sessions WHERE id = ?').get(order.session_id) as any
            : null;
        const approval = await this.policyService.requireManagerApproval(
            credentials.managerUsername,
            credentials.managerPassword,
            'APPLY_DISCOUNT',
            'ORDER',
            orderId,
            userId,
            'تعديل طلب بخصم يتجاوز صلاحية الكاشير',
            PERMISSIONS.POS_DISCOUNT_APPROVE,
            {
                targetBranchId: session?.branch_id ?? null,
                amount: this.roundOperationalMoney(details.discountAmount),
                payloadFingerprint: details.fingerprint
            }
        );
        return { token: approval.token, managerId: approval.managerId };
    }

    // Maps each submitted item to the order line it came from, so unchanged and re-quantified
    // lines keep their original unit price and add-on prices. The server reads those prices from the
    // stored order; prices sent by a client are never trusted. Items marked with a null
    // originalLineId (or, for old clients that send no ids at all, items that match no line) are new
    // lines and use today's catalogue price.
    private buildEditPricing(
        orderId: string,
        items: Array<{ productId: number; addons?: Array<{ addonId: number }>; originalLineId?: number | null }>
    ): EditOrderContext['pricing'] {
        const lines = this.db.prepare(
            'SELECT id, product_id, unit_price FROM order_lines WHERE order_id = ? ORDER BY id'
        ).all(orderId) as Array<{ id: number; product_id: number; unit_price: number }>;
        const addonRows = this.db.prepare(`
            SELECT ola.order_line_id, ola.addon_id, ola.addon_name, ola.quantity, ola.unit_price
            FROM order_line_addons ola
            JOIN order_lines ol ON ol.id = ola.order_line_id
            WHERE ol.order_id = ?
        `).all(orderId) as Array<{ order_line_id: number; addon_id: number; addon_name: string; quantity: number; unit_price: number }>;
        const addonsByLine = new Map<number, typeof addonRows>();
        for (const row of addonRows) {
            const list = addonsByLine.get(Number(row.order_line_id)) ?? [];
            list.push(row);
            addonsByLine.set(Number(row.order_line_id), list);
        }
        const lineById = new Map(lines.map(line => [Number(line.id), line]));
        const explicitMode = items.some(item => item.originalLineId !== undefined);
        const used = new Set<number>();
        const pricing: EditOrderContext['pricing'] = new Map();

        const signature = (ids: number[]) => [...ids].sort((a, b) => a - b).join(',');
        items.forEach((item, index) => {
            let line: { id: number; product_id: number; unit_price: number } | undefined;
            if (explicitMode) {
                if (item.originalLineId === null || item.originalLineId === undefined) return;
                line = lineById.get(Number(item.originalLineId));
                if (!line) {
                    throw new AppError('VALIDATION_ERROR', 422, { reason: 'original_line_not_in_order', originalLineId: item.originalLineId });
                }
                if (Number(line.product_id) !== Number(item.productId)) {
                    throw new AppError('VALIDATION_ERROR', 422, { reason: 'original_line_product_mismatch', originalLineId: item.originalLineId });
                }
            } else {
                const wanted = signature((item.addons || []).map(addon => Number(addon.addonId)));
                line = lines.find(candidate =>
                    !used.has(Number(candidate.id))
                    && Number(candidate.product_id) === Number(item.productId)
                    && signature((addonsByLine.get(Number(candidate.id)) || []).map(row => Number(row.addon_id))) === wanted
                );
                if (!line) return;
            }
            if (used.has(Number(line.id))) {
                throw new AppError('VALIDATION_ERROR', 422, { reason: 'original_line_used_twice', originalLineId: line.id });
            }
            used.add(Number(line.id));
            const lineAddons = addonsByLine.get(Number(line.id)) || [];
            const addonsPerUnit = lineAddons.reduce((sum, row) => sum + Number(row.unit_price || 0) * Number(row.quantity || 1), 0);
            pricing.set(index, {
                baseUnitPrice: this.roundOperationalMoney(Math.max(0, Number(line.unit_price || 0) - addonsPerUnit)),
                addons: new Map(lineAddons.map(row => [Number(row.addon_id), { name: String(row.addon_name), unitPrice: Number(row.unit_price || 0) }]))
            });
        });
        return pricing;
    }

    // Replaces the order's items inside the edit window. All effects of the original order
    // (stock, journal, payment, KDS) are reversed and the corrected order is created in the
    // SAME transaction together with the idempotency record, so a failure leaves the original
    // order untouched and a retry of the same operation returns the first result.
    editOrder(
        orderId: string,
        input: {
            items: Array<CreateOrderDTO['items'][number] & { originalLineId?: number | null }>;
            printNow?: boolean;
            printTypes?: Array<'RECEIPT' | 'KOT'>;
            receiptIntent?: 'PRINT' | 'NONE' | 'DEFAULT';
            kitchenIntent?: 'PRINT' | 'NONE' | 'DEFAULT';
            clientOperationUuid?: string;
            expectedTotalAmount?: number;
            expectedPaymentStatus?: 'PAID' | 'UNPAID';
            deliveryCommissionAmount?: number;
        },
        userId: number,
        discountApproval?: { token: import('./policy.service').ManagerApprovalToken; managerId: number }
    ) {
        if (!input.items || input.items.length === 0) {
            throw new Error('يجب أن يحتوي الطلب المعدَّل على صنف واحد على الأقل.');
        }
        this.assertUserOrderBranch(userId, orderId);
        const order = this.db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId) as any;
        if (!order) throw new Error('الطلب غير موجود.');

        const session = this.db.prepare('SELECT id, user_id, branch_id, station_id FROM pos_sessions WHERE id = ?')
            .get(order.session_id) as any;
        if (!session || Number(session.user_id) !== Number(userId)) {
            throw new Error('يمكن تعديل الطلب من كاشير الجلسة التي أنشأته فقط.');
        }

        // A retry whose first attempt already committed must get that result back, even though the
        // original order is now cancelled and would otherwise be refused as "not editable".
        const opScope = {
            operationType: 'POS_ORDER_EDIT' as const,
            userId,
            branchId: Number(session.branch_id ?? order.branch_id),
            sessionId: String(order.session_id),
            stationId: session.station_id ?? undefined
        };
        const payloadHash = hashOperationPayload({
            orderId,
            items: input.items.map(item => ({
                productId: Number(item.productId),
                quantity: Number(item.quantity),
                note: item.note ?? null,
                originalLineId: item.originalLineId === undefined ? undefined : (item.originalLineId ?? null),
                addons: (item.addons || [])
                    .map(a => ({ addonId: Number(a.addonId), quantity: Number(a.quantity || 1) }))
                    .sort((a, b) => a.addonId - b.addonId)
            })),
            deliveryCommissionAmount: input.deliveryCommissionAmount ?? null,
            receiptIntent: input.receiptIntent ?? null,
            kitchenIntent: input.kitchenIntent ?? null,
            expectedTotalAmount: input.expectedTotalAmount ?? null,
            expectedPaymentStatus: input.expectedPaymentStatus ?? null
        });
        const cached = this.operationIdempotency.lookup<any>(opScope, input.clientOperationUuid, payloadHash);
        if (cached.hit) return { ...cached.response, idempotent: true };

        const state = this.getOrderEditState(order);
        if (!state.editable) throw new Error(state.reason || 'لا يمكن تعديل الطلب.');

        const currentCurrency = this.currencyService.assertPosBaseCurrencyCompatible();
        if (order.currency_code && String(order.currency_code) !== String(currentCurrency.currencyCode)) {
            throw new AppError('CONFLICT', 409, {
                reason: 'currency_changed_edit_blocked',
                message: 'تغيرت عملة النظام منذ إنشاء الطلب؛ لا يمكن تعديله بأمان.'
            });
        }

        const closedPaymentSessions = () => this.db.prepare(`
            SELECT ps.id
            FROM payments p
            JOIN pos_sessions ps ON ps.id = p.session_id
            WHERE p.order_id = ?
              AND p.type IN ('PAYMENT', 'DELIVERY_COLLECTION')
              AND p.status = 'COMPLETED'
              AND ps.status <> 'OPEN'
            LIMIT 1
        `).get(orderId) as { id: string } | undefined;
        const assertNoClosedPaymentSessions = () => {
            if (closedPaymentSessions()) {
                throw new AppError('CONFLICT', 409, {
                    reason: 'closed_session_edit_blocked',
                    message: 'لا يمكن تعديل طلب مرتبط بدفعة في جلسة مغلقة.'
                });
            }
        };
        assertNoClosedPaymentSessions();

        const preCommitEpoch = this.assertTxnDatabaseEpoch();
        let txResult: { replacement: CommittedOrderResult; requestedTypes: Array<'RECEIPT' | 'KOT'>; response: any };
        try {
            txResult = this.db.transaction(() => {
                assertOperationDatabaseEpoch(preCommitEpoch, getOrCreateDatabaseEpoch());
                const replayedOp = this.operationIdempotency.lookup<any>(opScope, input.clientOperationUuid, payloadHash);
                if (replayedOp.hit) {
                    return { replayed: replayedOp.response } as any;
                }
                // Re-read inside the transaction: the order may have been collected, voided or edited
                // since the cashier opened the edit window.
                const fresh = this.db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId) as any;
                const freshState = this.getOrderEditState(fresh);
                if (!freshState.editable) {
                    throw new AppError('CONFLICT', 409, { reason: 'order_not_editable', message: freshState.reason || 'لا يمكن تعديل الطلب.' });
                }
                if (
                    fresh.status !== order.status
                    || fresh.payment_status !== order.payment_status
                    || Number(fresh.total_amount) !== Number(order.total_amount)
                    || (input.expectedPaymentStatus && fresh.payment_status !== input.expectedPaymentStatus)
                    || (input.expectedTotalAmount !== undefined
                        && this.roundOperationalMoney(Number(input.expectedTotalAmount)) !== this.roundOperationalMoney(Number(fresh.total_amount)))
                ) {
                    throw new AppError('CONFLICT', 409, {
                        reason: 'order_changed_since_opened',
                        message: 'تغير الطلب منذ فتح نافذة التعديل. أعد فتحه وحاول مرة أخرى.'
                    });
                }
                assertNoClosedPaymentSessions();

                const discountPlan = this.resolveEditDiscountPlan(fresh);
                if (!discountPlan.ok) {
                    throw new AppError('CONFLICT', 409, { reason: 'discount_not_editable', message: discountPlan.reason });
                }
                // The discount is re-authorised against what the corrected order would really get: an old
                // manager approval never covers a larger discount than the one it approved.
                const posSettings = this.settingsService.getSettings('pos') || {};
                const maxPercent = Number(posSettings.maxCashierDiscountPercent || 0);
                const maxAmount = Number(posSettings.maxCashierDiscountAmount || 0);
                const originalDiscount = Number(fresh.discount_amount || 0);
                const originalBase = Number(fresh.total_before_discount || 0);
                const originalPercent = originalBase > 0 ? (originalDiscount / originalBase) * 100 : 0;
                let replacementApprovedBy: number | null = fresh.discount_approved_by ?? null;
                const editContext: EditOrderContext = {
                    pricing: this.buildEditPricing(orderId, input.items),
                    resolveDiscount: discountPlan.resolve,
                    authorizeDiscount: ({ subtotal, actualDiscount, percent }) => {
                        const exceedsCashier = (maxPercent > 0 && percent > maxPercent) || (maxAmount > 0 && actualDiscount > maxAmount);
                        const notLarger = actualDiscount <= originalDiscount + 0.001 && percent <= originalPercent + 0.001;
                        if (!exceedsCashier) {
                            if (!notLarger) replacementApprovedBy = null;
                            return;
                        }
                        if (notLarger && fresh.discount_approved_by) return;
                        const fingerprint = this.buildEditDiscountFingerprint(orderId, fresh, subtotal, actualDiscount);
                        if (!discountApproval) {
                            throw new AppError('MANAGER_APPROVAL_REQUIRED', 400, {
                                reason: 'edit_discount_exceeds_authority',
                                discountAmount: this.roundOperationalMoney(actualDiscount),
                                discountPercent: Math.round(percent * 100) / 100,
                                subtotal: this.roundOperationalMoney(subtotal),
                                fingerprint
                            });
                        }
                        this.policyService.assertApprovalStillValid(discountApproval.token, {
                            action: 'APPLY_DISCOUNT',
                            entityType: 'ORDER',
                            entityId: orderId,
                            targetBranchId: session.branch_id ?? null,
                            amount: this.roundOperationalMoney(actualDiscount),
                            requestedBy: userId,
                            payloadFingerprint: fingerprint
                        });
                        replacementApprovedBy = discountApproval.managerId;
                    }
                };

                const originalNotes = (this.db.prepare('SELECT content FROM order_notes WHERE order_id = ? ORDER BY id').all(orderId) as any[])
                    .map(note => String(note.content || '').trim())
                    .filter(Boolean);
                const isPaid = fresh.payment_status === 'PAID';
                const dto: CreateOrderDTO = {
                    sessionId: String(fresh.session_id),
                    customerId: fresh.customer_id ?? undefined,
                    customerName: fresh.customer_name_snapshot || undefined,
                    customerPhone: fresh.customer_phone_snapshot || undefined,
                    items: input.items.map(({ originalLineId: _ignored, ...item }) => item),
                    notes: originalNotes.length > 0 ? originalNotes : undefined,
                    tableNumber: fresh.table_number || undefined,
                    orderType: fresh.order_type,
                    paymentMode: isPaid ? 'PAY_NOW' : 'PAY_LATER',
                    paymentMethod: isPaid ? (fresh.payment_method || 'CASH') : undefined,
                    deliveryPersonName: fresh.delivery_person_name || undefined,
                    deliveryPhone: fresh.delivery_phone || undefined,
                    deliveryCourierPhone: fresh.delivery_courier_phone || undefined,
                    deliveryAddress: fresh.delivery_address || undefined,
                    deliveryNotes: fresh.delivery_notes || undefined,
                    deliveryCourierId: fresh.delivery_courier_id || undefined,
                    deliveryCourierOneTime: Number(fresh.delivery_courier_one_time || 0) === 1 || undefined,
                    discountReason: fresh.discount_reason || undefined,
                    serviceCharge: Number(fresh.service_charge || 0) || undefined,
                    tipsAmount: Number(fresh.tips_amount || 0) || undefined,
                    receiptIntent: 'NONE',
                    kitchenIntent: 'NONE'
                };

                // Courier commission: the original policy is kept; a rate that was never stored is
                // not guessed - the cashier must confirm the commission amount explicitly.
                const hasCourier = fresh.order_type === 'DELIVERY' && (fresh.delivery_courier_id || fresh.delivery_courier_name);
                if (hasCourier) {
                    const originalType = String(fresh.delivery_commission_type || 'NONE');
                    const originalAmount = Number(fresh.delivery_commission_amount || 0);
                    const snapshot = fresh.delivery_commission_value;
                    if (input.deliveryCommissionAmount !== undefined && input.deliveryCommissionAmount !== null) {
                        dto.deliveryCommissionType = 'MANUAL';
                        dto.deliveryCommissionAmount = Number(input.deliveryCommissionAmount);
                    } else if (originalType === 'MANUAL') {
                        dto.deliveryCommissionType = 'MANUAL';
                        dto.deliveryCommissionAmount = originalAmount;
                    } else if (originalType === 'FIXED_PER_ORDER') {
                        dto.deliveryCommissionType = 'FIXED_PER_ORDER';
                        dto.deliveryCommissionValue = snapshot !== null && snapshot !== undefined ? Number(snapshot) : originalAmount;
                    } else if (originalType === 'PERCENT_OF_ORDER') {
                        if (snapshot === null || snapshot === undefined) {
                            throw new AppError('CONFLICT', 409, {
                                reason: 'commission_policy_unknown',
                                message: 'نسبة عمولة المندوب الأصلية غير محفوظة؛ أدخل مبلغ العمولة الجديد صراحة.'
                            });
                        }
                        dto.deliveryCommissionType = 'PERCENT_OF_ORDER';
                        dto.deliveryCommissionValue = Number(snapshot);
                    } else {
                        dto.deliveryCommissionType = 'NONE';
                    }
                }

                this.applyOrderVoidEffects(
                    { ...fresh, branch_id: session.branch_id ?? fresh.branch_id },
                    orderId,
                    'تعديل الطلب خلال مهلة التعديل',
                    userId,
                    null,
                    'تحرير الطاولة بعد تعديل الطلب'
                );
                const replacement = this.createOrderInternal(dto, userId, dto, editContext);
                const newOrderId = String(replacement.orderId);
                const newOrderNumber = String(replacement.orderNumber);

                // Carry the discount's approval trail and coupon link over to the replacement.
                this.db.prepare(`
                    UPDATE orders
                    SET discount_rule_id = ?, discount_approved_by = ?, discount_reason = ?
                    WHERE id = ?
                `).run(fresh.discount_rule_id ?? null, replacementApprovedBy, fresh.discount_reason ?? null, newOrderId);
                if (discountPlan.couponId) {
                    // The coupon was already redeemed by the original order: move that redemption instead
                    // of redeeming again, so usage counts stay exact.
                    this.db.prepare('UPDATE coupon_redemptions SET order_id = ? WHERE order_id = ? AND coupon_id = ?')
                        .run(newOrderId, orderId, discountPlan.couponId);
                    this.db.prepare('UPDATE orders SET coupon_id = ?, coupon_code = ? WHERE id = ?')
                        .run(discountPlan.couponId, discountPlan.couponCode, newOrderId);
                }
                // Fulfilment that already happened is not undone by correcting the items.
                if (fresh.delivery_status === 'DELIVERED' || fresh.delivery_status === 'PICKED_UP') {
                    this.db.prepare("UPDATE orders SET delivery_status = ? WHERE id = ? AND payment_status = 'PAID'")
                        .run(fresh.delivery_status, newOrderId);
                }

                // What the kitchen already received is read BEFORE the old papers are cancelled, and kept in the
                // audit trail so the amendment slip never changes if the print is retried or recovered later.
                const kitchenBaseline = this.getKitchenBaseline(orderId);
                // The old kitchen/receipt papers that were not printed yet must never reach the printer.
                this.db.prepare(`
                    UPDATE print_jobs
                    SET status = 'FAILED', error_message = 'أُلغيت بسبب تعديل الطلب', updated_at = datetime('now')
                    WHERE status = 'PENDING' AND payload LIKE ?
                `).run(`%"order_id":"${orderId}"%`);
                if (this.hasTable('order_print_intents')) {
                    this.db.prepare(`
                        UPDATE order_print_intents
                        SET status = 'CANCELLED',
                            last_error = 'أُلغيت بسبب تعديل الطلب',
                            updated_at = datetime('now')
                        WHERE order_id = ? AND status IN ('PENDING', 'FAILED')
                    `).run(orderId);
                }
                const addNote = this.db.prepare('INSERT INTO order_notes (order_id, content, created_by) VALUES (?, ?, ?)');
                addNote.run(orderId, `تم تعديل الطلب واستُبدل بالطلب ${newOrderNumber}`, userId);
                addNote.run(newOrderId, `طلب معدَّل عن الطلب ${fresh.order_number}`, userId);

                this.policyService.writeAuditLog({
                    userId,
                    action: 'POS.ORDER_EDIT',
                    entityType: 'ORDER',
                    entityId: orderId,
                    reason: 'تعديل الطلب خلال مهلة التعديل',
                    newValue: { replacedBy: newOrderId, replacedByNumber: newOrderNumber, kitchenBaseline }
                });

                // Printing follows the configured receipt and kitchen policies (or the explicit choice
                // the client made); the edit is committed regardless of what the printer does later.
                let requestedTypes: Array<'RECEIPT' | 'KOT'> = [];
                if (input.printNow !== false) {
                    const explicitlyRequested = Array.from(new Set(input.printTypes || []));
                    requestedTypes = explicitlyRequested;
                    if (requestedTypes.length === 0) {
                        // ASK is answered by the client (receipt only); the kitchen follows its own policy.
                        const decisions = this.resolvePrintDecisions({
                            ...dto,
                            receiptIntent: input.receiptIntent ?? 'DEFAULT',
                            kitchenIntent: input.kitchenIntent ?? 'DEFAULT'
                        });
                        if (decisions.receipt === 'PRINT') requestedTypes.push('RECEIPT');
                        if (decisions.kitchen === 'PRINT') requestedTypes.push('KOT');
                    }
                    if (requestedTypes.length > 0 && this.hasTable('order_print_intents')) {
                        this.db.prepare(`
                            INSERT OR IGNORE INTO order_print_intents (
                                id, order_id, order_number, branch_id, station_id, requested_types_json, status
                            ) VALUES (?, ?, ?, ?, ?, ?, 'PENDING')
                        `).run(
                            randomUUID(),
                            newOrderId,
                            newOrderNumber,
                            session.branch_id ?? null,
                            session.station_id ?? null,
                            JSON.stringify(requestedTypes)
                        );
                    }
                }
                const kitchenPrintState = !requestedTypes.includes('KOT')
                    ? 'NOT_REQUESTED'
                    : kitchenBaseline === 'NOT_SENT' ? 'FULL'
                    : kitchenBaseline === 'SENT' ? 'AMENDMENT' : 'AMENDMENT_UNCERTAIN';

                const row = this.db.prepare(
                    'SELECT status, payment_status, delivery_status, total_amount FROM orders WHERE id = ?'
                ).get(newOrderId) as { status: string; payment_status: string; delivery_status: string | null; total_amount: number };
                const response = {
                    orderId: newOrderId,
                    orderNumber: newOrderNumber,
                    replacedOrderId: orderId,
                    replacedOrderNumber: fresh.order_number,
                    originalOrderId: orderId,
                    replacementOrderId: newOrderId,
                    replacementOrderNumber: newOrderNumber,
                    orderStatus: row.status,
                    paymentStatus: row.payment_status,
                    deliveryStatus: row.delivery_status,
                    totalAmount: Number(row.total_amount),
                    kitchenPrintState,
                    kitchenNotice: kitchenPrintState === 'AMENDMENT_UNCERTAIN'
                        ? 'حالة طباعة المطبخ السابقة غير مؤكدة؛ طُبعت ورقة تعديل فقط. تحقق من المطبخ لتفادي تجهيز الطلب مرتين.'
                        : null
                };
                this.operationIdempotency.save(opScope, input.clientOperationUuid, payloadHash, 'ORDER', newOrderId, response, 2);
                return { replacement, requestedTypes, response };
            })();
        } catch (err) {
            if (!this.db.inTransaction) {
                RealtimeService.discardPendingForDb(this.db);
            }
            throw err;
        }

        if ((txResult as any).replayed) return { ...(txResult as any).replayed, idempotent: true };

        this.safeEmitRealtime('order.voided', { orderId, reason: 'تعديل الطلب' });
        const finalized = this.finalizeCommittedOrderEffects(txResult.replacement, userId, {
            emitCreatedEvent: true,
            printTypesOverride: txResult.requestedTypes,
            skipPrinting: input.printNow === false
        });
        return { ...finalized, ...txResult.response };
    }

    // Reverses every effect of a sale (status, payments, stock, journal, KDS, table).
    // Shared by voidOrder (manager-approved) and editOrder (inside the edit window).
    private applyOrderVoidEffects(
        order: any,
        orderId: string,
        reason: string,
        userId: number,
        approvedBy: number | null | undefined,
        releaseNote = 'تحرير الطاولة بعد إلغاء الطلب'
    ) {
        const lines = this.db.prepare(`
            SELECT id, product_id, quantity, COALESCE(cost_at_time, 0) as cost_at_time,
                   COALESCE(cost_recognition_status, 'POSTED') as cost_recognition_status
            FROM order_lines
            WHERE order_id = ?
        `).all(orderId) as Array<{ id: number; product_id: number; quantity: number; cost_at_time: number; cost_recognition_status: string }>;

        const voidUpdate = this.db.prepare(`
            UPDATE orders 
            SET status = 'VOID',
                payment_status = 'VOID',
                delivery_commission_status = CASE 
                    WHEN delivery_commission_status = 'EARNED' THEN 'CANCELLED' 
                    ELSE delivery_commission_status 
                END,
                void_reason = ?,
                voided_by = ?,
                voided_at = datetime('now'),
                void_approved_by = ?
            WHERE id = ? AND status <> 'VOID'
              AND COALESCE(delivery_commission_status, '') <> 'PAID'
        `).run(reason, userId, approvedBy || null, orderId);
        if (voidUpdate.changes !== 1) {
            // Re-checked inside the same transaction, so a commission settlement that committed first wins.
            const current = this.db.prepare('SELECT delivery_commission_status AS commission_status FROM orders WHERE id = ?').get(orderId) as any;
            if (String(current?.commission_status || '') === 'PAID') {
                throw new AppError('CONFLICT', 409, {
                    reason: 'courier_commission_paid',
                    message: 'لا يمكن تعديل الطلب لأن عمولة المندوب المرتبطة به مسددة. يجب تسوية العمولة أولاً.'
                });
            }
            throw new AppError('CONFLICT', 409, { reason: 'order_already_voided', orderId });
        }

        this.db.prepare("UPDATE payments SET status = 'VOID' WHERE order_id = ?").run(orderId);

        const recognizedConsumption = this.inventoryService.getRecognizedConsumptionForOrder(orderId);

        let actualRestoredCost = 0;
        for (const line of lines) {
            if (line.cost_recognition_status !== 'POSTED') continue;
            const restoredInv = this.inventoryService.processReturn(
                line.product_id,
                line.quantity,
                `VOID-${orderId}`,
                order.branch_id ?? null,
                userId,
                line.cost_at_time,
                { originalOrderId: orderId, orderLineId: line.id }
            );
            actualRestoredCost += Number(restoredInv.totalCost || 0);
        }

        const cancelledColExists = this.hasColumn('journal_entries', 'cancelled_at');
        const entries = this.db.prepare(`
            SELECT id, posted${cancelledColExists ? ', cancelled_at' : ''}
            FROM journal_entries
            WHERE source_id = ?
              AND source_type IN ('POS_SALES', 'POS_DELIVERY_COLLECTION')
              ${cancelledColExists ? 'AND cancelled_at IS NULL' : ''}
        `).all(orderId) as Array<{ id: string; posted: number; cancelled_at?: string | null }>;

        if (entries.length > 0) {
            const accounts = this.resolveOrderAccountSnapshot(order, 'HISTORICAL_REVERSAL', {
                requireSalesAccount: false,
                requireInventoryAccounts: recognizedConsumption.totalCost > 0.001
            });
            let reversedInventoryCredit = 0;
            let postedEntryCount = 0;
            let cancelledDraftCount = 0;
            for (const entry of entries) {
                if (Number(entry.posted) === 1) {
                    const invRow = this.db.prepare(`
                        SELECT COALESCE(SUM(jl.credit), 0) AS inv_credit
                        FROM journal_lines jl
                        JOIN accounts a ON a.id = jl.account_id
                        WHERE jl.entry_id = ?
                          AND jl.credit > 0
                          AND ((? IS NOT NULL AND jl.account_id = ?) OR (? IS NULL AND a.type = 'ASSET'))
                    `).get(
                        entry.id,
                        accounts.inventoryId ?? null,
                        accounts.inventoryId ?? null,
                        accounts.inventoryId ?? null
                    ) as { inv_credit?: number } | undefined;
                    reversedInventoryCredit += Number(invRow?.inv_credit || 0);
                    postedEntryCount += 1;
                    this.accountingService.reverseEntry(entry.id, userId);
                } else if (!cancelledColExists || !entry.cancelled_at) {
                    this.accountingService.cancelDraftEntry(entry.id, userId, reason);
                    cancelledDraftCount += 1;
                }
            }
            if (
                postedEntryCount > 0 &&
                Math.abs(this.roundOperationalMoney(reversedInventoryCredit) - this.roundOperationalMoney(recognizedConsumption.totalCost)) > 0.01
            ) {
                throw new AppError('HISTORICAL_ACCOUNT_RECONCILIATION_REQUIRED', 409, {
                    orderId,
                    reason: 'inventory_journal_allocation_mismatch',
                    glInventoryCredit: reversedInventoryCredit,
                    recognizedConsumptionCost: recognizedConsumption.totalCost
                });
            }
            const effectiveConsumedCost = postedEntryCount > 0
                ? this.roundOperationalMoney(recognizedConsumption.totalCost)
                : (cancelledDraftCount > 0 ? this.roundOperationalMoney(recognizedConsumption.totalCost) : 0);
            const nonRestoredCost = this.roundOperationalMoney(effectiveConsumedCost - actualRestoredCost);
            if (nonRestoredCost > 0.001) {
                if (!accounts.cogsId || !accounts.inventoryId) {
                    throw new AppError('HISTORICAL_ACCOUNT_RECONCILIATION_REQUIRED', 409, {
                        orderId,
                        reason: 'missing_historical_cogs_or_inventory_account'
                    });
                }
                const existingAdj = this.db.prepare(`
                    SELECT id FROM journal_entries
                    WHERE source_type = 'POS_VOID_COGS_ADJUSTMENT' AND source_id = ?
                    LIMIT 1
                `).get(orderId);
                if (!existingAdj) {
                    const adjEntry = this.accountingService.createJournalEntry({
                        date: new Date().toISOString(),
                        description: `POS Void Non-Restorable Cost Adjustment ${order.order_number || orderId}`,
                        source_type: 'POS_VOID_COGS_ADJUSTMENT',
                        source_id: orderId,
                        branch_id: order.branch_id ?? null,
                        lines: [
                            {
                                account_id: accounts.cogsId,
                                debit: nonRestoredCost,
                                credit: 0,
                                description: 'Non-restorable cooked/consumed void cost alignment'
                            },
                            {
                                account_id: accounts.inventoryId,
                                debit: 0,
                                credit: nonRestoredCost,
                                description: 'Non-restorable void inventory alignment'
                            }
                        ]
                    });
                    if (accounts.postingPolicy === 'IMMEDIATE') {
                        this.accountingService.postEntry(adjEntry.id!, userId);
                    }
                }
            }
        }

        const posDoc = this.db.prepare(
            "SELECT status FROM documents WHERE document_type_code = 'POS_ORDER' AND source_id = ? LIMIT 1"
        ).get(orderId) as { status?: string } | undefined;
        if (posDoc?.status === 'POSTED') {
            this.documentService.markReversed({
                documentTypeCode: 'POS_ORDER',
                sourceId: orderId,
                reversedBy: userId,
                reversalReason: reason
            });
        } else if (posDoc?.status === 'DRAFT') {
            this.documentService.markCancelled({
                documentTypeCode: 'POS_ORDER',
                sourceId: orderId,
                cancelledBy: userId,
                cancellationReason: reason
            });
        }

        this.kdsService.cancelOpenTicketsForOrder(orderId);

        this.releaseManagedTableForOrder(orderId, userId, releaseNote);
    }

    async voidOrder(
        data: { orderId: string; reason: string; managerUsername?: string; managerPassword?: string; clientOperationUuid?: string },
        userId: number
    ) {
        this.assertUserOrderBranch(userId, data.orderId);
        const order = this.db.prepare(`
            SELECT o.*, COALESCE(o.branch_id, s.branch_id) AS branch_id, s.status AS session_status, s.station_id AS session_station_id
            FROM orders o
            LEFT JOIN pos_sessions s ON s.id = o.session_id
            WHERE o.id = ?
        `).get(data.orderId) as any;
        if (!order) throw new AppError('ORDER_NOT_FOUND', 404);

        const opScope = {
            operationType: 'POS_VOID' as const,
            userId,
            branchId: order.branch_id ?? undefined,
            sessionId: order.session_id ?? undefined,
            stationId: order.session_station_id ?? undefined
        };
        const payloadHash = hashOperationPayload({
            orderId: data.orderId,
            reason: String(data.reason || '').trim()
        });
        const cached = this.operationIdempotency.lookup<any>(opScope, data.clientOperationUuid, payloadHash);
        if (cached.hit) {
            return { ...cached.response, idempotent: true };
        }
        const preCommitEpoch = this.assertTxnDatabaseEpoch();

        if (order.status === 'VOID') {
            throw new AppError('CONFLICT', 409, { reason: 'order_already_voided', orderId: data.orderId });
        }
        if (String(order.delivery_commission_status || '') === 'PAID') {
            throw new AppError('CONFLICT', 409, {
                reason: 'courier_commission_paid',
                message: 'لا يمكن إلغاء الطلب لأن عمولة المندوب المرتبطة به مسددة. يجب تسوية العمولة أولاً.'
            });
        }
        const existingReturn = this.db.prepare(
            'SELECT 1 FROM returns WHERE original_order_id = ? LIMIT 1'
        ).get(data.orderId);
        if (existingReturn) {
            throw new AppError('ORDER_HAS_EXISTING_RETURNS', 409, { orderId: data.orderId });
        }
        const closedPaymentSession = this.db.prepare(`
            SELECT ps.id
            FROM payments p
            JOIN pos_sessions ps ON ps.id = p.session_id
            WHERE p.order_id = ?
              AND p.type IN ('PAYMENT', 'DELIVERY_COLLECTION')
              AND p.status = 'COMPLETED'
              AND ps.status <> 'OPEN'
            LIMIT 1
        `).get(data.orderId) as { id: string } | undefined;
        if (closedPaymentSession) {
            throw new AppError('CONFLICT', 409, {
                reason: 'closed_session_void_blocked',
                message: 'لا يمكن إلغاء طلب مدفوع في جلسة مغلقة من هذا المسار؛ استخدم مسار المرتجع.'
            });
        }

        const printed = this.db.prepare(`
            SELECT 1
            FROM print_jobs
            WHERE payload LIKE ?
            LIMIT 1
        `).get(`%"order_id":"${data.orderId}"%`);
        const isPrinted = Boolean(printed);
        const voidFingerprint = hashOperationPayload({
            orderId: data.orderId,
            totalAmount: Number(order.total_amount || 0),
            paymentStatus: order.payment_status,
            isPrinted
        });

        const { approvedBy, approvalToken } = await this.policyService.validateVoid({
            orderId: data.orderId,
            isPaid: order.payment_status === 'PAID',
            isPrinted,
            reason: data.reason,
            managerUsername: data.managerUsername,
            managerPassword: data.managerPassword,
            userId,
            targetBranchId: order.branch_id ?? null,
            amount: Number(order.total_amount || 0),
            payloadFingerprint: voidFingerprint
        });

        const txn = this.db.transaction(() => {
            assertOperationDatabaseEpoch(preCommitEpoch, getOrCreateDatabaseEpoch());
            const replayedOp = this.operationIdempotency.lookup<any>(opScope, data.clientOperationUuid, payloadHash);
            if (replayedOp.hit) {
                return { ...replayedOp.response, _idempotentReplay: true };
            }

            this.assertUserOrderBranch(userId, data.orderId);
            const freshOrder = this.db.prepare(`
                SELECT o.*, COALESCE(o.branch_id, s.branch_id) AS branch_id
                FROM orders o
                LEFT JOIN pos_sessions s ON s.id = o.session_id
                WHERE o.id = ?
            `).get(data.orderId) as any;
            if (!freshOrder) throw new AppError('ORDER_NOT_FOUND', 404);
            if (freshOrder.status === 'VOID') {
                throw new AppError('CONFLICT', 409, { reason: 'order_already_voided', orderId: data.orderId });
            }
            const freshReturn = this.db.prepare(
                'SELECT 1 FROM returns WHERE original_order_id = ? LIMIT 1'
            ).get(data.orderId);
            if (freshReturn) {
                throw new AppError('ORDER_HAS_EXISTING_RETURNS', 409, { orderId: data.orderId });
            }
            const freshClosedPayment = this.db.prepare(`
                SELECT ps.id
                FROM payments p
                JOIN pos_sessions ps ON ps.id = p.session_id
                WHERE p.order_id = ?
                  AND p.type IN ('PAYMENT', 'DELIVERY_COLLECTION')
                  AND p.status = 'COMPLETED'
                  AND ps.status <> 'OPEN'
                LIMIT 1
            `).get(data.orderId) as { id: string } | undefined;
            if (freshClosedPayment) {
                throw new AppError('CONFLICT', 409, {
                    reason: 'closed_session_void_blocked',
                    message: 'لا يمكن إلغاء طلب مدفوع في جلسة مغلقة من هذا المسار؛ استخدم مسار المرتجع.'
                });
            }

            const freshPrinted = Boolean(this.db.prepare(`
                SELECT 1
                FROM print_jobs
                WHERE payload LIKE ?
                LIMIT 1
            `).get(`%"order_id":"${data.orderId}"%`));
            const freshVoidPolicy = this.policyService.evaluateVoidPolicy({
                isPaid: freshOrder.payment_status === 'PAID',
                isPrinted: freshPrinted,
                reason: data.reason
            });
            const freshFingerprint = hashOperationPayload({
                orderId: data.orderId,
                totalAmount: Number(freshOrder.total_amount || 0),
                paymentStatus: freshOrder.payment_status,
                isPrinted: freshPrinted
            });

            if (freshVoidPolicy.requiresApproval && !approvalToken) {
                throw new AppError('SESSION_STATE_CHANGED', 409, { reason: 'void_reapproval_required' });
            }

            let verifiedApprovedBy = approvedBy;
            if (approvalToken) {
                const validated = this.policyService.assertApprovalStillValid(approvalToken, {
                    action: 'VOID_ORDER',
                    entityType: 'ORDER',
                    entityId: data.orderId,
                    targetBranchId: freshOrder.branch_id ?? null,
                    amount: Number(freshOrder.total_amount || 0),
                    requestedBy: userId,
                    payloadFingerprint: freshFingerprint
                });
                verifiedApprovedBy = validated.managerId;
            }

            this.applyOrderVoidEffects(freshOrder, data.orderId, data.reason, userId, verifiedApprovedBy);

            this.policyService.writeAuditLog({
                userId,
                action: 'POS.ORDER_VOID',
                entityType: 'ORDER',
                entityId: data.orderId,
                reason: data.reason,
                approvedBy: verifiedApprovedBy
            });
            const response = { success: true };
            this.operationIdempotency.save(opScope, data.clientOperationUuid, payloadHash, 'ORDER', data.orderId, response, 2);
            return response;
        });

        const committed = txn();
        if ((committed as any)._idempotentReplay) {
            const { _idempotentReplay, ...clean } = committed as any;
            return { ...clean, idempotent: true };
        }
        this.safeEmitRealtime('order.voided', { orderId: data.orderId, reason: data.reason });

        return committed;
    }

    async reprintReceipt(data: { orderId: string, managerUsername?: string, managerPassword?: string, reason?: string }, userId: number) {
        this.assertUserOrderBranch(userId, data.orderId);
        const preCommitEpoch = this.assertTxnDatabaseEpoch();
        const order = this.db.prepare(`
            SELECT o.reprint_count, o.session_id, COALESCE(o.branch_id, s.branch_id) AS branch_id
            FROM orders o
            LEFT JOIN pos_sessions s ON s.id = o.session_id
            WHERE o.id = ?
        `).get(data.orderId) as any;
        if (!order) throw new AppError('ORDER_NOT_FOUND', 404);

        const { approvedBy, approvalToken } = await this.policyService.validateReprint({
            orderId: data.orderId,
            reprintCount: order.reprint_count || 0,
            managerUsername: data.managerUsername,
            managerPassword: data.managerPassword,
            userId,
            reason: data.reason
        });

        const session = this.db.transaction(() => {
            assertOperationDatabaseEpoch(preCommitEpoch, getOrCreateDatabaseEpoch());
            const freshOrder = this.db.prepare(`
                SELECT o.reprint_count, o.session_id, COALESCE(o.branch_id, s.branch_id) AS branch_id
                FROM orders o
                LEFT JOIN pos_sessions s ON s.id = o.session_id
                WHERE o.id = ?
            `).get(data.orderId) as any;
            if (!freshOrder) throw new AppError('ORDER_NOT_FOUND', 404);
            let verifiedApprovedBy = approvedBy;
            if (approvalToken) {
                const validated = this.policyService.assertApprovalStillValid(approvalToken, {
                    action: 'REPRINT_RECEIPT',
                    entityType: 'ORDER',
                    entityId: data.orderId,
                    targetBranchId: freshOrder.branch_id ?? null,
                    requestedBy: userId
                });
                verifiedApprovedBy = validated.managerId;
            }
            this.db.prepare('UPDATE orders SET reprint_count = reprint_count + 1 WHERE id = ?').run(data.orderId);
            this.policyService.writeAuditLog({
                userId,
                action: 'POS.ORDER_REPRINT',
                entityType: 'ORDER',
                entityId: data.orderId,
                reason: data.reason,
                approvedBy: verifiedApprovedBy
            });
            return this.db.prepare('SELECT branch_id, station_id FROM pos_sessions WHERE id = ?').get(freshOrder.session_id) as any;
        })();

        this.queueOrderPrintJobs(
            data.orderId,
            session?.branch_id || null,
            true,
            ['RECEIPT'],
            session?.station_id || undefined
        );

        return { success: true };
    }

    listReturns(page: number = 1, pageSize: number = 20, sessionId?: string, branchId?: number) {
        const pagination = normalizePagination({ page, pageSize }, { defaultPageSize: 20, maxPageSize: 200 });
        page = pagination.page;
        pageSize = pagination.pageSize;
        const offset = pagination.offset;
        const clauses: string[] = [];
        const params: any[] = [];

        if (sessionId) {
            clauses.push('o.session_id = ?');
            params.push(sessionId);
        }
        if (branchId !== undefined) {
            clauses.push('COALESCE(o.branch_id, s.branch_id) = ?');
            params.push(branchId);
        }
        const whereClause = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';

        const countRow = this.db.prepare(`
            SELECT COUNT(*) as count 
            FROM returns r
            LEFT JOIN orders o ON o.id = r.original_order_id
            LEFT JOIN pos_sessions s ON s.id = o.session_id
            ${whereClause}
        `).get(...params) as { count: number };

        const items = this.db.prepare(`
            SELECT r.id, r.original_order_id, r.reason, r.total_refund, r.created_at,
                   o.order_number, u.username as cashier_name
            FROM returns r
            LEFT JOIN orders o ON o.id = r.original_order_id
            LEFT JOIN pos_sessions s ON s.id = o.session_id
            LEFT JOIN users u ON u.id = r.created_by
            ${whereClause}
            ORDER BY r.created_at DESC
            LIMIT ? OFFSET ?
        `).all(...params, pageSize, offset);

        const total = countRow.count || 0;
        return { items, total, page, pageSize, meta: paginationMeta(total, pagination) };
    }
}
