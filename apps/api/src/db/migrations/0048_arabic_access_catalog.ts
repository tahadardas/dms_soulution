import type { Database } from 'better-sqlite3';
import {
    ARABIC_PERMISSION_LABELS,
    ARABIC_ROLE_DESCRIPTIONS,
    ARABIC_ROLE_LABELS
} from '../../config/permissions';
import type { Migration } from '../migrate';

const LEGACY_ROLE_NAMES: Record<string, string> = {
    admin: 'Admin',
    cashier: 'Cashier',
    supervisor: 'Supervisor',
    accountant: 'Accountant',
    kitchen: 'Kitchen'
};

export const migration: Migration = {
    version: '0048',
    name: 'arabic_access_catalog',
    up(db: Database): void {
        const updatePermission = db.prepare(`
            UPDATE permissions
            SET description = ?
            WHERE code = ?
        `);
        for (const [code, label] of Object.entries(ARABIC_PERMISSION_LABELS)) {
            updatePermission.run(label, code);
        }

        const updateRoleName = db.prepare(`
            UPDATE roles
            SET name = ?
            WHERE id = ?
              AND (name = ? OR name IS NULL OR trim(name) = '')
        `);
        const updateRoleDescription = db.prepare(`
            UPDATE roles
            SET description = ?
            WHERE id = ?
              AND (
                  description IS NULL
                  OR trim(description) = ''
                  OR description IN (
                      'Full system access',
                      'Standard POS operations',
                      'POS management and overrides',
                      'Financial reporting and posting',
                      'Kitchen display operations'
                  )
              )
        `);
        for (const [roleId, label] of Object.entries(ARABIC_ROLE_LABELS)) {
            updateRoleName.run(label, roleId, LEGACY_ROLE_NAMES[roleId] || '');
            updateRoleDescription.run(ARABIC_ROLE_DESCRIPTIONS[roleId], roleId);
        }

        // This exact value is the legacy built-in branch name. Custom branch
        // names are deliberately preserved.
        db.prepare("UPDATE branches SET name = 'الفرع الرئيسي' WHERE name = 'Main Branch'").run();
    }
};

export default migration;
