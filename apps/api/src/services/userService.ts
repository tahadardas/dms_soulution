import { Database } from 'better-sqlite3';
import { getDB } from '../database';
import bcrypt from 'bcryptjs';
import { PermissionService } from './permissionService';
import { PERMISSIONS } from '../config/permissions';
import { AppError } from '../errors/errorContract';
import { assertStrongPassword } from '../security/passwordPolicy';

export interface UserMutationActor {
    userId: number;
    roleId: string;
}

export interface UserDTO {
    id?: number;
    username: string;
    password?: string;
    role_id: string;
    branch_id?: number | null;
    settings?: any;
    is_active?: number | boolean;
    permissions?: string[] | null;
}

export class UserService {
    private db: Database;
    private permissions: PermissionService;

    constructor(db: Database = getDB()) {
        this.db = db;
        this.permissions = new PermissionService(this.db);
    }

    listUsers() {
        const users = this.db.prepare(`
            SELECT id, username, role_id, branch_id, created_at, settings, is_active, token_version
            FROM users 
            ORDER BY created_at DESC
        `).all() as any[];
        if (users.length === 0) return [];

        const roleIds = Array.from(new Set(users.map(user => String(user.role_id))));
        const userIds = users.map(user => Number(user.id));
        const rolePlaceholders = roleIds.map(() => '?').join(', ');
        const userPlaceholders = userIds.map(() => '?').join(', ');
        const roleRows = this.db.prepare(`
            SELECT role_id, permission_code
            FROM role_permissions
            WHERE role_id IN (${rolePlaceholders})
            ORDER BY permission_code
        `).all(...roleIds) as Array<{ role_id: string; permission_code: string }>;
        const overrideRows = this.db.prepare(`
            SELECT user_id, permission_code, effect
            FROM user_permission_overrides
            WHERE user_id IN (${userPlaceholders})
            ORDER BY permission_code
        `).all(...userIds) as Array<{ user_id: number; permission_code: string; effect: 'ALLOW' | 'DENY' }>;

        const permissionsByRole = new Map<string, Set<string>>();
        for (const row of roleRows) {
            const permissions = permissionsByRole.get(row.role_id) || new Set<string>();
            permissions.add(row.permission_code);
            permissionsByRole.set(row.role_id, permissions);
        }
        const overridesByUser = new Map<number, typeof overrideRows>();
        for (const row of overrideRows) {
            const overrides = overridesByUser.get(Number(row.user_id)) || [];
            overrides.push(row);
            overridesByUser.set(Number(row.user_id), overrides);
        }
        const allPermissions = Object.values(PERMISSIONS).sort();

        return users.map(user => {
            const overrides = overridesByUser.get(Number(user.id)) || [];
            const effective = user.role_id === 'admin' && Number(user.is_active ?? 1) === 1
                ? allPermissions
                : Array.from(overrides.reduce((permissions, override) => {
                    if (override.effect === 'ALLOW') permissions.add(override.permission_code);
                    else permissions.delete(override.permission_code);
                    return permissions;
                }, new Set(permissionsByRole.get(String(user.role_id)) || []))).sort();
            return {
                ...user,
                settings: this.parseSettings(user.settings),
                effective_permissions: effective,
                has_custom_permissions: overrides.length > 0
            };
        });
    }

    getUser(id: number) {
        const user = this.db.prepare(`
            SELECT id, username, role_id, branch_id, created_at, settings, is_active, token_version
            FROM users
            WHERE id = ?
        `).get(id) as any;
        return user ? this.withPermissionState(user) : undefined;
    }

