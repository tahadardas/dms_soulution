import type { Database } from 'better-sqlite3';
import { ensureColumn } from '../introspect';
import type { Migration } from '../migrate';

export const migration: Migration = {
    version: '0061',
    name: 'stocktake_baseline',
    up(db: Database): void {
        // Additive only: trusted per-line baseline for conflict detection plus a
        // posted marker for partial approval and idempotent submit. No existing
        // row, movement, or stock value is modified or deleted.
        ensureColumn(db, 'stocktake_lines', 'baseline_quantity', 'REAL');
        ensureColumn(db, 'stocktake_lines', 'baseline_movement_id', 'TEXT');
        ensureColumn(db, 'stocktake_lines', 'baseline_taken_at', 'TEXT');
        ensureColumn(db, 'stocktake_lines', 'posted_at', 'TEXT');

        db.exec(`
            CREATE INDEX IF NOT EXISTS idx_stocktake_lines_posted
            ON stocktake_lines(stocktake_id, posted_at);
        `);

        // Backfill baselines for historical lines so conflict checks treat them
        // as already-posted snapshots rather than fresh counts.
        db.exec(`
            UPDATE stocktake_lines
            SET baseline_quantity = COALESCE(baseline_quantity, expected_quantity),
                baseline_taken_at = COALESCE(baseline_taken_at, datetime('now')),
                posted_at = COALESCE(posted_at, datetime('now'))
            WHERE posted_at IS NULL AND stocktake_id IN (
                SELECT id FROM stocktakes WHERE status <> 'DRAFT'
            );
        `);
    }
};

export default migration;
