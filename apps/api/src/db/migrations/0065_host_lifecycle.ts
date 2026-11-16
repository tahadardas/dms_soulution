import type { Database } from 'better-sqlite3';
import { ensureColumn } from '../introspect';
import type { Migration } from '../migrate';

export const migration: Migration = {
    version: '0065',
    name: 'host_lifecycle',
    up(db: Database): void {
        ensureColumn(db, 'server_runtime_state', 'lifecycle_status', "TEXT NOT NULL DEFAULT 'STOPPED'");
        ensureColumn(db, 'server_runtime_state', 'process_id', 'INTEGER');
        ensureColumn(db, 'server_runtime_state', 'last_heartbeat_at', 'TEXT');
        ensureColumn(db, 'server_runtime_state', 'last_error', 'TEXT');
        db.exec(`
            UPDATE server_runtime_state
            SET lifecycle_status = CASE WHEN maintenance_mode = 1 THEN 'UPDATING' ELSE 'STOPPED' END
            WHERE singleton_id = 1;
        `);
    }
};

export default migration;
