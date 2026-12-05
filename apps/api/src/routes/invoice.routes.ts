import { FastifyInstance } from 'fastify';
import z from 'zod';
import { InvoiceService } from '../services/invoiceService';
import { AccessScopeService } from '../services/accessScopeService';
import { getDB } from '../database';
import { authenticate } from '../middleware/auth';
import { requireAnyPermission, requirePermission } from '../middleware/rbac';
import { auditAction } from '../middleware/audit';
import { PERMISSIONS } from '../config/permissions';
import { parseBody } from './validation';
import { AppError, sendAppError } from '../errors/errorContract';

const optionalTextSchema = z.preprocess(
    value => value === null ? undefined : value,
    z.string().optional()
);
const optionalNumberSchema = z.preprocess(
    value => value === '' || value === null || value === undefined ? undefined : value,
    z.coerce.number().optional()
);
const idNumberSchema = z.coerce.number().int().positive();

const PartyCreateSchema = z.object({
    name: z.string().trim().min(1),
    phone: optionalTextSchema,
    email: optionalTextSchema,
    address: optionalTextSchema,
    tax_number: optionalTextSchema,
    currency_code: z.string().trim().min(1).optional(),
    payment_terms_days: optionalNumberSchema,
    opening_balance: optionalNumberSchema
}).passthrough();

const PartyUpdateSchema = PartyCreateSchema.omit({ opening_balance: true }).partial().extend({
    is_active: optionalNumberSchema
}).strip();

const POSCustomerCreateSchema = z.object({
    name: z.string().trim().min(1).max(200),
    phone: z.string().trim().min(1).max(40).regex(/\p{Nd}/u),
    address: z.string().trim().min(1).max(500)
}).strict();

const PartyPaymentSchema = z.object({
    branch_id: idNumberSchema,
    account_id: idNumberSchema,
    amount: z.coerce.number().positive(),
    date: z.string().min(1),
    payment_method: z.string().min(1),
    reference_number: optionalTextSchema,
    notes: optionalTextSchema,
    clientOperationUuid: z.string().uuid().optional()
}).passthrough();

const InvoicePaymentSchema = z.object({
    account_id: idNumberSchema,
    amount: z.coerce.number().positive(),
    date: z.string().min(1),
    payment_method: z.string().min(1),
    reference_number: optionalTextSchema,
    notes: optionalTextSchema,
    clientOperationUuid: z.string().uuid().optional()
}).passthrough();

const InvoiceLineSchema = z.object({
    product_id: idNumberSchema,
    quantity: z.coerce.number().positive(),
    unit_price: z.coerce.number().min(0),
    tax_amount: optionalNumberSchema,
    discount_amount: optionalNumberSchema,
    discount_rate: optionalNumberSchema,
    landed_cost_amount: optionalNumberSchema,
    cost_at_time: optionalNumberSchema
}).passthrough();

const PurchaseInvoiceSchema = z.object({
    supplier_id: idNumberSchema,
    branch_id: idNumberSchema,
    invoice_number: z.string().trim().min(1),
    date: z.string().min(1),
    lines: z.array(InvoiceLineSchema).min(1),
    notes: optionalTextSchema,
    discount_amount: optionalNumberSchema,
    landed_cost_amount: optionalNumberSchema,
    clientOperationUuid: z.string().uuid().optional()
}).passthrough();

const SalesInvoiceSchema = z.object({
    customer_id: idNumberSchema,
    branch_id: idNumberSchema,
    invoice_number: optionalTextSchema,
    date: z.string().min(1),
    lines: z.array(InvoiceLineSchema).min(1),
    notes: optionalTextSchema,
    discount_amount: optionalNumberSchema,
    clientOperationUuid: z.string().uuid().optional()
}).passthrough();

const InvoicePostSchema = z.object({
    clientOperationUuid: z.string().uuid().optional()
}).passthrough();

