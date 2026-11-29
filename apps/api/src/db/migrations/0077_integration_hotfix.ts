import type { Database } from 'better-sqlite3';
import type { Migration } from '../migrate';

function hasColumn(db: Database, table: string, column: string): boolean {
    const cols = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
    return cols.some(col => col.name === column);
}

export const migration: Migration = {
    version: '0077',
    name: 'integration_hotfix',
    up(db: Database): void {
        // 1. Inventory lineage allocation per order line & movement (preserved across split & merge).
        db.exec(`
            CREATE TABLE IF NOT EXISTS order_line_inventory_allocations (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                order_line_id INTEGER NOT NULL,
                inventory_movement_id TEXT NOT NULL,
                allocated_quantity REAL NOT NULL
                    CHECK (allocated_quantity > 0),
                returned_quantity REAL NOT NULL DEFAULT 0
                    CHECK (returned_quantity >= 0),
                unit_cost REAL NOT NULL
                    CHECK (unit_cost >= 0),
                UNIQUE(order_line_id, inventory_movement_id),
                FOREIGN KEY(order_line_id)
                    REFERENCES order_lines(id),
                FOREIGN KEY(inventory_movement_id)
                    REFERENCES inventory_movements(id),
                CHECK (
                    returned_quantity <= allocated_quantity
                )
            );
        `);

        // 2. Documented historical ledger account on payments & strict return lineage version marker.
        if (!hasColumn(db, 'payments', 'ledger_account_id')) {
            db.exec(`ALTER TABLE payments ADD COLUMN ledger_account_id INTEGER REFERENCES accounts(id);`);
        }
        if (!hasColumn(db, 'returns', 'strict_lineage_version')) {
            db.exec(`ALTER TABLE returns ADD COLUMN strict_lineage_version INTEGER NOT NULL DEFAULT 1;`);
        }

        // 3. Indexes for inventory lineage, ledger account lookups, and reconciliation queries.
        db.exec(`
            CREATE INDEX IF NOT EXISTS idx_olia_order_line_id
            ON order_line_inventory_allocations(order_line_id);

            CREATE INDEX IF NOT EXISTS idx_olia_inventory_movement_id
            ON order_line_inventory_allocations(inventory_movement_id);

            CREATE INDEX IF NOT EXISTS idx_payments_ledger_account_id
            ON payments(ledger_account_id);

            CREATE INDEX IF NOT EXISTS idx_returns_strict_lineage
            ON returns(strict_lineage_version, original_order_id);

            CREATE INDEX IF NOT EXISTS idx_inventory_movements_ref_type
            ON inventory_movements(reference_id, type, product_id);
        `);
    }
};
