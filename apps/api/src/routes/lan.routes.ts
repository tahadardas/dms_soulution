import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { getDB } from '../database';
import { authenticate } from '../middleware/auth';
import { authenticateDeviceAgent } from '../middleware/deviceAgent';
import { requirePermission } from '../middleware/rbac';
import { PERMISSIONS } from '../config/permissions';
import { LanIdentityService } from '../services/lanIdentityService';
import { AppError, sendAppError } from '../errors/errorContract';

const pairingCodeSchema = z.object({
    branchId: z.number().int().positive().nullable().default(null),
    stationType: z.enum(['POS', 'KDS', 'ADMIN', 'MULTI']),
    ttlMinutes: z.number().int().min(2).max(30).optional()
}).strict();

const pairSchema = z.object({
    code: z.string().trim().regex(/^\d{6}$/),
    clientInstallationId: z.string().uuid(),
    deviceKey: z.string().trim().min(1).max(200),
    displayName: z.string().trim().min(1).max(120),
    capabilities: z.record(z.string(), z.unknown()).optional()
}).strict();

export async function lanRoutes(fastify: FastifyInstance) {
    const service = new LanIdentityService(getDB());

    fastify.get('/server-info', async () => service.getServerInfo());

    fastify.post('/lan/pair', async (request, reply) => {
        try {
            return service.pair(pairSchema.parse(request.body), request.ip);
        } catch (error: any) {
            if (error instanceof AppError) {
                const details = !Array.isArray(error.details) ? error.details : undefined;
                if (error.code === 'PAIRING_RATE_LIMIT_EXCEEDED' && details?.retryAfterSeconds) {
                    reply.header('Retry-After', String(details.retryAfterSeconds));
                }
                return sendAppError(reply, error);
            }
            return reply.code(400).send({ error: error.message || 'تعذر ربط محطة العمل.' });
        }
    });

    fastify.post('/lan/agent/heartbeat', { preHandler: [authenticateDeviceAgent] }, async (request, reply) => {
        if (!request.deviceAgent) return reply.code(401).send({ error: 'Agent authentication required.' });
        const body = z.object({ capabilities: z.record(z.string(), z.unknown()).optional() }).strict().parse(request.body || {});
        return service.heartbeat(request.deviceAgent, body.capabilities);
    });

    fastify.post('/lan/agent/rotate-credential', { preHandler: [authenticateDeviceAgent] }, async (request, reply) => {
        if (!request.deviceAgent) return reply.code(401).send({ error: 'Agent authentication required.' });
        return service.rotateAgentCredential(request.deviceAgent);
    });

    fastify.post('/lan/pairing-codes', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.LAN_MANAGE_DEVICES)]
    }, async (request, reply) => {
        if (!request.user?.userId) return reply.code(401).send({ error: 'Unauthorized' });
        return service.createPairingCode({ ...pairingCodeSchema.parse(request.body), createdBy: request.user.userId });
    });

    fastify.get('/lan/workstations', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.LAN_MANAGE_DEVICES)]
    }, async (request) => ({ items: service.listWorkstations(request.user?.userId) }));

    fastify.get('/lan/dashboard', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.LAN_MANAGE_DEVICES)]
    }, async (request) => service.getDashboard(request.user?.userId));

    fastify.post('/lan/workstations/:id/revoke', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.LAN_MANAGE_DEVICES)]
    }, async (request, reply) => {
        if (!request.user?.userId) return reply.code(401).send({ error: 'Unauthorized' });
        try {
            const id = z.string().uuid().parse((request.params as any).id);
            return service.revokeWorkstation(id, request.user.userId);
        } catch (error: any) {
            if (error instanceof AppError) return sendAppError(reply, error);
            return reply.code(400).send({ error: error.message || 'تعذر إلغاء المحطة.' });
        }
    });

    fastify.get('/lan/runtime-status', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.LAN_MAINTENANCE)]
    }, async () => service.getRuntimeState());

    fastify.put('/lan/maintenance', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.LAN_MAINTENANCE)]
    }, async (request, reply) => {
        if (!request.user?.userId) return reply.code(401).send({ error: 'Unauthorized' });
        const body = z.object({ enabled: z.boolean(), reason: z.string().trim().max(500).nullable().optional() }).strict().parse(request.body);
        return service.setMaintenanceMode(body.enabled, body.reason ?? null, request.user.userId);
    });
}
