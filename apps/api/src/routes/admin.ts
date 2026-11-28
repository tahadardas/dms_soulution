import { FastifyInstance } from 'fastify';
import z from 'zod';
import { AuditService } from '../services/audit';
import { authenticate } from '../middleware/auth';
import { requirePermission } from '../middleware/rbac';
import { auditAction } from '../middleware/audit';
import { getDB } from '../database';
import { PERMISSIONS } from '../config/permissions';
import { UserService } from '../services/userService';

const CreateUserSchema = z.object({
    username: z.string().min(3),
    password: z.string().min(1).max(128),
    roleId: z.string(),
    branchId: z.number().optional()
});

export async function adminRoutes(fastify: FastifyInstance) {
    // GET Audit Logs
    fastify.get('/admin/audit-logs', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.SET_VIEW_AUDIT)]
    }, async (request, reply) => {
        const { userId, branchId, limit, startDate, endDate } = request.query as any;
        const logs = AuditService.getLogs({
            userId: userId ? Number(userId) : undefined,
            branchId: branchId ? Number(branchId) : undefined,
            limit: limit ? Number(limit) : 50,
            startDate: startDate || undefined,
            endDate: endDate || undefined
        });
        return logs;
    });

    // CREATE User
    fastify.post('/admin/users', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.SET_MANAGE_USERS), auditAction('User.Create')]
    }, async (request, reply) => {
        const body = CreateUserSchema.parse(request.body);

        try {
            const result = new UserService().createUser({
                username: body.username,
                password: body.password,
                role_id: body.roleId,
                branch_id: body.branchId || null
            }, {
                userId: request.user!.userId,
                roleId: request.user!.role
            });

            // Log it
            AuditService.log({
                userId: request.user!.userId,
                action: 'USER.CREATE',
                branchId: request.user!.branchId,
                details: { newUserId: result.id, role: body.roleId }
            });

            return { id: result.id, username: body.username };
        } catch (err: any) {
            if (err.message.includes('UNIQUE constraint failed')) {
                return reply.code(400).send({ message: 'Username already exists' });
            }
            throw err;
        }
    });

    // GET Users (for management)
    fastify.get('/admin/users', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.SET_MANAGE_USERS)]
    }, async (request, reply) => {
        const db = getDB();
        // Return without sensitive data
        return db.prepare('SELECT id, username, role_id, branch_id, created_at FROM users').all();
    });

    // GET Manager Approvals
    fastify.get('/admin/manager-approvals', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.MANAGER_APPROVAL)]
    }, async (request, reply) => {
        const { limit, offset, action, entityType } = request.query as any;
        const db = getDB();
        let sql = `
            SELECT 
                ma.id, ma.action, ma.entity_type, ma.entity_id, 
                ma.requested_by, ma.approved_by, ma.reason, ma.created_at,
                req.username AS requested_by_name,
                app.username AS approved_by_name
            FROM manager_approvals ma
            LEFT JOIN users req ON req.id = ma.requested_by
            LEFT JOIN users app ON app.id = ma.approved_by
            WHERE 1=1
        `;
        const params: any[] = [];
        if (action) {
            sql += ' AND ma.action = ?';
            params.push(action);
        }
        if (entityType) {
            sql += ' AND ma.entity_type = ?';
            params.push(entityType);
        }
        sql += ' ORDER BY ma.created_at DESC LIMIT ? OFFSET ?';
        params.push(limit ? Number(limit) : 50, offset ? Number(offset) : 0);
        const rows = db.prepare(sql).all(...params);
        const countRow = db.prepare('SELECT COUNT(*) as total FROM manager_approvals').get() as { total: number };
        return { data: rows, total: countRow.total };
    });
}
