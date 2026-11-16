import { FastifyInstance } from 'fastify';
import z from 'zod';
import { getDB } from '../database';
import { authenticate } from '../middleware/auth';
import { requirePermission } from '../middleware/rbac';
import { auditAction } from '../middleware/audit';
import { PERMISSIONS } from '../config/permissions';
import { TableService } from '../services/table.service';
import { parseBody } from './validation';

const idParam = z.object({ id: z.coerce.number().int().positive() });
const tableIdParam = z.object({ tableId: z.coerce.number().int().positive() });
const sessionIdParam = z.object({ sessionId: z.string().min(1) });
const orderIdParam = z.object({ orderId: z.string().min(1) });

const optionalText = z.preprocess(
    value => value === null || value === undefined ? undefined : String(value).trim(),
    z.string().optional()
);

const AreaBodySchema = z.object({
    name: z.string().trim().min(1, 'اسم المنطقة مطلوب.'),
    description: optionalText,
    sortOrder: z.coerce.number().int().optional(),
    isActive: z.boolean().optional()
}).strict();

const TableStatusEnum = z.enum(['FREE', 'OCCUPIED', 'RESERVED', 'CLEANING', 'DISABLED']);

const TableBodySchema = z.object({
    areaId: z.union([z.coerce.number().int().positive(), z.null()]).optional(),
    tableNumber: z.string().trim().min(1, 'رقم الطاولة مطلوب.'),
    displayName: optionalText,
    seats: z.coerce.number().int().positive('عدد المقاعد يجب أن يكون أكبر من صفر.').optional(),
    status: TableStatusEnum.optional(),
    isActive: z.boolean().optional(),
    sortOrder: z.coerce.number().int().optional()
}).strict();

const NotesBodySchema = z.object({
    notes: optionalText
}).strict();

const TransferBodySchema = z.object({
    newTableId: z.coerce.number().int().positive(),
    notes: optionalText
}).strict();

const MergeBodySchema = z.object({
    sessionIds: z.array(z.string().min(1)).min(2, 'يجب اختيار جلستين على الأقل.'),
    targetSessionId: z.string().min(1).optional(),
    notes: optionalText
}).strict();

const AssignOrderBodySchema = z.object({
    tableId: z.coerce.number().int().positive(),
    notes: optionalText
}).strict();

