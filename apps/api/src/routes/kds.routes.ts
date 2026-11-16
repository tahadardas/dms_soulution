import { FastifyInstance } from 'fastify';
import z from 'zod';
import { KDSService } from '../services/kds.service';
import { getDB } from '../database';
import { authenticate } from '../middleware/auth';
import { requirePermission } from '../middleware/rbac';
import { auditAction } from '../middleware/audit';
import { PERMISSIONS } from '../config/permissions';
import { parseBody } from './validation';

const ticketIdParam = z.object({ id: z.string().min(1) });
const lineIdParam = z.object({ id: z.coerce.number().int().positive() });
const stationIdParam = z.object({ id: z.coerce.number().int().positive() });

const TicketStatusSchema = z.object({
    status: z.enum(['PENDING', 'PREPARING', 'READY', 'SERVED', 'CANCELLED'])
});

const TicketLineStatusSchema = z.object({
    status: z.enum(['PENDING', 'PREPARING', 'READY', 'CANCELLED'])
});

const StationBodySchema = z.object({
    name: z.string().trim().min(1, 'اسم محطة المطبخ مطلوب.'),
    code: z.string().trim().optional().nullable(),
    isActive: z.boolean().optional(),
    sortOrder: z.coerce.number().int().optional()
}).strict();

export async function kdsRoutes(fastify: FastifyInstance) {
    const service = new KDSService(getDB());
    const scopedBranch = (request: any): number | undefined => request.user?.role === 'admin' ? undefined : request.user?.branchId;

    fastify.get('/kds/stations', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.KDS_VIEW)]
    }, async (request) => {
        const query = request.query as { includeInactive?: string };
        return service.listStations(query.includeInactive === 'true');
    });

    fastify.post('/kds/stations', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.KDS_MANAGE_STATIONS), auditAction('KDS.StationCreate')]
    }, async (request, reply) => {
        const body = parseBody(StationBodySchema, request.body, reply);
        if (!body) return;
        try {
            return service.createStation(body);
        } catch (err: any) {
            reply.status(400).send({ error: err.message });
        }
    });

    fastify.put('/kds/stations/:id', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.KDS_MANAGE_STATIONS), auditAction('KDS.StationUpdate')]
    }, async (request, reply) => {
        const params = stationIdParam.parse(request.params);
        const body = parseBody(StationBodySchema.partial(), request.body, reply);
        if (!body) return;
        try {
            return service.updateStation(params.id, body);
        } catch (err: any) {
            reply.status(400).send({ error: err.message });
        }
    });

    fastify.delete('/kds/stations/:id', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.KDS_MANAGE_STATIONS), auditAction('KDS.StationArchive')]
    }, async (request, reply) => {
        const params = stationIdParam.parse(request.params);
        try {
            return service.archiveStation(params.id);
        } catch (err: any) {
            reply.status(400).send({ error: err.message });
        }
    });

    fastify.get('/kds/tickets', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.KDS_VIEW)]
    }, async (request) => {
        const query = request.query as any;
        return service.listTickets({
            status: query.status,
            stationId: query.stationId ? Number(query.stationId) : undefined,
            date: query.date,
            branchId: scopedBranch(request)
        });
    });

    fastify.get('/kds/tickets/:id', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.KDS_VIEW)]
    }, async (request, reply) => {
        const params = ticketIdParam.parse(request.params);
        const ticket = service.getTicket(params.id, scopedBranch(request));
        if (!ticket) {
            reply.status(404).send({ error: 'تذكرة المطبخ غير موجودة.' });
            return;
        }
        return ticket;
    });

    fastify.patch('/kds/tickets/:id/status', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.KDS_UPDATE), auditAction('KDS.TicketStatusUpdate')]
    }, async (request, reply) => {
        const params = ticketIdParam.parse(request.params);
        const body = parseBody(TicketStatusSchema, request.body, reply);
        if (!body) return;
        try {
            return service.updateTicketStatus(params.id, body.status, scopedBranch(request));
        } catch (err: any) {
            reply.status(400).send({ error: err.message });
        }
    });

    fastify.patch('/kds/ticket-lines/:id/status', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.KDS_UPDATE), auditAction('KDS.TicketLineStatusUpdate')]
    }, async (request, reply) => {
        const params = lineIdParam.parse(request.params);
        const body = parseBody(TicketLineStatusSchema, request.body, reply);
        if (!body) return;
        try {
            return service.updateLineStatus(params.id, body.status, scopedBranch(request));
        } catch (err: any) {
            reply.status(400).send({ error: err.message });
        }
    });

    fastify.post('/kds/tickets/:id/serve', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.KDS_UPDATE), auditAction('KDS.TicketServe')]
    }, async (request, reply) => {
        const params = ticketIdParam.parse(request.params);
        try {
            return service.serveTicket(params.id, scopedBranch(request));
        } catch (err: any) {
            reply.status(400).send({ error: err.message });
        }
    });

    fastify.post('/kds/tickets/:id/cancel', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.KDS_UPDATE), auditAction('KDS.TicketCancel')]
    }, async (request, reply) => {
        const params = ticketIdParam.parse(request.params);
        try {
            return service.cancelTicket(params.id, scopedBranch(request));
        } catch (err: any) {
            reply.status(400).send({ error: err.message });
        }
    });
}
