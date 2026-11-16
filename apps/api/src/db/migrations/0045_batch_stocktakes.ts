import type { Database } from 'better-sqlite3';
import type { Migration } from '../migrate';

export const migration: Migration = {
    version: '0045',
    name: 'batch_stocktakes',
    up(db: Database): void {
        db.exec(`
            CREATE TABLE IF NOT EXISTS stocktakes (
                id TEXT PRIMARY KEY,
                branch_id INTEGER NOT NULL REFERENCES branches(id),
                status TEXT NOT NULL DEFAULT 'POSTED' CHECK (status IN ('DRAFT', 'POSTED', 'CANCELLED')),
                reason TEXT NOT NULL,
                notes TEXT NULL,
                counted_at TEXT NOT NULL,
                created_by INTEGER NULL REFERENCES users(id),
                created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
            );

            CREATE TABLE IF NOT EXISTS stocktake_lines (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                stocktake_id TEXT NOT NULL REFERENCES stocktakes(id) ON DELETE CASCADE,
                product_id INTEGER NOT NULL REFERENCES products(id),
                expected_quantity REAL NOT NULL,
                actual_quantity REAL NOT NULL,
                difference REAL NOT NULL,
                movement_id TEXT NULL REFERENCES inventory_movements(id),
                UNIQUE(stocktake_id, product_id)
            );

            CREATE INDEX IF NOT EXISTS idx_stocktakes_branch_date
                ON stocktakes(branch_id, counted_at DESC);
            CREATE INDEX IF NOT EXISTS idx_stocktake_lines_stocktake
                ON stocktake_lines(stocktake_id);
        `);
    }
};

export default migration;
