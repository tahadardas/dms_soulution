import type { Database } from 'better-sqlite3';
import type { Migration } from '../migrate';

function hasTable(db: Database, table: string): boolean {
    const row = db.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = ?").get(table) as { ok?: number } | undefined;
    return Boolean(row?.ok);
}

function hasColumn(db: Database, table: string, column: string): boolean {
    const cols = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
    return cols.some(col => col.name === column);
}

/**
 * Additive snapshots that let a corrected order keep the original commercial terms:
 * - discount_input_value: the value the cashier entered (a percentage or a fixed amount); discount_amount
 *   only holds the money amount that resulted from it.
 * - delivery_commission_value: the rate or fixed value the courier commission was priced with.
 * Existing rows stay NULL; nothing historical is rewritten or guessed.
 */
export const migration: Migration = {
    version: '0080',
    name: 'order_edit_snapshots',
    up(db: Database): void {
        if (!hasTable(db, 'orders')) return;
        if (!hasColumn(db, 'orders', 'discount_input_value')) {
            db.exec('ALTER TABLE orders ADD COLUMN discount_input_value REAL;');
        }
        if (!hasColumn(db, 'orders', 'delivery_commission_value')) {
            db.exec('ALTER TABLE orders ADD COLUMN delivery_commission_value REAL;');
        }
    }
};
