import type { Database } from 'better-sqlite3';
import { ensureColumn } from '../introspect';
import type { Migration } from '../migrate';

export const migration: Migration = {
    version: '0037',
    name: 'repair_product_images',
    up(db: Database): void {
        ensureColumn(db, 'products', 'image_path', 'TEXT');
        ensureColumn(db, 'products', 'thumbnail_url', 'TEXT');
        ensureColumn(db, 'products', 'image_updated_at', 'TEXT');

        db.prepare(`
            UPDATE products
            SET thumbnail_url = image_url,
                image_updated_at = COALESCE(image_updated_at, updated_at, created_at, CURRENT_TIMESTAMP)
            WHERE image_url IS NOT NULL
              AND trim(image_url) <> ''
              AND thumbnail_url IS NULL
        `).run();
    }
};
