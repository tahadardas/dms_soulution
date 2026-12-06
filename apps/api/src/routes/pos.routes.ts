import { FastifyInstance } from 'fastify';
import z from 'zod';
import { CreatePOSOrderSchema } from '@dms/shared';
import { POSService } from '../services/pos.service';
import { getDB } from '../database';
import { authenticate } from '../middleware/auth';
import { requireAnyPermission, requirePermission } from '../middleware/rbac';
import { auditAction } from '../middleware/audit';
import { AuditService } from '../services/audit';
import { PERMISSIONS } from '../config/permissions';
import { parseBody } from './validation';
import { MergePOSOrdersBodySchema, SplitPOSOrderBodySchema } from '@dms/shared';
import { PermissionService } from '../services/permissionService';
import { AccessScopeService } from '../services/accessScopeService';
import { CurrencyService } from '../services/currencyService';
import { AppError, sendAppError } from '../errors/errorContract';
import { assertFinancialRequestIdentity, getOrCreateDatabaseEpoch, isProtectedFinancialMutationRoute } from '../db/databaseEpoch';

const CLOSE_SESSION_ERROR_CODES: Array<[RegExp, string]> = [
    [/فرق الصندوق|سبب لفرق/, 'CASH_DIFFERENCE_REASON_REQUIRED'],
    [/يوجد فرق صندوق/, 'CASH_DIFFERENCE_MANAGER_REQUIRED'],
    [/توصيل معلقة غير محصلة/, 'PENDING_DELIVERY_BLOCKS_CLOSE'],
    [/طلبات توصيل معلقة/, 'PENDING_DELIVERY_MANAGER_REQUIRED'],
    [/Manager approval is required/i, 'MANAGER_APPROVAL_REQUIRED'],
    [/بيانات المدير غير صحيحة/, 'MANAGER_CREDENTIALS_INVALID'],
    [/الموافقة على عمليته الخاصة/, 'MANAGER_SELF_APPROVAL'],
    [/لا يملك صلاحية الموافقة/, 'MANAGER_NOT_AUTHORIZED'],
    [/المبلغ الفعلي/, 'CASH_AMOUNT_INVALID'],
    [/already closed|not found or already/i, 'SESSION_ALREADY_CLOSED']
];

const OPEN_SESSION_ERROR_CODES: Array<[RegExp, string]> = [
    [/جلسة مفتوحة بالفعل/, 'SESSION_ALREADY_OPEN'],
    [/يجب تحديد فرع/, 'USER_BRANCH_REQUIRED'],
    [/فرع آخر/, 'USER_BRANCH_MISMATCH'],
    [/غير موجود أو غير نشط/, 'USER_INACTIVE'],
    [/مبلغ الافتتاح/, 'OPENING_CASH_INVALID']
];

export const classifyOpenSessionError = (message: string): string | null => {
    for (const [pattern, code] of OPEN_SESSION_ERROR_CODES) {
        if (pattern.test(message)) return code;
    }
    return null;
};

export const classifyCloseSessionError = (message: string): string | null => {
    for (const [pattern, code] of CLOSE_SESSION_ERROR_CODES) {
        if (pattern.test(message)) return code;
    }
    return null;
};

const idSchema = z.union([z.string().min(1), z.coerce.number()]);
const optionalNumberSchema = z.preprocess(
    value => value === '' || value === null || value === undefined ? undefined : value,
    z.coerce.number().optional()
);
const nullableNumberSchema = z.preprocess(
    value => value === '' || value === undefined ? undefined : value,
    z.union([z.coerce.number(), z.null()]).optional()
);
const optionalTextSchema = z.preprocess(
    value => value === null ? undefined : value,
    z.string().optional()
);

const OpenSessionBodySchema = z.object({
    userId: optionalNumberSchema,
    branchId: nullableNumberSchema,
    openingCash: z.coerce.number().min(0).default(0),
    stationId: optionalTextSchema
}).strict();

const CloseSessionBodySchema = z.object({
    sessionId: idSchema,
    closingCash: z.coerce.number(),
    notes: optionalTextSchema,
    managerUsername: optionalTextSchema,
    managerPassword: optionalTextSchema,
    reason: optionalTextSchema
}).strict();

const StationStatusQuerySchema = z.object({
    stationId: z.string().trim().min(1).max(200)
}).strict();

const ReturnBodySchema = z.object({
    userId: optionalNumberSchema,
    orderId: idSchema,
    reason: optionalTextSchema,
    items: z.array(z.object({
        orderLineId: z.coerce.number().int().positive(),
        quantity: z.coerce.number().positive()
    }).strict()).min(1).max(200),
    managerUsername: optionalTextSchema,
    managerPassword: optionalTextSchema,
    sessionId: optionalTextSchema,
    clientOperationUuid: z.string().uuid().optional()
}).strict();

