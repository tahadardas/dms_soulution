import type { Database } from 'better-sqlite3';
import type { Migration } from '../migrate';

export const migration: Migration = {
    version: '0039',
    name: 'product_note_presets',
    up(db: Database): void {
        db.exec(`
            CREATE TABLE IF NOT EXISTS product_note_presets (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                product_id INTEGER NOT NULL,
                label TEXT NOT NULL,
                is_active INTEGER NOT NULL DEFAULT 1,
                sort_order INTEGER NOT NULL DEFAULT 0,
                created_by INTEGER,
                created_at TEXT DEFAULT CURRENT_TIMESTAMP,
                updated_by INTEGER,
                updated_at TEXT,
                FOREIGN KEY(product_id) REFERENCES products(id) ON DELETE CASCADE,
                FOREIGN KEY(created_by) REFERENCES users(id),
                FOREIGN KEY(updated_by) REFERENCES users(id)
            );

            CREATE INDEX IF NOT EXISTS idx_product_note_presets_product
                ON product_note_presets(product_id, is_active, sort_order);

            CREATE INDEX IF NOT EXISTS idx_product_note_presets_label
                ON product_note_presets(product_id, label);
        `);

        // Seed common presets for existing FINISHED_GOOD products as examples (optional, no data required)
        // Keep empty by default; admin will add via ProductFormPage
    }
};
