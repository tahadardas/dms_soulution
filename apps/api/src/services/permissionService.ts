import type { Database } from 'better-sqlite3';
import { PERMISSIONS } from '../config/permissions';

export type PermissionEffect = 'ALLOW' | 'DENY';

export interface PermissionOverride {
    permission_code: string;
    effect: PermissionEffect;
}

export class PermissionService {
    constructor(private readonly db: Database) {}

    private isActiveAdministrator(userId: number, roleId: string): boolean {
        if (roleId !== 'admin') return false;
        const user = this.db.prepare(`
            SELECT 1
            FROM users
            WHERE id = ? AND role_id = 'admin' AND COALESCE(is_active, 1) = 1
        `).get(userId);
        return Boolean(user);
    }

    listCatalog(): Array<{ code: string; description: string | null }> {
        return this.db.prepare(`
            SELECT code, description
            FROM permissions
            ORDER BY code
        `).all() as Array<{ code: string; description: string | null }>;
    }

    getRolePermissions(roleId: string): string[] {
        const rows = this.db.prepare(`
            SELECT permission_code
            FROM role_permissions
            WHERE role_id = ?
            ORDER BY permission_code
        `).all(roleId) as Array<{ permission_code: string }>;
        return rows.map(row => row.permission_code);
    }

    getOverrides(userId: number): PermissionOverride[] {
        return this.db.prepare(`
            SELECT permission_code, effect
            FROM user_permission_overrides
            WHERE user_id = ?
            ORDER BY permission_code
        `).all(userId) as PermissionOverride[];
    }

    getEffectivePermissions(userId: number, roleId: string): string[] {
        if (this.isActiveAdministrator(userId, roleId)) {
            return Object.values(PERMISSIONS).sort();
        }
        const effective = new Set(this.getRolePermissions(roleId));
        for (const override of this.getOverrides(userId)) {
            if (override.effect === 'ALLOW') {
                effective.add(override.permission_code);
            } else {
                effective.delete(override.permission_code);
            }
        }
        return Array.from(effective).sort();
    }

    hasPermission(userId: number, roleId: string, permissionCode: string): boolean {
        if (this.isActiveAdministrator(userId, roleId)) return true;
        const override = this.db.prepare(`
            SELECT effect
            FROM user_permission_overrides
            WHERE user_id = ? AND permission_code = ?
        `).get(userId, permissionCode) as { effect: PermissionEffect } | undefined;
        if (override) return override.effect === 'ALLOW';

        return Boolean(this.db.prepare(`
            SELECT 1
            FROM role_permissions
            WHERE role_id = ? AND permission_code = ?
        `).get(roleId, permissionCode));
    }

    hasAnyPermission(userId: number, roleId: string, permissionCodes: string[]): boolean {
        if (roleId === 'admin') return true;
        return permissionCodes.some(code => this.hasPermission(userId, roleId, code));
    }

    replaceWithExactPermissions(userId: number, roleId: string, permissions: string[] | null): void {
        if (roleId === 'admin' && permissions !== null) {
            throw new Error('لا يمكن تقييد حساب المدير الكامل بصلاحيات مخصصة.');
        }

        const unique = Array.from(new Set(permissions || []));
        if (permissions !== null && unique.length > 0) {
            const placeholders = unique.map(() => '?').join(',');
            const validRows = this.db.prepare(`
                SELECT code FROM permissions WHERE code IN (${placeholders})
            `).all(...unique) as Array<{ code: string }>;
            if (validRows.length !== unique.length) {
                throw new Error('تتضمن القائمة صلاحية غير معروفة.');
            }
        }

        this.db.transaction(() => {
            this.db.prepare('DELETE FROM user_permission_overrides WHERE user_id = ?').run(userId);
            if (permissions !== null) {
                const rolePermissions = new Set(this.getRolePermissions(roleId));
                const selected = new Set(unique);
                const insert = this.db.prepare(`
                    INSERT INTO user_permission_overrides (user_id, permission_code, effect)
                    VALUES (?, ?, ?)
                `);
                for (const code of selected) {
                    if (!rolePermissions.has(code)) insert.run(userId, code, 'ALLOW');
                }
                for (const code of rolePermissions) {
                    if (!selected.has(code)) insert.run(userId, code, 'DENY');
                }
            }
            this.db.prepare(`
                UPDATE users
                SET token_version = COALESCE(token_version, 0) + 1
                WHERE id = ?
            `).run(userId);
        })();
    }
}
