import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { getDB } from '../database';
import { authenticate } from '../middleware/auth';
import { PERMISSIONS } from '../config/permissions';
import { PermissionService } from '../services/permissionService';
import { RealtimeEvent, RealtimeService } from '../services/realtime.service';
import { RealtimeScope, RealtimeTicketService } from '../services/realtimeTicketService';

const ticketBodySchema = z.object({ scope: z.enum(['ALL', 'KDS']).default('ALL') }).strict();

const resolveEventBranch = (event: RealtimeEvent): number | null => {
    const direct = Number(event.payload.branchId || 0);
    if (direct > 0) return direct;
    const db = getDB();
    if (event.payload.orderId) {
        const row = db.prepare('SELECT branch_id FROM orders WHERE id = ?').get(event.payload.orderId) as { branch_id?: number } | undefined;
        return Number(row?.branch_id || 0) || null;
    }
    if (event.payload.ticketId) {
        const row = db.prepare(`
            SELECT o.branch_id FROM kitchen_tickets kt JOIN orders o ON o.id = kt.order_id WHERE kt.id = ?
        `).get(event.payload.ticketId) as { branch_id?: number } | undefined;
        return Number(row?.branch_id || 0) || null;
    }
    if (event.payload.tableId) {
        const row = db.prepare('SELECT branch_id FROM restaurant_tables WHERE id = ?').get(event.payload.tableId) as { branch_id?: number } | undefined;
        return Number(row?.branch_id || 0) || null;
    }
    return null;
};

const startStream = (request: FastifyRequest, reply: any, filter: (event: RealtimeEvent) => boolean) => {
    reply.hijack();
    reply.raw.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
        'Referrer-Policy': 'no-referrer'
    });
    const unsubscribe = RealtimeService.subscribe(reply.raw, filter);
    request.raw.on('close', unsubscribe);
};

const consumeTicket = (request: FastifyRequest, scope: RealtimeScope) => {
    const query = request.query as { ticket?: string };
    const user = query.ticket ? RealtimeTicketService.consume(query.ticket, scope) : null;
    if (!user) {
        const error = new Error('Realtime ticket is invalid or expired.') as Error & { statusCode?: number };
        error.statusCode = 401;
        throw error;
    }
    return user;
};

export async function realtimeRoutes(fastify: FastifyInstance) {
    fastify.post('/events/ticket', { preHandler: [authenticate] }, async (request, reply) => {
        if (!request.user) return reply.code(401).send({ error: 'Unauthorized' });
        const { scope } = ticketBodySchema.parse(request.body || {});
        if (scope === 'KDS') {
            const allowed = new PermissionService(getDB()).hasPermission(request.user.userId, request.user.role, PERMISSIONS.KDS_VIEW);
            if (!allowed) return reply.code(403).send({ error: 'Forbidden' });
        }
        return RealtimeTicketService.issue(request.user, scope);
    });

    fastify.get('/events', async (request, reply) => {
        try {
            const user = consumeTicket(request, 'ALL');
            startStream(request, reply, event => {
                if (user.role === 'admin' || !user.branchId) return true;
                const branchId = resolveEventBranch(event);
                return branchId !== null && branchId === user.branchId;
            });
        } catch (error: any) {
            return reply.status(error.statusCode || 401).send({ error: error.message });
        }
    });

    fastify.get('/kds/events', async (request, reply) => {
        try {
            const user = consumeTicket(request, 'KDS');
            startStream(request, reply, event => {
                if (!event.type.startsWith('kitchen.')) return false;
                if (user.role === 'admin' || !user.branchId) return true;
                const branchId = resolveEventBranch(event);
                return branchId !== null && branchId === user.branchId;
            });
        } catch (error: any) {
            return reply.status(error.statusCode || 401).send({ error: error.message });
        }
    });
}
