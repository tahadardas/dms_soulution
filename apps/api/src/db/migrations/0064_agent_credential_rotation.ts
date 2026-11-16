import type { Database } from 'better-sqlite3';
import { ensureColumn } from '../introspect';
import type { Migration } from '../migrate';

export const migration: Migration = {
    version: '0064',
    name: 'agent_credential_rotation',
    up(db: Database): void {
        ensureColumn(db, 'workstations', 'credential_expires_at', 'TEXT');
        ensureColumn(db, 'workstations', 'credential_rotation_count', 'INTEGER NOT NULL DEFAULT 0');
        db.exec(`
            UPDATE workstations
            SET credential_expires_at = datetime('now', '+90 days')
            WHERE credential_hash IS NOT NULL
              AND credential_expires_at IS NULL;

            CREATE INDEX IF NOT EXISTS idx_workstations_credential_expiry
            ON workstations(state, credential_expires_at);
        `);
    }
};

export default migration;
