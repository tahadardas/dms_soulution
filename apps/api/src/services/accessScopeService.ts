import { Database as DatabaseType } from 'better-sqlite3';
import { getDB } from '../database';
import { AppError } from '../errors/errorContract';
import { PermissionService } from './permissionService';
import { PERMISSIONS } from '../config/permissions';

export interface ResolvedUserScope {
    userId: number;
    roleId: string;
    isAdmin: boolean;
    branchId: number | null;
}

export class AccessScopeService {
    private readonly db: DatabaseType;
    private readonly permissionService: PermissionService;

    constructor(db?: DatabaseType) {
        this.db = db || getDB();
        this.permissionService = new PermissionService(this.db);
    }

    resolveUserScope(userId: number): ResolvedUserScope {
        if (!Number.isInteger(Number(userId)) || Number(userId) <= 0) {
            throw new AppError('UNAUTHORIZED', 401);
        }

        const user = this.db.prepare(`
            SELECT id, role_id, branch_id, is_active
            FROM users
            WHERE id = ?
        `).get(Number(userId)) as {
            id: number;
            role_id: string;
            branch_id: number | null;
            is_active: number | null;
        } | undefined;

        if (!user || Number(user.is_active ?? 1) === 0) {
            throw new AppError('USER_INACTIVE', 403);
        }

        const isAdmin = user.role_id === 'admin';
        if (isAdmin) {
            return {
                userId: Number(user.id),
                roleId: user.role_id,
                isAdmin: true,
                branchId: user.branch_id !== null && user.branch_id !== undefined ? Number(user.branch_id) : null
            };
        }

        if (user.branch_id !== null && user.branch_id !== undefined) {
            return {
                userId: Number(user.id),
                roleId: user.role_id,
                isAdmin: false,
                branchId: Number(user.branch_id)
            };
        }

        const branches = this.db.prepare('SELECT id FROM branches ORDER BY id ASC').all() as Array<{ id: number }>;
        if (branches.length === 1) {
            return {
                userId: Number(user.id),
                roleId: user.role_id,
                isAdmin: false,
                branchId: Number(branches[0].id)
            };
        }

        throw new AppError('BRANCH_ACCESS_DENIED', 403, { reason: 'user_branch_unassigned' });
    }

    /**
     * Branch that owns a tracked operation when the request does not choose one: the actor's own,
     * or 0 for a user without a branch, which is what the web records for the same action.
     */
    actorOperationBranch(userId: number): number {
        return this.resolveUserScope(userId).branchId ?? 0;
    }

    resolveBranch(userId: number, requestedBranchId?: unknown): number | undefined {
        const scope = this.resolveUserScope(userId);
        let parsedRequested: number | undefined;
        if (requestedBranchId !== undefined && requestedBranchId !== null && requestedBranchId !== '') {
            const numeric = Number(requestedBranchId);
            if (!Number.isInteger(numeric) || numeric <= 0) {
                throw new AppError('VALIDATION_ERROR', 422, { reason: 'invalid_branch_id' });
            }
            parsedRequested = numeric;
        }

        if (scope.isAdmin) {
            return parsedRequested;
        }

        if (scope.branchId === null) {
            throw new AppError('BRANCH_ACCESS_DENIED', 403, { reason: 'user_branch_unassigned' });
        }

        if (parsedRequested !== undefined && parsedRequested !== scope.branchId) {
            throw new AppError('BRANCH_ACCESS_DENIED', 403, {
                userBranchId: scope.branchId,
                requestedBranchId: parsedRequested
            });
        }

        return scope.branchId;
    }

    resolveRequiredBranch(userId: number, requestedBranchId?: unknown): number {
        const scope = this.resolveUserScope(userId);
        const resolved = this.resolveBranch(userId, requestedBranchId);
        if (resolved !== undefined) return resolved;
        if (scope.branchId !== null) return scope.branchId;

        const branches = this.db.prepare('SELECT id FROM branches ORDER BY id ASC').all() as Array<{ id: number }>;
        if (branches.length === 1) {
            return Number(branches[0].id);
        }
        throw new AppError('USER_BRANCH_REQUIRED', 422, { reason: 'branch_selection_required' });
    }

    assertBranchAccess(userId: number, branchId: number | null | undefined): ResolvedUserScope {
        const scope = this.resolveUserScope(userId);
        if (scope.isAdmin) return scope;

        if (branchId === null || branchId === undefined || Number(branchId) !== Number(scope.branchId)) {
            throw new AppError('BRANCH_ACCESS_DENIED', 403, {
                userBranchId: scope.branchId,
                targetBranchId: branchId ?? null
            });
        }
        return scope;
    }

