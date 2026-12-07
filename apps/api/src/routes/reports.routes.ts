import { FastifyInstance } from 'fastify';
import { ReportingService } from '../services/reportingService';
import { AccessScopeService } from '../services/accessScopeService';
import { getDB } from '../database';
import { authenticate } from '../middleware/auth';
import { requireAnyPermission } from '../middleware/rbac';
import { PERMISSIONS } from '../config/permissions';
import { AppError, sendAppError } from '../errors/errorContract';

const reportPermissions = [PERMISSIONS.RPT_VIEW, PERMISSIONS.ACC_VIEW_REPORTS];

export async function reportsRoutes(fastify: FastifyInstance) {
    const db = getDB();
    const reportingService = new ReportingService(db);
    const accessScope = new AccessScopeService(db);

    const handleError = (reply: any, error: unknown, status = 400) => {
        if (error instanceof AppError) return sendAppError(reply, error);
        const message = error instanceof Error ? error.message : String(error);
        return reply.status(status).send({ error: message });
    };

    fastify.get('/reports/dashboard', {
        preHandler: [authenticate, requireAnyPermission(reportPermissions)]
    }, async (request, reply) => {
        try {
            const { startDate, endDate, branchId } = request.query as { startDate: string; endDate: string; branchId?: string };
            const scopedBranchId = accessScope.resolveBranch(request.user!.userId, branchId);
            if (!startDate || !endDate) {
                const now = new Date();
                const start = new Date(now.getFullYear(), now.getMonth(), 1).toISOString();
                const end = new Date(now.getFullYear(), now.getMonth() + 1, 0).toISOString();
                return reportingService.getDashboardStats(start, end, scopedBranchId);
            }
            return reportingService.getDashboardStats(startDate, endDate, scopedBranchId);
        } catch (err) {
            return handleError(reply, err);
        }
    });

    fastify.get('/reports/daily-sales', {
        preHandler: [authenticate, requireAnyPermission(reportPermissions)]
    }, async (request, reply) => {
        try {
            const { startDate, endDate, branchId } = request.query as { startDate: string; endDate: string; branchId?: string };
            const scopedBranchId = accessScope.resolveBranch(request.user!.userId, branchId);
            return reportingService.getDailySales(startDate || '2020-01-01', endDate || new Date().toISOString(), scopedBranchId);
        } catch (err) {
            return handleError(reply, err);
        }
    });

    fastify.get('/reports/daily-exceptions', {
        preHandler: [authenticate, requireAnyPermission(reportPermissions)]
    }, async (request, reply) => {
        try {
            const query = request.query as { branchId?: string };
            const branchId = accessScope.resolveBranch(request.user!.userId, query.branchId);
            return reportingService.getDailyExceptions(branchId);
        } catch (err) {
            return handleError(reply, err);
        }
    });

    fastify.get('/reports/sales', {
        preHandler: [authenticate, requireAnyPermission(reportPermissions)]
    }, async (request, reply) => {
        try {
            const { startDate, endDate, branchId, groupBy } = request.query as { startDate: string; endDate: string; branchId?: string; groupBy?: string };
            if (!startDate || !endDate) {
                return reply.status(400).send({ error: 'startDate and endDate are required' });
            }
            const scopedBranchId = accessScope.resolveBranch(request.user!.userId, branchId);
            return reportingService.getSalesReport({
                startDate,
                endDate,
                branchId: scopedBranchId,
                groupBy
            });
        } catch (err) {
            return handleError(reply, err);
        }
    });

    fastify.get('/reports/sales/transactions', {
        preHandler: [authenticate, requireAnyPermission(reportPermissions)]
    }, async (request, reply) => {
        try {
            const { startDate, endDate, branchId, groupBy, key } = request.query as {
                startDate: string;
                endDate: string;
                branchId?: string;
                groupBy?: string;
                key?: string;
            };
            if (!startDate || !endDate || !groupBy || !key) {
                return reply.status(400).send({ error: 'startDate, endDate, groupBy, and key are required' });
            }
            const scopedBranchId = accessScope.resolveBranch(request.user!.userId, branchId);
            return reportingService.getSalesTransactions({
                startDate,
                endDate,
                branchId: scopedBranchId,
                groupBy,
                key
            });
        } catch (err) {
            return handleError(reply, err);
        }
    });

    fastify.get('/reports/margins', {
        preHandler: [authenticate, requireAnyPermission(reportPermissions)]
    }, async (request, reply) => {
        try {
            const { startDate, endDate, branchId, groupBy } = request.query as { startDate: string; endDate: string; branchId?: string; groupBy?: string };
            if (!startDate || !endDate) {
                return reply.status(400).send({ error: 'startDate and endDate are required' });
            }
            const scopedBranchId = accessScope.resolveBranch(request.user!.userId, branchId);
            return reportingService.getMarginReport({
                startDate,
                endDate,
                branchId: scopedBranchId,
                groupBy
            });
        } catch (err) {
            return handleError(reply, err);
        }
    });

    fastify.get('/reports/margins/transactions', {
        preHandler: [authenticate, requireAnyPermission(reportPermissions)]
    }, async (request, reply) => {
        try {
            const { startDate, endDate, branchId, groupBy, key } = request.query as {
                startDate: string;
                endDate: string;
                branchId?: string;
                groupBy?: string;
                key?: string;
            };
            if (!startDate || !endDate || !groupBy || !key) {
                return reply.status(400).send({ error: 'startDate, endDate, groupBy, and key are required' });
            }
            const scopedBranchId = accessScope.resolveBranch(request.user!.userId, branchId);
            return reportingService.getMarginTransactions({
                startDate,
                endDate,
                branchId: scopedBranchId,
                groupBy,
                key
            });
        } catch (err) {
            return handleError(reply, err);
        }
    });

    fastify.get('/reports/sessions-z', {
        preHandler: [authenticate, requireAnyPermission(reportPermissions)]
    }, async (request, reply) => {
        try {
            const { startDate, endDate, branchId } = request.query as { startDate: string; endDate: string; branchId?: string };
            if (!startDate || !endDate) {
                return reply.status(400).send({ error: 'startDate and endDate are required' });
            }
            const scopedBranchId = accessScope.resolveBranch(request.user!.userId, branchId);
            return reportingService.getSessionsReport({
                startDate,
                endDate,
                branchId: scopedBranchId
            });
        } catch (err) {
            return handleError(reply, err);
        }
    });

    fastify.get('/reports/sessions-z/orders', {
        preHandler: [authenticate, requireAnyPermission(reportPermissions)]
    }, async (request, reply) => {
        try {
            const { sessionId } = request.query as { sessionId?: string };
            if (!sessionId) {
                return reply.status(400).send({ error: 'sessionId is required' });
            }
            accessScope.assertSessionAccess(request.user!.userId, sessionId, { allowViewAllPermission: true });
            return reportingService.getSessionOrders({ sessionId });
        } catch (err) {
            return handleError(reply, err);
        }
    });

    fastify.get('/reports/sessions-z/:sessionId', {
        preHandler: [authenticate, requireAnyPermission(reportPermissions)]
    }, async (request, reply) => {
        const { sessionId } = request.params as { sessionId: string };
        try {
            accessScope.assertSessionAccess(request.user!.userId, sessionId, { allowViewAllPermission: true });
            return reportingService.getSessionReport({ sessionId });
        } catch (err: any) {
            return handleError(reply, err, 404);
        }
    });

    fastify.get('/reports/inventory', {
        preHandler: [authenticate, requireAnyPermission(reportPermissions)]
    }, async (request, reply) => {
        try {
            const { startDate, endDate, branchId, groupBy } = request.query as { startDate: string; endDate: string; branchId?: string; groupBy?: string };
            if (!startDate || !endDate) {
                return reply.status(400).send({ error: 'startDate and endDate are required' });
            }
            const scopedBranchId = accessScope.resolveBranch(request.user!.userId, branchId);
            return reportingService.getInventoryMovementsReport({
                startDate,
                endDate,
                branchId: scopedBranchId,
                groupBy
            });
        } catch (err) {
            return handleError(reply, err);
        }
    });

    fastify.get('/reports/inventory/transactions', {
        preHandler: [authenticate, requireAnyPermission(reportPermissions)]
    }, async (request, reply) => {
        try {
            const { startDate, endDate, branchId, groupBy, key } = request.query as {
                startDate: string;
                endDate: string;
                branchId?: string;
                groupBy?: string;
                key?: string;
            };
            if (!startDate || !endDate || !groupBy || !key) {
                return reply.status(400).send({ error: 'startDate, endDate, groupBy, and key are required' });
            }
            const scopedBranchId = accessScope.resolveBranch(request.user!.userId, branchId);
            return reportingService.getInventoryMovementTransactions({
                startDate,
                endDate,
                branchId: scopedBranchId,
                groupBy,
                key
            });
        } catch (err) {
            return handleError(reply, err);
        }
    });

    fastify.get('/reports/inventory/valuation', {
        preHandler: [authenticate, requireAnyPermission(reportPermissions)]
    }, async (request, reply) => {
        const { asOfDate, branchId } = request.query as { asOfDate?: string; branchId?: string };
        try {
            const scopedBranchId = accessScope.resolveBranch(request.user!.userId, branchId);
            return reportingService.getInventoryValuationReport({
                asOfDate: asOfDate || new Date().toISOString(),
                branchId: scopedBranchId
            });
        } catch (error: any) {
            return handleError(reply, error);
        }
    });
}
