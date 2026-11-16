import { FastifyInstance } from 'fastify';
import z from 'zod';
import { getDB } from '../database';
import { DiscountService } from '../services/discount.service';
import { authenticate } from '../middleware/auth';
import { requirePermission } from '../middleware/rbac';
import { auditAction } from '../middleware/audit';
import { PERMISSIONS } from '../config/permissions';
import { parseBody } from './validation';

const ruleBody = z.object({
    name: z.string().trim().min(1, 'اسم قاعدة الخصم مطلوب.'),
    type: z.enum(['PERCENTAGE', 'FIXED']),
    value: z.coerce.number().positive(),
    minOrderAmount: z.coerce.number().min(0).optional(),
    maxDiscountAmount: z.coerce.number().min(0).optional().nullable(),
    requiresManagerApproval: z.boolean().optional(),
    isActive: z.boolean().optional(),
    startsAt: z.string().optional().nullable(),
    endsAt: z.string().optional().nullable(),
    customerId: z.coerce.number().int().positive().optional().nullable()
}).strict();

const couponBody = z.object({
    code: z.string().trim().min(1, 'رمز الكوبون مطلوب.'),
    discountRuleId: z.coerce.number().int().positive(),
    usageLimit: z.coerce.number().int().positive().optional().nullable(),
    customerId: z.coerce.number().int().positive().optional().nullable(),
    isActive: z.boolean().optional(),
    startsAt: z.string().optional().nullable(),
    endsAt: z.string().optional().nullable()
}).strict();

const validateCouponBody = z.object({
    code: z.string().trim().min(1),
    subtotal: z.coerce.number().min(0),
    customerId: z.coerce.number().int().positive().optional().nullable()
}).strict();

const idParam = z.object({ id: z.coerce.number().int().positive() });

export async function discountRoutes(fastify: FastifyInstance) {
    const service = new DiscountService(getDB());

    fastify.get('/discount-rules', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.SET_MANAGE_DISCOUNTS)]
    }, async () => service.listRules());

    fastify.post('/discount-rules', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.SET_MANAGE_DISCOUNTS), auditAction('Discount.RuleCreate')]
    }, async (request, reply) => {
        const body = parseBody(ruleBody, request.body, reply);
        if (!body) return;
        try {
            return service.createRule(body);
        } catch (err: any) {
            reply.status(400).send({ error: err.message });
        }
    });

    fastify.put('/discount-rules/:id', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.SET_MANAGE_DISCOUNTS), auditAction('Discount.RuleUpdate')]
    }, async (request, reply) => {
        const params = idParam.parse(request.params);
        const body = parseBody(ruleBody.partial(), request.body, reply);
        if (!body) return;
        try {
            return service.updateRule(params.id, body);
        } catch (err: any) {
            reply.status(400).send({ error: err.message });
        }
    });

    fastify.delete('/discount-rules/:id', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.SET_MANAGE_DISCOUNTS), auditAction('Discount.RuleArchive')]
    }, async (request) => {
        const params = idParam.parse(request.params);
        return service.archiveRule(params.id);
    });

    fastify.get('/coupons', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.SET_MANAGE_DISCOUNTS)]
    }, async () => service.listCoupons());

    fastify.post('/coupons', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.SET_MANAGE_DISCOUNTS), auditAction('Discount.CouponCreate')]
    }, async (request, reply) => {
        const body = parseBody(couponBody, request.body, reply);
        if (!body) return;
        try {
            return service.createCoupon(body);
        } catch (err: any) {
            reply.status(400).send({ error: err.message });
        }
    });

    fastify.put('/coupons/:id', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.SET_MANAGE_DISCOUNTS), auditAction('Discount.CouponUpdate')]
    }, async (request, reply) => {
        const params = idParam.parse(request.params);
        const body = parseBody(couponBody.partial(), request.body, reply);
        if (!body) return;
        try {
            return service.updateCoupon(params.id, body);
        } catch (err: any) {
            reply.status(400).send({ error: err.message });
        }
    });

    fastify.delete('/coupons/:id', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.SET_MANAGE_DISCOUNTS), auditAction('Discount.CouponArchive')]
    }, async (request, reply) => {
        const params = idParam.parse(request.params);
        try {
            return service.archiveCoupon(params.id);
        } catch (err: any) {
            reply.status(400).send({ error: err.message });
        }
    });

    fastify.post('/pos/coupons/validate', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.POS_COUPON_APPLY)]
    }, async (request, reply) => {
        const body = parseBody(validateCouponBody, request.body, reply);
        if (!body) return;
        try {
            return service.validateCouponForOrder(body.code, body.subtotal, body.customerId ?? null);
        } catch (err: any) {
            reply.status(400).send({ error: err.message });
        }
    });

    // Get applicable discounts for a customer (auto-apply logic for POS)
    fastify.get('/pos/discounts/applicable', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.POS_COUPON_APPLY)]
    }, async (request) => {
        const query = request.query as any;
        const customerId = query.customerId ? Number(query.customerId) : null;
        const subtotal = query.subtotal ? Number(query.subtotal) : 0;
        return service.getApplicableDiscounts(customerId, subtotal);
    });

    fastify.get('/pos/discounts/best', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.POS_COUPON_APPLY)]
    }, async (request) => {
        const query = request.query as any;
        const customerId = query.customerId ? Number(query.customerId) : null;
        const subtotal = query.subtotal ? Number(query.subtotal) : 0;
        return service.getBestDiscountForCustomer(customerId, subtotal) || { message: 'no applicable discount' };
    });
}
