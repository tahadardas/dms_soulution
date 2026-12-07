import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { getDB } from '../database';
import { authenticate } from '../middleware/auth';
import { PERMISSIONS } from '../config/permissions';
import { AppError, sendAppError } from '../errors/errorContract';
import { getOrCreateDatabaseEpoch } from '../db/databaseEpoch';
import { AccessScopeService } from '../services/accessScopeService';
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

const isSessionStillValid = (
    userId: number,
    expectedTokenVersion: number,
    sid: string | undefined,
    expectedEpoch: string
): boolean => {
    try {
        if (getOrCreateDatabaseEpoch() !== expectedEpoch) {
            return false;
        }
        const db = getDB();
        if (!db.open) return false;
        const userRow = db.prepare(`
            SELECT is_active, token_version
            FROM users
            WHERE id = ?
        `).get(userId) as { is_active?: number | null; token_version?: number | null } | undefined;
        if (!userRow || Number(userRow.is_active ?? 1) === 0) return false;
        if (Number(userRow.token_version || 0) !== Number(expectedTokenVersion || 0)) return false;
        if (sid) {
            const authSession = db.prepare(`
                SELECT revoked_at, expires_at
                FROM auth_sessions
                WHERE id = ? AND user_id = ?
            `).get(sid, userId) as { revoked_at: string | null; expires_at: string } | undefined;
            if (!authSession || authSession.revoked_at) return false;
            const expiresMs = new Date(authSession.expires_at.replace(' ', 'T') + (authSession.expires_at.includes('Z') ? '' : 'Z')).getTime();
            if (Number.isFinite(expiresMs) && expiresMs <= Date.now()) return false;
        }
        return true;
    } catch {
        return false;
    }
};

const hasRealtimeEventPermission = (userId: number, role: string, event: RealtimeEvent): boolean => {
    if (role === 'admin') return true;
    const perms = new PermissionService(getDB());
    if (event.type.startsWith('kitchen.')) {
        return perms.hasAnyPermission(userId, role, [PERMISSIONS.KDS_VIEW, PERMISSIONS.POS_SALE]);
    }
    if (event.type.startsWith('table.')) {
        return perms.hasAnyPermission(userId, role, [PERMISSIONS.REST_TABLE_VIEW, PERMISSIONS.POS_SALE]);
    }
    if (event.type.startsWith('order.')) {
        return perms.hasAnyPermission(userId, role, [PERMISSIONS.POS_SALE, PERMISSIONS.KDS_VIEW, PERMISSIONS.REST_TABLE_VIEW]);
    }
    if (event.type.startsWith('system.') || event.type.startsWith('lan.')) {
        return perms.hasAnyPermission(userId, role, [PERMISSIONS.LAN_MANAGE_DEVICES, PERMISSIONS.LAN_MAINTENANCE, PERMISSIONS.POS_SALE]);
    }
    return perms.hasPermission(userId, role, PERMISSIONS.POS_SALE);
};

const startStream = (
    request: FastifyRequest,
    reply: any,
    filter: (event: RealtimeEvent) => boolean,
    meta: {
        userId: number;
        sid?: string;
        tokenVersion: number;
        branchId: number | null;
        role: string;
        databaseEpoch: string;
    }
) => {
    RealtimeService.assertCapacity(meta.userId);
    reply.hijack();
    reply.raw.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
        'Referrer-Policy': 'no-referrer'
    });
    const unsubscribe = RealtimeService.subscribe(reply.raw, filter, {
        userId: meta.userId,
        sid: meta.sid,
        tokenVersion: meta.tokenVersion,
        branchId: meta.branchId,
        role: meta.role,
        revalidate: () => isSessionStillValid(meta.userId, meta.tokenVersion, meta.sid, meta.databaseEpoch)
    });
    request.raw.on('close', unsubscribe);
};

const consumeTicket = (request: FastifyRequest, scope: RealtimeScope) => {
    const query = request.query as { ticket?: string };
    const consumed = query.ticket ? RealtimeTicketService.consume(query.ticket, scope) : null;
    if (!consumed) {
        throw new AppError('UNAUTHORIZED', 401, { message: 'Realtime ticket is invalid or expired.' });
    }
    const { user, databaseEpoch } = consumed;
    if (!isSessionStillValid(user.userId, user.tokenVersion, user.sid, databaseEpoch)) {
        throw new AppError('UNAUTHORIZED', 401, { message: 'Session is no longer active.' });
    }
    const userScope = new AccessScopeService(getDB()).resolveUserScope(user.userId);
    if (!userScope.isAdmin && userScope.branchId === null) {
        throw new AppError('BRANCH_ACCESS_DENIED', 403);
    }
    return { user, userScope, databaseEpoch };
};

export async function realtimeRoutes(fastify: FastifyInstance) {
    fastify.post('/events/ticket', { preHandler: [authenticate] }, async (request, reply) => {
        if (!request.user) return reply.code(401).send({ error: 'Unauthorized' });
        const { scope } = ticketBodySchema.parse(request.body || {});
        const db = getDB();
        const userScope = new AccessScopeService(db).resolveUserScope(request.user.userId);
        if (!userScope.isAdmin && userScope.branchId === null) {
            return sendAppError(reply, new AppError('BRANCH_ACCESS_DENIED', 403));
        }
        if (scope === 'KDS') {
            const allowed = new PermissionService(db).hasPermission(request.user.userId, request.user.role, PERMISSIONS.KDS_VIEW);
            if (!allowed) return reply.code(403).send({ error: 'Forbidden' });
        }
        return RealtimeTicketService.issue(request.user, scope);
    });

    fastify.get('/events', async (request, reply) => {
        try {
            const { user, userScope, databaseEpoch } = consumeTicket(request, 'ALL');
            startStream(request, reply, event => {
                if (!hasRealtimeEventPermission(user.userId, userScope.roleId, event)) {
                    return false;
                }
                if (userScope.isAdmin) return true;
                const branchId = resolveEventBranch(event);
                return branchId !== null && branchId === Number(userScope.branchId);
            }, {
                userId: user.userId,
                sid: user.sid,
                tokenVersion: user.tokenVersion,
                branchId: userScope.branchId,
                role: userScope.roleId,
                databaseEpoch
            });
        } catch (error: any) {
            if (error instanceof AppError) return sendAppError(reply, error);
            return reply.status(error.statusCode || 401).send({ error: error.message });
        }
    });

    fastify.get('/kds/events', async (request, reply) => {
        try {
            const { user, userScope, databaseEpoch } = consumeTicket(request, 'KDS');
            const allowedKds = new PermissionService(getDB()).hasPermission(user.userId, userScope.roleId, PERMISSIONS.KDS_VIEW);
            if (!allowedKds) {
                return reply.status(403).send({ error: 'Forbidden' });
            }
            startStream(request, reply, event => {
                if (!event.type.startsWith('kitchen.')) return false;
                if (userScope.isAdmin) return true;
                const branchId = resolveEventBranch(event);
                return branchId !== null && branchId === Number(userScope.branchId);
            }, {
                userId: user.userId,
                sid: user.sid,
                tokenVersion: user.tokenVersion,
                branchId: userScope.branchId,
                role: userScope.roleId,
                databaseEpoch
            });
        } catch (error: any) {
            if (error instanceof AppError) return sendAppError(reply, error);
            return reply.status(error.statusCode || 401).send({ error: error.message });
        }
    });
}
