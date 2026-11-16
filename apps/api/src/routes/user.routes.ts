import { FastifyInstance } from 'fastify';
import { UserService } from '../services/userService';
import { authenticate } from '../middleware/auth';
import { requirePermission } from '../middleware/rbac';
import { PERMISSIONS } from '../config/permissions';
import { auditAction } from '../middleware/audit';
import z from 'zod';
import { parseBody } from './validation';

const UserPermissionBodySchema = z.object({
    permissions: z.array(z.string().trim().min(1)).nullable()
}).strict();

export default async function userRoutes(fastify: FastifyInstance) {
    const service = new UserService();

    fastify.get('/users', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.SET_MANAGE_USERS)]
    }, async () => {
        return service.listUsers();
    });

    fastify.get('/users/roles', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.SET_MANAGE_USERS)]
    }, async () => {
        return service.listRoles();
    });

    fastify.get('/users/permissions', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.SET_MANAGE_USERS)]
    }, async () => {
        return { items: service.listPermissions() };
    });

    fastify.get('/users/:id/permissions', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.SET_MANAGE_USERS)]
    }, async (request, reply) => {
        try {
            const { id } = request.params as { id: string };
            return service.getUserPermissions(Number(id));
        } catch (err: any) {
            reply.status(404).send({ error: err.message });
        }
    });

    fastify.put('/users/:id/permissions', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.SET_MANAGE_USERS), auditAction('User.PermissionsUpdate')]
    }, async (request, reply) => {
        const body = parseBody(UserPermissionBodySchema, request.body, reply);
        if (!body) return;
        try {
            const { id } = request.params as { id: string };
            return service.setUserPermissions(Number(id), body.permissions);
        } catch (err: any) {
            reply.status(400).send({ error: err.message });
        }
    });

    fastify.post('/users', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.SET_MANAGE_USERS)]
    }, async (request) => {
        return service.createUser(request.body as any);
    });

    fastify.put('/users/:id', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.SET_MANAGE_USERS)]
    }, async (request) => {
        const { id } = request.params as { id: string };
        return service.updateUser(Number(id), request.body as any);
    });

    fastify.delete('/users/:id', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.SET_MANAGE_USERS)]
    }, async (request) => {
        const { id } = request.params as { id: string };
        return service.deleteUser(Number(id));
    });
}
