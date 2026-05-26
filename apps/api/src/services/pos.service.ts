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
    items: { productId: number; quantity: number; note?: string }[];
    notes?: string[];
    tableId?: number;
    tableNumber?: string;
    orderType?: 'DINE_IN' | 'TAKEAWAY' | 'DELIVERY';
    paymentMode?: 'PAY_NOW' | 'PAY_LATER';
    paymentMethod?: 'CASH' | 'CARD' | 'TRANSFER' | 'CREDIT';
    deliveryPersonName?: string;
    deliveryPhone?: string;
    deliveryAddress?: string;
    deliveryNotes?: string;
    deliveryCourierId?: number;
    deliveryCourierOneTime?: boolean;
    deliveryCommissionAmount?: number;
    deliveryCommissionType?: 'NONE' | 'FIXED_PER_ORDER' | 'PERCENT_OF_ORDER' | 'MANUAL';
    sourceDocumentType?: string;
    sourceDocumentId?: string;
    printNow?: boolean;
    printTypes?: Array<'RECEIPT' | 'KOT'>;
    discountAmount?: number;
    discountType?: 'PERCENTAGE' | 'FIXED';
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
}

interface CashMovementDTO {
    sessionId: string;
    amount: number;
    reason: string;
    method?: 'CASH';
    managerUsername?: string;
    managerPassword?: string;
}

type PreparedReturnLine = {
    lineId: number;
    productId: number;
    quantity: number;
    unitPrice: number;
    totalPrice: number;
    productCost: number;
    productName: string;
};

type PreparedOrderLine = {
    id: number;
    product_id: number;
    quantity: number;
    unit_price: number;
    product_cost: number;
    product_name: string;
    has_recipe: number;
};

type PreparedReturn = {
    orderLines: PreparedOrderLine[];
    lineItems: PreparedReturnLine[];
    totalRefund: number;
    totalCogs: number;
};

