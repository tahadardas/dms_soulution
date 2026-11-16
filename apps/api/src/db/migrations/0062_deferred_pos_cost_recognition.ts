import type { Database } from 'better-sqlite3';
import { ensureColumn } from '../introspect';
import type { Migration } from '../migrate';

export const migration: Migration = {
    version: '0062',
    name: 'deferred_pos_cost_recognition',
    up(db: Database): void {
        // Historical lines keep their previous, recognized cost. Only new sales
        // made with automatic stock deduction disabled are marked deferred.
        ensureColumn(db, 'order_lines', 'cost_recognition_status', "TEXT NOT NULL DEFAULT 'POSTED'");
        db.exec(`
            CREATE INDEX IF NOT EXISTS idx_order_lines_cost_recognition
            ON order_lines(cost_recognition_status, order_id);
        `);
    }
};
