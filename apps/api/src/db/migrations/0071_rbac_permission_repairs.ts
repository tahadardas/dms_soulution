import type { Database } from 'better-sqlite3';
import type { Migration } from '../migrate';

const APPROVAL_PERMISSIONS = [
    ['MANAGER.Approval', 'General manager approval authority'],
    ['POS.SessionCloseApprove', 'Approve session close with cash difference or pending delivery'],
    ['POS.ReturnApprove', 'Approve return orders requiring manager approval'],
    ['POS.OrderVoidApprove', 'Approve voiding paid or printed orders'],
    ['POS.ReprintApprove', 'Approve reprinting receipts'],
    ['POS.DiscountApprove', 'Approve discounts exceeding cashier limits'],
    ['POS.CashOutApprove', 'Approve large cash out operations']
] as const;

export const migration: Migration = {
    version: '0071',
    name: 'rbac_permission_repairs',
    up(db: Database): void {
        const insertPermission = db.prepare(`
            INSERT OR IGNORE INTO permissions (code, description)
            VALUES (?, ?)
        `);
        const insertRolePermission = db.prepare(`
            INSERT OR IGNORE INTO role_permissions (role_id, permission_code)
            SELECT ?, ?
            WHERE EXISTS (SELECT 1 FROM roles WHERE id = ?)
        `);

        for (const [code, description] of APPROVAL_PERMISSIONS) {
            insertPermission.run(code, description);
            insertRolePermission.run('supervisor', code, 'supervisor');
        }

        db.prepare(`
            INSERT OR IGNORE INTO role_permissions (role_id, permission_code)
            SELECT 'admin', code
            FROM permissions
            WHERE EXISTS (SELECT 1 FROM roles WHERE id = 'admin')
        `).run();
    }
};
