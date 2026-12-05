import fs from 'fs';
import type { Database } from 'better-sqlite3';
import type { Migration } from '../migrate';
import { getOrCreateDatabaseEpoch } from '../databaseEpoch';
import { isRecoveryRequired, isRestoreInProgress } from '../../runtime/runtimeLifecycle';

function hasTable(db: Database, table: string): boolean {
    const row = db.prepare(
        "SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = ?"
    ).get(table) as { ok?: number } | undefined;
    return Boolean(row?.ok);
}

function hasColumn(db: Database, table: string, column: string): boolean {
    const cols = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
    return cols.some(col => col.name === column);
}

function hasPendingRestoreContext(db: Database): boolean {
    if (isRestoreInProgress() || isRecoveryRequired()) {
        return true;
    }
    const dbName = String((db as { name?: string }).name || '').trim();
    if (!dbName || dbName === ':memory:') {
        return false;
    }
    const manifestPath = `${dbName}.restore-manifest.json`;
    if (!fs.existsSync(manifestPath)) {
        return false;
    }
    try {
        const raw = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as { stage?: string };
        return raw?.stage === 'PREPARED'
            || raw?.stage === 'SWAPPING'
            || raw?.stage === 'RESTORED'
            || raw?.stage === 'ROLLBACK_REQUIRED'
            || raw?.stage === 'ROLLED_BACK_AWAITING_STARTUP';
    } catch {
        // Corrupt restore manifest must never silently treat restore as normal upgrade.
        return true;
    }
}

export const migration: Migration = {
    version: '0079',
    name: 'release_candidate',
    up(db: Database): void {
        // 1. Bind workstation agent credentials to database epoch (RC-02).
        if (hasTable(db, 'workstations')) {
            if (!hasColumn(db, 'workstations', 'credential_database_epoch')) {
                db.exec(`ALTER TABLE workstations ADD COLUMN credential_database_epoch TEXT;`);
            }
            db.exec(`
                CREATE INDEX IF NOT EXISTS idx_workstations_credential_epoch
                ON workstations(credential_database_epoch, state);
            `);

            // Normal 0078 -> 0079 upgrade compatibility: bind existing active workstations to this DB's epoch,
            // ONLY when NOT inside a restore/recovery path.
            if (!hasPendingRestoreContext(db)) {
                const dbName = String((db as { name?: string }).name || '').trim();
                const epochPath = dbName && dbName !== ':memory:' ? dbName : undefined;
                const currentEpoch = getOrCreateDatabaseEpoch(epochPath);
                db.prepare(`
                    UPDATE workstations
                    SET credential_database_epoch = ?
                    WHERE state = 'ACTIVE'
                      AND revoked_at IS NULL
                      AND COALESCE(is_active, 1) = 1
                      AND credential_hash IS NOT NULL
                      AND credential_hash != ''
                      AND credential_database_epoch IS NULL
                `).run(currentEpoch);
            }
        }

        // 2. Durable print intent recovery metadata & indexes (RC-06).
        if (hasTable(db, 'order_print_intents')) {
            const tableSqlRow = db.prepare(
                "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'order_print_intents'"
            ).get() as { sql?: string } | undefined;
            const hasCancelledCheck = String(tableSqlRow?.sql || '').includes("'CANCELLED'");

            if (!hasCancelledCheck) {
                const existingHasAttempts = hasColumn(db, 'order_print_intents', 'attempts');
                const existingHasNextAttempt = hasColumn(db, 'order_print_intents', 'next_attempt_at');
                const existingHasUpdatedAt = hasColumn(db, 'order_print_intents', 'updated_at');
                const existingHasDispatched = hasColumn(db, 'order_print_intents', 'dispatched_targets_json');
                db.exec(`
                    DROP TABLE IF EXISTS order_print_intents_new;
                    CREATE TABLE order_print_intents_new (
                        id TEXT PRIMARY KEY,
                        order_id TEXT NOT NULL UNIQUE,
                        order_number TEXT NOT NULL,
                        branch_id INTEGER,
                        station_id TEXT,
                        requested_types_json TEXT NOT NULL,
                        status TEXT NOT NULL DEFAULT 'PENDING'
                            CHECK (status IN ('PENDING', 'DISPATCHED', 'FAILED', 'CANCELLED')),
                        last_error TEXT,
                        created_at TEXT NOT NULL DEFAULT (datetime('now')),
                        completed_at TEXT,
                        attempts INTEGER NOT NULL DEFAULT 0,
                        next_attempt_at TEXT,
                        updated_at TEXT,
                        dispatched_targets_json TEXT,
                        FOREIGN KEY(order_id) REFERENCES orders(id)
                    );
                    INSERT INTO order_print_intents_new (
                        id, order_id, order_number, branch_id, station_id, requested_types_json,
                        status, last_error, created_at, completed_at,
                        attempts, next_attempt_at, updated_at, dispatched_targets_json
                    )
                    SELECT
                        id, order_id, order_number, branch_id, station_id, requested_types_json,
                        status, last_error, created_at, completed_at,
                        ${existingHasAttempts ? 'COALESCE(attempts, 0)' : '0'},
                        ${existingHasNextAttempt ? 'next_attempt_at' : 'NULL'},
                        ${existingHasUpdatedAt ? 'updated_at' : 'NULL'},
                        ${existingHasDispatched ? 'dispatched_targets_json' : 'NULL'}
                    FROM order_print_intents;
                    DROP TABLE order_print_intents;
                    ALTER TABLE order_print_intents_new RENAME TO order_print_intents;
                    CREATE INDEX IF NOT EXISTS idx_order_print_intents_status
                    ON order_print_intents(status, created_at);
                `);
            } else {
                if (!hasColumn(db, 'order_print_intents', 'attempts')) {
                    db.exec(`ALTER TABLE order_print_intents ADD COLUMN attempts INTEGER NOT NULL DEFAULT 0;`);
                }
                if (!hasColumn(db, 'order_print_intents', 'next_attempt_at')) {
                    db.exec(`ALTER TABLE order_print_intents ADD COLUMN next_attempt_at TEXT;`);
                }
                if (!hasColumn(db, 'order_print_intents', 'updated_at')) {
                    db.exec(`ALTER TABLE order_print_intents ADD COLUMN updated_at TEXT;`);
                }
                if (!hasColumn(db, 'order_print_intents', 'dispatched_targets_json')) {
                    db.exec(`ALTER TABLE order_print_intents ADD COLUMN dispatched_targets_json TEXT;`);
                }
            }
            db.exec(`
                CREATE INDEX IF NOT EXISTS idx_order_print_intents_recovery
                ON order_print_intents(status, next_attempt_at, created_at);
            `);
        }

        // 3. Print job deduplication lookup index (RC-06).
        if (hasTable(db, 'print_jobs') && hasColumn(db, 'print_jobs', 'dedup_key')) {
            db.exec(`
                CREATE INDEX IF NOT EXISTS idx_print_jobs_dedup_key_lookup
                ON print_jobs(dedup_key);
            `);
        }

        // 4. Split/merge allocation lookup index for historical COGS attribution (RC-04).
        if (hasTable(db, 'order_line_inventory_allocations')) {
            db.exec(`
                CREATE INDEX IF NOT EXISTS idx_olia_order_line_lookup
                ON order_line_inventory_allocations(order_line_id, movement_type);
            `);
        }
    }
};