const CashMovementBodySchema = z.object({
    sessionId: idSchema,
    amount: z.coerce.number().positive(),
    reason: optionalTextSchema,
    method: z.string().optional().default('CASH'),
    managerUsername: optionalTextSchema,
    managerPassword: optionalTextSchema,
    clientOperationUuid: z.string().uuid().optional()
}).strict();

const OperationTypeEnum = z.enum([
    'POS_ORDER',
    'POS_ADD_ITEMS',
    'POS_CASH_IN',
    'POS_CASH_OUT',
    'POS_RETURN',
    'POS_TABLE_SETTLEMENT',
    'POS_DELIVERY_COLLECTION',
    'POS_DELIVERY_BULK_COLLECTION',
    'POS_ORDER_EDIT',
    'POS_VOID',
    'INVENTORY_ADJUST',
    'INVENTORY_TRANSFER',
    'SALES_INVOICE_CREATE',
    'SALES_INVOICE_POST',
    'PURCHASE_INVOICE_CREATE',
    'PURCHASE_INVOICE_POST'
]);

const OPERATION_REQUIRED_PERMISSIONS: Record<z.infer<typeof OperationTypeEnum>, string[]> = {
    POS_ORDER: [PERMISSIONS.POS_SALE],
    POS_ADD_ITEMS: [PERMISSIONS.POS_SALE],
    POS_TABLE_SETTLEMENT: [PERMISSIONS.POS_SALE],
    POS_CASH_IN: [PERMISSIONS.POS_CASH_IN],
    POS_CASH_OUT: [PERMISSIONS.POS_CASH_OUT],
    POS_RETURN: [PERMISSIONS.POS_RETURN_CREATE, PERMISSIONS.POS_RETURNS],
    POS_DELIVERY_COLLECTION: [PERMISSIONS.POS_DELIVERY_COLLECT],
    POS_DELIVERY_BULK_COLLECTION: [PERMISSIONS.POS_DELIVERY_COLLECT],
    POS_ORDER_EDIT: [PERMISSIONS.POS_SALE],
    POS_VOID: [PERMISSIONS.POS_ORDER_VOID],
    INVENTORY_ADJUST: [PERMISSIONS.INV_ADJUST],
    INVENTORY_TRANSFER: [PERMISSIONS.INV_TRANSFER],
    SALES_INVOICE_CREATE: [PERMISSIONS.INV_SALES_INV],
    SALES_INVOICE_POST: [PERMISSIONS.INV_SALES_INV],
    PURCHASE_INVOICE_CREATE: [PERMISSIONS.INV_PURCHASE],
    PURCHASE_INVOICE_POST: [PERMISSIONS.INV_PURCHASE]
};

const DeliveryCollectionBodySchema = z.object({
    amount: z.coerce.number().positive(),
    paymentMethod: z.string().optional().default('CASH'),
    notes: optionalTextSchema,
    sessionId: optionalTextSchema,
    clientOperationUuid: z.string().uuid().optional()
}).strict();

const BulkDeliveryCollectionBodySchema = z.object({
    orderIds: z.array(idSchema).min(1).max(100),
    expectedTotals: z.array(z.object({
        orderId: idSchema,
        amount: z.coerce.number().positive(),
        currencyCode: z.string().regex(/^[A-Za-z]{3}$/)
    }).strict()).min(1).max(100),
    sessionId: idSchema,
    paymentMethod: z.enum(['CASH', 'CARD', 'TRANSFER']).optional().default('CASH'),
    clientOperationUuid: z.string().uuid()
}).strict();

const ReorderPOSProductBodySchema = z.object({
    productId: z.coerce.number().int().positive(),
    targetProductId: z.coerce.number().int().positive()
}).strict();

const ManagerActionBodySchema = z.object({
    reason: optionalTextSchema,
    managerUsername: optionalTextSchema,
    managerPassword: optionalTextSchema,
    clientOperationUuid: z.string().uuid().optional()
}).strict();

const TransferOrderTableBodySchema = z.object({
    tableId: z.coerce.number().int().positive(),
    notes: optionalTextSchema
}).strict();

const LineNoteBodySchema = z.object({
    note: z.string().optional().nullable()
}).strict();

const PrintOrderBodySchema = z.object({
    types: z.array(z.enum(['RECEIPT', 'KOT'])).optional(),
    processNow: z.coerce.boolean().optional(),
    workstationKey: z.string().trim().min(1).max(200).optional(),
    onlyLineIds: z.array(z.coerce.number().int().positive()).max(50).optional()
}).strict();

