import type { Database } from 'better-sqlite3';
import { ensureColumn } from '../introspect';
import type { Migration } from '../migrate';

export const migration: Migration = {
    version: '0049',
    name: 'pos_addons_and_phone_pickup',
    up(db: Database): void {
        ensureColumn(db, 'orders', 'customer_name_snapshot', 'TEXT');
        ensureColumn(db, 'orders', 'customer_phone_snapshot', 'TEXT');

        db.exec(`
            CREATE TABLE IF NOT EXISTS pos_addons (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT NOT NULL COLLATE NOCASE,
                description TEXT,
                price REAL NOT NULL DEFAULT 0 CHECK (price >= 0),
                is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
                created_by INTEGER,
                created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                updated_by INTEGER,
                updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                FOREIGN KEY(created_by) REFERENCES users(id),
                FOREIGN KEY(updated_by) REFERENCES users(id)
            );

            CREATE UNIQUE INDEX IF NOT EXISTS uq_pos_addons_name
                ON pos_addons(name COLLATE NOCASE);

            CREATE TABLE IF NOT EXISTS pos_addon_products (
                addon_id INTEGER NOT NULL,
                product_id INTEGER NOT NULL,
                sort_order INTEGER NOT NULL DEFAULT 0,
                created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                PRIMARY KEY(addon_id, product_id),
                FOREIGN KEY(addon_id) REFERENCES pos_addons(id) ON DELETE CASCADE,
                FOREIGN KEY(product_id) REFERENCES products(id) ON DELETE CASCADE
            );

            CREATE INDEX IF NOT EXISTS idx_pos_addon_products_product
                ON pos_addon_products(product_id, sort_order, addon_id);

            CREATE TABLE IF NOT EXISTS order_line_addons (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                order_line_id INTEGER NOT NULL,
                addon_id INTEGER,
                addon_name TEXT NOT NULL,
                quantity REAL NOT NULL DEFAULT 1 CHECK (quantity > 0),
                unit_price REAL NOT NULL DEFAULT 0 CHECK (unit_price >= 0),
                total_price REAL NOT NULL DEFAULT 0 CHECK (total_price >= 0),
                created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                FOREIGN KEY(order_line_id) REFERENCES order_lines(id) ON DELETE CASCADE,
                FOREIGN KEY(addon_id) REFERENCES pos_addons(id) ON DELETE SET NULL
            );

            CREATE INDEX IF NOT EXISTS idx_order_line_addons_line
                ON order_line_addons(order_line_id, id);
        `);
    }
};

export default migration;
