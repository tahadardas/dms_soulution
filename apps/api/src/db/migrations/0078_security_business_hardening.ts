import type { Database } from 'better-sqlite3';
import type { Migration } from '../migrate';

function hasColumn(db: Database, table: string, column: string): boolean {
    const cols = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
    return cols.some(col => col.name === column);
}

const BACKUP_PERMISSIONS = [
    ['BACKUP.View', 'عرض النسخ الاحتياطية'],
    ['BACKUP.Create', 'إنشاء نسخة احتياطية'],
    ['BACKUP.Restore', 'استعادة نسخة احتياطية'],
    ['BACKUP.Delete', 'حذف نسخة احتياطية'],
    ['BACKUP.Configure', 'تكوين مسار وإعدادات النسخ الاحتياطي']
] as const;

export const migration: Migration = {
    version: '0078',
    name: 'security_business_hardening',
    up(db: Database): void {
        // 1. Registered system-managed backup artifacts registry (SEC-02).
        db.exec(`
            CREATE TABLE IF NOT EXISTS backup_artifacts (
                id TEXT PRIMARY KEY,
                filename TEXT NOT NULL,
                canonical_path TEXT NOT NULL,
                sha256 TEXT NOT NULL,
                size_bytes INTEGER NOT NULL,
                created_at TEXT NOT NULL,
                created_by INTEGER,
                status TEXT NOT NULL DEFAULT 'AVAILABLE'
                    CHECK (
                        status IN (
                            'AVAILABLE',
                            'DELETED',
                            'MISSING',
                            'QUARANTINED'
                        )
                    )
            );

            CREATE INDEX IF NOT EXISTS idx_backup_artifacts_filename_status
            ON backup_artifacts(filename, status);

            CREATE INDEX IF NOT EXISTS idx_backup_artifacts_canonical_path
            ON backup_artifacts(canonical_path);
        `);

        // 2. Separate granular backup permissions granted exclusively to admin (SEC-02).
        const insertPerm = db.prepare(`
            INSERT OR IGNORE INTO permissions (code, description)
            VALUES (?, ?)
        `);
        const updatePermDesc = db.prepare(`
            UPDATE permissions SET description = ? WHERE code = ?
        `);
        const grantAdmin = db.prepare(`
            INSERT OR IGNORE INTO role_permissions (role_id, permission_code)
            SELECT 'admin', ?
            WHERE EXISTS (SELECT 1 FROM roles WHERE id = 'admin')
        `);
        for (const [code, description] of BACKUP_PERMISSIONS) {
            insertPerm.run(code, description);
            updatePermDesc.run(description, code);
            grantAdmin.run(code);
        }

        // 3. Historical accounting account snapshots on orders and returns (LOG-06).
        if (!hasColumn(db, 'orders', 'account_snapshot_json')) {
            db.exec(`ALTER TABLE orders ADD COLUMN account_snapshot_json TEXT;`);
        }
        if (!hasColumn(db, 'returns', 'account_snapshot_json')) {
            db.exec(`ALTER TABLE returns ADD COLUMN account_snapshot_json TEXT;`);
        }

        // 4. Many-to-many return-to-original-payment allocations (LOG-04).
        db.exec(`
            CREATE TABLE IF NOT EXISTS return_payment_allocations (
                id TEXT PRIMARY KEY,
                return_id TEXT NOT NULL,
                original_payment_id TEXT NOT NULL,
                refund_payment_id TEXT,
                ledger_account_id INTEGER REFERENCES accounts(id),
                method TEXT NOT NULL,
                amount REAL NOT NULL CHECK (amount > 0),
                created_at TEXT NOT NULL DEFAULT (datetime('now')),
                FOREIGN KEY(return_id) REFERENCES returns(id),
                FOREIGN KEY(original_payment_id) REFERENCES payments(id),
                FOREIGN KEY(refund_payment_id) REFERENCES payments(id)
            );

            CREATE INDEX IF NOT EXISTS idx_rpa_return_id
            ON return_payment_allocations(return_id);

            CREATE INDEX IF NOT EXISTS idx_rpa_original_payment_id
            ON return_payment_allocations(original_payment_id);
        `);

        // 5. Inventory recognition kind & restorable movement lineage markers (LOG-07).
        if (!hasColumn(db, 'order_lines', 'inventory_recognition_kind')) {
            db.exec(`ALTER TABLE order_lines ADD COLUMN inventory_recognition_kind TEXT;`);
        }
        if (!hasColumn(db, 'order_line_inventory_allocations', 'is_restorable')) {
            db.exec(`ALTER TABLE order_line_inventory_allocations ADD COLUMN is_restorable INTEGER NOT NULL DEFAULT 1;`);
        }
        if (!hasColumn(db, 'order_line_inventory_allocations', 'movement_type')) {
            db.exec(`ALTER TABLE order_line_inventory_allocations ADD COLUMN movement_type TEXT NOT NULL DEFAULT 'SALE';`);
        }

        // 6. Durable print intent table for post-commit printing side effects (LOG-08).
        db.exec(`
            CREATE TABLE IF NOT EXISTS order_print_intents (
                id TEXT PRIMARY KEY,
                order_id TEXT NOT NULL UNIQUE,
                order_number TEXT NOT NULL,
                branch_id INTEGER,
                station_id TEXT,
                requested_types_json TEXT NOT NULL,
                status TEXT NOT NULL DEFAULT 'PENDING'
                    CHECK (status IN ('PENDING', 'DISPATCHED', 'FAILED')),
                last_error TEXT,
                created_at TEXT NOT NULL DEFAULT (datetime('now')),
                completed_at TEXT,
                FOREIGN KEY(order_id) REFERENCES orders(id)
            );

            CREATE INDEX IF NOT EXISTS idx_order_print_intents_status
            ON order_print_intents(status, created_at);

            CREATE INDEX IF NOT EXISTS idx_journal_entries_source_lookup
            ON journal_entries(source_type, source_id);
        `);
    }
};
