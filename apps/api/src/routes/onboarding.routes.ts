import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { getDB } from '../database';
import { authenticate } from '../middleware/auth';
import { requirePermission } from '../middleware/rbac';
import { PERMISSIONS } from '../config/permissions';
import { OnboardingService } from '../services/onboardingService';

const progressSchema = z.object({
    step: z.number().int().min(1).max(10),
    data: z.record(z.any()).default({})
}).strict();

const printerTestSchema = z.object({
    deviceKey: z.string().trim().min(1).max(200),
    workstationName: z.string().trim().min(1).max(120).default('نقطة البيع الرئيسية'),
    target: z.enum(['CASHIER', 'KITCHEN']),
    receiptPrinterName: z.string().trim().max(260).nullable().optional(),
    receiptPaperWidth: z.union([z.literal(58), z.literal(80)]).optional(),
    kitchenPrinterName: z.string().trim().max(260).nullable().optional(),
    kitchenPaperWidth: z.union([z.literal(58), z.literal(80)]).optional()
}).strict();

const printerResultSchema = z.object({
    jobId: z.string().uuid(),
    deviceKey: z.string().trim().min(1).max(200),
    success: z.boolean(),
    errorMessage: z.string().trim().max(1000).optional()
}).strict();

function isLoopback(request: FastifyRequest): boolean {
    const ip = String(request.ip || '').toLowerCase();
    return ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1';
}

function requireLocal(request: FastifyRequest): void {
    if (!isLoopback(request)) throw new Error('يجب تنفيذ الإعداد الأول من الجهاز الرئيسي للمطعم.');
}

function requireIncomplete(service: OnboardingService): void {
    if (service.getStatus().completed) throw new Error('تم إكمال إعداد النظام. افتح المعالج من صفحة الإعدادات لتعديله.');
}

export async function onboardingRoutes(fastify: FastifyInstance) {
    const service = new OnboardingService(getDB());

    fastify.get('/onboarding/status', async (request, reply) => {
        try {
            const status = service.getStatus();
            if (!isLoopback(request) || status.completed) {
                return {
                    onboardingVersion: status.onboardingVersion,
                    currentStep: status.completed ? 10 : 0,
                    completed: status.completed,
                    completedAt: status.completed ? status.completedAt : null
                };
            }
            return status;
        } catch (error: any) {
            return reply.code(403).send({ error: error.message || 'Onboarding is available only on the local device.' });
        }
    });

    fastify.put('/onboarding/progress', async (request, reply) => {
        try {
            requireLocal(request);
            requireIncomplete(service);
            const body = progressSchema.parse(request.body);
            return service.saveProgress(body);
        } catch (error: any) {
            return reply.code(400).send({ error: error.message || 'تعذر حفظ خطوة الإعداد.' });
        }
    });

    fastify.post('/onboarding/printers/test', async (request, reply) => {
        try {
            requireLocal(request);
            requireIncomplete(service);
            return await service.createPrinterTest(printerTestSchema.parse(request.body));
        } catch (error: any) {
            return reply.code(400).send({ error: error.message || 'تعذر إنشاء اختبار الطباعة.' });
        }
    });

    fastify.post('/onboarding/printers/full-path-test', async (request, reply) => {
        try {
            requireLocal(request);
            requireIncomplete(service);
            return await service.fullPathPrinterTest(printerTestSchema.parse(request.body));
        } catch (error: any) {
            const stages = (error as any)?.stages;
            if (stages) return reply.code(400).send({ error: error.message || 'تعذر اختبار مسار الطباعة.', stages });
            return reply.code(400).send({ error: error.message || 'تعذر اختبار مسار الطباعة.' });
        }
    });

    fastify.post('/onboarding/printers/test-result', async (request, reply) => {
        try {
            requireLocal(request);
            requireIncomplete(service);
            return service.completePrinterTest(printerResultSchema.parse(request.body));
        } catch (error: any) {
            return reply.code(400).send({ error: error.message || 'تعذر حفظ نتيجة اختبار الطباعة.' });
        }
    });

    fastify.post('/onboarding/complete', async (request, reply) => {
        try {
            requireLocal(request);
            requireIncomplete(service);
            return service.complete();
        } catch (error: any) {
            return reply.code(400).send({ error: error.message || 'تعذر إكمال إعداد النظام.' });
        }
    });

    fastify.post('/onboarding/reopen', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.SET_MANAGE_SETTINGS)]
    }, async (request, reply) => {
        try {
            requireLocal(request);
            if (!request.user?.userId) return reply.code(401).send({ error: 'Unauthorized' });
            return service.reopen(request.user.userId);
        } catch (error: any) {
            return reply.code(400).send({ error: error.message || 'تعذر فتح معالج الإعداد.' });
        }
    });

    fastify.get('/onboarding/edit-status', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.SET_MANAGE_SETTINGS)]
    }, async (request, reply) => {
        try {
            requireLocal(request);
            const status = service.getStatus();
            if (!status.completed) return reply.code(409).send({ error: 'يجب إكمال الإعداد الأول قبل فتح وضع التعديل.' });
            return status;
        } catch (error: any) {
            return reply.code(400).send({ error: error.message || 'تعذر قراءة وضع تعديل الإعداد.' });
        }
    });

    fastify.put('/onboarding/edit-progress', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.SET_MANAGE_SETTINGS)]
    }, async (request, reply) => {
        try {
            requireLocal(request);
            if (!service.getStatus().completed) return reply.code(409).send({ error: 'الإعداد الأول غير مكتمل.' });
            return service.saveProgress(progressSchema.parse(request.body));
        } catch (error: any) {
            return reply.code(400).send({ error: error.message || 'تعذر حفظ تعديلات الإعداد.' });
        }
    });

    fastify.post('/onboarding/edit/printers/test', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.SET_MANAGE_SETTINGS)]
    }, async (request, reply) => {
        try {
            requireLocal(request);
            return await service.createPrinterTest(printerTestSchema.parse(request.body));
        } catch (error: any) {
            return reply.code(400).send({ error: error.message || 'تعذر إنشاء اختبار الطباعة.' });
        }
    });

    fastify.post('/onboarding/edit/printers/full-path-test', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.SET_MANAGE_SETTINGS)]
    }, async (request, reply) => {
        try {
            requireLocal(request);
            return await service.fullPathPrinterTest(printerTestSchema.parse(request.body));
        } catch (error: any) {
            const stages = (error as any)?.stages;
            if (stages) return reply.code(400).send({ error: error.message || 'تعذر اختبار مسار الطباعة.', stages });
            return reply.code(400).send({ error: error.message || 'تعذر اختبار مسار الطباعة.' });
        }
    });

    fastify.post('/onboarding/edit/printers/test-result', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.SET_MANAGE_SETTINGS)]
    }, async (request, reply) => {
        try {
            requireLocal(request);
            return service.completePrinterTest(printerResultSchema.parse(request.body));
        } catch (error: any) {
            return reply.code(400).send({ error: error.message || 'تعذر حفظ نتيجة اختبار الطباعة.' });
        }
    });

    fastify.post('/onboarding/edit-complete', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.SET_MANAGE_SETTINGS)]
    }, async (request, reply) => {
        try {
            requireLocal(request);
            if (!request.user?.userId) return reply.code(401).send({ error: 'Unauthorized' });
            return service.completeEdit(request.user.userId);
        } catch (error: any) {
            return reply.code(400).send({ error: error.message || 'تعذر إنهاء وضع تعديل الإعداد.' });
        }
    });
}
