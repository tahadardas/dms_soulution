import type { Database } from 'better-sqlite3';
import { ensureColumn } from '../introspect';
import type { Migration } from '../migrate';

export const migration: Migration = {
    version: '0035',
    name: 'outbox_idempotency',
    up(db: Database): void {
        ensureColumn(db, 'orders', 'client_order_uuid', 'TEXT NULL');
        db.exec(`
            CREATE UNIQUE INDEX IF NOT EXISTS idx_orders_client_order_uuid
                ON orders(client_order_uuid)
                WHERE client_order_uuid IS NOT NULL;
        `);

        ensureColumn(db, 'orders', 'synced_at', 'TEXT NULL');
        ensureColumn(db, 'orders', 'client_submitted_at', 'TEXT NULL');
    }
};