    createUser(data: UserDTO, actor?: UserMutationActor) {
        if (!data.password) throw new AppError('USER_PASSWORD_REQUIRED', 422);
        assertStrongPassword(data.password);
        this.assertRoleExists(data.role_id);
        this.assertRoleManagementAllowed(actor, data.role_id, data.permissions, false, true);
        const passwordHash = bcrypt.hashSync(data.password, 10);

        return this.db.transaction(() => {
            const result = this.db.prepare(`
                INSERT INTO users (username, password_hash, role_id, branch_id, settings, is_active, token_version)
                VALUES (?, ?, ?, ?, ?, ?, 0)
            `).run(
                data.username,
                passwordHash,
                data.role_id,
                data.branch_id ?? null,
                JSON.stringify(data.settings || {}),
                data.is_active === undefined ? 1 : Number(Boolean(data.is_active))
            );
            const userId = Number(result.lastInsertRowid);
            if (data.permissions !== undefined) {
                this.permissions.replaceWithExactPermissions(userId, data.role_id, data.permissions);
            }
            return { id: userId };
        })();
    }

    updateUser(id: number, data: Partial<UserDTO>, actor?: UserMutationActor) {
        const existing = this.getUser(id);
        if (!existing) throw new AppError('USER_NOT_FOUND', 404);

        const nextRoleId = data.role_id ?? existing.role_id;
        this.assertRoleExists(nextRoleId);
        const nextIsActive = data.is_active === undefined
            ? Number(existing.is_active ?? 1)
            : Number(Boolean(data.is_active));
        const roleChanged = nextRoleId !== existing.role_id;
        const activeChanged = nextIsActive !== Number(existing.is_active ?? 1);
        const passwordChanged = Boolean(data.password);
        if (data.password) assertStrongPassword(data.password);
        const shouldRevokeTokens = roleChanged || activeChanged || passwordChanged;

        const permissionsChangeRequested = data.permissions !== undefined
            && !(existing.role_id === 'admin' && data.permissions === null);
        if (actor?.userId === id && (roleChanged || nextIsActive === 0 || permissionsChangeRequested)) {
            throw new AppError('SELF_ACCOUNT_MUTATION_FORBIDDEN', 403);
        }
        if (roleChanged || permissionsChangeRequested) {
            this.assertRoleManagementAllowed(actor, nextRoleId, data.permissions, roleChanged, false);
        }
        this.assertLastActiveAdminPreserved(existing, nextRoleId, nextIsActive);

        return this.db.transaction(() => {
            let query = 'UPDATE users SET username = ?, role_id = ?, branch_id = ?, settings = ?';
            const params: Array<string | number | null> = [
                data.username ?? existing.username,
                nextRoleId,
                data.branch_id !== undefined ? data.branch_id : existing.branch_id,
                JSON.stringify(data.settings !== undefined ? data.settings : (existing.settings || {}))
            ];

            if (data.password) {
                query += ', password_hash = ?, password_changed_at = datetime(\'now\'), last_password_change_at = datetime(\'now\')';
                params.push(bcrypt.hashSync(data.password, 10));
            }
            query += ', is_active = ?';
            params.push(nextIsActive);
            if (shouldRevokeTokens) query += ', token_version = COALESCE(token_version, 0) + 1';
            query += ' WHERE id = ?';
            params.push(id);

            this.db.prepare(query).run(...params);
            if (data.permissions !== undefined) {
                this.permissions.replaceWithExactPermissions(id, nextRoleId, data.permissions);
            } else if (roleChanged) {
                this.db.prepare('DELETE FROM user_permission_overrides WHERE user_id = ?').run(id);
            }
            return { success: true };
        })();
    }

    deleteUser(id: number, actor?: UserMutationActor) {
        const user = this.db.prepare('SELECT role_id, is_active FROM users WHERE id = ?').get(id) as { role_id: string; is_active: number } | undefined;
        if (!user) throw new AppError('USER_NOT_FOUND', 404);
        if (actor?.userId === id) throw new AppError('SELF_DELETE_FORBIDDEN', 403);
        this.assertLastActiveAdminPreserved(user, '__deleted__', 0);
        return this.db.transaction(() => {
            this.db.prepare('DELETE FROM users WHERE id = ?').run(id);
            return { success: true };
        })();
    }