type PaymentMethod = 'CASH' | 'CARD' | 'TRANSFER' | 'CREDIT';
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
    stock_quantity: number;
    min_stock_level?: number | null;
    stock_status: POSProductStockStatus;
    min_stock_warning: boolean;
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
    }

    private trimmedText(value?: string | null): string {
        return String(value || '').trim();
    }

    private validateCreateOrderContract(data: CreateOrderDTO): void {
        const orderType = data.orderType || 'DINE_IN';
        const paymentMode = data.paymentMode || 'PAY_NOW';
        const paymentMethod = data.paymentMethod || 'CASH';

        if (!['DINE_IN', 'TAKEAWAY', 'DELIVERY'].includes(orderType)) {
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
        if (Number(data.discountAmount || 0) < 0) {
            throw new Error('قيمة الخصم لا يمكن أن تكون سالبة.');
        }
        if (Number(data.serviceCharge || 0) < 0) {
            throw new Error('رسم الخدمة لا يمكن أن يكون سالباً.');
        }
        if (Number(data.tipsAmount || 0) < 0) {
            throw new Error('قيمة الإكرامية لا يمكن أن تكون سالبة.');
        }

        const posSettings = this.settingsService.getSettings('pos') || {};
        if (data.orderType === 'DINE_IN' && posSettings.tablesEnabled !== false && !data.tableId && !this.trimmedText(data.tableNumber)) {
            throw new Error('رقم الطاولة مطلوب لطلبات الصالة.');
        }

        if (orderType === 'DELIVERY') {
            if (!this.trimmedText(data.deliveryAddress)) {
                throw new Error('عنوان التوصيل مطلوب لطلبات التوصيل.');
            }
            if (!this.trimmedText(data.deliveryPhone)) {
                throw new Error('رقم هاتف التوصيل مطلوب لطلبات التوصيل.');
            }
            if (!data.deliveryCourierId && !this.trimmedText(data.deliveryPersonName)) {
                throw new Error('اسم مندوب التوصيل أو اختياره من القائمة مطلوب.');
            }
        }
    }

    private toPOSProductDTO(row: any): POSProductDTO {
        const stockQuantity = Number(row.stock_quantity || 0);
        const minStockLevel = row.min_stock_level === null || row.min_stock_level === undefined
            ? null
            : Number(row.min_stock_level);
        const minStockWarning = minStockLevel !== null && stockQuantity <= minStockLevel;
        const stockStatus: POSProductStockStatus = stockQuantity <= 0
            ? 'OUT_OF_STOCK'
            : minStockWarning
                ? 'LOW_STOCK'
                : 'IN_STOCK';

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
            stock_quantity: stockQuantity,
            min_stock_level: minStockLevel,
            stock_status: stockStatus,
            min_stock_warning: minStockWarning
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

    private releaseManagedTableForOrder(orderId: string, userId: number, notes: string): void {
        const session = this.db.prepare(`
            SELECT *
            FROM table_sessions
            WHERE order_id = ? AND status = 'OPEN'
            ORDER BY opened_at DESC
            LIMIT 1
        `).get(orderId) as any;
        if (!session) return;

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
        totalBeforeDiscount: number;
        discountAmount: number;
        taxAmount?: number;
        totalAmount: number;
        journalEntryId?: string | null;
        postedBy?: number | null;
        createdBy?: number | null;
    }): void {
        this.documentService.upsertDocument({
            documentTypeCode: 'POS_ORDER',
            sourceTable: 'orders',
            sourceId: input.orderId,
            documentNumber: input.orderNumber,
            status: input.status,
            branchId: input.branchId,
            currencyCode: 'SYP',
            exchangeRate: 1,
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
        amount: number;
        userId: number;
    }): void {
        this.documentService.upsertDocument({
            documentTypeCode: input.type,
            sourceTable: 'cash_movements',
            sourceId: input.id,
            status: 'POSTED',
            branchId: input.branchId ?? null,
            currencyCode: 'SYP',
            exchangeRate: 1,
            totalBeforeDiscount: input.amount,
            totalAmount: input.amount,
            postedBy: input.userId,
            postedAt: new Date().toISOString(),
            createdBy: input.userId
        });
    }

    openSession(data: OpenSessionDTO) {
        this.policyService.validateOpenSession({ 
            userId: data.userId, 
            openingCash: data.openingCash 
        });

        const id = randomUUID();
        this.db.prepare(`
            INSERT INTO pos_sessions (id, user_id, branch_id, start_time, opening_cash, status, station_id)
            VALUES (?, ?, ?, datetime('now'), ?, 'OPEN', ?)
        `).run(id, data.userId, data.branchId, data.openingCash, data.stationId || null);

        this.policyService.writeAuditLog({
            userId: data.userId,
            action: 'POS.SESSION_OPEN',
            entityType: 'POS_SESSION',
            entityId: id,
            newValue: { openingCash: data.openingCash, stationId: data.stationId }
        });

        return { id, status: 'OPEN' };
    }

    async closeSession(data: CloseSessionDTO) {
        // 1. Get pending delivery count for this session
        const pending = this.db.prepare(`
            SELECT COUNT(*) as count 
            FROM orders 
            WHERE session_id = ? AND status = 'PENDING_DELIVERY'
        `).get(data.sessionId) as { count: number };

        // 2. Validate with policy
        const { expectedCash, cashDifference, closeApprovedBy } = await this.policyService.validateCloseSession({
            sessionId: data.sessionId,
            actualCash: data.closingCash,
            pendingDeliveryCount: pending.count,
            managerUsername: data.managerUsername,
            managerPassword: data.managerPassword,
            reason: data.reason,
            userId: data.userId
        });

        // 3. Update session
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
            expectedCash,
            cashDifference,
            data.reason || null,
            data.notes || null, 
            data.userId,
            closeApprovedBy || null,
            data.sessionId
        );

        if (info.changes === 0) {
            throw new Error('Session not found or already closed');
        }

        // 4. Audit Log
        this.policyService.writeAuditLog({
            userId: data.userId,
            action: 'POS.SESSION_CLOSE',
            entityType: 'POS_SESSION',
            entityId: data.sessionId,
            newValue: { 
                actualCash: data.closingCash, 
                expectedCash, 
                cashDifference,
                reason: data.reason,
                approvedBy: closeApprovedBy
            },
            approvedBy: closeApprovedBy,
            reason: data.reason
        });

        this.queueZReport(data.sessionId);
        return { success: true, expectedCash, cashDifference, approvedBy: closeApprovedBy };
    }

    getActiveSession(userId: number, stationId?: string) {
        let sql = "SELECT id, status, branch_id, start_time FROM pos_sessions WHERE user_id = ? AND status = 'OPEN'";
        const params: any[] = [userId];

        if (stationId) {
            sql += " AND station_id = ?";
            params.push(stationId);
        }

        sql += " ORDER BY start_time DESC LIMIT 1";
        
        return this.db.prepare(sql).get(...params);
    }

    getSessionStats(sessionId: string) {
        const session = this.db.prepare('SELECT opening_cash FROM pos_sessions WHERE id = ?').get(sessionId) as { opening_cash: number } | undefined;

        const sales = this.db.prepare(`
            SELECT COUNT(*) as count, SUM(total_amount) as total, SUM(discount_amount) as total_discounts
            FROM orders
            WHERE session_id = ? AND status != 'VOID'
        `).get(sessionId) as { count: number; total: number; total_discounts: number } | undefined;

        const returns = this.db.prepare(`
            SELECT COUNT(*) as count, SUM(total_refund) as total
            FROM returns r
            JOIN orders o ON o.id = r.original_order_id
            WHERE o.session_id = ?
        `).get(sessionId) as { count: number; total: number } | undefined;

        // Calculate actual cash from payments
        const cashPayments = this.db.prepare(`
            SELECT SUM(p.amount) as total
            FROM payments p
            LEFT JOIN orders o ON o.id = p.order_id
            WHERE COALESCE(p.session_id, o.session_id) = ?
              AND p.method = 'CASH'
              AND p.status = 'COMPLETED'
        `).get(sessionId) as { total: number };

        const cashRefunds = this.db.prepare(`
            SELECT SUM(p.amount) as total
            FROM payments p
            LEFT JOIN orders o ON o.id = p.order_id
            WHERE COALESCE(p.session_id, o.session_id) = ?
              AND p.method = 'CASH'
              AND p.status = 'REFUNDED'
        `).get(sessionId) as { total: number };

        const cashIn = this.db.prepare(`
            SELECT SUM(amount) as total
            FROM cash_movements
            WHERE session_id = ?
              AND type = 'CASH_IN'
              AND status = 'COMPLETED'
        `).get(sessionId) as { total: number };

        const cashOut = this.db.prepare(`
            SELECT SUM(amount) as total
            FROM cash_movements
            WHERE session_id = ?
              AND type = 'CASH_OUT'
              AND status = 'COMPLETED'
        `).get(sessionId) as { total: number };

        const paymentsByMethod = this.db.prepare(`
            SELECT p.method, SUM(p.amount) as total
            FROM payments p
            LEFT JOIN orders o ON o.id = p.order_id
            WHERE COALESCE(p.session_id, o.session_id) = ?
              AND p.status = 'COMPLETED'
            GROUP BY p.method
        `).all(sessionId) as Array<{ method: string; total: number }>;

        const paymentSummary = paymentsByMethod.reduce((summary, row) => {
            summary[String(row.method || '').toLowerCase()] = Number(row.total || 0);
            return summary;
        }, {} as Record<string, number>);

        const pendingDelivery = this.db.prepare(`
            SELECT COUNT(*) as count, SUM(total_amount) as total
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

        const totalSales = sales?.total || 0;
        const totalReturns = returns?.total || 0;
        const totalDiscounts = sales?.total_discounts || 0;
        const netAmount = totalSales - totalReturns;
        
        const openingCash = session?.opening_cash || 0;
        const cashInTotal = cashIn?.total || 0;
        const cashOutTotal = cashOut?.total || 0;
        const netCashFlow = (cashPayments?.total || 0) + cashInTotal - (cashRefunds?.total || 0) - cashOutTotal;
        const expectedCash = openingCash + netCashFlow;

        return {
            totalSales,
            salesCount: sales?.count || 0,
            totalReturns,
            totalDiscounts,
            returnsCount: returns?.count || 0,
            netAmount,
            openingCash,
            cashIn: cashInTotal,
            cashOut: cashOutTotal,
            netCashFlow,
            expectedCash,
            cashPayments: paymentSummary.cash || 0,
            cardPayments: paymentSummary.card || 0,
            transferPayments: paymentSummary.transfer || 0,
            creditPayments: paymentSummary.credit || 0,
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
                returns: totalReturns,
                discounts: totalDiscounts,
                cogs: cogs?.total || 0,
                grossMargin: netAmount - (cogs?.total || 0)
            }
        };
    }

    private async recordCashMovement(type: 'CASH_IN' | 'CASH_OUT', data: CashMovementDTO, userId: number) {
        const amount = Number(data.amount);
        if (!Number.isFinite(amount) || amount <= 0) {
            throw new Error('مبلغ الحركة النقدية يجب أن يكون أكبر من صفر.');
        }
        const reason = String(data.reason || '').trim();
        if (!reason) {
            throw new Error('سبب الحركة النقدية مطلوب.');
        }
        if (data.method && data.method !== 'CASH') {
            throw new Error('Cash In / Cash Out يدعمان النقد فقط.');
        }

        const session = this.db.prepare(`
            SELECT id, branch_id
            FROM pos_sessions
            WHERE id = ? AND status = 'OPEN'
        `).get(data.sessionId) as { id: string; branch_id?: number | null } | undefined;

        if (!session) {
            throw new Error('لا يمكن تسجيل حركة نقدية بدون جلسة صندوق مفتوحة.');
        }

        let approvedBy: number | undefined;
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
                'POS_CASH_OUT_APPROVE'
            );
            approvedBy = approval.managerId;
        }

        const id = randomUUID();
        this.db.prepare(`
            INSERT INTO cash_movements (id, session_id, branch_id, type, method, amount, reason, status, approved_by, created_by)
            VALUES (?, ?, ?, ?, 'CASH', ?, ?, 'COMPLETED', ?, ?)
        `).run(id, data.sessionId, session.branch_id ?? null, type, amount, reason, approvedBy || null, userId);

        this.syncCashMovementDocument({
            id,
            type,
            branchId: session.branch_id ?? null,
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
            approvedBy
        });

        return { id, sessionId: data.sessionId, type, amount, reason, approvedBy: approvedBy || null };
    }

    cashIn(data: CashMovementDTO, userId: number) {
        return this.recordCashMovement('CASH_IN', data, userId);
    }

    cashOut(data: CashMovementDTO, userId: number) {
        return this.recordCashMovement('CASH_OUT', data, userId);
    }

    listAllOpenSessions() {
        const sessions = this.db.prepare(`
            SELECT s.id, s.user_id, u.username as user_name, s.branch_id, b.name as branch_name, 
                   s.start_time, s.opening_cash
            FROM pos_sessions s
            JOIN users u ON u.id = s.user_id
            LEFT JOIN branches b ON b.id = s.branch_id
            WHERE s.status = 'OPEN'
            ORDER BY s.start_time DESC
        `).all() as any[];

        return sessions.map(s => ({
            ...s,
            stats: this.getSessionStats(s.id)
        }));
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
                if (required) throw new Error(`Account not found for code ${code}`);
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

    private recalculateOrderTotal(orderId: string): number {
        const order = this.db.prepare(`
            SELECT discount_amount, service_charge, tips_amount
            FROM orders
            WHERE id = ?
        `).get(orderId) as { discount_amount?: number; service_charge?: number; tips_amount?: number } | undefined;
        if (!order) throw new Error('الطلب غير موجود.');
        const subtotal = this.getOrderSubtotal(orderId);
        const discountAmount = Math.min(Number(order.discount_amount || 0), subtotal);
        const total = subtotal - discountAmount + Number(order.service_charge || 0) + Number(order.tips_amount || 0);
        this.db.prepare('UPDATE orders SET discount_amount = ?, total_amount = ? WHERE id = ?')
            .run(discountAmount, total, orderId);
        return total;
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
        serviceCharge: number;
        tipsAmount: number;
        totalCogs: number;
    }) {
        return [
            { account_id: input.paymentAccountId, debit: input.finalAmount, credit: 0, description: input.paymentDescription },
            ...(input.discountAmount > 0 && accounts.discountsId ? [{ account_id: accounts.discountsId, debit: input.discountAmount, credit: 0, description: 'Sale discount' }] : []),
            { account_id: accounts.salesId!, debit: 0, credit: input.subtotal, description: 'Sales revenue' },
            ...(input.serviceCharge > 0 && accounts.serviceChargeId ? [{ account_id: accounts.serviceChargeId, debit: 0, credit: input.serviceCharge, description: 'Service charge' }] : []),
            ...(input.tipsAmount > 0 && accounts.tipsPayableId ? [{ account_id: accounts.tipsPayableId, debit: 0, credit: input.tipsAmount, description: 'Tips payable' }] : []),
            { account_id: accounts.cogsId!, debit: input.totalCogs, credit: 0, description: 'COGS' },
            { account_id: accounts.inventoryId!, debit: 0, credit: input.totalCogs, description: 'Inventory reduction' }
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
        const lines = this.db.prepare(`
            SELECT id, product_id, quantity
            FROM order_lines
            WHERE order_id = ?
        `).all(order.id) as Array<{ id: number; product_id: number; quantity: number }>;

        let totalCogs = 0;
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
            this.db.prepare('UPDATE order_lines SET cost_at_time = ? WHERE id = ?')
                .run(stockResult.unitCost, line.id);
        }
        return totalCogs;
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

    createOrder(data: CreateOrderDTO, userId: number) {
        if (!data.items || data.items.length === 0) {
            throw new Error('يجب إضافة صنف واحد على الأقل إلى الطلب.');
        }
        this.validateCreateOrderContract(data);

        // Idempotency check: if clientOrderUuid is provided and order exists, return it
        if (data.clientOrderUuid) {
            const existing = this.db.prepare('SELECT id, order_number, total_amount FROM orders WHERE client_order_uuid = ?').get(data.clientOrderUuid) as { id: string; order_number: string; total_amount: number } | undefined;
            if (existing) {
                return {
                    orderId: existing.id,
                    orderNumber: existing.order_number,
                    totalAmount: existing.total_amount,
                    subtotalAmount: existing.total_amount,
                    discountAmount: 0,
                    discountClamped: false,
                    warnings: [],
                    orderType: data.orderType || 'DINE_IN',
                    paymentStatus: 'PAID',
                    deliveryStatus: null,
                    idempotent: true
                };
            }
        }

        const session = this.db.prepare("SELECT id, branch_id, status FROM pos_sessions WHERE id = ?")
            .get(data.sessionId) as { id: string; branch_id?: number | null; status: string } | undefined;
        if (!session) {
            throw new Error('جلسة البيع غير موجودة.');
        }
        if (session.status !== 'OPEN') {
            throw new Error('جلسة البيع غير مفتوحة أو تم إغلاقها.');
        }
        if (session.branch_id === null || session.branch_id === undefined) {
            throw new Error('فرع جلسة البيع مطلوب لإنشاء رقم الطلب.');
        }
        const branchId = Number(session.branch_id);
        if (!Number.isInteger(branchId) || branchId <= 0) {
            throw new Error('فرع جلسة البيع غير صحيح.');
        }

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
            const orderId = randomUUID();
            const orderNumber = this.nextOrderNumber(branchId);

            let totalAmount = 0;
            let totalCogs = 0;
            const warnings: string[] = [];
            const productStmt = this.db.prepare('SELECT id, price, cost, type FROM products WHERE id = ?');
            const inventorySettings = this.settingsService.getSettings('inventory') || {};
            const autoDeduct = inventorySettings.autoDeductStockOnSale !== false;

            // 1. Determine order type and delivery status
            const orderType = data.orderType || 'DINE_IN';
            const isDeliveryPending = orderType === 'DELIVERY' && data.paymentMode === 'PAY_LATER';
            const deliveryAccountingPolicy = this.getDeliveryAccountingPolicy();
            const recognizePendingDeliveryOnOrder = isDeliveryPending && deliveryAccountingPolicy === 'RECOGNIZE_ON_ORDER';
            const shouldDeductInventoryNow = !isDeliveryPending || recognizePendingDeliveryOnOrder;
            const paymentMethod = (isDeliveryPending ? 'CASH' : (data.paymentMethod || 'CASH')) as PaymentMethod;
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

            const orderStatus = isDeliveryPending ? 'PENDING_DELIVERY' : 'COMPLETED';
            const paymentStatus = isDeliveryPending ? 'UNPAID' : 'PAID';
            const deliveryStatus = orderType === 'DELIVERY'
                ? (isDeliveryPending ? 'OUT_FOR_DELIVERY' : 'DELIVERED')
                : null;

            // 1. Create Order
            let deliveryCommissionAmount = 0;
            let deliveryCommissionStatus = 'NOT_APPLICABLE';
            let deliveryCommissionType = data.deliveryCommissionType || 'NONE';

            if (orderType === 'DELIVERY' && (data.deliveryCourierId || data.deliveryPersonName)) {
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
                    client_order_uuid, client_submitted_at
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            `).run(
                orderId, data.sessionId, data.customerId || null, branchId, orderNumber, 
                orderStatus, 0, data.tableNumber || null, paymentMethod, orderType, 
                paymentStatus, deliveryStatus, data.deliveryPersonName || null, 
                data.deliveryPhone || null, data.deliveryAddress || null, 
                data.deliveryNotes || null,
                data.deliveryCourierId || null,
                data.deliveryPersonName || null,
                data.deliveryPhone || null,
                data.deliveryCourierOneTime ? 1 : 0,
                0, // delivery_commission_amount (update later)
                deliveryCommissionType,
                deliveryCommissionStatus,
                data.sourceDocumentType || null,
                data.sourceDocumentId || null,
                data.clientOrderUuid || null,
                data.clientSubmittedAt || null
            );

            const insertLine = this.db.prepare(`
                INSERT INTO order_lines (order_id, product_id, quantity, unit_price, cost_at_time, total_price, notes)
                VALUES (?, ?, ?, ?, ?, ?, ?)
            `);

            for (const item of data.items) {
                if (item.quantity <= 0) {
                    throw new Error('كمية الصنف يجب أن تكون أكبر من صفر.');
                }
                const product = productStmt.get(item.productId) as { id: number; price: number; cost: number; type: string } | undefined;
                if (!product) {
                    throw new Error(`الصنف رقم ${item.productId} غير موجود.`);
                }
                const unitPrice = product.price || 0;
                const lineTotal = unitPrice * item.quantity;
                let lineUnitCost = product.cost || 0;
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
                } else {
                    const stock = this.inventoryService.getStockLevel({ branchId, productId: item.productId });
                    lineUnitCost = stock.averageCost || lineUnitCost;
                    if (shouldDeductInventoryNow) {
                        totalCogs += lineUnitCost * item.quantity;
                    }
                }
                insertLine.run(orderId, item.productId, item.quantity, unitPrice, lineUnitCost, lineTotal, item.note || null);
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

            const serviceCharge = Number(data.serviceCharge || 0);
            const tipsAmount = Number(data.tipsAmount || 0);
            const finalAmount = totalAmount - actualDiscount + serviceCharge + tipsAmount;

            // Update commission based on final total
            if (deliveryCommissionStatus === 'EARNED' && data.deliveryCommissionAmount === undefined) {
                deliveryCommissionAmount = this.deliveryCourierService.calculateCommission({
                    courierId: data.deliveryCourierId,
                    orderTotal: finalAmount,
                    commissionType: data.deliveryCommissionType,
                    commissionValue: undefined // service will fetch it if courierId is provided
                });
            }

            this.db.prepare(`
                UPDATE orders 
                SET total_amount = ?, 
                    discount_amount = ?, 
                    discount_type = ?, 
                    service_charge = ?, 
                    tips_amount = ?,
                    delivery_commission_amount = ?
                WHERE id = ?
            `).run(
                finalAmount, 
                actualDiscount, 
                data.discountType || 'PERCENTAGE', 
                serviceCharge, 
                tipsAmount, 
                deliveryCommissionAmount,
                orderId
            );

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

            // 3. Accounting Entry — skip cash debit for pending delivery
            const accounts = this.getAccountIds();
            if (!isDeliveryPending) {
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
                    lines: [
                        { account_id: paymentAccountId, debit: finalAmount, credit: 0, description: paymentDescription },
                        ...(actualDiscount > 0 && accounts.discountsId ? [{ account_id: accounts.discountsId, debit: actualDiscount, credit: 0, description: 'Sale discount' }] : []),
                        { account_id: accounts.salesId!, debit: 0, credit: totalAmount, description: 'Sales revenue' },
                        ...(serviceCharge > 0 && accounts.serviceChargeId ? [{ account_id: accounts.serviceChargeId, debit: 0, credit: serviceCharge, description: 'Service charge' }] : []),
                        ...(tipsAmount > 0 && accounts.tipsPayableId ? [{ account_id: accounts.tipsPayableId, debit: 0, credit: tipsAmount, description: 'Tips payable' }] : []),
                        { account_id: accounts.cogsId!, debit: totalCogs, credit: 0, description: 'COGS' },
                        { account_id: accounts.inventoryId!, debit: 0, credit: totalCogs, description: 'Inventory reduction' }
                    ].filter(l => l.account_id !== null)
                });
                if (accounts.postingPolicy === 'IMMEDIATE') {
                    this.accountingService.postEntry(entry.id!);
                }
                this.db.prepare('UPDATE orders SET journal_entry_id = ? WHERE id = ?').run(entry.id, orderId);

                // Create payment record
                this.db.prepare(`
                    INSERT INTO payments (id, order_id, session_id, type, method, amount, status, created_by)
                    VALUES (?, ?, ?, 'PAYMENT', ?, ?, 'COMPLETED', ?)
                `).run(randomUUID(), orderId, data.sessionId, paymentMethod, finalAmount, userId);

                this.syncPosOrderDocument({
                    orderId,
                    orderNumber,
                    branchId,
                    status: accounts.postingPolicy === 'IMMEDIATE' ? 'POSTED' : 'DRAFT',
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

            return {
                orderId,
                orderNumber,
                totalAmount: finalAmount,
                subtotalAmount: totalAmount,
                discountAmount: actualDiscount,
                discountClamped: warnings.length > 0,
                warnings,
                orderType,
                paymentStatus,
                deliveryStatus
            };
        });

        const result = txn();

        this.policyService.writeAuditLog({
            userId,
            action: 'POS.ORDER_CREATE',
            entityType: 'ORDER',
            entityId: result.orderId,
            newValue: result
        });
        RealtimeService.emit('order.created', { orderId: result.orderId, orderNumber: result.orderNumber });

        // Removed automatic printing on order save - printing should be explicit via print endpoint
        // if (data.printNow) {
        //     const types = data.printTypes || ['RECEIPT', 'KOT'];
        //     this.queueOrderPrintJobs(result.orderId, session.branch_id ?? null, false, types);
        // }

        return result;
    }

    async submitOrder(data: CreateOrderDTO, userId: number) {
        // Pre-transaction validation for async policies
        let totalRaw = 0;
        for (const item of data.items) {
            const p = this.db.prepare('SELECT price FROM products WHERE id = ?').get(item.productId) as { price: number };
            totalRaw += (p?.price || 0) * item.quantity;
        }

        const couponValidation = data.couponCode
            ? this.discountService.validateCouponForOrder(data.couponCode, totalRaw, data.customerId ?? null)
            : null;
        if (couponValidation) {
            data.discountAmount = couponValidation.discountAmount;
            data.discountType = 'FIXED';
        }

        let actualDiscount = 0;
        if (data.discountAmount) {
            if (data.discountType === 'PERCENTAGE') {
                actualDiscount = totalRaw * (data.discountAmount / 100);
            } else {
                actualDiscount = data.discountAmount;
            }
        }
        if (actualDiscount > totalRaw) {
            actualDiscount = totalRaw;
        }
        
        const discPercent = totalRaw > 0 ? (actualDiscount / totalRaw) * 100 : 0;
        const { approvedBy } = await this.policyService.validateDiscount({
            discountPercent: discPercent,
            discountAmount: actualDiscount,
            totalAmount: totalRaw,
            managerUsername: data.managerUsername,
            managerPassword: data.managerPassword,
            userId,
            reason: data.discountReason
        });
        if (couponValidation?.requiresManagerApproval) {
            await this.policyService.requireManagerApproval(
                data.managerUsername,
                data.managerPassword,
                'POS_COUPON_APPROVAL',
                'COUPON',
                String(couponValidation.couponId),
                userId,
                data.discountReason || 'تطبيق كوبون يتطلب موافقة مدير',
                PERMISSIONS.POS_DISCOUNT_APPROVE
            );
        }

        // Now run the transaction
        const result = this.createOrder(data, userId);
        
        if (approvedBy) {
            this.db.prepare('UPDATE orders SET discount_approved_by = ?, discount_reason = ? WHERE id = ?')
                .run(approvedBy, data.discountReason || null, result.orderId);
        }
        if (couponValidation) {
            const txn = this.db.transaction(() => {
                this.discountService.redeemCoupon(couponValidation.couponId, result.orderId, data.customerId ?? null, userId);
                this.db.prepare('UPDATE orders SET coupon_id = ?, coupon_code = ? WHERE id = ?')
                    .run(couponValidation.couponId, couponValidation.code, result.orderId);
            });
            txn();
        }

        return result;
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

        let totalRefund = 0;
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

            const lineTotal = quantity * line.unit_price;
            const lineCogs = line.has_recipe ? 0 : (line.product_cost || 0) * quantity;
            totalRefund += lineTotal;
            totalCogs += lineCogs;
            lineItems.push({
                lineId: line.id,
                productId: line.product_id,
                quantity,
                unitPrice: line.unit_price,
                totalPrice: lineTotal,
                productCost: line.has_recipe ? 0 : (line.product_cost || 0),
                productName: line.product_name
            });
        }

        if (lineItems.length === 0) {
            throw new Error('Return must include at least one valid line');
        }

        return { orderLines, lineItems, totalRefund, totalCogs };
    }

    async createReturn(data: CreateReturnDTO, userId: number) {
        if (!data.reason || !data.reason.trim()) {
            throw new Error('Return reason is required');
        }
        if (!data.items || data.items.length === 0) {
            throw new Error('Return must include at least one line');
        }

        const order = this.db.prepare(`
            SELECT o.*, s.branch_id
            FROM orders o
            JOIN pos_sessions s ON s.id = o.session_id
            WHERE o.id = ?
        `).get(data.orderId) as any;
        if (!order) {
            throw new Error('Original order not found');
        }

        const previewReturn = this.prepareReturnLines(order.id, data.items);
        const { approvedBy } = await this.policyService.validateReturn({
            originalOrderId: data.orderId,
            returnTotal: previewReturn.totalRefund,
            reason: data.reason,
            sessionId: data.sessionId,
            isCashRefund: true,
            managerUsername: data.managerUsername,
            managerPassword: data.managerPassword,
            userId
        });

        const txn = this.db.transaction(() => {
            const preparedReturn = this.prepareReturnLines(order.id, data.items);
            const returnId = randomUUID();

            const insertReturn = this.db.prepare(`
                INSERT INTO returns (id, original_order_id, reason, total_refund, created_by)
                VALUES (?, ?, ?, ?, ?)
            `);

            const insertReturnLine = this.db.prepare(`
                INSERT INTO return_lines (return_id, order_line_id, quantity, unit_price, total_price)
                VALUES (?, ?, ?, ?, ?)
            `);

            const inventorySettings = this.settingsService.getSettings('inventory') || {};
            const autoDeduct = inventorySettings.autoDeductStockOnSale !== false;

            insertReturn.run(returnId, order.id, data.reason, preparedReturn.totalRefund, userId);
            if (data.sessionId) {
                this.db.prepare(`
                    INSERT INTO payments (id, order_id, session_id, type, method, amount, status, notes, created_by)
                    VALUES (?, ?, ?, 'REFUND', 'CASH', ?, 'REFUNDED', ?, ?)
                `).run(randomUUID(), order.id, data.sessionId, preparedReturn.totalRefund, data.reason, userId);
            }

            for (const line of preparedReturn.lineItems) {
                insertReturnLine.run(returnId, line.lineId, line.quantity, line.unitPrice, line.totalPrice);
                if (autoDeduct) {
                    this.inventoryService.processReturn(
                        line.productId,
                        line.quantity,
                        returnId,
                        order.branch_id ?? null,
                        userId,
                        line.productCost
                    );
                }
            }

            const accounts = this.getAccountIds();
            const returnLines = [
                { account_id: accounts.salesId!, debit: preparedReturn.totalRefund, credit: 0, description: 'Return revenue reversal' },
                { account_id: accounts.cashId!, debit: 0, credit: preparedReturn.totalRefund, description: 'Cash refund' },
                ...(preparedReturn.totalCogs > 0 ? [
                    { account_id: accounts.inventoryId!, debit: preparedReturn.totalCogs, credit: 0, description: 'Inventory restored' },
                    { account_id: accounts.cogsId!, debit: 0, credit: preparedReturn.totalCogs, description: 'COGS reversal' }
                ] : [])
            ];
            const entry = this.accountingService.createJournalEntry({
                date: new Date().toISOString(),
                description: `POS Return ${order.order_number}`,
                source_type: 'POS_RETURNS',
                source_id: returnId,
                branch_id: order.branch_id ?? null,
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
            `).all(order.id) as { order_line_id: number; returned_quantity: number }[];

            const updatedMap = new Map<number, number>();
            updatedReturns.forEach(row => updatedMap.set(row.order_line_id, row.returned_quantity || 0));

            const fullyReturned = preparedReturn.orderLines.every(line => (updatedMap.get(line.id) || 0) >= line.quantity);
            if (fullyReturned) {
                this.db.prepare('UPDATE orders SET status = ? WHERE id = ?').run('RETURNED', order.id);
            }

            return { returnId, totalRefund: preparedReturn.totalRefund };
        });

        return txn();
    }

    getProducts(search: string = '', page: number = 1, pageSize: number = 20, categoryId?: number) {
        const offset = (page - 1) * pageSize;
        const clauses: string[] = ['p.is_active = 1'];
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
                   p.category_id, p.is_active, p.min_stock_level,
                   p.image_url, p.thumbnail_url,
                   c.name as category_name,
                   COALESCE(stock.stock_quantity, p.stock_quantity, 0) as stock_quantity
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
                ORDER BY p.name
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
            ORDER BY p.name
            LIMIT ? OFFSET ?
        `).all(...params, pageSize, offset) as any[];
        return { items: items.map(row => this.toPOSProductDTO(row)), total: countRow.count || 0, page, pageSize };
    }

    private buildOrderPrintPayload(orderId: string) {
        const order = this.db.prepare(`
            SELECT o.*, s.branch_id, b.name as branch_name, u.username as cashier_name
            FROM orders o
            LEFT JOIN pos_sessions s ON s.id = o.session_id
            LEFT JOIN branches b ON b.id = s.branch_id
            LEFT JOIN users u ON u.id = o.collected_by
            WHERE o.id = ?
        `).get(orderId) as any;

        if (!order) return null;

        const lines = this.db.prepare(`
            SELECT ol.quantity, ol.unit_price, ol.total_price as total, ol.notes as line_note, p.name as product_name, p.category_id
            FROM order_lines ol
            JOIN products p ON p.id = ol.product_id
            WHERE ol.order_id = ?
            ORDER BY ol.id
        `).all(orderId) as any[];

        const notes = this.db.prepare(`
            SELECT n.content, n.created_at, u.username as created_by_name
            FROM order_notes n
            LEFT JOIN users u ON u.id = n.created_by
            WHERE n.order_id = ?
            ORDER BY n.created_at ASC, n.id ASC
        `).all(orderId) as any[];

        const itemsText = lines.map(line => {
            const price = (line.unit_price || 0).toFixed(0).padStart(6);
            let text = `${line.quantity} x ${line.product_name.padEnd(20)} ${price}`;
            if (line.line_note) {
                text += `\n  >> ${line.line_note}`;
            }
            return text;
        }).join('\n');

        const notesText = notes.map(n => n.content).join('\n');
        
        const settings = this.settingsService.getSettings('general') || {};
        const restaurantName = settings.restaurantName || 'DMS Restaurant';

        const paymentNotice = (order.order_type === 'DELIVERY' && order.payment_status === 'UNPAID')
            ? 'طلب ديلفري — غير مدفوع\nيتم التحصيل عند التسليم'
            : '';

        const discountAmount = Number(order.discount_amount || 0);
        const serviceCharge = Number(order.service_charge || 0);
        const tipsAmount = Number(order.tips_amount || 0);
        const totalAmount = Number(order.total_amount || 0);
        const subtotalBeforeDiscount = totalAmount + discountAmount;

        return {
            payload: {
                restaurant_name: restaurantName,
                branch_name: order.branch_name || '',
                order_id: order.id,
                order_number: order.order_number,
                created_at: new Date(order.created_at).toLocaleString(),
                cashier: order.cashier_name || 'Staff',
                table_number: order.table_number || 'N/A',
                order_type: order.order_type,
                payment_status: order.payment_status,
                delivery_status: order.delivery_status || '',
                delivery_phone: order.delivery_phone || '',
                delivery_address: order.delivery_address || '',
                items: itemsText,
                notes: notesText,
                subtotal: subtotalBeforeDiscount.toFixed(2),
                discount: discountAmount.toFixed(2),
                service_charge: serviceCharge.toFixed(2),
                tips: tipsAmount.toFixed(2),
                tax: '0.00',
                total: totalAmount.toFixed(2),
                payment_notice: paymentNotice,
                footer_message: 'شكراً لزيارتكم'
            },
            branchId: order.branch_id ?? null,
            categoryIds: Array.from(new Set(lines.map(l => l.category_id).filter(Boolean))) as number[]
        };
    }

    printOrder(orderId: string, types: Array<'RECEIPT' | 'KOT'> = ['RECEIPT']) {
        const order = this.db.prepare(`
            SELECT o.id, s.branch_id
            FROM orders o
            LEFT JOIN pos_sessions s ON s.id = o.session_id
            WHERE o.id = ?
        `).get(orderId) as { id: string; branch_id?: number } | undefined;

        if (!order) throw new Error('Order not found');

        return this.queueOrderPrintJobs(orderId, order.branch_id ?? null, true, types);
    }

    processPrintQueue() {
        return this.printingService.processQueue();
    }

    getPrintJobs(jobIds: string[]) {
        return jobIds.map(id => this.printingService.getJobStatus(id)).filter(Boolean);
    }

    private queueOrderPrintJobs(orderId: string, branchId: number | null, failOnError = false, types: Array<'RECEIPT' | 'KOT'> = ['RECEIPT', 'KOT']) {
        const jobs: { id: string; type: string }[] = [];
        const data = this.buildOrderPrintPayload(orderId);
        if (!data) return jobs;

        const enqueue = () => {
            if (types.includes('KOT')) {
                const jobResult = this.printingService.enqueueJob({
                    type: 'KOT',
                    payload: data.payload,
                    branchId: data.branchId ?? branchId,
                    station: 'KITCHEN',
                    categoryIds: data.categoryIds
                });
                jobs.push({ id: jobResult.id, type: 'KOT' });
            }

            if (types.includes('RECEIPT')) {
                const jobResult = this.printingService.enqueueJob({
                    type: 'RECEIPT',
                    payload: data.payload,
                    branchId: data.branchId ?? branchId,
                    station: 'CASHIER'
                });
                jobs.push({ id: jobResult.id, type: 'RECEIPT' });
            }
        };

        if (failOnError) {
            enqueue();
        } else {
            try {
                enqueue();
            } catch (error) {
                console.warn('Failed to queue print jobs', error);
            }
        }

        return jobs;
    }

    private queueZReport(sessionId: string) {
        try {
            const session = this.db.prepare(`
                SELECT s.*, u.username as user_name, b.name as branch_name
                FROM pos_sessions s
                LEFT JOIN users u ON u.id = s.user_id
                LEFT JOIN branches b ON b.id = s.branch_id
                WHERE s.id = ?
            `).get(sessionId) as any;

            if (!session) return;

            const orders = this.db.prepare(`
                SELECT COUNT(*) as count, SUM(total_amount) as total
                FROM orders
                WHERE session_id = ?
            `).get(sessionId) as { count: number; total: number } | undefined;

            const payload = {
                session_id: session.id,
                start_time: session.start_time,
                end_time: session.end_time,
                orders_count: orders?.count || 0,
                total_sales: (orders?.total || 0).toFixed(2),
                closing_cash: (session.closing_cash || 0).toFixed(2),
                branch_name: session.branch_name || '',
                cashier: session.user_name || ''
            };

            this.printingService.enqueueJob({
                type: 'REPORT',
                payload,
                branchId: session.branch_id ?? null,
                reportName: 'Z_REPORT'
            });
        } catch (error) {
            console.warn('Failed to queue Z report', error);
        }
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

        const enrichedLines = lines.map(line => ({
            ...line,
            returned_quantity: returnedMap.get(line.id) || 0
        }));

        const notes = this.db.prepare('SELECT content, created_at FROM order_notes WHERE order_id = ? ORDER BY created_at ASC').all(orderId);

        return { ...order, lines: enrichedLines, notes };
    }

    listOrders(orderNumber?: string, page: number = 1, pageSize: number = 20, sessionId?: string) {
        const offset = (page - 1) * pageSize;

        if (orderNumber) {
            const order = this.db.prepare('SELECT * FROM orders WHERE order_number = ?').get(orderNumber) as any;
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

            const enrichedLines = lines.map(line => ({
                ...line,
                returned_quantity: returnedMap.get(line.id) || 0
            }));

            return { items: [{ ...order, lines: enrichedLines }], total: 1, page, pageSize };
        }

        let whereClause = '';
        const params: any[] = [];

        if (sessionId) {
            whereClause = 'WHERE session_id = ?';
            params.push(sessionId);
        }

        const countRow = this.db.prepare(`SELECT COUNT(*) as count FROM orders ${whereClause}`).get(...params) as { count: number };
        const items = this.db.prepare(`
            SELECT id, order_number, status, total_amount, discount_amount, discount_type, 
                   order_type, payment_status, delivery_status, delivery_person_name, created_at 
            FROM orders 
            ${whereClause}
            ORDER BY created_at DESC 
            LIMIT ? OFFSET ?
        `).all(...params, pageSize, offset);

        return { items, total: countRow.count || 0, page, pageSize };
    }

    updateLineNote(orderId: string, lineId: number, note: string, userId: number) {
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

    listPendingDeliveryOrders(filters: { branchId?: number; sessionId?: string } = {}) {
        let sql = `
            SELECT o.id, o.order_number, o.created_at, o.total_amount as total,
                   o.payment_status, o.delivery_status,
                   COALESCE(o.delivery_courier_name, o.delivery_person_name) as delivery_person_name,
                   COALESCE(o.delivery_courier_phone, o.delivery_phone) as delivery_phone,
                   o.delivery_address,
                   o.delivery_courier_id,
                   (SELECT COUNT(*) FROM order_lines ol WHERE ol.order_id = o.id) as items_count
            FROM orders o
            LEFT JOIN pos_sessions s ON s.id = o.session_id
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
        const items = this.db.prepare(sql).all(...params);
        return { items, total: items.length };
    }

    async collectDeliveryOrder(orderId: string, payload: { amount: number; paymentMethod?: string; notes?: string; sessionId?: string }, userId: number) {
        // 1. Policy Validation
        this.policyService.validateDeliveryCollection({ 
            orderId, 
            sessionId: payload.sessionId || '', 
            amount: payload.amount 
        });

        const order = this.db.prepare(`
            SELECT o.*, COALESCE(o.branch_id, s.branch_id) as effective_branch_id
            FROM orders o
            LEFT JOIN pos_sessions s ON s.id = o.session_id
            WHERE o.id = ?
        `).get(orderId) as any;
        if (!order) {
            throw new Error('Order not found.');
        }

        const paymentMethod = payload.paymentMethod || 'CASH';
        if (!['CASH', 'CARD', 'TRANSFER'].includes(paymentMethod)) {
            throw new Error('Unsupported payment method.');
        }

        const txn = this.db.transaction(() => {
            // 4. Update order status
            const updateInfo = this.db.prepare(`
                UPDATE orders
                SET status = 'COMPLETED', payment_status = 'PAID', delivery_status = 'DELIVERED', payment_method = ?,
                    collected_at = datetime('now'), collected_by = ?
                WHERE id = ?
                  AND status = 'PENDING_DELIVERY'
                  AND payment_status = 'UNPAID'
            `).run(paymentMethod, userId, orderId);

            if (updateInfo.changes === 0) {
                throw new Error('هذا الطلب تم تحصيله مسبقاً.');
            }

            // 5. Create payment record
            this.db.prepare(`
                INSERT INTO payments (id, order_id, session_id, type, method, amount, status, notes, created_by)
                VALUES (?, ?, ?, 'DELIVERY_COLLECTION', ?, ?, 'COMPLETED', ?, ?)
            `).run(randomUUID(), orderId, payload.sessionId || null, paymentMethod, payload.amount, payload.notes || null, userId);

            // 6. Create accounting entry
            const accounts = this.getAccountIds();
            const paymentAccountId = paymentMethod === 'CASH' ? accounts.cashId! : accounts.bankId!;
            const hasRecognizedRevenue = this.hasSalesRevenueRecognition(orderId, accounts.salesId!);
            const totalCogs = hasRecognizedRevenue ? 0 : this.recognizeDeliveryInventory(order, userId);
            const subtotal = this.getOrderSubtotal(orderId);
            const discountAmount = Number(order.discount_amount || 0);
            const serviceCharge = Number(order.service_charge || 0);
            const tipsAmount = Number(order.tips_amount || 0);
            const effectiveBranchId = Number(order.effective_branch_id ?? order.branch_id ?? 1);
            const lines = hasRecognizedRevenue
                ? [
                    {
                        account_id: paymentAccountId,
                        debit: payload.amount,
                        credit: 0,
                        description: paymentMethod === 'CASH' ? 'Delivery cash collected' : 'Delivery non-cash collected'
                    },
                    {
                        account_id: this.resolveDeliveryReceivableAccountId(order.customer_id, accounts),
                        debit: 0,
                        credit: payload.amount,
                        description: 'Delivery receivable collected'
                    }
                ]
                : this.buildPosSaleJournalLines(accounts, {
                    paymentAccountId,
                    paymentDescription: paymentMethod === 'CASH' ? 'Delivery cash collected' : 'Delivery non-cash collected',
                    finalAmount: Number(order.total_amount || payload.amount),
                    discountAmount,
                    subtotal,
                    serviceCharge,
                    tipsAmount,
                    totalCogs
                });
            const entry = this.accountingService.createJournalEntry({
                date: new Date().toISOString(),
                description: `Delivery Collection ${order.order_number}`,
                source_type: 'POS_DELIVERY_COLLECTION',
                source_id: orderId,
                branch_id: order.effective_branch_id ?? null,
                lines
            });
            if (accounts.postingPolicy === 'IMMEDIATE') {
                this.accountingService.postEntry(entry.id!);
            }
            if (!order.journal_entry_id && !hasRecognizedRevenue) {
                this.db.prepare('UPDATE orders SET journal_entry_id = ? WHERE id = ?').run(entry.id, orderId);
            }
            this.syncPosOrderDocument({
                orderId,
                orderNumber: order.order_number,
                branchId: effectiveBranchId,
                status: accounts.postingPolicy === 'IMMEDIATE' ? 'POSTED' : 'DRAFT',
                totalBeforeDiscount: subtotal,
                discountAmount,
                totalAmount: Number(order.total_amount || payload.amount),
                journalEntryId: order.journal_entry_id || entry.id || null,
                postedBy: accounts.postingPolicy === 'IMMEDIATE' ? userId : null,
                createdBy: userId
            });

            return {
                success: true,
                orderId,
                orderNumber: order.order_number,
                collectedAmount: payload.amount,
                collectedAt: new Date().toISOString()
            };
        });

        const result = txn();

        this.policyService.writeAuditLog({
            userId,
            action: 'POS.DELIVERY_COLLECT',
            entityType: 'ORDER',
            entityId: orderId,
            newValue: { amount: payload.amount, paymentMethod: payload.paymentMethod || 'CASH', sessionId: payload.sessionId }
        });

        return result;
    }

    splitOrder(data: SplitOrderDTO, userId: number) {
        if (!data.lines?.length) throw new Error('يجب اختيار سطر واحد على الأقل لتقسيم الفاتورة.');
        const txn = this.db.transaction(() => {
            const order = this.db.prepare('SELECT * FROM orders WHERE id = ?').get(data.orderId) as any;
            if (!order) throw new Error('الطلب غير موجود.');
            if (order.payment_status === 'PAID') throw new Error('لا يمكن تقسيم فاتورة مدفوعة بالكامل.');
            if (order.status === 'VOID' || order.status === 'RETURNED') throw new Error('حالة الطلب لا تسمح بالتقسيم.');

            const newOrderId = randomUUID();
            const newOrderNumber = this.nextOrderNumber(order.branch_id);
            this.db.prepare(`
                INSERT INTO orders (
                    id, session_id, customer_id, branch_id, order_number, status, total_amount,
                    table_number, payment_method, order_type, payment_status, delivery_status,
                    split_from_order_id
                )
                VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?)
            `).run(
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
                data.orderId
            );

            const selected = new Set<number>();
            for (const item of data.lines) {
                const lineId = Number(item.orderLineId);
                const quantity = Number(item.quantity);
                if (!lineId || quantity <= 0) throw new Error('كمية التقسيم يجب أن تكون أكبر من صفر.');
                if (selected.has(lineId)) throw new Error('لا يمكن تكرار نفس السطر في عملية التقسيم.');
                selected.add(lineId);

                const line = this.db.prepare('SELECT * FROM order_lines WHERE id = ? AND order_id = ?').get(lineId, data.orderId) as any;
                if (!line) throw new Error('سطر الطلب غير موجود.');
                if (quantity - Number(line.quantity) > 0.000001) throw new Error('كمية التقسيم أكبر من كمية السطر.');

                const unitPrice = Number(line.unit_price || 0);
                if (Math.abs(quantity - Number(line.quantity)) < 0.000001) {
                    this.db.prepare('UPDATE order_lines SET order_id = ? WHERE id = ?').run(newOrderId, lineId);
                } else {
                    const remaining = Number(line.quantity) - quantity;
                    this.db.prepare('UPDATE order_lines SET quantity = ?, total_price = ? WHERE id = ?')
                        .run(remaining, remaining * unitPrice, lineId);
                    this.db.prepare(`
                        INSERT INTO order_lines (order_id, product_id, quantity, unit_price, cost_at_time, total_price, notes)
                        VALUES (?, ?, ?, ?, ?, ?, ?)
                    `).run(
                        newOrderId,
                        line.product_id,
                        quantity,
                        unitPrice,
                        Number(line.cost_at_time || 0),
                        quantity * unitPrice,
                        line.notes || null
                    );
                }
            }

            this.recalculateOrderTotal(data.orderId);
            this.recalculateOrderTotal(newOrderId);
            this.kdsService.createTicketsForOrder(newOrderId);

            this.policyService.writeAuditLog({
                userId,
                action: 'POS.ORDER_SPLIT',
                entityType: 'ORDER',
                entityId: data.orderId,
                reason: data.reason,
                newValue: { splitOrderId: newOrderId, lines: data.lines }
            });
            RealtimeService.emit('order.updated', { orderId: data.orderId, operation: 'split', splitOrderId: newOrderId });
            return { orderId: newOrderId, orderNumber: newOrderNumber };
        });
        return txn();
    }

    mergeOrders(data: MergeOrdersDTO, userId: number) {
        if (!data.targetOrderId || !data.sourceOrderIds?.length) throw new Error('يجب تحديد الطلبات المراد دمجها.');
        const txn = this.db.transaction(() => {
            const target = this.db.prepare('SELECT * FROM orders WHERE id = ?').get(data.targetOrderId) as any;
            if (!target) throw new Error('الطلب الرئيسي غير موجود.');
            if (target.payment_status === 'PAID') throw new Error('لا يمكن دمج طلب مدفوع بالكامل.');

            const sourceIds = [...new Set(data.sourceOrderIds.filter(id => id && id !== data.targetOrderId))];
            if (!sourceIds.length) throw new Error('يجب اختيار طلب إضافي واحد على الأقل للدمج.');

            for (const sourceId of sourceIds) {
                const source = this.db.prepare('SELECT * FROM orders WHERE id = ?').get(sourceId) as any;
                if (!source) throw new Error('أحد الطلبات المراد دمجها غير موجود.');
                if (source.branch_id !== target.branch_id) throw new Error('لا يمكن دمج طلبات من فروع مختلفة.');
                if (source.payment_status === 'PAID') throw new Error('لا يمكن دمج طلب مدفوع بالكامل.');
                if (source.status === 'VOID' || source.status === 'RETURNED') throw new Error('حالة أحد الطلبات لا تسمح بالدمج.');

                this.db.prepare('UPDATE order_lines SET order_id = ? WHERE order_id = ?').run(data.targetOrderId, sourceId);
                this.db.prepare(`
                    UPDATE orders
                    SET status = 'VOID', payment_status = 'VOID', total_amount = 0, merged_into_order_id = ?
                    WHERE id = ?
                `).run(data.targetOrderId, sourceId);
                this.kdsService.cancelOpenTicketsForOrder(sourceId);
                this.kdsService.createTicketsForOrder(data.targetOrderId);
            }

            this.recalculateOrderTotal(data.targetOrderId);
            const tableSessions = this.db.prepare(`
                SELECT id, order_id
                FROM table_sessions
                WHERE order_id IN (${sourceIds.map(() => '?').join(',')}, ?)
                  AND status = 'OPEN'
            `).all(...sourceIds, data.targetOrderId) as Array<{ id: string; order_id: string }>;
            const targetSession = tableSessions.find(session => session.order_id === data.targetOrderId);
            if (targetSession && tableSessions.length > 1) {
                const tableService = new TableService(this.db);
                tableService.mergeSessions(tableSessions.map(session => session.id), targetSession.id, userId, data.reason || 'دمج طلبات مطعم');
            }

            this.policyService.writeAuditLog({
                userId,
                action: 'POS.ORDER_MERGE',
                entityType: 'ORDER',
                entityId: data.targetOrderId,
                reason: data.reason,
                newValue: { sourceOrderIds: sourceIds }
            });
            RealtimeService.emit('order.updated', { orderId: data.targetOrderId, operation: 'merge', sourceOrderIds: sourceIds });
            return { orderId: data.targetOrderId, mergedOrderIds: sourceIds };
        });
        return txn();
    }

    transferOrderTable(orderId: string, tableId: number, userId: number, notes?: string | null) {
        const tableService = new TableService(this.db);
        const result = tableService.assignOrderToTable(orderId, tableId, userId, notes || null);
        this.policyService.writeAuditLog({
            userId,
            action: 'POS.ORDER_TRANSFER_TABLE',
            entityType: 'ORDER',
            entityId: orderId,
            newValue: { tableId, sessionId: result.id }
        });
        RealtimeService.emit('order.updated', { orderId, operation: 'transfer-table', tableId });
        return result;
    }

    async voidOrder(data: { orderId: string, reason: string, managerUsername?: string, managerPassword?: string }, userId: number) {
        const order = this.db.prepare(`
            SELECT o.*, s.branch_id
            FROM orders o
            LEFT JOIN pos_sessions s ON s.id = o.session_id
            WHERE o.id = ?
        `).get(data.orderId) as any;
        if (!order) throw new Error('Order not found');

        const printed = this.db.prepare(`
            SELECT 1
            FROM print_jobs
            WHERE payload LIKE ?
            LIMIT 1
        `).get(`%"order_id":"${data.orderId}"%`);
        const isPrinted = Boolean(printed);

        const { approvedBy } = await this.policyService.validateVoid({
            orderId: data.orderId,
            isPaid: order.payment_status === 'PAID',
            isPrinted,
            reason: data.reason,
            managerUsername: data.managerUsername,
            managerPassword: data.managerPassword,
            userId
        });

        const txn = this.db.transaction(() => {
            const lines = this.db.prepare(`
                SELECT product_id, quantity, COALESCE(cost_at_time, 0) as cost_at_time
                FROM order_lines
                WHERE order_id = ?
            `).all(data.orderId) as Array<{ product_id: number; quantity: number; cost_at_time: number }>;

            this.db.prepare(`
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
                WHERE id = ?
            `).run(data.reason, userId, approvedBy || null, data.orderId);

            this.db.prepare("UPDATE payments SET status = 'VOID' WHERE order_id = ?").run(data.orderId);

            if (this.hasInventoryDeduction(data.orderId)) {
                for (const line of lines) {
                    this.inventoryService.processReturn(
                        line.product_id,
                        line.quantity,
                        `VOID-${data.orderId}`,
                        order.branch_id ?? null,
                        userId,
                        line.cost_at_time
                    );
                }
            }

            const entries = this.db.prepare(`
                SELECT id
                FROM journal_entries
                WHERE source_id = ? AND posted = 1
            `).all(data.orderId) as Array<{ id: string }>;
            for (const entry of entries) {
                this.accountingService.reverseEntry(entry.id, userId);
            }

            this.kdsService.cancelOpenTicketsForOrder(data.orderId);

            this.releaseManagedTableForOrder(data.orderId, userId, 'تحرير الطاولة بعد إلغاء الطلب');
        });

        txn();

        this.policyService.writeAuditLog({
            userId,
            action: 'POS.ORDER_VOID',
            entityType: 'ORDER',
            entityId: data.orderId,
            reason: data.reason,
            approvedBy
        });
        RealtimeService.emit('order.voided', { orderId: data.orderId, reason: data.reason });

        return { success: true };
    }

    async reprintReceipt(data: { orderId: string, managerUsername?: string, managerPassword?: string, reason?: string }, userId: number) {
        const order = this.db.prepare('SELECT reprint_count, session_id FROM orders WHERE id = ?').get(data.orderId) as any;
        if (!order) throw new Error('Order not found');

        const { approvedBy } = await this.policyService.validateReprint({
            orderId: data.orderId,
            reprintCount: order.reprint_count || 0,
            managerUsername: data.managerUsername,
            managerPassword: data.managerPassword,
            userId,
            reason: data.reason
        });

        this.db.prepare('UPDATE orders SET reprint_count = reprint_count + 1 WHERE id = ?').run(data.orderId);

        this.policyService.writeAuditLog({
            userId,
            action: 'POS.ORDER_REPRINT',
            entityType: 'ORDER',
            entityId: data.orderId,
            reason: data.reason,
            approvedBy
        });

        const session = this.db.prepare('SELECT branch_id FROM pos_sessions WHERE id = ?').get(order.session_id) as any;
        this.queueOrderPrintJobs(data.orderId, session?.branch_id || null, true, ['RECEIPT']);

        return { success: true };
    }

    listReturns(page: number = 1, pageSize: number = 20, sessionId?: string) {
        const offset = (page - 1) * pageSize;
        let whereClause = '';
        const params: any[] = [];

        if (sessionId) {
            whereClause = 'WHERE o.session_id = ?';
            params.push(sessionId);
        }

        const countRow = this.db.prepare(`
            SELECT COUNT(*) as count 
            FROM returns r
            LEFT JOIN orders o ON o.id = r.original_order_id
            ${whereClause}
        `).get(...params) as { count: number };

        const items = this.db.prepare(`
            SELECT r.id, r.original_order_id, r.reason, r.total_refund, r.created_at,
                   o.order_number, u.username as cashier_name
            FROM returns r
            LEFT JOIN orders o ON o.id = r.original_order_id
            LEFT JOIN users u ON u.id = r.created_by
            ${whereClause}
            ORDER BY r.created_at DESC
            LIMIT ? OFFSET ?
        `).all(...params, pageSize, offset);

        return { items, total: countRow.count || 0, page, pageSize };
    }
}