export async function tableRoutes(fastify: FastifyInstance) {
    const service = new TableService(getDB());

    fastify.get('/restaurant/areas', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.REST_TABLE_VIEW)]
    }, async (request) => {
        const query = request.query as any;
        return service.listAreas(query.includeInactive === 'true');
    });

    fastify.post('/restaurant/areas', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.REST_TABLE_MANAGE), auditAction('Restaurant.AreaCreate')]
    }, async (request, reply) => {
        const body = parseBody(AreaBodySchema, request.body, reply);
        if (!body) return;
        try {
            return service.createArea(body);
        } catch (err: any) {
            reply.status(400).send({ error: err.message });
        }
    });

    fastify.put('/restaurant/areas/:id', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.REST_TABLE_MANAGE), auditAction('Restaurant.AreaUpdate')]
    }, async (request, reply) => {
        const params = idParam.parse(request.params);
        const body = parseBody(AreaBodySchema.partial(), request.body, reply);
        if (!body) return;
        try {
            return service.updateArea(params.id, body);
        } catch (err: any) {
            reply.status(400).send({ error: err.message });
        }
    });

    fastify.delete('/restaurant/areas/:id', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.REST_TABLE_MANAGE), auditAction('Restaurant.AreaArchive')]
    }, async (request, reply) => {
        const params = idParam.parse(request.params);
        try {
            return service.archiveArea(params.id);
        } catch (err: any) {
            reply.status(400).send({ error: err.message });
        }
    });

    fastify.get('/restaurant/tables', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.REST_TABLE_VIEW)]
    }, async (request) => {
        const query = request.query as any;
        return service.listTables({
            includeInactive: query.includeInactive === 'true',
            areaId: query.areaId ? Number(query.areaId) : undefined
        });
    });

    fastify.post('/restaurant/tables', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.REST_TABLE_MANAGE), auditAction('Restaurant.TableCreate')]
    }, async (request, reply) => {
        const body = parseBody(TableBodySchema, request.body, reply);
        if (!body) return;
        try {
            return service.createTable(body);
        } catch (err: any) {
            reply.status(400).send({ error: err.message });
        }
    });

    fastify.put('/restaurant/tables/:id', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.REST_TABLE_MANAGE), auditAction('Restaurant.TableUpdate')]
    }, async (request, reply) => {
        const params = idParam.parse(request.params);
        const body = parseBody(TableBodySchema.partial(), request.body, reply);
        if (!body) return;
        try {
            return service.updateTable(params.id, body);
        } catch (err: any) {
            reply.status(400).send({ error: err.message });
        }
    });

    fastify.delete('/restaurant/tables/:id', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.REST_TABLE_MANAGE), auditAction('Restaurant.TableArchive')]
    }, async (request, reply) => {
        const params = idParam.parse(request.params);
        try {
            return service.archiveTable(params.id);
        } catch (err: any) {
            reply.status(400).send({ error: err.message });
        }
    });

    fastify.get('/restaurant/tables/board', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.REST_TABLE_VIEW)]
    }, async () => {
        return service.getBoard();
    });

    fastify.get('/restaurant/tables/:tableId/open-check', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.REST_TABLE_VIEW)]
    }, async (request, reply) => {
        const params = tableIdParam.parse(request.params);
        try {
            const { POSService } = await import('../services/pos.service');
            const posService = new POSService(getDB());
            return posService.getOpenCheckByTable(params.tableId);
        } catch (err: any) {
            reply.status(400).send({ error: err.message });
        }
    });

    fastify.post('/restaurant/tables/:tableId/open', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.REST_TABLE_OPEN), auditAction('Restaurant.TableOpen')]
    }, async (request, reply) => {
        const params = tableIdParam.parse(request.params);
        const body = parseBody(NotesBodySchema, request.body, reply);
        if (!body) return;
        try {
            return service.openTable(params.tableId, request.user?.userId, body.notes);
        } catch (err: any) {
            reply.status(400).send({ error: err.message });
        }
    });

    fastify.post('/restaurant/table-sessions/:sessionId/close', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.REST_TABLE_CLOSE), auditAction('Restaurant.TableClose')]
    }, async (request, reply) => {
        const params = sessionIdParam.parse(request.params);
        const body = parseBody(NotesBodySchema, request.body, reply);
        if (!body) return;
        try {
            return service.closeSession(params.sessionId, request.user?.userId, body.notes);
        } catch (err: any) {
            reply.status(400).send({ error: err.message });
        }
    });

    fastify.post('/restaurant/table-sessions/:sessionId/transfer', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.REST_TABLE_TRANSFER), auditAction('Restaurant.TableTransfer')]
    }, async (request, reply) => {
        const params = sessionIdParam.parse(request.params);
        const body = parseBody(TransferBodySchema, request.body, reply);
        if (!body) return;
        try {
            return service.transferSession(params.sessionId, body.newTableId, request.user?.userId, body.notes);
        } catch (err: any) {
            reply.status(400).send({ error: err.message });
        }
    });

    fastify.post('/restaurant/table-sessions/merge', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.REST_TABLE_MERGE), auditAction('Restaurant.TableMerge')]
    }, async (request, reply) => {
        const body = parseBody(MergeBodySchema, request.body, reply);
        if (!body) return;
        try {
            return service.mergeSessions(body.sessionIds, body.targetSessionId, request.user?.userId, body.notes);
        } catch (err: any) {
            reply.status(400).send({ error: err.message });
        }
    });

    fastify.post('/restaurant/orders/:orderId/assign-table', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.REST_TABLE_OPEN), auditAction('Restaurant.OrderAssignTable')]
    }, async (request, reply) => {
        const params = orderIdParam.parse(request.params);
        const body = parseBody(AssignOrderBodySchema, request.body, reply);
        if (!body) return;
        try {
            return service.assignOrderToTable(params.orderId, body.tableId, request.user?.userId, body.notes);
        } catch (err: any) {
            reply.status(400).send({ error: err.message });
        }
    });
}
