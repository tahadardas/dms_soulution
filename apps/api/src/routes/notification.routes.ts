import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { getDB } from '../database';
import { authenticate } from '../middleware/auth';
import { requirePermission } from '../middleware/rbac';
import { PERMISSIONS } from '../config/permissions';
import { WhatsAppManualService } from '../services/whatsappManualService';

const OrderParamsSchema = z.object({ orderId: z.string().trim().min(1).max(120) }).strict();

export async function notificationRoutes(fastify: FastifyInstance) {
    const service = new WhatsAppManualService(getDB());

    fastify.get('/notifications/whatsapp/manual-link/:orderId', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.POS_SALE)]
    }, async (request) => {
        const { orderId } = OrderParamsSchema.parse(request.params);
        const user = request.user!;
        return service.getManualLink(orderId, {
            userId: Number(user.userId),
            roleId: String(user.role),
            branchId: user.branchId ?? null
        });
    });
}
