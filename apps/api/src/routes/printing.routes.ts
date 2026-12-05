import { FastifyInstance } from 'fastify';
import { PrintingService } from '../services/printingService';
import { getDB } from '../database';
import { authenticate } from '../middleware/auth';
import { authenticateDeviceAgent, readDeviceAgentCredential } from '../middleware/deviceAgent';
import { requireAnyPermission, requirePermission } from '../middleware/rbac';
import { auditAction } from '../middleware/audit';
import { PERMISSIONS } from '../config/permissions';
import { LanIdentityService } from '../services/lanIdentityService';
import { z } from 'zod';

const flagSchema = z.union([z.boolean(), z.literal(0), z.literal(1)]);
const templateBodySchema = z.object({
    id: z.number().optional(),
    name: z.string().trim().min(1, 'اسم القالب مطلوب.').max(120),
    type: z.enum(['RECEIPT', 'KOT', 'Z_REPORT']),
    content: z.string().max(30000).refine(value => value.trim().length > 0, 'محتوى القالب مطلوب.'),
    restaurant_name: z.string().max(160).nullable().optional(),
    receipt_header: z.string().max(300).nullable().optional(),
    receipt_phone: z.string().max(80).nullable().optional(),
    receipt_address: z.string().max(300).nullable().optional(),
    receipt_footer: z.string().max(300).nullable().optional(),
    paper_width: z.union([z.literal(58), z.literal(80)]).nullable().optional(),
    show_phone: flagSchema.optional(),
    show_address: flagSchema.optional(),
    show_zero_tax: flagSchema.optional(),
    show_zero_service: flagSchema.optional(),
    is_default: flagSchema.optional(),
    is_active: flagSchema.optional()
}).strict();

const templatePreviewBodySchema = templateBodySchema.pick({
    type: true,
    content: true,
    restaurant_name: true,
    receipt_header: true,
    receipt_phone: true,
    receipt_address: true,
    receipt_footer: true,
    paper_width: true,
    show_phone: true,
    show_address: true,
    show_zero_tax: true,
    show_zero_service: true
}).extend({
    payload: z.record(z.string(), z.unknown())
}).strict();

const templateTestPrintBodySchema = templatePreviewBodySchema.extend({
    deviceKey: z.string().trim().max(200).nullable().optional()
}).strict();

const deviceBindingBodySchema = z.object({
    deviceKey: z.string().trim().min(1).max(200),
    workstationName: z.string().trim().min(1).max(120),
    branchId: z.number().int().positive().nullable().optional(),
    receiptPrinterName: z.string().trim().max(260).nullable().optional(),
    receiptPaperWidth: z.union([z.literal(58), z.literal(80)]).optional(),
    receiptTemplateId: z.number().int().positive().nullable().optional(),
    kitchenPrinterName: z.string().trim().max(260).nullable().optional(),
    kitchenPaperWidth: z.union([z.literal(58), z.literal(80)]).optional(),
    kitchenTemplateId: z.number().int().positive().nullable().optional()
}).strict();

const routeScopeTypeSchema = z.enum(['CATEGORY', 'STATION', 'WORKSTATION', 'REPORT', 'DEFAULT']);
const printerRouteFields = {
    scope_type: routeScopeTypeSchema.optional(),
    scope_value: z.string().trim().max(200).nullable().optional(),
    job_type: z.enum(['KOT', 'RECEIPT', 'REPORT']).optional(),
    branch_id: z.number().int().positive().nullable().optional(),
    printer_id: z.number().int().positive().optional(),
    template_id: z.number().int().positive().nullable().optional(),
    is_active: z.union([z.boolean(), z.literal(0), z.literal(1)]).optional()
};
const createPrinterRouteBodySchema = z.object({
    ...printerRouteFields,
    scope_type: routeScopeTypeSchema.default('DEFAULT'),
    job_type: z.enum(['KOT', 'RECEIPT', 'REPORT']),
    printer_id: z.number().int().positive()
});
const updatePrinterRouteBodySchema = z.object(printerRouteFields);

const parseRequestBody = <T>(schema: z.ZodType<T>, body: unknown): T => {
    const parsed = schema.safeParse(body);
    if (!parsed.success) {
        throw new Error(parsed.error.issues[0]?.message || 'بيانات الطباعة غير صالحة.');
    }
    return parsed.data;
};

