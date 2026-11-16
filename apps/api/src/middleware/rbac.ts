import { FastifyRequest, FastifyReply } from 'fastify';
import { getDB } from '../database';
import { PermissionService } from '../services/permissionService';

export const requirePermission = (permissionCode: string) => {
    return async (request: FastifyRequest, reply: FastifyReply) => {
        const user = request.user;
        if (!user) {
            return reply.code(401).send({ message: 'Unauthorized' });
        }

        const db = getDB();
        const hasPermission = new PermissionService(db).hasPermission(user.userId, user.role, permissionCode);

        if (!hasPermission) {
            return reply.code(403).send({
                message: `Forbidden: Missing permission ${permissionCode}`
            });
        }
    };
};

export const requireAnyPermission = (permissionCodes: string[]) => {
    return async (request: FastifyRequest, reply: FastifyReply) => {
        const user = request.user;
        if (!user) {
            return reply.code(401).send({ message: 'Unauthorized' });
        }

        const db = getDB();
        const hasPermission = new PermissionService(db).hasAnyPermission(user.userId, user.role, permissionCodes);

        if (!hasPermission) {
            return reply.code(403).send({
                message: 'Forbidden: Missing required permission'
            });
        }
    };
};
