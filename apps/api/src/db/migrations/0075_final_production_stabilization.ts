import type { Database } from 'better-sqlite3';
import type { Migration } from '../migrate';

function hasColumn(db: Database, table: string, column: string): boolean {
    const cols = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
    return cols.some(col => col.name === column);
}

export const migration: Migration = {
    version: '0075',
    name: 'final_production_stabilization',
    up(db: Database): void {
        // 1. Scoped ownership & payload version columns on operation_idempotency.
        // Historical rows intentionally keep NULL ownership columns rather than guessing attribution.
        if (!hasColumn(db, 'operation_idempotency', 'user_id')) {
            db.exec(`ALTER TABLE operation_idempotency ADD COLUMN user_id INTEGER;`);
        }
        if (!hasColumn(db, 'operation_idempotency', 'branch_id')) {
            db.exec(`ALTER TABLE operation_idempotency ADD COLUMN branch_id INTEGER;`);
        }
        if (!hasColumn(db, 'operation_idempotency', 'session_id')) {
            db.exec(`ALTER TABLE operation_idempotency ADD COLUMN session_id TEXT;`);
        }
        if (!hasColumn(db, 'operation_idempotency', 'station_id')) {
            db.exec(`ALTER TABLE operation_idempotency ADD COLUMN station_id TEXT;`);
        }
        if (!hasColumn(db, 'operation_idempotency', 'payload_hash_version')) {
            db.exec(`ALTER TABLE operation_idempotency ADD COLUMN payload_hash_version INTEGER NOT NULL DEFAULT 1;`);
        }

        // 2. Order payload hash version & creator tracking.
        if (!hasColumn(db, 'orders', 'payload_hash_version')) {
            db.exec(`ALTER TABLE orders ADD COLUMN payload_hash_version INTEGER DEFAULT 1;`);
        }
        if (!hasColumn(db, 'orders', 'created_by')) {
            db.exec(`ALTER TABLE orders ADD COLUMN created_by INTEGER;`);
        }

        // 3. Durable Z-report request log so shift closure never permanently loses Z-reports.
        db.exec(`
            CREATE TABLE IF NOT EXISTS z_report_requests (
                id TEXT PRIMARY KEY,
                session_id TEXT NOT NULL UNIQUE,
                branch_id INTEGER,
                station_id TEXT,
                status TEXT NOT NULL DEFAULT 'PENDING',
                print_job_id TEXT,
                last_error TEXT,
                attempts INTEGER NOT NULL DEFAULT 0,
                created_at TEXT NOT NULL DEFAULT (datetime('now')),
                updated_at TEXT NOT NULL DEFAULT (datetime('now'))
            );

            CREATE INDEX IF NOT EXISTS idx_operation_idempotency_scope_user_key
            ON operation_idempotency(operation_scope, user_id, idempotency_key);

            CREATE INDEX IF NOT EXISTS idx_operation_idempotency_resource
            ON operation_idempotency(resource_type, resource_id);

            CREATE INDEX IF NOT EXISTS idx_orders_created_by
            ON orders(created_by);

            CREATE INDEX IF NOT EXISTS idx_z_report_requests_status
            ON z_report_requests(status, created_at);
        `);
    }
};
