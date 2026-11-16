import { FastifyInstance } from 'fastify';
import z from 'zod';
import { POSLayoutSchema, CreatePOSLayoutTemplateSchema, UpdatePOSLayoutTemplateSchema } from '@dms/shared';
import { POSLayoutService } from '../services/posLayout.service';
import { getDB } from '../database';
import { authenticate } from '../middleware/auth';
import { requireAnyPermission, requirePermission } from '../middleware/rbac';
import { auditAction } from '../middleware/audit';
import { PERMISSIONS } from '../config/permissions';
import { parseBody } from './validation';

const idParamSchema = z.object({ id: z.string().min(1) }).strict();
const stationIdParamSchema = z.object({ stationId: z.string().min(1) }).strict();
const cloneBodySchema = z.object({}).strict();
const stationAssignBodySchema = z.object({
    layout_template_id: z.string().nullable().optional(),
    layout_json: POSLayoutSchema.nullable().optional()
}).strict();
const preferencesBodySchema = z.object({
    station_id: z.string().nullable().optional(),
    layout_template_id: z.string().nullable().optional(),
    preferences_json: z.record(z.unknown()).nullable().optional()
}).strict();

export async function posLayoutRoutes(fastify: FastifyInstance) {
    const db = getDB();
    const service = new POSLayoutService(db);

    fastify.get('/pos-layouts/templates', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.POS_LAYOUT_VIEW)]
    }, async (request, reply) => {
        const query = request.query as any;
        return service.listTemplates({ includeInactive: query.includeInactive === 'true' });
    });

    fastify.get('/pos-layouts/templates/:id', {
        preHandler: [authenticate, requireAnyPermission([PERMISSIONS.POS_LAYOUT_VIEW, PERMISSIONS.POS_SALE])]
    }, async (request, reply) => {
        const { id } = idParamSchema.parse(request.params);
        const template = service.getTemplate(id);
        if (!template) {
            reply.status(404).send({ error: 'القالب غير موجود.' });
            return;
        }
        return template;
    });

    fastify.post('/pos-layouts/templates', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.POS_LAYOUT_MANAGE), auditAction('POS.LayoutTemplateCreate')]
    }, async (request, reply) => {
        const userId = (request as any).user?.userId;
        if (!userId) {
            reply.status(401).send({ error: 'غير مصرح بتنفيذ العملية.' });
            return;
        }
        const body = parseBody(CreatePOSLayoutTemplateSchema, request.body, reply);
        if (!body) return;
        try {
            return service.createTemplate(body, userId);
        } catch (err: any) {
            reply.status(400).send({ error: err.message });
        }
    });

    fastify.put('/pos-layouts/templates/:id', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.POS_LAYOUT_MANAGE), auditAction('POS.LayoutTemplateUpdate')]
    }, async (request, reply) => {
        const { id } = idParamSchema.parse(request.params);
        const userId = (request as any).user?.userId;
        if (!userId) {
            reply.status(401).send({ error: 'غير مصرح بتنفيذ العملية.' });
            return;
        }
        const body = parseBody(UpdatePOSLayoutTemplateSchema, request.body, reply);
        if (!body) return;
        try {
            return service.updateTemplate(id, body, userId);
        } catch (err: any) {
            reply.status(400).send({ error: err.message });
        }
    });

    fastify.delete('/pos-layouts/templates/:id', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.POS_LAYOUT_MANAGE), auditAction('POS.LayoutTemplateDelete')]
    }, async (request, reply) => {
        const { id } = idParamSchema.parse(request.params);
        const userId = (request as any).user?.userId;
        if (!userId) {
            reply.status(401).send({ error: 'غير مصرح بتنفيذ العملية.' });
            return;
        }
        try {
            service.deleteTemplate(id, userId);
            reply.status(204).send();
        } catch (err: any) {
            reply.status(400).send({ error: err.message });
        }
    });

    fastify.post('/pos-layouts/templates/:id/clone', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.POS_LAYOUT_MANAGE), auditAction('POS.LayoutTemplateClone')]
    }, async (request, reply) => {
        const { id } = idParamSchema.parse(request.params);
        const userId = (request as any).user?.userId;
        if (!userId) {
            reply.status(401).send({ error: 'غير مصرح بتنفيذ العملية.' });
            return;
        }
        try {
            return service.cloneTemplate(id, userId);
        } catch (err: any) {
            reply.status(400).send({ error: err.message });
        }
    });

    fastify.get('/pos-layouts/stations/:stationId/resolved', {
        preHandler: [authenticate, requireAnyPermission([PERMISSIONS.POS_LAYOUT_VIEW, PERMISSIONS.POS_SALE])]
    }, async (request) => {
        const { stationId } = stationIdParamSchema.parse(request.params);
        return service.resolveStationLayout(stationId);
    });

    fastify.get('/pos-layouts/stations/:stationId', {
        preHandler: [authenticate, requireAnyPermission([PERMISSIONS.POS_LAYOUT_VIEW, PERMISSIONS.POS_SALE])]
    }, async (request) => {
        const { stationId } = stationIdParamSchema.parse(request.params);
        return service.getStationLayout(stationId);
    });

    fastify.put('/pos-layouts/stations/:stationId', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.POS_LAYOUT_ASSIGN), auditAction('POS.LayoutAssignStation')]
    }, async (request, reply) => {
        const { stationId } = stationIdParamSchema.parse(request.params);
        const userId = (request as any).user?.userId;
        if (!userId) {
            reply.status(401).send({ error: 'غير مصرح بتنفيذ العملية.' });
            return;
        }
        const body = parseBody(stationAssignBodySchema, request.body, reply);
        if (!body) return;
        try {
            return service.assignLayoutToStation(stationId, body, userId);
        } catch (err: any) {
            reply.status(400).send({ error: err.message });
        }
    });

    fastify.delete('/pos-layouts/stations/:stationId/reset', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.POS_LAYOUT_RESET), auditAction('POS.LayoutResetStation')]
    }, async (request, reply) => {
        const { stationId } = stationIdParamSchema.parse(request.params);
        const userId = (request as any).user?.userId;
        if (!userId) {
            reply.status(401).send({ error: 'غير مصرح بتنفيذ العملية.' });
            return;
        }
        try {
            service.resetStationLayout(stationId, userId);
            reply.status(204).send();
        } catch (err: any) {
            reply.status(400).send({ error: err.message });
        }
    });

    fastify.get('/pos-layouts/preferences', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.POS_LAYOUT_VIEW)]
    }, async (request, reply) => {
        const userId = (request as any).user?.userId;
        if (!userId) {
            reply.status(401).send({ error: 'غير مصرح بتنفيذ العملية.' });
            return;
        }
        const stationId = (request.query as any).stationId || null;
        return service.getUserPreferences(userId, stationId) || {};
    });

    fastify.put('/pos-layouts/preferences', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.POS_LAYOUT_VIEW), auditAction('POS.LayoutUpdatePreferences')]
    }, async (request, reply) => {
        const userId = (request as any).user?.userId;
        if (!userId) {
            reply.status(401).send({ error: 'غير مصرح بتنفيذ العملية.' });
            return;
        }
        const body = parseBody(preferencesBodySchema, request.body, reply);
        if (!body) return;
        return service.updateUserPreferences(userId, body);
    });

    fastify.post('/pos-layouts/validate', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.POS_LAYOUT_MANAGE)]
    }, async (request, reply) => {
        const result = service.validateLayoutJson(request.body);
        if (!result.valid) {
            reply.status(400).send(result);
            return;
        }
        return result;
    });
}
