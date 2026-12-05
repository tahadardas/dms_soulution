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

export interface ManagerApprovalToken {
    managerId: number;
    action: string;
    entityType: string;
    entityId?: string;
    targetBranchId: number | null;
    amount: number | null;
    payloadFingerprint?: string | null;
    tokenVersion: number;
    requiredPermission?: PermissionCode;
    reason?: string;
    requestedBy?: number;
}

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

    private resolveTargetBranchId(entityType?: string, entityId?: string, explicitBranchId?: number | null): number | null {
        if (entityType === 'ORDER' && entityId) {
            const row = this.db.prepare(`
                SELECT COALESCE(o.branch_id, s.branch_id) AS branch_id
                FROM orders o
                LEFT JOIN pos_sessions s ON s.id = o.session_id
                WHERE o.id = ?
            `).get(entityId) as { branch_id: number | null } | undefined;
            if (row && row.branch_id !== null && row.branch_id !== undefined) {
                return Number(row.branch_id);
            }
        }
        if (entityType === 'POS_SESSION' && entityId) {
            const row = this.db.prepare(`SELECT branch_id FROM pos_sessions WHERE id = ?`).get(entityId) as { branch_id: number | null } | undefined;
            if (row && row.branch_id !== null && row.branch_id !== undefined) {
                return Number(row.branch_id);
            }
        }
        return explicitBranchId !== undefined ? explicitBranchId : null;
    }

    private assertManagerAuthorizedSync(input: {
        managerId: number;
        requestedBy?: number;
        targetBranchId: number | null;
        requiredPermission?: PermissionCode;
        expectedTokenVersion?: number;
    }) {
        const freshManager = this.db.prepare(`
            SELECT id, username, role_id, branch_id, is_active, COALESCE(token_version, 0) AS token_version
            FROM users
            WHERE id = ?
        `).get(input.managerId) as {
            id: number;
            username: string;
            role_id: string;
            branch_id: number | null;
            is_active: number | null;
            token_version: number;
        } | undefined;

        if (!freshManager || (freshManager.is_active !== undefined && freshManager.is_active !== null && Number(freshManager.is_active) === 0)) {
            throw new Error('بيانات المدير غير صحيحة.');
        }

        if (input.expectedTokenVersion !== undefined && Number(freshManager.token_version) !== Number(input.expectedTokenVersion)) {
            throw new AppError('SESSION_STATE_CHANGED', 409, { reason: 'manager_account_state_changed' });
        }

        const settings = this.getSettings();
        if (settings.preventSelfApproval !== false && input.requestedBy && Number(freshManager.id) === Number(input.requestedBy)) {
            throw new Error('لا يمكن للمستخدم الموافقة على عمليته الخاصة.');
        }

        const permissionService = new PermissionService(this.db);
        const approvalPermissions: PermissionCode[] = [PERMISSIONS.MANAGER_APPROVAL];
        if (input.requiredPermission) approvalPermissions.push(input.requiredPermission);
        if (!permissionService.hasAnyPermission(freshManager.id, freshManager.role_id, approvalPermissions)) {
            throw new Error('هذا المستخدم لا يملك صلاحية الموافقة على هذه العملية.');
        }

        if (freshManager.role_id !== 'admin' && input.targetBranchId !== null && input.targetBranchId !== undefined) {
            if (freshManager.branch_id !== null && freshManager.branch_id !== undefined) {
                if (Number(freshManager.branch_id) !== Number(input.targetBranchId)) {
                    throw new AppError('BRANCH_ACCESS_DENIED', 403, {
                        reason: 'manager_branch_mismatch',
                        managerBranchId: freshManager.branch_id,
                        targetBranchId: input.targetBranchId
                    });
                }
            } else {
                // Single-branch NULL fallback allowed ONLY when strictly one branch exists (delegates to AccessScopeService).
                this.accessScope.resolveRequiredBranch(freshManager.id, input.targetBranchId);
            }
        }

        return freshManager;
    }

    async requireManagerApproval(
        managerUsername?: string,
        managerPassword?: string,
        action?: string,
        entityType?: string,
        entityId?: string,
        requestedBy?: number,
        reason?: string,
        requiredPermission?: PermissionCode,
        options?: { targetBranchId?: number | null; amount?: number | null; payloadFingerprint?: string | null }
    ) {
        if (!managerUsername || !managerPassword) {
            throw new Error('Manager approval is required for this action.');
        }

        const candidate = this.db.prepare('SELECT id, password_hash FROM users WHERE username = ?').get(managerUsername) as { id: number; password_hash: string } | undefined;
        if (!candidate) {
            throw new Error('بيانات المدير غير صحيحة.');
        }

        const isValid = await bcrypt.compare(managerPassword, candidate.password_hash);
        if (!isValid) {
            throw new Error('بيانات المدير غير صحيحة.');
        }

        const resolvedTargetBranchId = this.resolveTargetBranchId(entityType, entityId, options?.targetBranchId ?? null);
        // Re-read fresh manager state and permissions strictly AFTER await bcrypt.compare().
        const freshManager = this.assertManagerAuthorizedSync({
            managerId: candidate.id,
            requestedBy,
            targetBranchId: resolvedTargetBranchId,
            requiredPermission
        });

        const token: ManagerApprovalToken = {
            managerId: freshManager.id,
            action: action || 'UNKNOWN',
            entityType: entityType || 'UNKNOWN',
            entityId,
            targetBranchId: resolvedTargetBranchId,
            amount: options?.amount !== undefined && options?.amount !== null ? Number(options.amount) : null,
            payloadFingerprint: options?.payloadFingerprint ?? null,
            tokenVersion: Number(freshManager.token_version || 0),
            requiredPermission,
            reason,
            requestedBy
        };

        this.writeAuditLog({
            userId: freshManager.id,
            action: `MANAGER_APPROVAL_ATTEMPT:${token.action}`,
            entityType: token.entityType,
            entityId,
            reason,
            newValue: {
                targetBranchId: resolvedTargetBranchId,
                amount: token.amount,
                requestedBy: requestedBy ?? null
            },
            approvedBy: freshManager.id
        });

        return { approvalId: null as number | bigint | null, managerId: freshManager.id, token };
    }

    assertApprovalStillValid(
        token: ManagerApprovalToken,
        expected: {
            action: string;
            entityType: string;
            entityId?: string;
            targetBranchId?: number | null;
            amount?: number | null;
            requestedBy?: number;
            payloadFingerprint?: string | null;
        }
    ): { approvalId: number | bigint; managerId: number } {
        if (token.action !== expected.action || token.entityType !== expected.entityType) {
            throw new AppError('SESSION_STATE_CHANGED', 409, { reason: 'approval_action_mismatch' });
        }
        if ((expected.entityId ?? undefined) !== (token.entityId ?? undefined)) {
            throw new AppError('SESSION_STATE_CHANGED', 409, { reason: 'approval_resource_mismatch' });
        }
        if (expected.requestedBy !== undefined && Number(expected.requestedBy) !== Number(token.requestedBy)) {
            throw new AppError('FORBIDDEN', 403, { reason: 'approval_actor_mismatch' });
        }
        const resolvedBranch = this.resolveTargetBranchId(expected.entityType, expected.entityId, expected.targetBranchId ?? null);
        if (
            (token.targetBranchId !== null || resolvedBranch !== null)
            && Number(token.targetBranchId ?? -1) !== Number(resolvedBranch ?? -1)
        ) {
            throw new AppError('BRANCH_ACCESS_DENIED', 403, { reason: 'approval_branch_changed' });
        }
        const expectedAmount = expected.amount !== undefined && expected.amount !== null ? Number(expected.amount) : null;
        if (token.amount !== null || expectedAmount !== null) {
            if (token.amount === null || expectedAmount === null || Math.abs(Number(token.amount) - expectedAmount) > 0.001) {
                throw new AppError('SESSION_STATE_CHANGED', 409, { reason: 'approval_amount_changed' });
            }
        }
        if (
            (expected.payloadFingerprint !== undefined || (token.payloadFingerprint !== undefined && token.payloadFingerprint !== null))
            && (expected.payloadFingerprint ?? null) !== (token.payloadFingerprint ?? null)
        ) {
            throw new AppError('SESSION_STATE_CHANGED', 409, { reason: 'approval_payload_changed' });
        }

        const freshManager = this.assertManagerAuthorizedSync({
            managerId: token.managerId,
            requestedBy: expected.requestedBy ?? token.requestedBy,
            targetBranchId: resolvedBranch ?? token.targetBranchId,
            requiredPermission: token.requiredPermission,
            expectedTokenVersion: token.tokenVersion
        });

        const insert = this.db.prepare(`
            INSERT INTO manager_approvals (action, entity_type, entity_id, requested_by, approved_by, reason)
            VALUES (?, ?, ?, ?, ?, ?)
        `);
        const result = insert.run(
            expected.action,
            expected.entityType,
            expected.entityId ?? null,
            expected.requestedBy ?? token.requestedBy ?? null,
            freshManager.id,
            token.reason || null
        );

        this.writeAuditLog({
            userId: freshManager.id,
            action: `MANAGER_APPROVAL_EXECUTED:${expected.action}`,
            entityType: expected.entityType,
            entityId: expected.entityId,
            reason: token.reason,
            newValue: {
                targetBranchId: resolvedBranch ?? token.targetBranchId,
                amount: expected.amount ?? token.amount
            },
            approvedBy: freshManager.id
        });

        return { approvalId: result.lastInsertRowid, managerId: freshManager.id };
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
        let approvalToken: ManagerApprovalToken | undefined;

        if (policy.requiresReason && !String(input.reason || '').trim()) {
            throw new Error('يجب إدخال سبب لفرق الصندوق.');
        }

        if (policy.adminApprover) {
            closeApprovedBy = input.userId;
        }

        const sessionBranchId = this.resolveTargetBranchId('POS_SESSION', input.sessionId, null);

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
                PERMISSIONS.POS_SESSION_CLOSE_APPROVE,
                { targetBranchId: sessionBranchId, amount: policy.cashDifference }
            );
            closeApprovedBy = approval.managerId;
            approvalToken = approval.token;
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
                    PERMISSIONS.POS_SESSION_CLOSE_APPROVE,
                    { targetBranchId: sessionBranchId, amount: policy.cashDifference }
                );
                closeApprovedBy = approval.managerId;
                approvalToken = approval.token;
            }
        }

        return {
            expectedCash: policy.expectedCash,
            cashDifference: policy.cashDifference,
            closeApprovedBy,
            approvalToken,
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
        let approvalToken: ManagerApprovalToken | undefined;
        if (policy.requiresManagerApproval) {
            if (!input.managerUsername) throw new Error(`إرجاع مبلغ ${input.returnTotal} يتطلب موافقة مدير.`);
            const approval = await this.requireManagerApproval(
                input.managerUsername,
                input.managerPassword,
                'RETURN_ORDER',
                'ORDER',
                input.originalOrderId,
                input.userId,
                input.reason,
                PERMISSIONS.POS_RETURN_APPROVE,
                { targetBranchId: policy.orderBranchId, amount: input.returnTotal }
            );
            approvedBy = approval.managerId;
            approvalToken = approval.token;
        }

        return { approvedBy, approvalToken, requiresManagerApproval: policy.requiresManagerApproval };
    }

    evaluateVoidPolicy(input: { isPaid: boolean; isPrinted: boolean; reason?: string }) {
        const settings = this.getSettings();
        if (settings.requireReasonForVoid && !input.reason) {
            throw new AppError('VALIDATION_ERROR', 422, { reason: 'void_reason_required' });
        }
        const requiresApproval = Boolean((input.isPaid && settings.managerRequiredVoidAfterPayment) || input.isPrinted);
        return { requiresApproval };
    }

    async validateVoid(input: { orderId: string; isPaid: boolean; isPrinted: boolean; reason?: string; managerUsername?: string; managerPassword?: string; userId: number; targetBranchId?: number | null; amount?: number | null; payloadFingerprint?: string | null }) {
        const order = this.db.prepare(`
            SELECT o.status, COALESCE(o.branch_id, s.branch_id) AS branch_id, o.total_amount
            FROM orders o
            LEFT JOIN pos_sessions s ON s.id = o.session_id
            WHERE o.id = ?
        `).get(input.orderId) as any;
        if (!order) throw new Error('الطلب غير موجود.');
        if (order.status === 'VOID') throw new Error('الطلب ملغى مسبقاً.');

        const { requiresApproval } = this.evaluateVoidPolicy({
            isPaid: input.isPaid,
            isPrinted: input.isPrinted,
            reason: input.reason
        });

        let approvedBy: number | undefined;
        let approvalToken: ManagerApprovalToken | undefined;
        if (requiresApproval) {
            if (!input.managerUsername) throw new Error('إلغاء هذا الطلب يتطلب موافقة مدير.');
            const approval = await this.requireManagerApproval(
                input.managerUsername,
                input.managerPassword,
                'VOID_ORDER',
                'ORDER',
                input.orderId,
                input.userId,
                input.reason,
                PERMISSIONS.POS_ORDER_VOID_APPROVE,
                {
                    targetBranchId: input.targetBranchId ?? order.branch_id ?? null,
                    amount: input.amount ?? Number(order.total_amount || 0),
                    payloadFingerprint: input.payloadFingerprint ?? null
                }
            );
            approvedBy = approval.managerId;
            approvalToken = approval.token;
        }

        return { approvedBy, approvalToken };
    }

    // --- Discount Policy ---

    async validateDiscount(input: { discountPercent: number; discountAmount: number; totalAmount: number; managerUsername?: string; managerPassword?: string; userId: number; reason?: string; targetBranchId?: number | null; orderId?: string; payloadFingerprint?: string | null }) {
        const settings = this.getSettings();

        if (input.discountAmount < 0 || input.discountPercent < 0) {
            throw new Error('الخصم يجب أن يكون قيمة موجبة.');
        }
        if (input.discountAmount > input.totalAmount) {
            throw new Error('الخصم لا يمكن أن يتجاوز إجمالي الطلب.');
        }

        let approvedBy: number | undefined;
        let approvalToken: ManagerApprovalToken | undefined;
        let requiresManager = false;

        if (settings.maxCashierDiscountPercent > 0 && input.discountPercent > settings.maxCashierDiscountPercent) requiresManager = true;
        if (settings.maxCashierDiscountAmount > 0 && input.discountAmount > settings.maxCashierDiscountAmount) requiresManager = true;

        if (requiresManager) {
            if (!input.managerUsername) throw new Error('قيمة الخصم تتجاوز صلاحياتك وتتطلب موافقة مدير.');
            const approval = await this.requireManagerApproval(
                input.managerUsername,
                input.managerPassword,
                'APPLY_DISCOUNT',
                'ORDER',
                input.orderId,
                input.userId,
                input.reason,
                PERMISSIONS.POS_DISCOUNT_APPROVE,
                {
                    targetBranchId: input.targetBranchId ?? null,
                    amount: input.discountAmount,
                    payloadFingerprint: input.payloadFingerprint ?? null
                }
            );
            approvedBy = approval.managerId;
            approvalToken = approval.token;
        }

        return { approvedBy, approvalToken };
    }

    // --- Reprint Policy ---

    async validateReprint(input: { orderId: string; reprintCount: number; managerUsername?: string; managerPassword?: string; userId: number; reason?: string }) {
        const settings = this.getSettings();

        let approvedBy: number | undefined;
        let approvalToken: ManagerApprovalToken | undefined;
        if (input.reprintCount > 0 && settings.managerRequiredReprint) {
            if (!input.managerUsername) throw new Error('إعادة طباعة هذا الإيصال تتطلب موافقة مدير.');
            const approval = await this.requireManagerApproval(
                input.managerUsername,
                input.managerPassword,
                'REPRINT_RECEIPT',
                'ORDER',
                input.orderId,
                input.userId,
                input.reason,
                PERMISSIONS.POS_REPRINT_APPROVE
            );
            approvedBy = approval.managerId;
            approvalToken = approval.token;
        }

        return { approvedBy, approvalToken };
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