export async function printingRoutes(fastify: FastifyInstance) {
    const db = getDB();
    const printingService = new PrintingService(db);
    const managePrinting = [authenticate, requirePermission(PERMISSIONS.SET_MANAGE_PRINTERS)];
    const managerLocalAgentPermission = requireAnyPermission([
            PERMISSIONS.SET_MANAGE_PRINTERS,
            PERMISSIONS.PRINTING_MANAGE
        ]);
    const useLocalAgent = async (request: any, reply: any) => {
        if (readDeviceAgentCredential(request)) {
            return authenticateDeviceAgent(request, reply);
        }
        // Paired agents authenticate with their own DMS-Agent credential. The
        // JWT fallback is manager-only so a cashier cannot name another station's
        // deviceKey and read or drain its print jobs.
        await authenticate(request, reply);
        if (!reply.sent) await managerLocalAgentPermission(request, reply);
    };
    const assertBoundAgent = (request: any, deviceKey: string, branchId?: number | null) => {
        const agent = request.deviceAgent;
        if (!agent) return;
        if (!deviceKey || agent.deviceKey !== deviceKey) {
            new LanIdentityService(db).recordAgentViolation(agent, deviceKey, request.url);
            throw new Error('لا تملك المحطة صلاحية الوصول إلى مهام جهاز آخر.');
        }
        if (branchId !== undefined && branchId !== null && agent.branchId !== branchId) {
            new LanIdentityService(db).recordAgentViolation(agent, deviceKey, request.url);
            throw new Error('فرع المحطة لا يطابق فرع الطلب.');
        }
    };

    fastify.get('/printers', {
        preHandler: managePrinting
    }, async () => {
        return { items: printingService.listPrinters() };
    });

    // Devices known to the server (the main computer and paired clients), used to pick
    // the central print device in printing settings.
    fastify.get('/workstations', {
        preHandler: managePrinting
    }, async () => {
        return { items: printingService.listWorkstations() };
    });

    fastify.post('/printers', {
        preHandler: managePrinting
    }, async (request, reply) => {
        try {
            return printingService.createPrinter(request.body as any);
        } catch (error: any) {
            reply.status(400).send({ error: error.message });
        }
    });

    fastify.put('/printers/:id', {
        preHandler: managePrinting
    }, async (request, reply) => {
        const { id } = request.params as { id: string };
        try {
            return printingService.updatePrinter(Number(id), request.body as any);
        } catch (error: any) {
            reply.status(400).send({ error: error.message });
        }
    });

    fastify.delete('/printers/:id', {
        preHandler: managePrinting
    }, async (request, reply) => {
        const { id } = request.params as { id: string };
        try {
            return printingService.deletePrinter(Number(id));
        } catch (error: any) {
            reply.status(400).send({ error: error.message });
        }
    });

    fastify.post('/printers/:id/test', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.PRINTER_TEST), auditAction('Printing.TestPrinter')]
    }, async (request, reply) => {
        const { id } = request.params as { id: string };
        const body = request.body as { processNow?: boolean } | undefined;
        try {
            return await printingService.testPrinter(Number(id), body?.processNow !== false);
        } catch (error: any) {
            reply.status(400).send({ error: error.message });
        }
    });

    fastify.post('/printers/test-connection', {
        preHandler: managePrinting
    }, async (request, reply) => {
        try {
            return await printingService.testConnection(request.body as any);
        } catch (error: any) {
            reply.status(400).send({ error: error.message });
        }
    });

    fastify.post('/printers/test-unsaved', {
        preHandler: managePrinting
    }, async (request, reply) => {
        try {
            return await printingService.testUnsavedPrinter(request.body as any);
        } catch (error: any) {
            reply.status(400).send({ error: error.message });
        }
    });

    fastify.get('/routes', {
        preHandler: managePrinting
    }, async () => {
        return { items: printingService.listRoutes() };
    });

    fastify.post('/routes', {
        preHandler: managePrinting
    }, async (request, reply) => {
        try {
            const body = parseRequestBody(createPrinterRouteBodySchema, request.body ?? {});
            return printingService.createRoute(body as any);
        } catch (error: any) {
            reply.status(400).send({ error: error.message });
        }
    });

    fastify.put('/routes/:id', {
        preHandler: managePrinting
    }, async (request, reply) => {
        const { id } = request.params as { id: string };
        try {
            const body = parseRequestBody(updatePrinterRouteBodySchema, request.body ?? {});
            return printingService.updateRoute(Number(id), body);
        } catch (error: any) {
            reply.status(400).send({ error: error.message });
        }
    });

    fastify.delete('/routes/:id', {
        preHandler: managePrinting
    }, async (request, reply) => {
        const { id } = request.params as { id: string };
        try {
            return printingService.deleteRoute(Number(id));
        } catch (error: any) {
            reply.status(400).send({ error: error.message });
        }
    });

    fastify.get('/templates', {
        preHandler: managePrinting
    }, async (request) => {
        const { includeInactive } = (request.query ?? {}) as { includeInactive?: string };
        return { items: printingService.listTemplates(includeInactive === 'true') };
    });

    fastify.post('/templates/preview', {
        preHandler: managePrinting
    }, async (request, reply) => {
        try {
            return printingService.previewTemplate(parseRequestBody(templatePreviewBodySchema, request.body) as any);
        } catch (error: any) {
            reply.status(400).send({ error: error.message });
        }
    });

    fastify.post('/templates/test-print', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.PRINTER_TEST), auditAction('Printing.TestTemplate')]
    }, async (request, reply) => {
        try {
            return await printingService.testTemplatePrint(parseRequestBody(templateTestPrintBodySchema, request.body) as any);
        } catch (error: any) {
            reply.status(400).send({ error: error.message });
        }
    });

    const fullPathTestBodySchema = z.object({
        type: z.enum(['RECEIPT', 'KOT', 'REPORT', 'TEST']).default('RECEIPT'),
        workstationKey: z.string().trim().max(200).nullable().optional(),
        deviceKey: z.string().trim().max(200).nullable().optional(),
        branchId: z.number().int().positive().nullable().optional(),
        paperWidth: z.union([z.literal(58), z.literal(80)]).nullable().optional(),
        printerId: z.number().int().positive().nullable().optional(),
        categoryId: z.number().int().positive().nullable().optional()
    }).strict();

    // «اختبار مسار DMS الكامل»: API → Job → Route → Desktop → Windows with per-stage status.
    fastify.post('/jobs/full-path-test', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.PRINTER_TEST), auditAction('Printing.FullPathTest')]
    }, async (request, reply) => {
        const parsed = fullPathTestBodySchema.safeParse(request.body);
        if (!parsed.success) {
            reply.status(400).send({ error: parsed.error.issues[0]?.message || 'بيانات اختبار المسار غير صالحة.' });
            return;
        }
        const body = parsed.data;
        try {
            return await printingService.createRoutedTestPrint({
                type: body.type,
                workstationKey: body.workstationKey || body.deviceKey || null,
                branchId: body.branchId ?? null,
                paperWidth: body.paperWidth ?? null,
                printerId: body.printerId ?? null,
                categoryId: body.categoryId ?? null
            });
        } catch (error: any) {
            const stages = (error as any)?.stages;
            if (stages) reply.status(400).send({ error: error.message, stages });
            else reply.status(400).send({ error: error.message });
        }
    });

    fastify.get('/jobs/:id/trace', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.PRINTER_TEST)]
    }, async (request, reply) => {
        const { id } = request.params as { id: string };
        const { deviceKey } = (request.query ?? {}) as { deviceKey?: string };
        try {
            return printingService.getJobRouteTrace(id, deviceKey ?? null);
        } catch (error: any) {
            reply.status(404).send({ error: error.message });
        }
    });

    fastify.post('/templates', {
        preHandler: managePrinting
    }, async (request, reply) => {
        try {
            return printingService.createTemplate(parseRequestBody(templateBodySchema, request.body) as any);
        } catch (error: any) {
            reply.status(400).send({ error: error.message });
        }
    });

    fastify.put('/templates/:id', {
        preHandler: managePrinting
    }, async (request, reply) => {
        const { id } = request.params as { id: string };
        try {
            return printingService.updateTemplate(Number(id), parseRequestBody(templateBodySchema, request.body) as any);
        } catch (error: any) {
            reply.status(400).send({ error: error.message });
        }
    });

    fastify.delete('/templates/:id', {
        preHandler: managePrinting
    }, async (request, reply) => {
        const { id } = request.params as { id: string };
        try {
            return printingService.deleteTemplate(Number(id));
        } catch (error: any) {
            reply.status(400).send({ error: error.message });
        }
    });

    fastify.get('/jobs', {
        preHandler: managePrinting
    }, async (request) => {
        const { status, type, limit } = request.query as any;
        return printingService.listJobs({ status, type, limit: limit ? Number(limit) : undefined });
    });

    fastify.post('/jobs/recover-stale', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.SET_MANAGE_PRINTERS), auditAction('Printing.RecoverStaleLocks')]
    }, async (request) => {
        const { staleMinutes } = (request.body ?? {}) as { staleMinutes?: number };
        return printingService.recoverStaleLocks(Number(staleMinutes) || 90);
    });

    fastify.post('/device-bindings', {
        preHandler: [useLocalAgent]
    }, async (request, reply) => {
        try {
            const input = parseRequestBody(deviceBindingBodySchema, request.body);
            assertBoundAgent(request, input.deviceKey, input.branchId);
            return printingService.upsertDeviceBinding(input);
        } catch (error: any) {
            reply.status(400).send({ error: error.message });
        }
    });

    fastify.get('/jobs/pending-local', {
        preHandler: [useLocalAgent]
    }, async (request, reply) => {
        const { deviceKey, limit } = request.query as { deviceKey?: string; limit?: string };
        try {
            assertBoundAgent(request, deviceKey || '');
            return { items: printingService.listPendingLocalJobs(deviceKey || '', limit ? Number(limit) : 20) };
        } catch (error: any) {
            reply.status(400).send({ error: error.message });
        }
    });

    fastify.get('/jobs/:id', {
        preHandler: managePrinting
    }, async (request) => {
        const { id } = request.params as { id: string };
        return printingService.getJobStatus(id);
    });

    fastify.post('/jobs/:id/retry', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.SET_MANAGE_PRINTERS), auditAction('Printing.RetryJob')]
    }, async (request) => {
        const { id } = request.params as { id: string };
        const body = (request.body ?? {}) as { reason?: string };
        return printingService.retryJob(id, {
            userId: request.user?.userId ?? null,
            reason: body.reason ? String(body.reason).trim().slice(0, 300) : null
        });
    });

    fastify.post('/jobs/:id/lock', {
        preHandler: [useLocalAgent]
    }, async (request, reply) => {
        const { id } = request.params as { id: string };
        const { deviceKey } = (request.body ?? {}) as { deviceKey?: string };
        try {
            assertBoundAgent(request, deviceKey || '');
            return printingService.lockLocalJob({ jobId: id, deviceKey: deviceKey || '' });
        } catch (error: any) {
            reply.status(409).send({ error: error.message });
        }
    });

    fastify.post('/jobs/:id/submitted', {
        preHandler: [useLocalAgent]
    }, async (request, reply) => {
        const { id } = request.params as { id: string };
        const { deviceKey } = (request.body ?? {}) as { deviceKey?: string };
        try {
            assertBoundAgent(request, deviceKey || '');
            return printingService.markPrintSubmitted({ jobId: id, deviceKey: deviceKey || '' });
        } catch (error: any) {
            reply.status(409).send({ error: error.message });
        }
    });

    fastify.post('/jobs/:id/complete', {
        preHandler: [useLocalAgent]
    }, async (request, reply) => {
        const { id } = request.params as { id: string };
        const { deviceKey } = (request.body ?? {}) as { deviceKey?: string };
        try {
            assertBoundAgent(request, deviceKey || '');
            return printingService.completeLocalJob({ jobId: id, deviceKey: deviceKey || '' });
        } catch (error: any) {
            reply.status(409).send({ error: error.message });
        }
    });

    fastify.get('/jobs/:id/attempts', {
        preHandler: managePrinting
    }, async (request) => {
        const { id } = request.params as { id: string };
        return { items: printingService.listJobAttempts(id) };
    });

    fastify.post('/jobs/:id/fail', {
        preHandler: [useLocalAgent]
    }, async (request, reply) => {
        const { id } = request.params as { id: string };
        const { deviceKey, errorMessage } = (request.body ?? {}) as { deviceKey?: string; errorMessage?: string };
        try {
            assertBoundAgent(request, deviceKey || '');
            return printingService.failLocalJob({
                jobId: id,
                deviceKey: deviceKey || '',
                errorMessage: errorMessage || 'Local printer failed'
            });
        } catch (error: any) {
            reply.status(409).send({ error: error.message });
        }
    });

    fastify.post('/process-queue', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.SET_MANAGE_PRINTERS), auditAction('Printing.ProcessQueue')]
    }, async (request) => {
        const { limit } = request.query as any;
        return printingService.processQueue(limit ? Number(limit) : 20);
    });

    fastify.post('/workstations/register', {
        preHandler: [useLocalAgent]
    }, async (request, reply) => {
        const body = request.body as { deviceKey?: string; name?: string; branchId?: number | null };
        try {
            if (request.deviceAgent) throw new Error('المحطة المرتبطة لا يمكنها تغيير هويتها عبر التسجيل القديم.');
            return printingService.registerWorkstation({
                deviceKey: body.deviceKey || '',
                name: body.name || '',
                branchId: body.branchId ?? null
            });
        } catch (error: any) {
            reply.status(400).send({ error: error.message });
        }
    });

    fastify.post('/workstations/:deviceKey/heartbeat', {
        preHandler: [useLocalAgent]
    }, async (request, reply) => {
        const { deviceKey } = request.params as { deviceKey: string };
        try {
            assertBoundAgent(request, deviceKey);
            if (request.deviceAgent) return new LanIdentityService(db).heartbeat(request.deviceAgent);
            return printingService.heartbeatWorkstation(deviceKey);
        } catch (error: any) {
            reply.status(404).send({ error: error.message });
        }
    });
}
