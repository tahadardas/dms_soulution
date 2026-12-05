import { FastifyInstance } from 'fastify';
import z from 'zod';
import { AuthService } from '../services/auth';
import { AuditService } from '../services/audit';
import { authenticate } from '../middleware/auth';
import { AppError, sendAppError } from '../errors/errorContract';

const LoginSchema = z.object({
    username: z.string(),
    password: z.string()
});

const RefreshSchema = z.object({
    refreshToken: z.string()
});

const ChangePasswordSchema = z.object({
    currentPassword: z.string().min(1),
    newPassword: z.string().min(1).max(128)
});

const ForgotPasswordSchema = z.object({
    username: z.string().min(1, 'اسم المستخدم مطلوب.'),
    recoveryCode: z.string().min(1, 'رمز الاسترجاع مطلوب.')
});

const ResetPasswordSchema = z.object({
    username: z.string().min(1, 'اسم المستخدم مطلوب.'),
    recoveryCode: z.string().min(1, 'رمز الاسترجاع مطلوب.'),
    newPassword: z.string().min(1).max(128)
});

const AUTH_WINDOW_MS = 60_000;
const MAX_LOGIN_ATTEMPTS = 8;
const MAX_RECOVERY_ATTEMPTS = 5;
const MAX_REFRESH_ATTEMPTS = 30;
const authAttempts = new Map<string, { count: number; resetAt: number }>();

function assertRateLimitAllowed(key: string, maxAttempts: number): void {
    const now = Date.now();
    const current = authAttempts.get(key);
    if (!current || current.resetAt <= now) {
        authAttempts.set(key, { count: 1, resetAt: now + AUTH_WINDOW_MS });
        return;
    }
    if (current.count >= maxAttempts) {
        const retryAfterSeconds = Math.max(1, Math.ceil((current.resetAt - now) / 1000));
        const err = new Error('Too many authentication attempts. Please wait before trying again.') as Error & { retryAfterSeconds?: number };
        err.retryAfterSeconds = retryAfterSeconds;
        throw err;
    }
    current.count += 1;
}

function assertLoginAllowed(key: string): void {
    assertRateLimitAllowed(key, MAX_LOGIN_ATTEMPTS);
}

function clearLoginAttempts(key: string): void {
    authAttempts.delete(key);
}

export async function authRoutes(fastify: FastifyInstance) {
    fastify.post('/auth/login', async (request, reply) => {
        const body = LoginSchema.parse(request.body);
        const attemptKey = `${request.ip}:${body.username.toLowerCase()}`;

        try {
            assertLoginAllowed(`login:ip:${request.ip}`);
            assertLoginAllowed(attemptKey);
            const result = await AuthService.login(body.username, body.password, {
                ipAddress: request.ip,
                userAgent: typeof request.headers['user-agent'] === 'string' ? request.headers['user-agent'] : undefined
            });
            clearLoginAttempts(attemptKey);

            // Log successful login
            const deviceId = (request.headers['user-agent'] as string) || 'unknown';

            AuditService.log({
                userId: result.user.id,
                action: 'AUTH.LOGIN',
                branchId: result.user.branch_id,
                deviceId,
                details: { ip: request.ip }
            });

            return result;
        } catch (err: any) {
            const message = String(err?.message || '');
            if (err?.retryAfterSeconds || message.includes('Too many') || message.includes('temporarily locked')) {
                const retryAfterSeconds = Number(err?.retryAfterSeconds || 60);
                reply.header('Retry-After', String(retryAfterSeconds));
                return reply.code(429).send({ code: 'RATE_LIMITED', message: err.message, details: { retryAfterSeconds } });
            }
            return reply.code(401).send({ code: 'UNAUTHORIZED', message: 'Invalid credentials' });
        }
    });

    fastify.post('/auth/refresh', async (request, reply) => {
        const body = RefreshSchema.parse(request.body);
        try {
            assertRateLimitAllowed(`refresh:ip:${request.ip}`, MAX_REFRESH_ATTEMPTS);
            const result = await AuthService.refreshToken(body.refreshToken, {
                ipAddress: request.ip,
                userAgent: typeof request.headers['user-agent'] === 'string' ? request.headers['user-agent'] : undefined
            });
            return result;
        } catch (err: any) {
            if (err?.retryAfterSeconds) {
                reply.header('Retry-After', String(err.retryAfterSeconds));
                return reply.code(429).send({ code: 'RATE_LIMITED', message: err.message, details: { retryAfterSeconds: err.retryAfterSeconds } });
            }
            return reply.code(401).send({ code: 'UNAUTHORIZED', message: 'Invalid refresh token' });
        }
    });

    fastify.post('/auth/change-password', {
        preHandler: [authenticate]
    }, async (request, reply) => {
        const body = ChangePasswordSchema.parse(request.body);
        const userId = request.user?.userId;
        if (!userId) {
            return reply.code(401).send({ message: 'Unauthorized' });
        }
        try {
            return await AuthService.changePassword(userId, body.currentPassword, body.newPassword);
        } catch (err: any) {
            return reply.code(400).send({ message: err.message });
        }
    });

    fastify.post('/auth/forgot-password', async (request, reply) => {
        const body = ForgotPasswordSchema.parse(request.body);
        try {
            assertRateLimitAllowed(`recovery:ip:${request.ip}`, MAX_RECOVERY_ATTEMPTS);
            assertRateLimitAllowed(`recovery:user:${body.username.toLowerCase()}`, MAX_RECOVERY_ATTEMPTS);
            const result = await AuthService.forgotPassword(body.username, body.recoveryCode);
            return result;
        } catch (err: any) {
            if (err instanceof AppError) return sendAppError(reply, err);
            if (err?.retryAfterSeconds) {
                reply.header('Retry-After', String(err.retryAfterSeconds));
                return reply.code(429).send({ code: 'RATE_LIMITED', message: err.message, details: { retryAfterSeconds: err.retryAfterSeconds } });
            }
            return reply.code(400).send({ message: 'بيانات الاسترجاع غير صحيحة.' });
        }
    });

    fastify.post('/auth/reset-password', async (request, reply) => {
        const body = ResetPasswordSchema.parse(request.body);
        try {
            assertRateLimitAllowed(`recovery:ip:${request.ip}`, MAX_RECOVERY_ATTEMPTS);
            assertRateLimitAllowed(`recovery:user:${body.username.toLowerCase()}`, MAX_RECOVERY_ATTEMPTS);
            const result = await AuthService.resetPassword(body.username, body.recoveryCode, body.newPassword);
            return result;
        } catch (err: any) {
            if (err instanceof AppError) return sendAppError(reply, err);
            if (err?.retryAfterSeconds) {
                reply.header('Retry-After', String(err.retryAfterSeconds));
                return reply.code(429).send({ code: 'RATE_LIMITED', message: err.message, details: { retryAfterSeconds: err.retryAfterSeconds } });
            }
            return reply.code(400).send({ message: err.message });
        }
    });

    fastify.post('/auth/logout', {
        preHandler: [authenticate]
    }, async (request, reply) => {
        if (!request.user?.userId) {
            return reply.code(401).send({ message: 'Unauthorized' });
        }
        AuthService.logoutSession(request.user.userId, request.user.sid);
        AuditService.log({
            userId: request.user.userId,
            action: 'AUTH.LOGOUT',
            branchId: request.user?.branchId,
            details: { ip: request.ip, sid: request.user.sid || null }
        });
        return { success: true };
    });
}
