import type { Database } from 'better-sqlite3';
import type { Migration } from '../migrate';

const SESSION_PERMISSIONS = [
    ['POS.SessionViewAll', 'View all open POS sessions in the assigned branch'],
    ['POS.SessionAdminClose', 'Close and manage another user POS session']
] as const;

export const migration: Migration = {
    version: '0072',
    name: 'pos_session_scope_permissions',
    up(db: Database): void {
        const insertPermission = db.prepare(`
            INSERT OR IGNORE INTO permissions (code, description)
            VALUES (?, ?)
        `);
        const grant = db.prepare(`
            INSERT OR IGNORE INTO role_permissions (role_id, permission_code)
            SELECT ?, ?
            WHERE EXISTS (SELECT 1 FROM roles WHERE id = ?)
        `);
        for (const [code, description] of SESSION_PERMISSIONS) {
            insertPermission.run(code, description);
            grant.run('admin', code, 'admin');
            grant.run('supervisor', code, 'supervisor');
        }
    }
};
