import type { Database } from 'better-sqlite3';
import { ensureColumn } from '../introspect';
import type { Migration } from '../migrate';

export const migration: Migration = {
    version: '0069',
    name: 'department_management',
    up(db: Database): void {
        // Departments are the product categories. A department can own a KDS
        // station so kitchen tickets group by department even when individual
        // products do not carry their own station override.
        ensureColumn(db, 'categories', 'kitchen_station_id', 'INTEGER');

        db.exec(`
            CREATE INDEX IF NOT EXISTS idx_categories_kitchen_station
                ON categories(kitchen_station_id);
        `);
    }
};

export default migration;
