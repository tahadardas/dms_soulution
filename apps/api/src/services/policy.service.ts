import { Database as DatabaseType } from 'better-sqlite3';
import { getDB } from '../database';
import { SettingsService } from './settingsService';
import bcrypt from 'bcryptjs';
import { PERMISSIONS } from '../config/permissions';
import type { PermissionCode } from '../config/permissions';
import { PermissionService } from './permissionService';
import { CashReconciliationService } from './cashReconciliationService';
import { AccessScopeService } from './accessScopeService';
import { AppError } from '../errors/errorContract';
import { redactAuditDetails } from './audit';

export class PolicyService {
    private db: DatabaseType;
    private settingsService: SettingsService;
    private accessScope: AccessScopeService;

    constructor(db?: DatabaseType) {
        this.db = db || getDB();
        this.settingsService = new SettingsService(this.db);
        this.accessScope = new AccessScopeService(this.db);
    }

    private getSettings() {
        return this.settingsService.getSettings('pos');
    }

    private getInventorySettings() {
        return this.settingsService.getSettings('inventory');
    }

    // --- Approvals & Audits ---

    async requireManagerApproval(
        managerUsername?: string,
        managerPassword?: string,
        action?: string,
        entityType?: string,
        entityId?: string,
        requestedBy?: number,
        reason?: string,
        requiredPermission?: PermissionCode
    ) {
        if (!managerUsername || !managerPassword) {
            throw new Error('Manager approval is required for this action.');
        }

        const manager = this.db.prepare('SELECT * FROM users WHERE username = ?').get(managerUsername) as any;
        if (!manager) {
            throw new Error('بيانات المدير غير صحيحة.');
        }

        const isValid = await bcrypt.compare(managerPassword, manager.password_hash);
        if (!isValid) {
            throw new Error('بيانات المدير غير صحيحة.');
        }

        if (manager.is_active !== undefined && manager.is_active !== null && Number(manager.is_active) === 0) {
            throw new Error('بيانات المدير غير صحيحة.');
        }

        const settings = this.getSettings();
        if (settings.preventSelfApproval !== false && requestedBy && manager.id === requestedBy) {
            throw new Error('لا يمكن للمستخدم الموافقة على عمليته الخاصة.');
        }

        const permissionService = new PermissionService(this.db);
        const approvalPermissions: PermissionCode[] = [PERMISSIONS.MANAGER_APPROVAL];
        if (requiredPermission) approvalPermissions.push(requiredPermission);
        if (!permissionService.hasAnyPermission(manager.id, manager.role_id, approvalPermissions)) {
            throw new Error('هذا المستخدم لا يملك صلاحية الموافقة على هذه العملية.');
        }

        const insert = this.db.prepare(`
            INSERT INTO manager_approvals (action, entity_type, entity_id, requested_by, approved_by, reason)
            VALUES (?, ?, ?, ?, ?, ?)
        `);

        const result = insert.run(action, entityType, entityId, requestedBy, manager.id, reason || null);

        this.writeAuditLog({
            userId: manager.id,
            action: `MANAGER_APPROVAL:${action || 'UNKNOWN'}`,
            entityType: entityType || 'UNKNOWN',
            entityId: entityId,
            reason: reason,
            approvedBy: manager.id
        });

        return { approvalId: result.lastInsertRowid, managerId: manager.id };
    }

