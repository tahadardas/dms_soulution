import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { POSAddonInputSchema, POSAddonUpdateSchema } from '@dms/shared';
import { getDB } from '../database';
import { authenticate } from '../middleware/auth';
import { requirePermission } from '../middleware/rbac';
import { auditAction } from '../middleware/audit';
import { PERMISSIONS } from '../config/permissions';
import { POSAddonService } from '../services/posAddon.service';
import { parseBody } from './validation';

const idParams = z.object({ id: z.coerce.number().int().positive() });
const productParams = z.object({ productId: z.coerce.number().int().positive() });

export async function posAddonRoutes(fastify: FastifyInstance) {
    const service = new POSAddonService(getDB());

    fastify.get('/pos/addons', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.PRD_EDIT)]
    }, async (request) => {
        const query = request.query as { includeInactive?: string };
        return service.listAddons({ includeInactive: query.includeInactive === 'true' });
    });

    fastify.get('/pos/addons/products', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.PRD_EDIT)]
    }, async () => service.listEligibleProducts());

    fastify.get('/pos/products/:productId/addons', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.POS_SALE)]
    }, async (request, reply) => {
        try {
            return service.listForProduct(productParams.parse(request.params).productId);
        } catch (error: any) {
            return reply.status(404).send({ error: error.message });
        }
    });

    fastify.post('/pos/addons', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.PRD_EDIT), auditAction('POS.AddonCreate')]
    }, async (request, reply) => {
        const body = parseBody(POSAddonInputSchema, request.body, reply);
        if (!body) return;
        try {
            return service.create(body, request.user?.userId);
        } catch (error: any) {
            return reply.status(400).send({ error: error.message });
        }
    });

    fastify.put('/pos/addons/:id', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.PRD_EDIT), auditAction('POS.AddonUpdate')]
    }, async (request, reply) => {
        const body = parseBody(POSAddonUpdateSchema, request.body, reply);
        if (!body) return;
        try {
            return service.update(idParams.parse(request.params).id, body, request.user?.userId);
        } catch (error: any) {
            return reply.status(400).send({ error: error.message });
        }
    });

    fastify.delete('/pos/addons/:id', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.PRD_EDIT), auditAction('POS.AddonDelete')]
    }, async (request, reply) => {
        try {
            return service.remove(idParams.parse(request.params).id, request.user?.userId);
        } catch (error: any) {
            return reply.status(404).send({ error: error.message });
        }
    });
}
