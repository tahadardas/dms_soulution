import type { Database } from 'better-sqlite3';
import { ensureColumn } from '../introspect';
import type { Migration } from '../migrate';

export const migration: Migration = {
    version: '0030',
    name: 'add_product_images',
    up(db: Database): void {
        ensureColumn(db, 'products', 'image_url', 'TEXT');
        ensureColumn(db, 'products', 'image_path', 'TEXT');
        ensureColumn(db, 'products', 'thumbnail_url', 'TEXT');
        ensureColumn(db, 'products', 'image_updated_at', 'TEXT');
    }
};
