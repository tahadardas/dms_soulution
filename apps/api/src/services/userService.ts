import { Database } from 'better-sqlite3';
import { getDB } from '../database';
import bcrypt from 'bcryptjs';
import { PermissionService } from './permissionService';

export interface UserDTO {
    id?: number;
    username: string;
    password?: string;
    role_id: string;
    branch_id?: number | null;
    settings?: any;
    is_active?: number | boolean;
}

export class UserService {
    private db: Database;
    private permissions: PermissionService;

    constructor() {
        this.db = getDB();
        this.permissions = new PermissionService(this.db);
    }

    listUsers() {
        const users = this.db.prepare(`
            SELECT id, username, role_id, branch_id, created_at, settings, is_active, token_version
            FROM users 
            ORDER BY created_at DESC
        `).all() as any[];
        return users.map(user => this.withPermissionState(user));
    }

    getUser(id: number) {
        const user = this.db.prepare(`
            SELECT id, username, role_id, branch_id, created_at, settings, is_active, token_version
            FROM users
            WHERE id = ?
        `).get(id) as any;
        return user ? this.withPermissionState(user) : undefined;
    }

    createUser(data: UserDTO) {
        if (!data.password) throw new Error('Password is required for new users');
        const passwordHash = bcrypt.hashSync(data.password, 10);
        
        const result = this.db.prepare(`
            INSERT INTO users (username, password_hash, role_id, branch_id, settings, is_active, token_version)
            VALUES (?, ?, ?, ?, ?, ?, 0)
        `).run(
            data.username,
            passwordHash,
            data.role_id,
            data.branch_id || null,
            JSON.stringify(data.settings || {}),
            data.is_active === undefined ? 1 : Number(Boolean(data.is_active))
        );

        return { id: result.lastInsertRowid };
    }

    updateUser(id: number, data: Partial<UserDTO>) {
        const existing = this.getUser(id);
        if (!existing) throw new Error('User not found');

        const nextRoleId = data.role_id || existing.role_id;
        const nextIsActive = data.is_active === undefined
            ? Number(existing.is_active ?? 1)
            : Number(Boolean(data.is_active));
        const roleChanged = nextRoleId !== existing.role_id;
        const activeChanged = nextIsActive !== Number(existing.is_active ?? 1);
        const passwordChanged = Boolean(data.password);
        const shouldRevokeTokens = roleChanged || activeChanged || passwordChanged;

        let query = 'UPDATE users SET username = ?, role_id = ?, branch_id = ?, settings = ?';
        const params = [
            data.username || existing.username,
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
        if (shouldRevokeTokens) {
            query += ', token_version = COALESCE(token_version, 0) + 1';
        }

        query += ' WHERE id = ?';
        params.push(id);

        this.db.prepare(query).run(...params);
        if (roleChanged) {
            this.db.prepare('DELETE FROM user_permission_overrides WHERE user_id = ?').run(id);
        }
        return { success: true };
    }

    deleteUser(id: number) {
        const user = this.db.prepare('SELECT role_id FROM users WHERE id = ?').get(id) as { role_id: string } | undefined;
        if (!user) throw new Error('User not found');
        if (user.role_id === 'admin') {
            const admins = this.db.prepare("SELECT COUNT(*) as count FROM users WHERE role_id = 'admin' AND COALESCE(is_active, 1) = 1").get() as { count: number };
            if (Number(admins.count) <= 1) throw new Error('لا يمكن حذف آخر حساب مدير نشط.');
        }
        this.db.prepare('DELETE FROM users WHERE id = ?').run(id);
        return { success: true };
    }

    listRoles() {
        const roles = this.db.prepare('SELECT id, name, description FROM roles ORDER BY name').all() as any[];
        return roles.map(role => ({
            ...role,
            permissions: this.permissions.getRolePermissions(role.id)
        }));
    }

    listPermissions() {
        return this.permissions.listCatalog();
    }

    getUserPermissions(id: number) {
        const user = this.db.prepare('SELECT id, role_id FROM users WHERE id = ?').get(id) as { id: number; role_id: string } | undefined;
        if (!user) throw new Error('User not found');
        const overrides = this.permissions.getOverrides(user.id);
        return {
            rolePermissions: this.permissions.getRolePermissions(user.role_id),
            overrides,
            effectivePermissions: this.permissions.getEffectivePermissions(user.id, user.role_id),
            hasCustomPermissions: overrides.length > 0
        };
    }

    setUserPermissions(id: number, permissions: string[] | null) {
        const user = this.db.prepare('SELECT id, role_id FROM users WHERE id = ?').get(id) as { id: number; role_id: string } | undefined;
        if (!user) throw new Error('User not found');
        this.permissions.replaceWithExactPermissions(user.id, user.role_id, permissions);
        return this.getUserPermissions(id);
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
