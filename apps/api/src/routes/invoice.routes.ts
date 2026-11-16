import { FastifyInstance } from 'fastify';
import z from 'zod';
import { InvoiceService } from '../services/invoiceService';
import { getDB } from '../database';
import { authenticate } from '../middleware/auth';
import { requireAnyPermission, requirePermission } from '../middleware/rbac';
import { auditAction } from '../middleware/audit';
import { PERMISSIONS } from '../config/permissions';
import { parseBody } from './validation';
import { sendAppError } from '../errors/errorContract';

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

const PartyPaymentSchema = z.object({
    branch_id: idNumberSchema,
    account_id: idNumberSchema,
    amount: z.coerce.number().positive(),
    date: z.string().min(1),
    payment_method: z.string().min(1),
    reference_number: optionalTextSchema,
    notes: optionalTextSchema
}).passthrough();

const InvoicePaymentSchema = z.object({
    account_id: idNumberSchema,
    amount: z.coerce.number().positive(),
    date: z.string().min(1),
    payment_method: z.string().min(1),
    reference_number: optionalTextSchema,
    notes: optionalTextSchema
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
    landed_cost_amount: optionalNumberSchema
}).passthrough();

const SalesInvoiceSchema = z.object({
    customer_id: idNumberSchema,
    branch_id: idNumberSchema,
    // Kept optional for backward compatibility; the service always allocates it.
    invoice_number: optionalTextSchema,
    date: z.string().min(1),
    lines: z.array(InvoiceLineSchema).min(1),
    notes: optionalTextSchema,
    discount_amount: optionalNumberSchema
}).passthrough();

const ReversalReasonSchema = z.object({
    reason: z.string().trim().min(3)
}).passthrough();

