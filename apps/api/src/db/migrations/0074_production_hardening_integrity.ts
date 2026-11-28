import type { Database } from 'better-sqlite3';
import type { Migration } from '../migrate';

function hasColumn(db: Database, table: string, column: string): boolean {
    const cols = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
    return cols.some(col => col.name === column);
}

export const migration: Migration = {
    version: '0074',
    name: 'production_hardening_integrity',
    up(db: Database): void {
        // 1. Enforce at most one OPEN session per workstation, failing fast with clear conflict report if historical duplicates exist.
        const dupes = db.prepare(`
            SELECT station_id, COUNT(*) AS cnt, GROUP_CONCAT(id) AS session_ids
            FROM pos_sessions
            WHERE status = 'OPEN' AND station_id IS NOT NULL
            GROUP BY station_id
            HAVING cnt > 1
        `).all() as Array<{ station_id: string; cnt: number; session_ids: string }>;

        if (dupes.length > 0) {
            const summary = dupes.map(d => `station=${d.station_id} count=${d.cnt} sessions=[${d.session_ids}]`).join('; ');
            throw new Error(
                `Migration 0074 halted: duplicate OPEN POS sessions detected on the same station_id (${summary}). Resolve active shifts before upgrading.`
            );
        }

        db.exec(`
            CREATE UNIQUE INDEX IF NOT EXISTS idx_pos_sessions_open_station_unique
            ON pos_sessions(station_id)
            WHERE status = 'OPEN' AND station_id IS NOT NULL;
        `);

        // 2. Per-device auth session store supporting single-device logout and refresh token rotation/reuse detection.
        db.exec(`
            CREATE TABLE IF NOT EXISTS auth_sessions (
                id TEXT PRIMARY KEY,
                user_id INTEGER NOT NULL,
                refresh_token_hash TEXT NOT NULL,
                device_label TEXT,
                ip_address TEXT,
                user_agent TEXT,
                created_at TEXT NOT NULL DEFAULT (datetime('now')),
                expires_at TEXT NOT NULL,
                last_refreshed_at TEXT,
                revoked_at TEXT,
                revoked_reason TEXT,
                FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
            );
            CREATE INDEX IF NOT EXISTS idx_auth_sessions_user_active
            ON auth_sessions(user_id, revoked_at, expires_at);
        `);

        // 3. Operation idempotency & payload hash protection across POS returns, cash movements, and inventory mutations.
        db.exec(`
            CREATE TABLE IF NOT EXISTS operation_idempotency (
                id TEXT PRIMARY KEY,
                operation_scope TEXT NOT NULL,
                idempotency_key TEXT NOT NULL,
                payload_hash TEXT NOT NULL,
                resource_type TEXT NOT NULL,
                resource_id TEXT NOT NULL,
                response_json TEXT,
                created_at TEXT NOT NULL DEFAULT (datetime('now')),
                UNIQUE(operation_scope, idempotency_key)
            );
        `);

        if (!hasColumn(db, 'orders', 'payload_hash')) {
            db.exec(`ALTER TABLE orders ADD COLUMN payload_hash TEXT;`);
        }

        // 4. Printing outcome tracking & Z-Report deduplication key.
        if (!hasColumn(db, 'print_jobs', 'outcome_status')) {
            db.exec(`ALTER TABLE print_jobs ADD COLUMN outcome_status TEXT;`);
        }
        if (!hasColumn(db, 'print_jobs', 'dedup_key')) {
            db.exec(`ALTER TABLE print_jobs ADD COLUMN dedup_key TEXT;`);
        }

        db.exec(`
            UPDATE print_jobs
            SET outcome_status = CASE status
                WHEN 'SUCCESS' THEN 'CONFIRMED'
                WHEN 'FAILED' THEN 'FAILED'
                WHEN 'PRINTING' THEN 'DISPATCHED_TO_SPOOLER'
                WHEN 'UNKNOWN_OUTCOME' THEN 'UNKNOWN_OUTCOME'
                ELSE 'PENDING'
            END
            WHERE outcome_status IS NULL;

            CREATE UNIQUE INDEX IF NOT EXISTS idx_print_jobs_dedup_active
            ON print_jobs(dedup_key)
            WHERE dedup_key IS NOT NULL AND status IN ('PENDING', 'LOCKED', 'PRINTING', 'UNKNOWN_OUTCOME', 'SUCCESS');
        `);

        // 5. Phase 12.2: Drop confirmed duplicate indexes and create composite reporting indexes.
        db.exec(`
            DROP INDEX IF EXISTS idx_inventory_movements_product_id;
            DROP INDEX IF EXISTS idx_orders_session_id;
            DROP INDEX IF EXISTS idx_order_lines_order_id;
            DROP INDEX IF EXISTS idx_print_jobs_created;

            CREATE INDEX IF NOT EXISTS idx_orders_branch_status_created
            ON orders(branch_id, status, created_at);

            CREATE INDEX IF NOT EXISTS idx_payments_order_type_status
            ON payments(order_id, type, status);

            CREATE INDEX IF NOT EXISTS idx_payments_session_status
            ON payments(session_id, status);

            CREATE INDEX IF NOT EXISTS idx_journal_entries_posted_branch_date
            ON journal_entries(posted, branch_id, date);

            CREATE INDEX IF NOT EXISTS idx_journal_lines_account_entry
            ON journal_lines(account_id, entry_id);
        `);
    }
};