const ReversalReasonSchema = z.object({
    reason: z.string().trim().min(3),
    clientOperationUuid: z.string().uuid().optional()
}).passthrough();

export async function invoiceRoutes(fastify: FastifyInstance) {
    const db = getDB();
    const service = new InvoiceService(db);
    const accessScope = new AccessScopeService(db);

    const handleError = (reply: any, err: unknown, fallbackStatus = 400) => {
        if (err instanceof AppError) return sendAppError(reply, err);
        const msg = err instanceof Error ? err.message : String(err);
        return reply.status(fallbackStatus).send({ error: msg });
    };

    // --- Suppliers ---

    fastify.get('/suppliers', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.INV_PURCHASE)]
    }, async (request) => {
        const query = request.query as { search?: string; pageSize?: string };
        const items = service.listSuppliers({
            search: query.search,
            pageSize: query.pageSize ? Number(query.pageSize) : undefined
        });
        return { items, count: items.length };
    });

    fastify.get('/suppliers/payment-accounts', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.INV_PURCHASE)]
    }, async () => {
        return { items: service.listSupplierPaymentAccounts() };
    });

    fastify.get('/suppliers/:id', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.INV_PURCHASE)]
    }, async (request, reply) => {
        const supplier = service.getSupplier(Number((request.params as { id: string }).id));
        if (!supplier) return reply.status(404).send({ error: 'المورد غير موجود.' });
        return supplier;
    });

    fastify.get('/customers', {
        preHandler: [authenticate, requireAnyPermission([PERMISSIONS.INV_SALES_INV, PERMISSIONS.POS_SALE])]
    }, async (request) => {
        const query = request.query as { search?: string; pageSize?: string; activeOnly?: string };
        const items = service.listCustomers({
            search: query.search,
            pageSize: query.pageSize ? Number(query.pageSize) : undefined,
            activeOnly: query.activeOnly === 'true'
        });
        return { items, count: items.length };
    });

    fastify.get('/customers/:id', {
        preHandler: [authenticate, requireAnyPermission([PERMISSIONS.INV_SALES_INV, PERMISSIONS.POS_SALE])]
    }, async (request, reply) => {
        const { id } = request.params as { id: string };
        const customer = service.getCustomer(Number(id));
        if (!customer) return reply.status(404).send({ error: 'الزبون غير موجود.' });
        return customer;
    });

    fastify.get('/customers/payment-accounts', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.INV_SALES_INV)]
    }, async () => {
        return { items: service.listCustomerPaymentAccounts() };
    });

    fastify.post('/customers', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.INV_SALES_INV), auditAction('Customer.Create')]
    }, async (request, reply) => {
        const body = parseBody(PartyCreateSchema, request.body, reply);
        if (!body) return;
        try {
            return service.createCustomer(body, {
                branchId: accessScope.resolveRequiredBranch(request.user!.userId),
                userId: request.user?.userId ?? null
            });
        } catch (err: any) {
            return handleError(reply, err);
        }
    });

    fastify.post('/pos/customers', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.POS_SALE), auditAction('Customer.Create')]
    }, async (request, reply) => {
        const body = parseBody(POSCustomerCreateSchema, request.body, reply);
        if (!body) return;
        try {
            const customer = service.createCustomer(body);
            return reply.code(201).send({
                ...body,
                id: customer.id,
                receivable_account_id: customer.receivable_account_id
            });
        } catch (error) {
            return sendAppError(reply, error);
        }
    });

    fastify.put('/customers/:id', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.INV_SALES_INV), auditAction('Customer.Update')]
    }, async (request, reply) => {
        const { id } = request.params as { id: string };
        const body = parseBody(PartyUpdateSchema, request.body, reply);
        if (!body) return;
        try {
            return service.updateCustomer(Number(id), body);
        } catch (err: any) {
            return handleError(reply, err);
        }
    });

    fastify.post('/customers/:id/receipts', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.INV_SALES_INV), auditAction('CustomerReceipt.Record')]
    }, async (request, reply) => {
        const { id } = request.params as { id: string };
        const userId = request.user!.userId;
        const body = parseBody(PartyPaymentSchema, request.body, reply);
        if (!body) return;
        try {
            const scopedBranchId = accessScope.resolveRequiredBranch(userId, body.branch_id);
            return service.recordCustomerReceipt({
                ...body,
                branch_id: scopedBranchId,
                customer_id: Number(id)
            }, userId);
        } catch (err: any) {
            return handleError(reply, err);
        }
    });

    fastify.get('/customers/:id/statement', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.INV_SALES_INV)]
    }, async (request, reply) => {
        const { id } = request.params as { id: string };
        const query = request.query as any;
        try {
            const branchId = accessScope.resolveBranch(request.user!.userId, query.branchId);
            return service.getCustomerStatement(Number(id), {
                startDate: query.startDate,
                endDate: query.endDate,
                branchId
            });
        } catch (err: any) {
            return handleError(reply, err);
        }
    });

    fastify.post('/suppliers', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.INV_PURCHASE), auditAction('Supplier.Create')]
    }, async (request, reply) => {
        const body = parseBody(PartyCreateSchema, request.body, reply);
        if (!body) return;
        try {
            return service.createSupplier(body, {
                branchId: accessScope.resolveRequiredBranch(request.user!.userId),
                userId: request.user?.userId ?? null
            });
        } catch (err: any) {
            return handleError(reply, err);
        }
    });

    fastify.put('/suppliers/:id', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.INV_PURCHASE), auditAction('Supplier.Update')]
    }, async (request, reply) => {
        const { id } = request.params as { id: string };
        const body = parseBody(PartyUpdateSchema, request.body, reply);
        if (!body) return;
        try {
            return service.updateSupplier(Number(id), body);
        } catch (err: any) {
            return handleError(reply, err);
        }
    });

    fastify.post('/suppliers/:id/payments', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.INV_PURCHASE), auditAction('SupplierPayment.Record')]
    }, async (request, reply) => {
        const { id } = request.params as { id: string };
        const userId = request.user!.userId;
        const body = parseBody(PartyPaymentSchema, request.body, reply);
        if (!body) return;
        try {
            const scopedBranchId = accessScope.resolveRequiredBranch(userId, body.branch_id);
            return service.recordSupplierPayment({
                ...body,
                branch_id: scopedBranchId,
                supplier_id: Number(id)
            }, userId);
        } catch (err: any) {
            return handleError(reply, err);
        }
    });

    fastify.get('/suppliers/:id/statement', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.INV_PURCHASE)]
    }, async (request, reply) => {
        const { id } = request.params as { id: string };
        const query = request.query as any;
        try {
            const branchId = accessScope.resolveBranch(request.user!.userId, query.branchId);
            return service.getSupplierStatement(Number(id), {
                startDate: query.startDate,
                endDate: query.endDate,
                branchId
            });
        } catch (err: any) {
            return handleError(reply, err);
        }
    });

    // --- Purchase Invoices ---

    fastify.get('/purchase-invoices', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.INV_PURCHASE)]
    }, async (request, reply) => {
        try {
            const query = request.query as any;
            const branchId = accessScope.resolveBranch(request.user!.userId, query.branchId);
            const filters = {
                supplierId: query.supplierId ? Number(query.supplierId) : undefined,
                branchId,
                status: query.status,
                search: query.search,
                page: query.page ? Number(query.page) : undefined,
                pageSize: query.pageSize ? Number(query.pageSize) : undefined
            };
            if (query.page !== undefined || query.pageSize !== undefined || query.search) {
                return service.listPurchaseInvoicesPage(filters);
            }
            return { items: service.listPurchaseInvoices(filters) };
        } catch (err) {
            return handleError(reply, err);
        }
    });

    fastify.get('/purchase-invoices/:id', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.INV_PURCHASE)]
    }, async (request, reply) => {
        const { id } = request.params as { id: string };
        const invoice = service.getPurchaseInvoice(id) as any;
        if (!invoice) return sendAppError(reply, new Error('Invoice not found'), 404);
        accessScope.assertBranchAccess(request.user!.userId, invoice.branch_id);
        return invoice;
    });

    fastify.post('/purchase-invoices', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.INV_PURCHASE), auditAction('PurchaseInvoice.Create')]
    }, async (request, reply) => {
        const userId = request.user!.userId;
        const body = parseBody(PurchaseInvoiceSchema, request.body, reply);
        if (!body) return;
        try {
            const branchId = accessScope.resolveRequiredBranch(userId, body.branch_id);
            return service.createPurchaseInvoice({ ...body, branch_id: branchId }, userId);
        } catch (err: any) {
            return sendAppError(reply, err, 400);
        }
    });

    fastify.put('/purchase-invoices/:id', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.INV_PURCHASE), auditAction('PurchaseInvoice.Update')]
    }, async (request, reply) => {
        const { id } = request.params as { id: string };
        const body = parseBody(PurchaseInvoiceSchema, request.body, reply);
        if (!body) return;
        try {
            const existing = service.getPurchaseInvoice(id) as any;
            if (!existing) return sendAppError(reply, new Error('Invoice not found'), 404);
            accessScope.assertBranchAccess(request.user!.userId, existing.branch_id);
            const branchId = accessScope.resolveRequiredBranch(request.user!.userId, body.branch_id);
            return service.updatePurchaseInvoice(id, { ...body, branch_id: branchId });
        } catch (err: any) {
            return sendAppError(reply, err, 400);
        }
    });

    fastify.post('/purchase-invoices/:id/post', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.INV_PURCHASE), auditAction('PurchaseInvoice.Post')]
    }, async (request, reply) => {
        const { id } = request.params as { id: string };
        const userId = request.user!.userId;
        const body = parseBody(InvoicePostSchema, request.body ?? {}, reply);
        if (!body) return;
        try {
            const existing = service.getPurchaseInvoice(id) as any;
            if (!existing) return sendAppError(reply, new Error('Invoice not found'), 404);
            accessScope.assertBranchAccess(userId, existing.branch_id);
            return service.postPurchaseInvoice(id, userId, body.clientOperationUuid);
        } catch (err: any) {
            return sendAppError(reply, err, 400);
        }
    });

    fastify.post('/purchase-invoices/:id/return', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.INV_PURCHASE), auditAction('PurchaseInvoice.Return')]
    }, async (request, reply) => {
        const { id } = request.params as { id: string };
        const userId = request.user!.userId;
        const body = parseBody(ReversalReasonSchema, request.body, reply);
        if (!body) return;
        try {
            const existing = service.getPurchaseInvoice(id) as any;
            if (!existing) return sendAppError(reply, new Error('Invoice not found'), 404);
            accessScope.assertBranchAccess(userId, existing.branch_id);
            return service.reversePostedPurchaseInvoice(id, userId, body.reason, body.clientOperationUuid);
        } catch (err: any) {
            return sendAppError(reply, err, 400);
        }
    });

    // --- Sales Invoices ---

    fastify.get('/sales-invoices', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.INV_SALES_INV)]
    }, async (request, reply) => {
        try {
            const query = request.query as any;
            const branchId = accessScope.resolveBranch(request.user!.userId, query.branchId);
            const scopedQuery = { ...query, branchId };
            if (query.page !== undefined || query.pageSize !== undefined || query.search || query.sortBy) {
                const result = service.listSalesInvoicesPage(scopedQuery);
                return {
                    ...result,
                    summary: service.getSalesInvoiceSummary(scopedQuery)
                };
            }
            return {
                items: service.listSalesInvoices(scopedQuery),
                summary: service.getSalesInvoiceSummary(scopedQuery)
            };
        } catch (err) {
            return handleError(reply, err);
        }
    });

    fastify.get('/sales-invoices/:id', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.INV_SALES_INV)]
    }, async (request, reply) => {
        const { id } = request.params as { id: string };
        const invoice = service.getSalesInvoice(id) as any;
        if (!invoice) return sendAppError(reply, new Error('Invoice not found'), 404);
        accessScope.assertBranchAccess(request.user!.userId, invoice.branch_id);
        return invoice;
    });

    fastify.post('/sales-invoices', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.INV_SALES_INV), auditAction('SalesInvoice.Create')]
    }, async (request, reply) => {
        const userId = request.user!.userId;
        const body = parseBody(SalesInvoiceSchema, request.body, reply);
        if (!body) return;
        try {
            const branchId = accessScope.resolveRequiredBranch(userId, body.branch_id);
            return service.createSalesInvoice({ ...body, branch_id: branchId }, userId);
        } catch (err: unknown) {
            return sendAppError(reply, err, 400);
        }
    });

    fastify.put('/sales-invoices/:id', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.INV_SALES_INV), auditAction('SalesInvoice.Update')]
    }, async (request, reply) => {
        const { id } = request.params as { id: string };
        const body = parseBody(SalesInvoiceSchema, request.body, reply);
        if (!body) return;
        try {
            const existing = service.getSalesInvoice(id) as any;
            if (!existing) return sendAppError(reply, new Error('Invoice not found'), 404);
            accessScope.assertBranchAccess(request.user!.userId, existing.branch_id);
            const branchId = accessScope.resolveRequiredBranch(request.user!.userId, body.branch_id);
            return service.updateSalesInvoice(id, { ...body, branch_id: branchId });
        } catch (err: unknown) {
            return sendAppError(reply, err, 400);
        }
    });

    fastify.post('/sales-invoices/:id/post', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.INV_SALES_INV), auditAction('SalesInvoice.Post')]
    }, async (request, reply) => {
        const { id } = request.params as { id: string };
        const userId = request.user!.userId;
        const body = parseBody(InvoicePostSchema, request.body ?? {}, reply);
        if (!body) return;
        try {
            const existing = service.getSalesInvoice(id) as any;
            if (!existing) return sendAppError(reply, new Error('Invoice not found'), 404);
            accessScope.assertBranchAccess(userId, existing.branch_id);
            return service.postSalesInvoice(id, userId, body.clientOperationUuid);
        } catch (err: unknown) {
            return sendAppError(reply, err, 400);
        }
    });

    fastify.post('/sales-invoices/:id/payments', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.INV_SALES_INV), auditAction('SalesInvoice.Payment')]
    }, async (request, reply) => {
        const { id } = request.params as { id: string };
        const userId = request.user!.userId;
        const body = parseBody(InvoicePaymentSchema, request.body, reply);
        if (!body) return;
        try {
            const existing = service.getSalesInvoice(id) as any;
            if (!existing) return sendAppError(reply, new Error('Invoice not found'), 404);
            accessScope.assertBranchAccess(userId, existing.branch_id);
            return service.recordSalesInvoicePayment(id, body, userId);
        } catch (err: unknown) {
            return sendAppError(reply, err, 400);
        }
    });

    fastify.post('/sales-invoices/:id/return', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.INV_SALES_INV), auditAction('SalesInvoice.Return')]
    }, async (request, reply) => {
        const { id } = request.params as { id: string };
        const userId = request.user!.userId;
        const body = parseBody(ReversalReasonSchema, request.body, reply);
        if (!body) return;
        try {
            const existing = service.getSalesInvoice(id) as any;
            if (!existing) return sendAppError(reply, new Error('Invoice not found'), 404);
            accessScope.assertBranchAccess(userId, existing.branch_id);
            return service.reversePostedSalesInvoice(id, userId, body.reason, body.clientOperationUuid);
        } catch (err: unknown) {
            return sendAppError(reply, err, 400);
        }
    });
}
