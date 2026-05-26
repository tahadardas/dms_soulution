import { FastifyInstance, FastifyRequest } from 'fastify';
import jwt from 'jsonwebtoken';
import { getDB } from '../database';
import { getJwtSecret } from '../config/security';
import { TokenPayload } from '../services/auth';
import { RealtimeEvent, RealtimeService } from '../services/realtime.service';
import { PERMISSIONS } from '../config/permissions';

const SECRET_KEY = getJwtSecret();

const readToken = (request: FastifyRequest): string | null => {
    const query = request.query as { token?: string };
    if (query.token) return query.token;
    const authHeader = request.headers.authorization;
    if (!authHeader) return null;
    const [scheme, token] = authHeader.split(' ');
    return scheme === 'Bearer' && token ? token : null;
};

const resolveEventUser = (request: FastifyRequest, requiredPermission?: string): TokenPayload => {
    const token = readToken(request);
    if (!token) {
        const err = new Error('No token provided') as Error & { statusCode?: number };
        err.statusCode = 401;
        throw err;
    }

    const decoded = jwt.verify(token, SECRET_KEY) as TokenPayload;
    const db = getDB();
    const user = db.prepare(`
        SELECT id, username, role_id, branch_id, is_active, token_version, must_change_password
        FROM users
        WHERE id = ?
    `).get(decoded.userId) as {
        id: number;
        username: string;
        role_id: string;
        branch_id?: number | null;
        is_active?: number | null;
        token_version?: number | null;
        must_change_password?: number | null;
    } | undefined;

    if (!user || Number(user.is_active ?? 1) === 0 || Number(user.token_version || 0) !== Number(decoded.tokenVersion)) {
        const err = new Error('Invalid or expired token') as Error & { statusCode?: number };
        err.statusCode = 401;
        throw err;
    }

    if (requiredPermission && user.role_id !== 'admin') {
        const hasPermission = db.prepare(`
            SELECT 1
            FROM role_permissions
            WHERE role_id = ? AND permission_code = ?
        `).get(user.role_id, requiredPermission);
        if (!hasPermission) {
            const err = new Error('Forbidden') as Error & { statusCode?: number };
            err.statusCode = 403;
            throw err;
        }
    }

    return {
        userId: user.id,
        username: user.username,
        role: user.role_id,
        branchId: user.branch_id ?? undefined,
        mustChangePassword: Number(user.must_change_password || 0) === 1,
        tokenVersion: Number(user.token_version || 0)
    };
};

const startStream = (
    request: FastifyRequest,
    reply: any,
    filter?: (event: RealtimeEvent) => boolean
) => {
    reply.hijack();
    reply.raw.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no'
    });

    const unsubscribe = RealtimeService.subscribe(reply.raw, filter);
    request.raw.on('close', unsubscribe);
};

export async function realtimeRoutes(fastify: FastifyInstance) {
    fastify.get('/events', async (request, reply) => {
        try {
            resolveEventUser(request);
            startStream(request, reply);
        } catch (err: any) {
            reply.status(err.statusCode || 401).send({ error: err.message });
        }
    });

    fastify.get('/kds/events', async (request, reply) => {
        try {
            resolveEventUser(request, PERMISSIONS.KDS_VIEW);
            startStream(request, reply, event => event.type.startsWith('kitchen.'));
        } catch (err: any) {
            reply.status(err.statusCode || 401).send({ error: err.message });
        }
    });
}
