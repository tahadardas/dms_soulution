import { FastifyInstance } from 'fastify';
import z from 'zod';
import { AuthService } from '../services/auth';
import { AuditService } from '../services/audit';
import { authenticate } from '../middleware/auth';

const LoginSchema = z.object({
    username: z.string(),
    password: z.string()
});

const RefreshSchema = z.object({
    refreshToken: z.string()
});

const ChangePasswordSchema = z.object({
    currentPassword: z.string().min(1),
    newPassword: z.string().min(8)
});

const ForgotPasswordSchema = z.object({
    username: z.string().min(1, 'اسم المستخدم مطلوب.'),
    recoveryCode: z.string().min(1, 'رمز الاسترجاع مطلوب.')
});

const ResetPasswordSchema = z.object({
    username: z.string().min(1, 'اسم المستخدم مطلوب.'),
    recoveryCode: z.string().min(1, 'رمز الاسترجاع مطلوب.'),
    newPassword: z.string().min(8, 'كلمة المرور الجديدة يجب أن تكون 8 أحرف على الأقل.')
});

const LOGIN_WINDOW_MS = 60_000;
const MAX_LOGIN_ATTEMPTS = 8;
const loginAttempts = new Map<string, { count: number; resetAt: number }>();

function assertLoginAllowed(key: string): void {
    const now = Date.now();
    const current = loginAttempts.get(key);
    if (!current || current.resetAt <= now) {
        loginAttempts.set(key, { count: 1, resetAt: now + LOGIN_WINDOW_MS });
        return;
    }
    if (current.count >= MAX_LOGIN_ATTEMPTS) {
        throw new Error('Too many login attempts. Please wait before trying again.');
    }
    current.count += 1;
}

function clearLoginAttempts(key: string): void {
    loginAttempts.delete(key);
}

export async function authRoutes(fastify: FastifyInstance) {
    fastify.post('/auth/login', async (request, reply) => {
        const body = LoginSchema.parse(request.body);
        const attemptKey = `${request.ip}:${body.username.toLowerCase()}`;

        try {
            assertLoginAllowed(attemptKey);
            const result = await AuthService.login(body.username, body.password);
            clearLoginAttempts(attemptKey);

            // Log successful login
            // We can't really log device safely without more headers, but let's try User-Agent
            const deviceId = (request.headers['user-agent'] as string) || 'unknown';

            AuditService.log({
                userId: result.user.id,
                action: 'AUTH.LOGIN',
                branchId: result.user.branch_id, // Note: user.branch_id needed in token payload or fetched
                deviceId,
                details: { ip: request.ip }
            });

            return result;
        } catch (err: any) {
            const message = String(err?.message || '');
            if (message.includes('Too many login attempts') || message.includes('temporarily locked')) {
                return reply.code(429).send({ message: err.message });
            }
            return reply.code(401).send({ message: 'Invalid credentials' });
        }
    });

    fastify.post('/auth/refresh', async (request, reply) => {
        const body = RefreshSchema.parse(request.body);
        try {
            const result = await AuthService.refreshToken(body.refreshToken);
            return result;
        } catch (err) {
            return reply.code(401).send({ message: 'Invalid refresh token' });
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
            const result = await AuthService.forgotPassword(body.username, body.recoveryCode);
            return result;
        } catch (err: any) {
            return reply.code(400).send({ message: err.message });
        }
    });

    fastify.post('/auth/reset-password', async (request, reply) => {
        const body = ResetPasswordSchema.parse(request.body);
        try {
            const result = await AuthService.resetPassword(body.username, body.recoveryCode, body.newPassword);
            return result;
        } catch (err: any) {
            return reply.code(400).send({ message: err.message });
        }
    });

    fastify.post('/auth/logout', {
        preHandler: [authenticate]
    }, async (request, reply) => {
        if (!request.user?.userId) {
            return reply.code(401).send({ message: 'Unauthorized' });
        }
        AuditService.log({
            userId: request.user.userId,
            action: 'AUTH.LOGOUT',
            branchId: request.user?.branchId,
            details: { ip: request.ip }
        });
        return { success: true };
    });
}
