import type { Database } from 'better-sqlite3';
import type { Migration } from '../migrate';

function hasColumn(db: Database, table: string, column: string): boolean {
    const cols = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
    return cols.some(col => col.name === column);
}

export const migration: Migration = {
    version: '0076',
    name: 'transaction_reliability',
    up(db: Database): void {
        // 1. Link REFUND payment rows explicitly to returns.id (no amount/time guessing for legacy rows).
        if (!hasColumn(db, 'payments', 'return_id')) {
            db.exec(`ALTER TABLE payments ADD COLUMN return_id TEXT;`);
        }

        // 2. Permanent audit cancellation state on unposted journal entries.
        if (!hasColumn(db, 'journal_entries', 'cancelled_at')) {
            db.exec(`ALTER TABLE journal_entries ADD COLUMN cancelled_at TEXT;`);
        }
        if (!hasColumn(db, 'journal_entries', 'cancelled_by')) {
            db.exec(`ALTER TABLE journal_entries ADD COLUMN cancelled_by INTEGER;`);
        }
        if (!hasColumn(db, 'journal_entries', 'cancellation_reason')) {
            db.exec(`ALTER TABLE journal_entries ADD COLUMN cancellation_reason TEXT;`);
        }

        // 3. Z-Report closure snapshot and scheduled retry backoff columns.
        if (!hasColumn(db, 'z_report_requests', 'snapshot_json')) {
            db.exec(`ALTER TABLE z_report_requests ADD COLUMN snapshot_json TEXT;`);
        }
        if (!hasColumn(db, 'z_report_requests', 'next_attempt_at')) {
            db.exec(`ALTER TABLE z_report_requests ADD COLUMN next_attempt_at TEXT;`);
        }

        // 4. Explicit operation lifecycle status tracking on operation_idempotency.
        if (!hasColumn(db, 'operation_idempotency', 'status')) {
            db.exec(`ALTER TABLE operation_idempotency ADD COLUMN status TEXT NOT NULL DEFAULT 'COMMITTED';`);
        }
        if (!hasColumn(db, 'operation_idempotency', 'error_code')) {
            db.exec(`ALTER TABLE operation_idempotency ADD COLUMN error_code TEXT;`);
        }
        if (!hasColumn(db, 'operation_idempotency', 'updated_at')) {
            db.exec(`ALTER TABLE operation_idempotency ADD COLUMN updated_at TEXT;`);
        }

        // 5. Indexes required for payment-return linking, journal status checks, Z-report retries, and operation lookups.
        db.exec(`
            CREATE INDEX IF NOT EXISTS idx_payments_return_id
            ON payments(return_id);

            CREATE INDEX IF NOT EXISTS idx_journal_entries_source_status
            ON journal_entries(source_type, source_id, posted, cancelled_at);

            CREATE INDEX IF NOT EXISTS idx_z_report_requests_retry
            ON z_report_requests(status, next_attempt_at, created_at);

            CREATE INDEX IF NOT EXISTS idx_operation_idempotency_lookup
            ON operation_idempotency(operation_scope, idempotency_key, user_id);

            CREATE INDEX IF NOT EXISTS idx_orders_client_uuid
            ON orders(client_order_uuid);
        `);
    }
};