    assertSessionAccess(
        userId: number,
        sessionId: string,
        options: {
            action?: 'OPEN' | 'VIEW' | 'CLOSE' | 'CASH_MOVEMENT' | 'SALE';
            allowViewAllPermission?: boolean;
            allowAdminClosePermission?: boolean;
            requireOpen?: boolean;
            requireOwner?: boolean;
        } = {}
    ) {
        const scope = this.resolveUserScope(userId);
        const session = this.db.prepare(`
            SELECT id, user_id, branch_id, station_id, status
            FROM pos_sessions
            WHERE id = ?
        `).get(sessionId) as {
            id: string;
            user_id: number;
            branch_id: number;
            station_id: string | null;
            status: string;
        } | undefined;

        if (!session) {
            throw new AppError('SESSION_SCOPE_MISMATCH', 404, { reason: 'session_not_found' });
        }

        if (!scope.isAdmin && Number(session.branch_id) !== Number(scope.branchId)) {
            throw new AppError('BRANCH_ACCESS_DENIED', 403, {
                userBranchId: scope.branchId,
                sessionBranchId: session.branch_id
            });
        }

        const isOwner = Number(session.user_id) === Number(scope.userId);
        const ownerStrictlyRequired = Boolean(options.requireOwner) || options.action === 'OPEN' || options.action === 'SALE';
        if (ownerStrictlyRequired && !isOwner) {
            throw new AppError('SESSION_OWNERSHIP_REQUIRED', 403, { reason: 'session_owner_mismatch' });
        }
        if (!scope.isAdmin && !isOwner) {
            if (options.action === 'CASH_MOVEMENT') {
                throw new AppError('SESSION_OWNERSHIP_REQUIRED', 403, { reason: 'session_owner_mismatch' });
            }
            const allowedPermissions = [];
            if (options.action === 'VIEW' || (!options.action && options.allowViewAllPermission)) {
                if (options.allowViewAllPermission || options.action === 'VIEW') {
                    allowedPermissions.push(PERMISSIONS.POS_SESSION_VIEW_ALL);
                }
            }
            if (options.action === 'CLOSE' || (!options.action && options.allowAdminClosePermission)) {
                if (options.allowAdminClosePermission || options.action === 'CLOSE') {
                    allowedPermissions.push(PERMISSIONS.POS_SESSION_ADMIN_CLOSE);
                }
            }
            const hasPerm = allowedPermissions.length > 0
                && this.permissionService.hasAnyPermission(scope.userId, scope.roleId, allowedPermissions);
            if (!hasPerm) {
                throw new AppError('SESSION_OWNERSHIP_REQUIRED', 403, { reason: 'session_owner_mismatch' });
            }
        }

        if (options.requireOpen && session.status !== 'OPEN') {
            throw new AppError('SESSION_CLOSED', 409, { sessionId: session.id });
        }

        return { scope, session };
    }

    assertOrderAccess(userId: number, orderId: string) {
        const scope = this.resolveUserScope(userId);
        const order = this.db.prepare(`
            SELECT o.id, o.session_id, COALESCE(o.branch_id, s.branch_id) AS branch_id, o.status, o.payment_status
            FROM orders o
            LEFT JOIN pos_sessions s ON s.id = o.session_id
            WHERE o.id = ?
        `).get(orderId) as {
            id: string;
            session_id: string | null;
            branch_id: number | null;
            status: string;
            payment_status: string;
        } | undefined;

        if (!order) {
            throw new AppError('ORDER_NOT_FOUND', 404);
        }

        if (!scope.isAdmin && Number(order.branch_id) !== Number(scope.branchId)) {
            throw new AppError('BRANCH_ACCESS_DENIED', 403, {
                userBranchId: scope.branchId,
                orderBranchId: order.branch_id
            });
        }

        return { scope, order };
    }

    assertAccountAccess(userId: number, accountId: number, action: 'VIEW' | 'MUTATE' = 'VIEW') {
        const scope = this.resolveUserScope(userId);
        const account = this.db.prepare(`
            SELECT id, code, type, branch_id, is_system
            FROM accounts
            WHERE id = ?
        `).get(accountId) as {
            id: number;
            code: string;
            type: string;
            branch_id: number | null;
            is_system: number;
        } | undefined;

        if (!account) {
            throw new AppError('NOT_FOUND', 404, { reason: 'account_not_found' });
        }

        if (scope.isAdmin) {
            return { scope, account };
        }

        if (action === 'MUTATE') {
            if (account.branch_id === null || account.branch_id === undefined || Number(account.branch_id) !== Number(scope.branchId)) {
                throw new AppError('BRANCH_ACCESS_DENIED', 403, {
                    userBranchId: scope.branchId,
                    accountBranchId: account.branch_id ?? null
                });
            }
        } else {
            if (account.branch_id !== null && account.branch_id !== undefined && Number(account.branch_id) !== Number(scope.branchId)) {
                throw new AppError('BRANCH_ACCESS_DENIED', 403, {
                    userBranchId: scope.branchId,
                    accountBranchId: account.branch_id ?? null
                });
            }
        }

        return { scope, account };
    }
}
