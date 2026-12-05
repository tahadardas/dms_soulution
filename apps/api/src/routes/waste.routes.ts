import { FastifyInstance } from 'fastify';
import z from 'zod';
import { getDB } from '../database';
import { WasteService } from '../services/waste.service';
import { authenticate } from '../middleware/auth';
import { requirePermission } from '../middleware/rbac';
import { auditAction } from '../middleware/audit';
import { PERMISSIONS } from '../config/permissions';
import { parseBody } from './validation';
import { AppError, sendAppError } from '../errors/errorContract';

const WasteBodySchema = z.object({
    branchId: z.coerce.number().int().positive().optional().nullable(),
    productId: z.coerce.number().int().positive(),
    quantity: z.coerce.number().positive(),
    reason: z.string().trim().min(1, 'سبب الهدر مطلوب.'),
    reasonCode: z.enum(['EXPIRED', 'DAMAGED', 'KITCHEN_WASTE', 'STAFF_MEAL', 'OTHER']),
    referenceId: z.string().trim().optional().nullable(),
    notes: z.string().trim().optional().nullable(),
    clientOperationUuid: z.string().uuid().optional()
}).strict();

export async function wasteRoutes(fastify: FastifyInstance) {
    const service = new WasteService(getDB());

    fastify.get('/inventory/waste', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.INV_WASTE_VIEW)]
    }, async (request) => {
        const query = request.query as any;
        return service.listWaste({
            startDate: query.startDate,
            endDate: query.endDate,
            branchId: query.branchId ? Number(query.branchId) : undefined,
            productId: query.productId ? Number(query.productId) : undefined
        });
    });

    fastify.post('/inventory/waste', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.INV_WASTE_CREATE), auditAction('Inventory.WasteCreate')]
    }, async (request, reply) => {
        const body = parseBody(WasteBodySchema, request.body, reply);
        if (!body) return;
        const userId = (request as any).user?.userId;
        try {
            return service.createWaste(body, userId);
        } catch (err: any) {
            if (err instanceof AppError) return sendAppError(reply, err);
            reply.status(400).send({ error: err.message });
        }
    });

    fastify.get('/reports/waste', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.RPT_WASTE_VIEW)]
    }, async (request) => {
        const query = request.query as any;
        return service.report({
            startDate: query.startDate,
            endDate: query.endDate,
            branchId: query.branchId ? Number(query.branchId) : undefined
        });
    });
}
