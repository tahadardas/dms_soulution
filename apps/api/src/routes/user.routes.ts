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

const UserMutationSchema = z.object({
    username: z.string().trim().min(3).max(80),
    password: z.string().min(1).max(128).optional(),
    role_id: z.string().trim().min(1).max(80),
    branch_id: z.number().int().positive().nullable().optional(),
    settings: z.record(z.unknown()).optional(),
    is_active: z.boolean().optional(),
    permissions: z.array(z.string().trim().min(1)).nullable().optional()
}).strict();

const UpdateUserMutationSchema = UserMutationSchema.partial().refine(
    body => Object.keys(body).length > 0,
    { message: 'At least one field is required' }
);

const actorFrom = (request: any) => ({
    userId: Number(request.user.userId),
    roleId: String(request.user.role)
});

export default async function userRoutes(fastify: FastifyInstance) {
    const service = new UserService();

    fastify.get('/users', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.SET_MANAGE_USERS)]
    }, async (request) => {
        return service.listUsers(actorFrom(request));
    });

    fastify.get('/users/roles', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.SET_MANAGE_USERS)]
    }, async () => {
        return service.listRoles();
    });

    fastify.get('/users/permissions', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.SET_MANAGE_ROLES)]
    }, async () => {
        return { items: service.listPermissions() };
    });

    fastify.get('/users/:id/permissions', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.SET_MANAGE_ROLES)]
    }, async (request) => {
        const { id } = request.params as { id: string };
        return service.getUserPermissions(Number(id), actorFrom(request));
    });

    fastify.put('/users/:id/permissions', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.SET_MANAGE_ROLES), auditAction('User.PermissionsUpdate')]
    }, async (request, reply) => {
        const body = parseBody(UserPermissionBodySchema, request.body, reply);
        if (!body) return;
        const { id } = request.params as { id: string };
        return service.setUserPermissions(Number(id), body.permissions, actorFrom(request));
    });

    fastify.post('/users', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.SET_MANAGE_USERS), auditAction('User.Create')]
    }, async (request, reply) => {
        const body = parseBody(UserMutationSchema, request.body, reply);
        if (!body) return;
        if (!body.password) return reply.status(422).send({ code: 'VALIDATION_ERROR', requestId: String(request.id), details: [{ field: 'password', message: 'Required' }] });
        return service.createUser(body, actorFrom(request));
    });

    fastify.put('/users/:id', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.SET_MANAGE_USERS), auditAction('User.Update')]
    }, async (request, reply) => {
        const body = parseBody(UpdateUserMutationSchema, request.body, reply);
        if (!body) return;
        const { id } = request.params as { id: string };
        return service.updateUser(Number(id), body, actorFrom(request));
    });

    fastify.delete('/users/:id', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.SET_MANAGE_USERS), auditAction('User.Delete')]
    }, async (request) => {
        const { id } = request.params as { id: string };
        return service.deleteUser(Number(id), actorFrom(request));
    });
}