    listRoles() {
        const roles = this.db.prepare('SELECT id, name, description FROM roles ORDER BY name').all() as any[];
        const permissionRows = this.db.prepare(`
            SELECT role_id, permission_code
            FROM role_permissions
            ORDER BY role_id, permission_code
        `).all() as Array<{ role_id: string; permission_code: string }>;
        const permissionsByRole = new Map<string, string[]>();
        for (const row of permissionRows) {
            const permissions = permissionsByRole.get(row.role_id) || [];
            permissions.push(row.permission_code);
            permissionsByRole.set(row.role_id, permissions);
        }
        return roles.map(role => ({ ...role, permissions: permissionsByRole.get(String(role.id)) || [] }));
    }

    listPermissions() {
        return this.permissions.listCatalog();
    }

    getUserPermissions(id: number) {
        const user = this.db.prepare('SELECT id, role_id FROM users WHERE id = ?').get(id) as { id: number; role_id: string } | undefined;
        if (!user) throw new AppError('USER_NOT_FOUND', 404);
        const overrides = this.permissions.getOverrides(user.id);
        return {
            rolePermissions: this.permissions.getRolePermissions(user.role_id),
            overrides,
            effectivePermissions: this.permissions.getEffectivePermissions(user.id, user.role_id),
            hasCustomPermissions: overrides.length > 0
        };
    }

    setUserPermissions(id: number, permissions: string[] | null, actor?: UserMutationActor) {
        const user = this.db.prepare('SELECT id, role_id FROM users WHERE id = ?').get(id) as { id: number; role_id: string } | undefined;
        if (!user) throw new AppError('USER_NOT_FOUND', 404);
        if (actor?.userId === id) throw new AppError('SELF_PERMISSION_MUTATION_FORBIDDEN', 403);
        this.assertRoleManagementAllowed(actor, user.role_id, permissions);
        this.permissions.replaceWithExactPermissions(user.id, user.role_id, permissions);
        return this.getUserPermissions(id);
    }

    private assertRoleExists(roleId: string): void {
        if (!this.db.prepare('SELECT 1 FROM roles WHERE id = ?').get(roleId)) {
            throw new AppError('ROLE_NOT_FOUND', 404);
        }
    }

    private assertRoleManagementAllowed(
        actor: UserMutationActor | undefined,
        roleId: string,
        permissions: string[] | null | undefined,
        roleChanged: boolean = false,
        creating: boolean = false
    ): void {
        if (!actor) return;
        const mayManageRoles = this.permissions.hasPermission(actor.userId, actor.roleId, PERMISSIONS.SET_MANAGE_ROLES);
        if (!mayManageRoles && (roleChanged || (creating && !['cashier', 'kitchen'].includes(roleId)))) {
            throw new AppError('ROLE_MANAGEMENT_REQUIRED', 403);
        }
        if (permissions !== undefined && !mayManageRoles) {
            throw new AppError('PERMISSION_MANAGEMENT_REQUIRED', 403);
        }
    }

    private assertLastActiveAdminPreserved(
        existing: { role_id: string; is_active?: number },
        nextRoleId: string,
        nextIsActive: number
    ): void {
        if (existing.role_id !== 'admin' || Number(existing.is_active ?? 1) === 0) return;
        if (nextRoleId === 'admin' && nextIsActive === 1) return;
        const row = this.db.prepare(`
            SELECT COUNT(*) AS count
            FROM users
            WHERE role_id = 'admin' AND COALESCE(is_active, 1) = 1
        `).get() as { count: number };
        if (Number(row.count) <= 1) throw new AppError('LAST_ACTIVE_ADMIN_REQUIRED', 409);
    }

    private withPermissionState(user: any) {
        const overrides = this.permissions.getOverrides(user.id);
        return {
            ...user,
            settings: this.parseSettings(user.settings),
            effective_permissions: this.permissions.getEffectivePermissions(user.id, user.role_id),
            has_custom_permissions: overrides.length > 0
        };
    }

    private parseSettings(value: unknown) {
        if (!value || typeof value !== 'string') return value || {};
        try {
            return JSON.parse(value);
        } catch {
            return {};
        }
    }
}