export async function invoiceRoutes(fastify: FastifyInstance) {
    const db = getDB();
    const service = new InvoiceService(db);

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
        const query = request.query as { search?: string; pageSize?: string };
        const items = service.listCustomers({
            search: query.search,
            pageSize: query.pageSize ? Number(query.pageSize) : undefined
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
                branchId: request.user?.branchId ?? null,
                userId: request.user?.userId ?? null
            });
        } catch (err: any) {
            reply.status(400).send({ error: err.message });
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
            reply.status(400).send({ error: err.message });
        }
    });

    fastify.post('/customers/:id/receipts', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.INV_SALES_INV), auditAction('CustomerReceipt.Record')]
    }, async (request, reply) => {
        const { id } = request.params as { id: string };
        const userId = (request as any).user?.userId;
        const body = parseBody(PartyPaymentSchema, request.body, reply);
        if (!body) return;
        try {
            return service.recordCustomerReceipt({
                ...body,
                customer_id: Number(id)
            }, userId);
        } catch (err: any) {
            reply.status(400).send({ error: err.message });
        }
    });

    fastify.get('/customers/:id/statement', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.INV_SALES_INV)]
    }, async (request, reply) => {
        const { id } = request.params as { id: string };
        const query = request.query as any;
        try {
            return service.getCustomerStatement(Number(id), {
                startDate: query.startDate,
                endDate: query.endDate
            });
        } catch (err: any) {
            reply.status(400).send({ error: err.message });
        }
    });

    fastify.post('/suppliers', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.INV_PURCHASE), auditAction('Supplier.Create')]
    }, async (request, reply) => {
        const body = parseBody(PartyCreateSchema, request.body, reply);
        if (!body) return;
        try {
            return service.createSupplier(body, {
                branchId: request.user?.branchId ?? null,
                userId: request.user?.userId ?? null
            });
        } catch (err: any) {
            reply.status(400).send({ error: err.message });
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
            reply.status(400).send({ error: err.message });
        }
    });

    fastify.post('/suppliers/:id/payments', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.INV_PURCHASE), auditAction('SupplierPayment.Record')]
    }, async (request, reply) => {
        const { id } = request.params as { id: string };
        const userId = (request as any).user?.userId;
        const body = parseBody(PartyPaymentSchema, request.body, reply);
        if (!body) return;
        try {
            return service.recordSupplierPayment({
                ...body,
                supplier_id: Number(id)
            }, userId);
        } catch (err: any) {
            reply.status(400).send({ error: err.message });
        }
    });

    fastify.get('/suppliers/:id/statement', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.INV_PURCHASE)]
    }, async (request, reply) => {
        const { id } = request.params as { id: string };
        const query = request.query as any;
        try {
            return service.getSupplierStatement(Number(id), {
                startDate: query.startDate,
                endDate: query.endDate
            });
        } catch (err: any) {
            reply.status(400).send({ error: err.message });
        }
    });

    // --- Purchase Invoices ---

    fastify.get('/purchase-invoices', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.INV_PURCHASE)]
    }, async (request) => {
        const query = request.query as any;
        return { items: service.listPurchaseInvoices(query) };
    });

    fastify.get('/purchase-invoices/:id', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.INV_PURCHASE)]
    }, async (request, reply) => {
        const { id } = request.params as { id: string };
        const invoice = service.getPurchaseInvoice(id);
        if (!invoice) return sendAppError(reply, new Error('Invoice not found'), 404);
        return invoice;
    });

    fastify.post('/purchase-invoices', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.INV_PURCHASE), auditAction('PurchaseInvoice.Create')]
    }, async (request, reply) => {
        const userId = (request as any).user?.userId;
        const body = parseBody(PurchaseInvoiceSchema, request.body, reply);
        if (!body) return;
        try {
            return service.createPurchaseInvoice(body, userId);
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
            return service.updatePurchaseInvoice(id, body);
        } catch (err: any) {
            return sendAppError(reply, err, 400);
        }
    });

    fastify.post('/purchase-invoices/:id/post', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.INV_PURCHASE), auditAction('PurchaseInvoice.Post')]
    }, async (request, reply) => {
        const { id } = request.params as { id: string };
        const userId = (request as any).user?.userId;
        try {
            return service.postPurchaseInvoice(id, userId);
        } catch (err: any) {
            return sendAppError(reply, err, 400);
        }
    });

    fastify.post('/purchase-invoices/:id/return', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.INV_PURCHASE), auditAction('PurchaseInvoice.Return')]
    }, async (request, reply) => {
        const { id } = request.params as { id: string };
        const userId = (request as any).user?.userId;
        const body = parseBody(ReversalReasonSchema, request.body, reply);
        if (!body) return;
        try {
            return service.reversePostedPurchaseInvoice(id, userId, body?.reason);
        } catch (err: any) {
            return sendAppError(reply, err, 400);
        }
    });

    // --- Sales Invoices ---

    fastify.get('/sales-invoices', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.INV_SALES_INV)]
    }, async (request) => {
        const query = request.query as any;
        if (query.page !== undefined || query.pageSize !== undefined || query.search || query.sortBy) {
            const result = service.listSalesInvoicesPage(query);
            return {
                ...result,
                summary: service.getSalesInvoiceSummary(query)
            };
        }
        return {
            items: service.listSalesInvoices(query),
            summary: service.getSalesInvoiceSummary(query)
        };
    });

    fastify.get('/sales-invoices/:id', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.INV_SALES_INV)]
    }, async (request, reply) => {
        const { id } = request.params as { id: string };
        const invoice = service.getSalesInvoice(id);
        if (!invoice) return sendAppError(reply, new Error('Invoice not found'), 404);
        return invoice;
    });

    fastify.post('/sales-invoices', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.INV_SALES_INV), auditAction('SalesInvoice.Create')]
    }, async (request, reply) => {
        const userId = (request as any).user?.userId;
        const body = parseBody(SalesInvoiceSchema, request.body, reply);
        if (!body) return;
        try {
            return service.createSalesInvoice(body, userId);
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
            return service.updateSalesInvoice(id, body);
        } catch (err: unknown) {
            return sendAppError(reply, err, 400);
        }
    });

    fastify.post('/sales-invoices/:id/post', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.INV_SALES_INV), auditAction('SalesInvoice.Post')]
    }, async (request, reply) => {
        const { id } = request.params as { id: string };
        const userId = (request as any).user?.userId;
        try {
            return service.postSalesInvoice(id, userId);
        } catch (err: unknown) {
            return sendAppError(reply, err, 400);
        }
    });

    fastify.post('/sales-invoices/:id/payments', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.INV_SALES_INV), auditAction('SalesInvoice.Payment')]
    }, async (request, reply) => {
        const { id } = request.params as { id: string };
        const userId = (request as any).user?.userId;
        const body = parseBody(InvoicePaymentSchema, request.body, reply);
        if (!body) return;
        try {
            return service.recordSalesInvoicePayment(id, body, userId);
        } catch (err: unknown) {
            return sendAppError(reply, err, 400);
        }
    });

    fastify.post('/sales-invoices/:id/return', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.INV_SALES_INV), auditAction('SalesInvoice.Return')]
    }, async (request, reply) => {
        const { id } = request.params as { id: string };
        const userId = (request as any).user?.userId;
        const body = parseBody(ReversalReasonSchema, request.body, reply);
        if (!body) return;
        try {
            return service.reversePostedSalesInvoice(id, userId, body?.reason);
        } catch (err: unknown) {
            return sendAppError(reply, err, 400);
        }
    });
}
