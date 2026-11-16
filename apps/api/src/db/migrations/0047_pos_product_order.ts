import type { Database } from 'better-sqlite3';
import { ensureColumn } from '../introspect';
import type { Migration } from '../migrate';

export const migration: Migration = {
    version: '0047',
    name: 'pos_product_order_and_release_history',
    up(db: Database): void {
        ensureColumn(db, 'products', 'pos_sort_order', 'INTEGER NOT NULL DEFAULT 0');

        const products = db.prepare(`
            SELECT id
            FROM products
            ORDER BY name COLLATE NOCASE, id
        `).all() as Array<{ id: number }>;
        const updateOrder = db.prepare('UPDATE products SET pos_sort_order = ? WHERE id = ?');
        products.forEach((product, index) => updateOrder.run((index + 1) * 10, product.id));

        db.exec(`
            CREATE INDEX IF NOT EXISTS idx_products_pos_sort_order
                ON products(is_active, pos_sort_order, name, id);

            CREATE TABLE IF NOT EXISTS application_releases (
                version TEXT PRIMARY KEY,
                first_started_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                last_started_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
            );
        `);
    }
};

export default migration;
