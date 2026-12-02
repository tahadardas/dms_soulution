import { FastifyRequest, FastifyReply } from 'fastify';
import jwt from 'jsonwebtoken';
import { TokenPayload } from '../services/auth';
import { getJwtSecret } from '../config/security';
import { getDB } from '../database';
import { getOrCreateDatabaseEpoch } from '../db/databaseEpoch';

const SECRET_KEY = getJwtSecret();

export const authenticate = async (request: FastifyRequest, reply: FastifyReply) => {
    try {
        const authHeader = request.headers.authorization;
        if (!authHeader) {
            return reply.code(401).send({ message: 'No token provided' });
        }

        const token = authHeader.split(' ')[1]; // Bearer <token>
        if (!token) {
            return reply.code(401).send({ message: 'Invalid token format' });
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

        if (!user) {
            return reply.code(401).send({ message: 'Invalid or expired token' });
        }
        if (Number(user.is_active ?? 1) === 0) {
            return reply.code(403).send({ message: 'User account is disabled' });
        }
        if (Number(user.token_version || 0) !== Number(decoded.tokenVersion)) {
            return reply.code(401).send({ message: 'Invalid or expired token' });
        }

        const currentEpoch = getOrCreateDatabaseEpoch();
        const migratedTo0078 = db.prepare(
            "SELECT 1 as ok FROM schema_migrations WHERE version = '0078'"
        ).get() as { ok: number } | undefined;
        if (decoded.databaseEpoch) {
            if (decoded.databaseEpoch !== currentEpoch) {
                return reply.code(401).send({
                    code: 'AUTH_SESSION_EPOCH_MISMATCH',
                    message: 'تمت استعادة قاعدة البيانات؛ يرجى إعادة تسجيل الدخول.'
                });
            }
        } else if (migratedTo0078?.ok) {
            return reply.code(401).send({
                code: 'AUTH_SESSION_EPOCH_MISMATCH',
                message: 'يلزم إعادة تسجيل الدخول بعد تحديث قاعدة البيانات.'
            });
        }

        const hasSessionsTable = db.prepare(
            "SELECT 1 as ok FROM sqlite_master WHERE type = 'table' AND name = 'auth_sessions'"
        ).get() as { ok: number } | undefined;
        const migratedTo0075 = db.prepare(
            "SELECT 1 as ok FROM schema_migrations WHERE version = '0075'"
        ).get() as { ok: number } | undefined;

        if (migratedTo0075?.ok && !decoded.sid) {
            return reply.code(401).send({ code: 'UNAUTHORIZED', message: 'Session identifier required; please sign in again' });
        }

        if (decoded.sid && hasSessionsTable?.ok) {
            const authSession = db.prepare(`
                SELECT id, revoked_at, expires_at
                FROM auth_sessions
                WHERE id = ? AND user_id = ?
            `).get(decoded.sid, user.id) as { id: string; revoked_at: string | null; expires_at: string } | undefined;
            if (!authSession || authSession.revoked_at) {
                return reply.code(401).send({ message: 'Session has been revoked' });
            }
            const expiresMs = new Date(authSession.expires_at.replace(' ', 'T') + (authSession.expires_at.includes('Z') ? '' : 'Z')).getTime();
            if (Number.isFinite(expiresMs) && expiresMs <= Date.now()) {
                return reply.code(401).send({ message: 'Session expired' });
            }
        }

        const requestUser: TokenPayload = {
            userId: user.id,
            username: user.username,
            role: user.role_id,
            branchId: user.branch_id ?? undefined,
            mustChangePassword: Number(user.must_change_password || 0) === 1,
            tokenVersion: Number(user.token_version || 0),
            sid: decoded.sid
        };

        const path = request.url.split('?')[0];
        const isChangePasswordRoute = path.endsWith('/auth/change-password');
        if (requestUser.mustChangePassword && !isChangePasswordRoute) {
            return reply.code(403).send({ message: 'Password change required', mustChangePassword: true });
        }
        request.user = requestUser;
    } catch (err) {
        return reply.code(401).send({ message: 'Invalid or expired token' });
    }
};