    writeAuditLog(input: { userId: number; action: string; entityType: string; entityId?: string; oldValue?: any; newValue?: any; reason?: string; approvedBy?: number; ipAddress?: string; userAgent?: string }) {
        this.db.prepare(`
            INSERT INTO audit_logs (user_id, action, entity_type, entity_id, old_value, new_value, reason, approved_by, ip_address, user_agent)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
            input.userId,
            input.action,
            input.entityType,
            input.entityId || null,
            input.oldValue ? JSON.stringify(redactAuditDetails(input.oldValue)) : null,
            input.newValue ? JSON.stringify(redactAuditDetails(input.newValue)) : null,
            input.reason || null,
            input.approvedBy || null,
            input.ipAddress || null,
            input.userAgent || null
        );
    }

    // --- Session Policies ---

    validateOpenSession(input: { userId: number; openingCash: number; stationId?: string }) {
        if (input.stationId) {
            const existingOwnStation = this.db.prepare(
                "SELECT id FROM pos_sessions WHERE station_id = ? AND user_id = ? AND status = 'OPEN'"
            ).get(input.stationId, input.userId);
            if (existingOwnStation) {
                throw new Error('توجد جلسة مفتوحة بالفعل لهذا المستخدم على المحطة الحالية.');
            }
            const occupiedByOther = this.db.prepare(
                "SELECT id FROM pos_sessions WHERE station_id = ? AND user_id != ? AND status = 'OPEN'"
            ).get(input.stationId, input.userId);
            if (occupiedByOther) {
                throw new AppError('SESSION_OCCUPIED_BY_OTHER_USER', 409);
            }
        } else {
            const existingSession = this.db.prepare(
                "SELECT id FROM pos_sessions WHERE user_id = ? AND status = 'OPEN'"
            ).get(input.userId);
            if (existingSession) {
                throw new Error('لا يمكن فتح جلسة جديدة. توجد جلسة مفتوحة بالفعل لهذا المستخدم.');
            }
        }
        if (input.openingCash < 0) {
            throw new Error('مبلغ الافتتاح يجب أن يكون أكبر من أو يساوي الصفر.');
        }
    }

    calculateExpectedCash(sessionId: string) {
        return new CashReconciliationService(this.db).getSession(sessionId).expectedCash;
    }

    isAdministrator(userId?: number): boolean {
        if (!userId) return false;
        const user = this.db.prepare('SELECT id, role_id, is_active FROM users WHERE id = ?').get(userId) as any;
        if (!user || Number(user.is_active ?? 1) === 0) return false;
        return user.role_id === 'admin';
    }

    evaluateCloseSessionPolicy(input: {
        sessionId: string;
        actualCash: number;
        pendingDeliveryCount: number;
        reason?: string;
        userId: number;
    }): {
        expectedCash: number;
        cashDifference: number;
        requiresCashDifferenceApproval: boolean;
        requiresPendingDeliveryApproval: boolean;
        requiresReason: boolean;
        blockingReason: string | null;
        adminApprover: boolean;
        pendingDeliveryCloseRequiresManager: boolean;
    } {
        const settings = this.getSettings();

        if (input.actualCash == null || !Number.isFinite(input.actualCash) || input.actualCash < 0) {
            throw new Error('يجب إدخال المبلغ الفعلي الموجود في الصندوق ويكون رقماً صحيحاً.');
        }

        const expectedCash = this.calculateExpectedCash(input.sessionId);
        const cashDifference = input.actualCash - expectedCash;
        const absCashDifference = Math.abs(cashDifference);

        const adminApprover = this.isAdministrator(input.userId);
        const requiresReason = absCashDifference > 0.001 && Boolean(settings.requireReasonForCashDifference);
        const managerThreshold = Number(settings.managerRequiredCashDifferenceAmount ?? settings.cashDifferenceToleranceAmount ?? 0);
        const requiresCashDifferenceApproval = !adminApprover
            && Boolean(settings.cashDifferenceRequiresManager)
            && managerThreshold > 0
            && absCashDifference >= managerThreshold;

        const requiresPendingDeliveryApproval = input.pendingDeliveryCount > 0
            && !adminApprover
            && !settings.allowCloseSessionWithPendingDelivery;
        const pendingDeliveryCloseRequiresManager = Boolean(settings.pendingDeliveryCloseRequiresManager);

        let blockingReason: string | null = null;
        if (requiresReason && !String(input.reason || '').trim()) {
            blockingReason = 'يجب إدخال سبب لفرق الصندوق.';
        } else if (requiresPendingDeliveryApproval && !pendingDeliveryCloseRequiresManager) {
            blockingReason = 'لا يمكن إغلاق الجلسة، توجد طلبات توصيل معلقة غير محصلة.';
        }

        return {
            expectedCash,
            cashDifference,
            requiresCashDifferenceApproval,
            requiresPendingDeliveryApproval,
            requiresReason,
            blockingReason,
            adminApprover,
            pendingDeliveryCloseRequiresManager
        };
    }

    async validateCloseSession(input: {
        sessionId: string;
        actualCash: number;
        pendingDeliveryCount: number;
        managerUsername?: string;
        managerPassword?: string;
        reason?: string;
        userId: number;
    }) {
        const policy = this.evaluateCloseSessionPolicy(input);
        let closeApprovedBy: number | undefined;

        if (policy.requiresReason && !String(input.reason || '').trim()) {
            throw new Error('يجب إدخال سبب لفرق الصندوق.');
        }

        if (policy.adminApprover) {
            closeApprovedBy = input.userId;
        }

        if (policy.requiresCashDifferenceApproval) {
            if (!input.managerUsername) {
                throw new Error(`يوجد فرق صندوق بقيمة ${policy.cashDifference}. يتطلب موافقة مدير.`);
            }
            const approval = await this.requireManagerApproval(
                input.managerUsername,
                input.managerPassword,
                'CLOSE_SESSION_CASH_DIFF',
                'POS_SESSION',
                input.sessionId,
                input.userId,
                input.reason,
                PERMISSIONS.POS_SESSION_CLOSE_APPROVE
            );
            closeApprovedBy = approval.managerId;
        }

        if (policy.requiresPendingDeliveryApproval) {
            if (!policy.pendingDeliveryCloseRequiresManager) {
                throw new Error('لا يمكن إغلاق الجلسة، توجد طلبات توصيل معلقة غير محصلة.');
            }
            if (!closeApprovedBy) {
                if (!input.managerUsername) {
                    throw new Error('يوجد طلبات توصيل معلقة. يتطلب موافقة مدير لإغلاق الجلسة.');
                }
                const approval = await this.requireManagerApproval(
                    input.managerUsername,
                    input.managerPassword,
                    'CLOSE_SESSION_PENDING_DELIVERY',
                    'POS_SESSION',
                    input.sessionId,
                    input.userId,
                    input.reason,
                    PERMISSIONS.POS_SESSION_CLOSE_APPROVE
                );
                closeApprovedBy = approval.managerId;
            }
        }

        return {
            expectedCash: policy.expectedCash,
            cashDifference: policy.cashDifference,
            closeApprovedBy,
            requiresApproval: policy.requiresCashDifferenceApproval || policy.requiresPendingDeliveryApproval,
            requiresCashDifferenceApproval: policy.requiresCashDifferenceApproval,
            requiresPendingDeliveryApproval: policy.requiresPendingDeliveryApproval,
            requiresReason: policy.requiresReason,
            adminApprover: policy.adminApprover
        };
    }

    // --- Order & Delivery Policies ---

    validateOrderSave(input: { sessionId: string; itemsCount: number; orderType: string; isPaid: boolean; paymentsTotal: number; orderTotal: number }) {
        const session = this.db.prepare("SELECT id FROM pos_sessions WHERE id = ? AND status = 'OPEN'").get(input.sessionId);
        if (!session) {
            throw new Error('لا يمكن حفظ الطلب. يجب فتح جلسة صندوق أولاً.');
        }
        if (input.itemsCount === 0) {
            throw new Error('لا يمكن حفظ طلب فارغ.');
        }
        if (input.isPaid && Math.abs(input.paymentsTotal - input.orderTotal) > 0.01) {
            throw new Error('مجموع المدفوعات لا يساوي إجمالي الطلب.');
        }
    }

    validateDeliveryCollection(input: { orderId: string; sessionId: string; amount: number; userId?: number }) {
        const session = this.db.prepare("SELECT id, user_id, branch_id, status FROM pos_sessions WHERE id = ? AND status = 'OPEN'").get(input.sessionId) as {
            id: string;
            user_id: number;
            branch_id: number | null;
            status: string;
        } | undefined;
        if (!session) {
            throw new Error('لا يمكن تحصيل الطلب بدون جلسة صندوق مفتوحة.');
        }
        if (!Number.isFinite(input.amount) || input.amount <= 0) {
            throw new Error('مبلغ التحصيل يجب أن يكون أكبر من صفر.');
        }

        const order = this.db.prepare(`
            SELECT o.payment_status, o.order_type, o.status, o.total_amount,
                   COALESCE(o.branch_id, s.branch_id) AS branch_id
            FROM orders o
            LEFT JOIN pos_sessions s ON s.id = o.session_id
            WHERE o.id = ?
        `).get(input.orderId) as any;
        if (!order) throw new Error('الطلب غير موجود.');

        if (input.userId !== undefined) {
            this.accessScope.assertSessionAccess(input.userId, input.sessionId, { requireOpen: true });
        }
        if (order.branch_id !== null && order.branch_id !== undefined && Number(session.branch_id) !== Number(order.branch_id)) {
            throw new AppError('BRANCH_ACCESS_DENIED', 403, {
                sessionBranchId: session.branch_id,
                orderBranchId: order.branch_id
            });
        }

        if (!['DELIVERY', 'PHONE_PICKUP'].includes(order.order_type)) {
            throw new Error('هذا الطلب ليس طلباً معلقاً قابلاً للتحصيل.');
        }
        if (order.status === 'VOID' || order.status === 'RETURNED') {
            throw new Error('لا يمكن تحصيل طلب ملغى أو مرتجع.');
        }
        if (order.payment_status === 'PAID') {
            throw new Error('هذا الطلب تم تحصيله مسبقاً.');
        }
        if (order.status !== 'PENDING_DELIVERY' || order.payment_status !== 'UNPAID') {
            throw new Error('لا يمكن تحصيل طلب غير معلق.');
        }

        const paid = this.db.prepare(`
            SELECT COALESCE(SUM(amount), 0) as total
            FROM payments
            WHERE order_id = ?
              AND status = 'COMPLETED'
              AND type IN ('PAYMENT', 'DELIVERY_COLLECTION')
        `).get(input.orderId) as { total: number };

        const remainingAmount = Number(order.total_amount || 0) - Number(paid?.total || 0);
        const tolerance = 0.001;

        if (remainingAmount <= tolerance) {
            throw new Error('هذا الطلب تم تحصيله مسبقاً.');
        }
        if (input.amount < remainingAmount - tolerance) {
            throw new Error('المبلغ المحصل أقل من المبلغ المطلوب.');
        }
        if (input.amount > remainingAmount + tolerance) {
            throw new Error('المبلغ المحصل أكبر من المبلغ المطلوب.');
        }
    }

    // --- Returns & Voids Policies ---

    evaluateReturnPolicy(input: {
        originalOrderId: string;
        returnTotal: number;
        reason?: string;
        sessionId?: string;
        isCashRefund: boolean;
        userId: number;
    }) {
        const settings = this.getSettings();
        const order = this.db.prepare('SELECT status, payment_status, total_amount, branch_id FROM orders WHERE id = ?')
            .get(input.originalOrderId) as {
                status: string;
                payment_status?: string;
                total_amount: number;
                branch_id: number | null;
            } | undefined;
        if (!order) throw new Error('الطلب الأصلي غير موجود.');
        if (order.status === 'VOID') throw new Error('لا يمكن إرجاع طلب ملغى.');

        if (settings.requireReasonForReturn && !String(input.reason || '').trim()) {
            throw new Error('سبب الإرجاع إلزامي.');
        }

        const returnThreshold = Number(settings.managerRequiredReturnAmount || 0);
        const requiresManagerApproval = returnThreshold > 0 && input.returnTotal >= returnThreshold;

        if (input.isCashRefund) {
            if (!input.sessionId) throw new Error('الاسترداد النقدي يتطلب جلسة صندوق مفتوحة.');
            const { session } = this.accessScope.assertSessionAccess(input.userId, input.sessionId, {
                requireOpen: true,
                action: 'CASH_MOVEMENT'
            });
            if (order.branch_id !== null && order.branch_id !== undefined && Number(session.branch_id) !== Number(order.branch_id)) {
                throw new AppError('BRANCH_ACCESS_DENIED', 403, {
                    sessionBranchId: session.branch_id,
                    orderBranchId: order.branch_id
                });
            }
        }

        return {
            requiresManagerApproval,
            returnThreshold,
            orderBranchId: order.branch_id
        };
    }

    async validateReturn(input: { originalOrderId: string; returnTotal: number; reason?: string; sessionId?: string; isCashRefund: boolean; managerUsername?: string; managerPassword?: string; userId: number }) {
        const policy = this.evaluateReturnPolicy(input);

        let approvedBy: number | undefined;
        if (policy.requiresManagerApproval) {
            if (!input.managerUsername) throw new Error(`إرجاع مبلغ ${input.returnTotal} يتطلب موافقة مدير.`);
            const approval = await this.requireManagerApproval(input.managerUsername, input.managerPassword, 'RETURN_ORDER', 'ORDER', input.originalOrderId, input.userId, input.reason, PERMISSIONS.POS_RETURN_APPROVE);
            approvedBy = approval.managerId;
        }

        return { approvedBy, requiresManagerApproval: policy.requiresManagerApproval };
    }

    async validateVoid(input: { orderId: string; isPaid: boolean; isPrinted: boolean; reason?: string; managerUsername?: string; managerPassword?: string; userId: number }) {
        const settings = this.getSettings();
        const order = this.db.prepare("SELECT status FROM orders WHERE id = ?").get(input.orderId) as any;
        if (!order) throw new Error('الطلب غير موجود.');
        if (order.status === 'VOID') throw new Error('الطلب ملغى مسبقاً.');

        if (settings.requireReasonForVoid && !input.reason) {
            throw new Error('سبب الإلغاء إلزامي.');
        }

        let approvedBy: number | undefined;
        if ((input.isPaid && settings.managerRequiredVoidAfterPayment) || input.isPrinted) {
            if (!input.managerUsername) throw new Error('إلغاء هذا الطلب يتطلب موافقة مدير.');
            const approval = await this.requireManagerApproval(input.managerUsername, input.managerPassword, 'VOID_ORDER', 'ORDER', input.orderId, input.userId, input.reason, PERMISSIONS.POS_ORDER_VOID_APPROVE);
            approvedBy = approval.managerId;
        }

        return { approvedBy };
    }

    // --- Discount Policy ---

    async validateDiscount(input: { discountPercent: number; discountAmount: number; totalAmount: number; managerUsername?: string; managerPassword?: string; userId: number; reason?: string }) {
        const settings = this.getSettings();

        if (input.discountAmount < 0 || input.discountPercent < 0) {
            throw new Error('الخصم يجب أن يكون قيمة موجبة.');
        }
        if (input.discountAmount > input.totalAmount) {
            throw new Error('الخصم لا يمكن أن يتجاوز إجمالي الطلب.');
        }

        let approvedBy: number | undefined;
        let requiresManager = false;

        if (settings.maxCashierDiscountPercent > 0 && input.discountPercent > settings.maxCashierDiscountPercent) requiresManager = true;
        if (settings.maxCashierDiscountAmount > 0 && input.discountAmount > settings.maxCashierDiscountAmount) requiresManager = true;

        if (requiresManager) {
            if (!input.managerUsername) throw new Error('قيمة الخصم تتجاوز صلاحياتك وتتطلب موافقة مدير.');
            const approval = await this.requireManagerApproval(input.managerUsername, input.managerPassword, 'APPLY_DISCOUNT', 'ORDER', undefined, input.userId, input.reason, PERMISSIONS.POS_DISCOUNT_APPROVE);
            approvedBy = approval.managerId;
        }

        return { approvedBy };
    }

    // --- Reprint Policy ---

    async validateReprint(input: { orderId: string; reprintCount: number; managerUsername?: string; managerPassword?: string; userId: number; reason?: string }) {
        const settings = this.getSettings();

        let approvedBy: number | undefined;
        if (input.reprintCount > 0 && settings.managerRequiredReprint) {
            if (!input.managerUsername) throw new Error('إعادة طباعة هذا الإيصال تتطلب موافقة مدير.');
            const approval = await this.requireManagerApproval(input.managerUsername, input.managerPassword, 'REPRINT_RECEIPT', 'ORDER', input.orderId, input.userId, input.reason, PERMISSIONS.POS_REPRINT_APPROVE);
            approvedBy = approval.managerId;
        }

        return { approvedBy };
    }

    // --- Inventory & Accounting ---

    validateInventoryAvailability(items: { productId: number; quantity: number }[], branchId?: number | null) {
        const invSettings = this.getInventorySettings();
        if (invSettings.allowNegativeStock) return;
        if (items.length === 0) return;

        const requestedByProduct = new Map<number, number>();
        for (const item of items) {
            const productId = Number(item.productId);
            const quantity = Number(item.quantity);
            requestedByProduct.set(productId, (requestedByProduct.get(productId) || 0) + quantity);
        }
        const productIds = Array.from(requestedByProduct.keys());
        const placeholders = productIds.map(() => '?').join(', ');
        const rows = this.db.prepare(`
            SELECT
                p.id,
                p.name,
                p.type,
                COALESCE(p.is_active, 1) AS is_active,
                CASE WHEN EXISTS (
                    SELECT 1 FROM recipes r WHERE r.product_id = p.id
                ) THEN 1 ELSE 0 END AS has_recipe,
                COALESCE(SUM(CASE
                    WHEN ? IS NULL OR s.branch_id = ? THEN s.quantity_on_hand
                    ELSE 0
                END), 0) AS quantity
            FROM products p
            LEFT JOIN inventory_stock s ON s.product_id = p.id
            WHERE p.id IN (${placeholders})
            GROUP BY p.id, p.name, p.type
        `).all(branchId ?? null, branchId ?? null, ...productIds) as Array<{
            id: number;
            name: string;
            type: string;
            is_active: number;
            has_recipe: number;
            quantity: number;
        }>;
        const productsById = new Map(rows.map(row => [Number(row.id), row]));

        for (const [productId, requestedQuantity] of requestedByProduct.entries()) {
            const product = productsById.get(productId);
            if (!product) throw new Error(`الصنف رقم ${productId} غير موجود.`);
            if (Number(product.is_active) !== 1) {
                throw new AppError('PRODUCT_INACTIVE', 409, { productId });
            }
            if (String(product.type).toUpperCase() === 'SERVICE' || Number(product.has_recipe) === 1) continue;
            const available = Number(product.quantity || 0);
            if (available < requestedQuantity) {
                throw new Error(`الرصيد غير كافٍ للمنتج "${product.name}". الكمية المتوفرة: ${available}`);
            }
        }
    }

    validateJournalEntry(input: { lines: { debit: number; credit: number }[]; date: string }) {
        let totalDebit = 0;
        let totalCredit = 0;

        if (input.lines.length < 2) {
            throw new Error('يجب أن يحتوي القيد على سطرين على الأقل.');
        }

        for (const line of input.lines) {
            if (line.debit < 0 || line.credit < 0) throw new Error('لا يمكن أن يحتوي القيد مبالغ سالبة.');
            if (line.debit > 0 && line.credit > 0) throw new Error('لا يمكن أن يحتوي السطر الواحد على مبلغ مدين ودائن معاً.');
            totalDebit += line.debit;
            totalCredit += line.credit;
        }

        if (Math.abs(totalDebit - totalCredit) > 0.01) {
            throw new Error('القيد غير متوازن.');
        }
    }
}