export async function posRoutes(fastify: FastifyInstance) {
    const db = getDB();
    const service = new POSService(db);
    const accessScope = new AccessScopeService(db);

    fastify.addHook('onRequest', async (request, reply) => {
        if (isProtectedFinancialMutationRoute(request.method, request.url) && !(request as any).__dmsEpochVerified) {
            try {
                assertFinancialRequestIdentity(request.headers, db);
                (request as any).__dmsEpochVerified = true;
            } catch (err) {
                return sendAppError(reply, err);
            }
        }
    });

    fastify.get('/pos/sessions/all', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.POS_SESSION_VIEW_ALL)]
    }, async (request, reply) => {
        return service.listAllOpenSessions(request.user!.userId);
    });

    fastify.post('/pos/sessions/open', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.POS_SALE), auditAction('POS.OpenSession')]
    }, async (request, reply) => {
        const body = parseBody(OpenSessionBodySchema, request.body, reply);
        if (!body) return;
        const userId = (request as any).user?.userId || body.userId;
        if (!userId) {
            reply.status(400).send({ error: 'User is required to open a session.' });
            return;
        }
        const openingCash = body.openingCash;
        if (Number.isNaN(openingCash)) {
            reply.status(400).send({ error: 'Opening cash must be a number.' });
            return;
        }
        let branchId: number;
        try {
            branchId = accessScope.resolveRequiredBranch(userId, body.branchId);
        } catch (err) {
            return sendAppError(reply, err);
        }
        try {
            const result = service.openSession({
                userId,
                branchId,
                openingCash,
                stationId: body.stationId
            });
            AuditService.log({
                userId,
                action: result.resumed ? 'POS.SESSION_RESUME' : 'POS.SESSION_OPEN',
                branchId: (request as any).user?.branchId,
                details: { sessionId: result.id, openingCash, resumed: result.resumed }
            });
            return result;
        } catch (err: any) {
            const code = classifyOpenSessionError(String(err?.message || ''));
            if (code) return sendAppError(reply, new AppError(code, code === 'SESSION_ALREADY_OPEN' ? 409 : 422));
            return sendAppError(reply, err, 400);
        }
    });

    // The order currency used for pricing, for clients whose preview must round the same way.
    fastify.get('/pos/currency', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.POS_SALE)]
    }, async () => new CurrencyService(db).getConfiguration());

    fastify.get('/pos/sessions/active', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.POS_SALE)]
    }, async (request, reply) => {
        const userId = (request as any).user?.userId;
        if (!userId) {
            reply.status(400).send({ error: 'User is required.' });
            return;
        }
        try {
            accessScope.resolveUserScope(userId);
            const stationId = (request.query as any).stationId;
            const strictStation = (request.query as any).strictStation === 'true' || Boolean(stationId);
            const session = service.getActiveSession(userId, stationId, strictStation);
            return session || null;
        } catch (err) {
            return sendAppError(reply, err);
        }
    });

    fastify.get('/pos/sessions/station-status', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.POS_SALE)]
    }, async (request, reply) => {
        const parsed = StationStatusQuerySchema.safeParse(request.query);
        if (!parsed.success) return sendAppError(reply, parsed.error, 422);
        return service.getStationStatus(request.user!.userId, parsed.data.stationId);
    });

    fastify.post('/pos/sessions/close', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.POS_CLOSE_SESSION), auditAction('POS.CloseSession')]
    }, async (request, reply) => {
        const body = parseBody(CloseSessionBodySchema, request.body, reply);
        if (!body) return;
        const userId = (request as any).user?.userId;
        if (!userId) return sendAppError(reply, new AppError('UNAUTHORIZED', 401));
        try {
            return await service.closeSession({
                sessionId: String(body.sessionId),
                closingCash: body.closingCash,
                notes: body.notes,
                managerUsername: body.managerUsername,
                managerPassword: body.managerPassword,
                reason: body.reason,
                userId
            });
        } catch (err: any) {
            if (err instanceof AppError) return sendAppError(reply, err);
            // The generic error contract strips free-text messages, which hid the real
            // reason a shift could not be closed. Map the known business rules to codes.
            const code = classifyCloseSessionError(String(err?.message || ''));
            if (code) return sendAppError(reply, new AppError(code, 400));
            reply.status(400).send({ error: err.message });
        }
    });

    fastify.post('/pos/orders', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.POS_SALE), auditAction('POS.CreateOrder')]
    }, async (request, reply) => {
        const body = parseBody(CreatePOSOrderSchema, request.body, reply);
        if (!body) return;
        const userId = (request as any).user?.userId;
        if (!userId) {
            reply.status(401).send({ message: 'غير مصرح بتنفيذ العملية.' });
            return;
        }
        if (body.printNow === true) {
            const userRole = String(request.user?.role || '');
            const canPrint = new PermissionService(getDB())
                .hasPermission(userId, userRole, PERMISSIONS.POS_ORDER_PRINT);
            if (!canPrint) {
                reply.status(403).send({ message: 'لا تملك صلاحية طباعة الطلبات.' });
                return;
            }
        }
        try {
            const result = await service.submitOrder({
                ...body,
                sessionId: String(body.sessionId)
            }, userId);
            AuditService.log({
                userId,
                action: 'POS.ORDER_CREATE',
                branchId: (request as any).user?.branchId,
                details: { orderId: result.orderId, orderNumber: result.orderNumber, total: result.totalAmount }
            });
            return result;
        } catch (err: any) {
            if (err instanceof AppError) return sendAppError(reply, err);
            reply.status(400).send({ error: err.message });
        }
    });

    const AddItemsBodySchema = z.object({
        sessionId: z.string().trim().min(1),
        items: z.array(z.object({
            productId: z.coerce.number().int().positive(),
            quantity: z.coerce.number().positive(),
            note: z.string().max(500).optional().nullable(),
            addons: z.array(z.object({
                addonId: z.coerce.number().int().positive(),
                quantity: z.coerce.number().positive()
            }).strict()).max(20).optional()
        }).strict()).min(1).max(50),
        notes: z.array(z.string().trim().min(1).max(1000)).max(20).optional(),
        clientOperationUuid: z.string().uuid().optional()
    }).strict();

    fastify.post('/pos/orders/:orderId/add-items', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.POS_SALE), auditAction('POS.AddItems')]
    }, async (request, reply) => {
        const { orderId } = request.params as { orderId: string };
        const body = parseBody(AddItemsBodySchema, request.body, reply);
        if (!body) return;
        const userId = (request as any).user?.userId;
        if (!userId) {
            reply.status(401).send({ message: 'غير مصرح بتنفيذ العملية.' });
            return;
        }
        try {
            return service.addItemsToCheck(orderId, body.items as any, userId, {
                clientOperationUuid: body.clientOperationUuid,
                notes: body.notes,
                sessionId: body.sessionId
            });
        } catch (err: any) {
            if (err instanceof AppError) return sendAppError(reply, err);
            reply.status(400).send({ error: err.message });
        }
    });

    const assertOperationLookupPermission = (userId: number, roleId: string, opType: z.infer<typeof OperationTypeEnum>) => {
        const requiredPerms = OPERATION_REQUIRED_PERMISSIONS[opType];
        const allowed = new PermissionService(db).hasAnyPermission(userId, roleId, requiredPerms);
        if (!allowed) {
            throw new AppError('FORBIDDEN', 403, { operationType: opType });
        }
    };

    fastify.get('/operations/:operationType/:operationId', {
        preHandler: [authenticate]
    }, async (request, reply) => {
        try {
            const parsedType = OperationTypeEnum.safeParse((request.params as any)?.operationType);
            if (!parsedType.success) {
                throw new AppError('VALIDATION_ERROR', 422, { reason: 'invalid_operation_type' });
            }
            const { operationId } = request.params as { operationId: string };
            assertOperationLookupPermission(request.user!.userId, request.user!.role, parsedType.data);
            const status = service.getOperationStatusForActor(operationId, request.user!.userId, parsedType.data);
            // Identity of the answering database, so clients can bind reconciliation evidence to it.
            const identity = db.prepare(
                'SELECT installation_id FROM server_identity WHERE singleton_id = 1'
            ).get() as { installation_id?: string } | undefined;
            return {
                ...status,
                operationId,
                installationId: identity?.installation_id ?? null,
                databaseEpoch: getOrCreateDatabaseEpoch()
            };
        } catch (err) {
            return sendAppError(reply, err);
        }
    });

    fastify.get('/pos/operations/:clientOperationUuid', {
        preHandler: [authenticate]
    }, async (request, reply) => {
        try {
            const { clientOperationUuid } = request.params as { clientOperationUuid: string };
            const query = request.query as { operationType?: string };
            const parsedType = OperationTypeEnum.safeParse(query.operationType);
            if (!parsedType.success) {
                throw new AppError('VALIDATION_ERROR', 422, { reason: 'operation_type_required' });
            }
            assertOperationLookupPermission(request.user!.userId, request.user!.role, parsedType.data);
            const lookup = service.getOperationStatusForActor(
                clientOperationUuid,
                request.user!.userId,
                parsedType.data
            );
            if (!lookup.found) {
                return reply.status(404).send({ found: false, status: 'NOT_FOUND', operationType: parsedType.data, clientOperationUuid });
            }
            return lookup;
        } catch (err) {
            return sendAppError(reply, err);
        }
    });

    const EditOrderBodySchema = z.object({
        items: z.array(z.object({
            productId: z.coerce.number().int().positive(),
            quantity: z.coerce.number().positive(),
            note: z.string().max(500).optional().nullable(),
            addons: z.array(z.object({
                addonId: z.coerce.number().int().positive(),
                quantity: z.coerce.number().positive()
            }).strict()).max(20).optional(),
            // The order line this item continues (keeps its original prices); null marks a new line.
            originalLineId: z.coerce.number().int().positive().nullable().optional()
        }).strict()).min(1).max(50),
        printNow: z.boolean().optional(),
        printTypes: z.array(z.enum(['RECEIPT', 'KOT'])).min(1).max(2).optional(),
        // Receipt and kitchen are decided independently; the client answers the ASK question for the receipt.
        receiptIntent: z.enum(['PRINT', 'NONE', 'DEFAULT']).optional(),
        kitchenIntent: z.enum(['PRINT', 'NONE', 'DEFAULT']).optional(),
        clientOperationUuid: z.string().uuid().optional(),
        expectedTotalAmount: z.coerce.number().nonnegative().optional(),
        expectedPaymentStatus: z.enum(['PAID', 'UNPAID']).optional(),
        deliveryCommissionAmount: z.coerce.number().nonnegative().optional(),
        // Only used in this request to authorise a discount above the cashier's limit; never stored.
        managerUsername: z.string().min(1).max(100).optional(),
        managerPassword: z.string().min(1).max(200).optional()
    }).strict();

    // Corrects an order's items; allowed only during the first 20 minutes after creation.
    fastify.post('/pos/orders/:orderId/edit', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.POS_SALE), auditAction('POS.EditOrder')]
    }, async (request, reply) => {
        const { orderId } = request.params as { orderId: string };
        const body = parseBody(EditOrderBodySchema, request.body, reply);
        if (!body) return;
        const userId = (request as any).user?.userId;
        if (!userId) {
            reply.status(401).send({ message: 'غير مصرح بتنفيذ العملية.' });
            return;
        }
        const editInput = {
            items: body.items as any,
            printNow: body.printNow,
            printTypes: body.printTypes,
            receiptIntent: body.receiptIntent,
            kitchenIntent: body.kitchenIntent,
            clientOperationUuid: body.clientOperationUuid,
            expectedTotalAmount: body.expectedTotalAmount,
            expectedPaymentStatus: body.expectedPaymentStatus,
            deliveryCommissionAmount: body.deliveryCommissionAmount
        };
        try {
            try {
                return service.editOrder(orderId, editInput, userId);
            } catch (err: any) {
                const details = (err as any)?.details;
                if (
                    err instanceof AppError
                    && err.message === 'MANAGER_APPROVAL_REQUIRED'
                    && details?.reason === 'edit_discount_exceeds_authority'
                    && body.managerUsername
                    && body.managerPassword
                ) {
                    // The first run rolled back completely; verify the manager, then re-run bound to that approval.
                    const approval = await service.authorizeEditDiscount(orderId, details, body, userId);
                    return service.editOrder(orderId, editInput, userId, approval);
                }
                throw err;
            }
        } catch (err: any) {
            if (err instanceof AppError) return sendAppError(reply, err);
            reply.status(400).send({ error: err.message });
        }
    });

    const SettleBodySchema = z.object({
        paymentMethod: z.enum(['CASH', 'CARD', 'TRANSFER', 'CREDIT']),
        amount: z.coerce.number().positive().optional(),
        sessionId: z.string().min(1).optional(),
        customerId: z.coerce.number().int().positive().optional(),
        notes: optionalTextSchema,
        clientOperationUuid: z.string().uuid().optional()
    }).strict();

    fastify.post('/pos/orders/:orderId/settle', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.POS_SALE), auditAction('POS.SettleOrder')]
    }, async (request, reply) => {
        const { orderId } = request.params as { orderId: string };
        const body = parseBody(SettleBodySchema, request.body, reply);
        if (!body) return;
        const userId = (request as any).user?.userId;
        if (!userId) {
            reply.status(401).send({ message: 'غير مصرح بتنفيذ العملية.' });
            return;
        }
        try {
            return await service.settleTableCheck({
                orderId,
                paymentMethod: body.paymentMethod,
                amount: body.amount,
                sessionId: body.sessionId,
                customerId: body.customerId,
                notes: body.notes,
                clientOperationUuid: body.clientOperationUuid
            }, userId);
        } catch (err: any) {
            if (err instanceof AppError) return sendAppError(reply, err);
            reply.status(400).send({ error: err.message });
        }
    });

    fastify.post('/pos/orders/:orderId/split', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.POS_ORDER_SPLIT), auditAction('POS.SplitOrder')]
    }, async (request, reply) => {
        const { orderId } = request.params as { orderId: string };
        const body = parseBody(SplitPOSOrderBodySchema, request.body, reply);
        if (!body) return;
        const userId = (request as any).user?.userId;
        if (!userId) return reply.status(401).send({ error: 'غير مصرح بتنفيذ العملية.' });
        try {
            return service.splitOrder({ orderId, lines: body.lines, reason: body.reason }, userId);
        } catch (err: any) {
            if (err instanceof AppError) return sendAppError(reply, err);
            reply.status(400).send({ error: err.message });
        }
    });

    fastify.post('/pos/orders/merge', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.POS_ORDER_MERGE), auditAction('POS.MergeOrders')]
    }, async (request, reply) => {
        const body = parseBody(MergePOSOrdersBodySchema, request.body, reply);
        if (!body) return;
        const userId = (request as any).user?.userId;
        if (!userId) return reply.status(401).send({ error: 'غير مصرح بتنفيذ العملية.' });
        try {
            return service.mergeOrders(body, userId);
        } catch (err: any) {
            if (err instanceof AppError) return sendAppError(reply, err);
            reply.status(400).send({ error: err.message });
        }
    });

    fastify.post('/pos/orders/:orderId/transfer-table', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.POS_ORDER_TRANSFER_TABLE), auditAction('POS.TransferOrderTable')]
    }, async (request, reply) => {
        const { orderId } = request.params as { orderId: string };
        const body = parseBody(TransferOrderTableBodySchema, request.body, reply);
        if (!body) return;
        const userId = (request as any).user?.userId;
        if (!userId) return reply.status(401).send({ error: 'غير مصرح بتنفيذ العملية.' });
        try {
            return service.transferOrderTable(orderId, body.tableId, userId, body.notes);
        } catch (err: any) {
            if (err instanceof AppError) return sendAppError(reply, err);
            reply.status(400).send({ error: err.message });
        }
    });

    fastify.post('/pos/returns', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.POS_RETURN_CREATE), auditAction('POS.Return')]
    }, async (request, reply) => {
        const body = parseBody(ReturnBodySchema, request.body, reply);
        if (!body) return;
        const userId = (request as any).user?.userId || body.userId;
        try {
            const result = await service.createReturn({
                ...body,
                orderId: String(body.orderId),
                reason: body.reason || ''
            }, userId);
            AuditService.log({
                userId,
                action: 'POS.RETURN_CREATE',
                branchId: (request as any).user?.branchId,
                details: { returnId: result.returnId, totalRefund: result.totalRefund, reason: body.reason }
            });
            return result;
        } catch (err: any) {
            if (err instanceof AppError) return sendAppError(reply, err);
            reply.status(400).send({ error: err.message });
        }
    });

    fastify.get('/pos/returns', {
        preHandler: [authenticate, requireAnyPermission([PERMISSIONS.POS_RETURN_CREATE, PERMISSIONS.POS_RETURNS])]
    }, async (request, reply) => {
        try {
            const query = request.query as any;
            const page = Number(query.page || 1);
            const pageSize = Number(query.pageSize || 20);
            const branchId = accessScope.resolveBranch(request.user!.userId, query.branchId);
            if (query.sessionId) {
                accessScope.assertSessionAccess(request.user!.userId, String(query.sessionId), { allowViewAllPermission: true });
            }
            return service.listReturns(page, pageSize, query.sessionId, branchId);
        } catch (err) {
            return sendAppError(reply, err);
        }
    });

    fastify.get('/pos/sessions/:sessionId/stats', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.POS_SALE)]
    }, async (request, reply) => {
        try {
            const { sessionId } = request.params as any;
            return service.getSessionStats(sessionId, request.user!.userId);
        } catch (err) {
            return sendAppError(reply, err);
        }
    });

    fastify.post('/pos/cash-in', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.POS_CASH_IN), auditAction('POS.CashIn')]
    }, async (request, reply) => {
        const body = parseBody(CashMovementBodySchema, request.body, reply);
        if (!body) return;
        const userId = (request as any).user?.userId;
        if (!userId) {
            reply.status(400).send({ error: 'User is required.' });
            return;
        }
        try {
            return await service.cashIn({
                sessionId: String(body.sessionId),
                amount: body.amount,
                reason: body.reason || '',
                method: 'CASH',
                clientOperationUuid: body.clientOperationUuid
            }, userId);
        } catch (err: any) {
            if (err instanceof AppError) return sendAppError(reply, err);
            reply.status(400).send({ error: err.message });
        }
    });

    fastify.post('/pos/cash-out', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.POS_CASH_OUT), auditAction('POS.CashOut')]
    }, async (request, reply) => {
        const body = parseBody(CashMovementBodySchema, request.body, reply);
        if (!body) return;
        const userId = (request as any).user?.userId;
        if (!userId) {
            reply.status(400).send({ error: 'User is required.' });
            return;
        }
        try {
            return await service.cashOut({
                sessionId: String(body.sessionId),
                amount: body.amount,
                reason: body.reason || '',
                method: 'CASH',
                managerUsername: body.managerUsername,
                managerPassword: body.managerPassword,
                clientOperationUuid: body.clientOperationUuid
            }, userId);
        } catch (err: any) {
            if (err instanceof AppError) return sendAppError(reply, err);
            reply.status(400).send({ error: err.message });
        }
    });

    fastify.get('/pos/products', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.POS_SALE)]
    }, async (request, reply) => {
        const query = request.query as any;
        const page = Number(query.page || 1);
        const pageSize = Number(query.pageSize || 20);
        const categoryId = query.categoryId ? Number(query.categoryId) : undefined;
        return service.getProducts(query.search || query.q || '', page, pageSize, categoryId);
    });

    fastify.get('/pos/categories', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.POS_SALE)]
    }, async () => {
        return { items: service.getCategories() };
    });

    fastify.put('/pos/products/order', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.PRD_EDIT), auditAction('POS.ReorderProducts')]
    }, async (request, reply) => {
        const body = parseBody(ReorderPOSProductBodySchema, request.body, reply);
        if (!body) return;
        try {
            return service.reorderProduct(body.productId, body.targetProductId, request.user?.userId);
        } catch (error: any) {
            return reply.code(400).send({ error: error.message });
        }
    });

    fastify.get('/pos/orders/:orderId', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.POS_SALE)]
    }, async (request, reply) => {
        const { orderId } = request.params as { orderId: string };
        try {
            accessScope.assertOrderAccess(request.user!.userId, orderId);
            const order = service.getOrder(orderId);
            if (!order) return reply.status(404).send({ error: 'Order not found' });
            return order;
        } catch (err) {
            return sendAppError(reply, err);
        }
    });

    fastify.get('/pos/orders', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.POS_SALE)]
    }, async (request, reply) => {
        try {
            const query = request.query as any;
            const page = Number(query.page || 1);
            const pageSize = Number(query.pageSize || 20);
            const branchId = accessScope.resolveBranch(request.user!.userId, query.branchId);
            return service.listOrders(query.orderNumber, page, pageSize, query.sessionId, branchId);
        } catch (err) {
            return sendAppError(reply, err);
        }
    });

    fastify.patch('/pos/orders/:orderId/lines/:lineId/note', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.POS_SALE), auditAction('POS.UpdateLineNote')]
    }, async (request, reply) => {
        const params = request.params as { orderId: string; lineId: string };
        const body = parseBody(LineNoteBodySchema, request.body, reply);
        if (!body) return;
        const userId = (request as any).user?.userId;

        const orderId = params.orderId;
        const lineId = Number(params.lineId);

        if (!orderId || Number.isNaN(lineId)) {
            reply.status(400).send({ error: 'Invalid order or line ID' });
            return;
        }

        try {
            const result = service.updateLineNote(orderId, lineId, body.note || '', userId);
            AuditService.log({
                userId,
                action: 'POS.ORDER_LINE_NOTE_EDITED',
                branchId: (request as any).user?.branchId,
                details: { orderId, lineId, note: body.note }
            });
            return result;
        } catch (err: any) {
            reply.status(400).send({ error: err.message });
        }
    });

    fastify.get('/pos/orders/pending-delivery', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.POS_SALE)]
    }, async (request, reply) => {
        try {
            const query = request.query as any;
            const branchId = accessScope.resolveBranch(request.user!.userId, query.branchId);
            return service.listPendingDeliveryOrders({
                branchId,
                sessionId: query.sessionId
            });
        } catch (err) {
            return sendAppError(reply, err);
        }
    });

    fastify.get('/pos/orders/awaiting-delivery', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.POS_SALE)]
    }, async (request, reply) => {
        try {
            const query = request.query as any;
            const branchId = accessScope.resolveBranch(request.user!.userId, query.branchId);
            return service.listAwaitingDeliveryOrders({ branchId, sessionId: query.sessionId });
        } catch (err) {
            return sendAppError(reply, err);
        }
    });

    fastify.post('/pos/orders/:orderId/confirm-delivery', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.POS_DELIVERY_COLLECT), auditAction('POS.ConfirmDelivery')]
    }, async (request, reply) => {
        const { orderId } = request.params as { orderId: string };
        const userId = (request as any).user?.userId;
        if (!userId) {
            reply.status(401).send({ message: 'غير مصرح بتنفيذ العملية.' });
            return;
        }
        try {
            return service.confirmDeliveryHandover(orderId, userId);
        } catch (err) {
            return sendAppError(reply, err);
        }
    });

    fastify.post('/pos/orders/collect-delivery-bulk', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.POS_DELIVERY_COLLECT), auditAction('POS.CollectDeliveryBulk')]
    }, async (request, reply) => {
        const body = parseBody(BulkDeliveryCollectionBodySchema, request.body, reply);
        if (!body) return;
        const userId = (request as any).user?.userId;
        if (!userId) {
            reply.status(400).send({ error: 'User is required.' });
            return;
        }
        try {
            return service.collectDeliveryOrdersBulk({
                orderIds: body.orderIds.map(String),
                expectedTotals: body.expectedTotals.map(entry => ({ ...entry, orderId: String(entry.orderId) })),
                sessionId: String(body.sessionId),
                paymentMethod: body.paymentMethod,
                clientOperationUuid: body.clientOperationUuid
            }, userId);
        } catch (err: any) {
            if (err instanceof AppError) return sendAppError(reply, err);
            reply.status(400).send({ error: err.message });
        }
    });

    fastify.post('/pos/orders/:orderId/collect-delivery', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.POS_DELIVERY_COLLECT), auditAction('POS.CollectDelivery')]
    }, async (request, reply) => {
        const { orderId } = request.params as { orderId: string };
        const body = parseBody(DeliveryCollectionBodySchema, request.body, reply);
        if (!body) return;
        const userId = (request as any).user?.userId;
        if (!userId) {
            reply.status(400).send({ error: 'User is required.' });
            return;
        }
        try {
            const result = await service.collectDeliveryOrder(orderId, {
                amount: body.amount,
                paymentMethod: body.paymentMethod || 'CASH',
                notes: body.notes,
                sessionId: body.sessionId,
                clientOperationUuid: body.clientOperationUuid
            }, userId);
            AuditService.log({
                userId,
                action: 'POS.DELIVERY_COLLECTED',
                branchId: (request as any).user?.branchId,
                details: { orderId, amount: body.amount }
            });
            return result;
        } catch (err: any) {
            if (err instanceof AppError) return sendAppError(reply, err);
            reply.status(400).send({ error: err.message });
        }
    });

    fastify.post('/pos/orders/:orderId/void', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.POS_ORDER_VOID), auditAction('POS.VoidOrder')]
    }, async (request, reply) => {
        const { orderId } = request.params as { orderId: string };
        const body = parseBody(ManagerActionBodySchema, request.body, reply);
        if (!body) return;
        const userId = (request as any).user?.userId;
        try {
            return await service.voidOrder({
                orderId,
                reason: body.reason || '',
                managerUsername: body.managerUsername,
                managerPassword: body.managerPassword,
                clientOperationUuid: body.clientOperationUuid
            }, userId);
        } catch (err: any) {
            if (err instanceof AppError) return sendAppError(reply, err);
            reply.status(400).send({ error: err.message });
        }
    });

    fastify.post('/pos/orders/:orderId/reprint', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.POS_ORDER_REPRINT), auditAction('POS.ReprintOrder')]
    }, async (request, reply) => {
        const { orderId } = request.params as { orderId: string };
        const body = parseBody(ManagerActionBodySchema, request.body, reply);
        if (!body) return;
        const userId = (request as any).user?.userId;
        try {
            return await service.reprintReceipt({
                orderId,
                reason: body.reason,
                managerUsername: body.managerUsername,
                managerPassword: body.managerPassword
            }, userId);
        } catch (err: any) {
            if (err instanceof AppError) return sendAppError(reply, err);
            reply.status(400).send({ error: err.message });
        }
    });

    fastify.post('/pos/orders/:orderId/print', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.POS_ORDER_PRINT), auditAction('POS.PrintOrder')]
    }, async (request, reply) => {
        const { orderId } = request.params as { orderId: string };
        const body = parseBody(PrintOrderBodySchema, request.body, reply);
        if (!body) return;
        const rawTypes = Array.isArray(body.types) && body.types.length > 0 ? body.types : ['RECEIPT'];
        const types = rawTypes.filter((type: string) => type === 'RECEIPT' || type === 'KOT') as Array<'RECEIPT' | 'KOT'>;
        if (types.length !== rawTypes.length) {
            reply.status(400).send({ error: 'Invalid print job type.' });
            return;
        }

        try {
            const jobs = service.printOrder(
                orderId,
                types,
                body.workstationKey,
                body.onlyLineIds?.length ? { onlyLineIds: body.onlyLineIds, additionMark: true } : undefined,
                request.user?.userId
            );
            const processResult = body.processNow ? await service.processPrintQueue() : undefined;
            const jobDetails = service.getPrintJobs(jobs.map(job => job.id));
            const failedJobs = jobDetails.filter((job: any) => job.status === 'FAILED' || Boolean(job.error_message));
            if (failedJobs.length > 0) {
                reply.status(502).send({
                    success: false,
                    error: 'فشلت الطباعة. يرجى مراجعة حالة الطابعة أو إعادة المحاولة.',
                    orderId,
                    jobs: jobDetails,
                    processResult
                });
                return;
            }
            return { success: true, orderId, jobs: jobDetails, processResult };
        } catch (err: any) {
            reply.status(400).send({ error: err.message });
        }
    });
}
