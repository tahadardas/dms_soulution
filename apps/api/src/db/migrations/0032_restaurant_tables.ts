import type { Database } from 'better-sqlite3';
import type { Migration } from '../migrate';

export const migration: Migration = {
    version: '0032',
    name: 'restaurant_tables',
    up(db: Database): void {
        db.exec(`
            CREATE TABLE IF NOT EXISTS restaurant_areas (
                id INTEGER PRIMARY KEY,
                name TEXT NOT NULL,
                description TEXT NULL,
                sort_order INTEGER DEFAULT 0,
                is_active INTEGER DEFAULT 1,
                created_at TEXT DEFAULT CURRENT_TIMESTAMP,
                updated_at TEXT NULL
            );

            CREATE TABLE IF NOT EXISTS restaurant_tables (
                id INTEGER PRIMARY KEY,
                area_id INTEGER NULL REFERENCES restaurant_areas(id) ON DELETE SET NULL,
                table_number TEXT NOT NULL,
                display_name TEXT NULL,
                seats INTEGER DEFAULT 4,
                status TEXT NOT NULL DEFAULT 'FREE'
                    CHECK (status IN ('FREE', 'OCCUPIED', 'RESERVED', 'CLEANING', 'DISABLED')),
                is_active INTEGER DEFAULT 1,
                sort_order INTEGER DEFAULT 0,
                created_at TEXT DEFAULT CURRENT_TIMESTAMP,
                updated_at TEXT NULL,
                UNIQUE(area_id, table_number)
            );

            CREATE TABLE IF NOT EXISTS table_sessions (
                id TEXT PRIMARY KEY,
                table_id INTEGER NOT NULL REFERENCES restaurant_tables(id),
                order_id TEXT NULL REFERENCES orders(id) ON DELETE SET NULL,
                status TEXT NOT NULL DEFAULT 'OPEN'
                    CHECK (status IN ('OPEN', 'CLOSED', 'TRANSFERRED', 'MERGED', 'CANCELLED')),
                opened_by INTEGER NULL REFERENCES users(id) ON DELETE SET NULL,
                closed_by INTEGER NULL REFERENCES users(id) ON DELETE SET NULL,
                opened_at TEXT DEFAULT CURRENT_TIMESTAMP,
                closed_at TEXT NULL,
                notes TEXT NULL
            );

            CREATE TABLE IF NOT EXISTS table_session_events (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                table_session_id TEXT NOT NULL REFERENCES table_sessions(id),
                event_type TEXT NOT NULL
                    CHECK (event_type IN ('OPEN', 'CLOSE', 'TRANSFER', 'MERGE', 'SPLIT', 'CLEANING', 'RESERVE')),
                old_table_id INTEGER NULL REFERENCES restaurant_tables(id),
                new_table_id INTEGER NULL REFERENCES restaurant_tables(id),
                order_id TEXT NULL REFERENCES orders(id) ON DELETE SET NULL,
                user_id INTEGER NULL REFERENCES users(id) ON DELETE SET NULL,
                notes TEXT NULL,
                created_at TEXT DEFAULT CURRENT_TIMESTAMP
            );

            CREATE INDEX IF NOT EXISTS idx_restaurant_tables_area
                ON restaurant_tables(area_id, sort_order, table_number);
            CREATE INDEX IF NOT EXISTS idx_restaurant_tables_status
                ON restaurant_tables(status, is_active);
            CREATE UNIQUE INDEX IF NOT EXISTS idx_table_sessions_open_table
                ON table_sessions(table_id)
                WHERE status = 'OPEN';
            CREATE INDEX IF NOT EXISTS idx_table_sessions_order
                ON table_sessions(order_id);
            CREATE INDEX IF NOT EXISTS idx_table_session_events_session
                ON table_session_events(table_session_id, created_at);
        `);

        const row = db.prepare("SELECT value FROM settings WHERE key = 'pos'").get() as { value?: string } | undefined;
        if (row?.value) {
            try {
                const settings = JSON.parse(row.value);
                const next = {
                    ...settings,
                    tablesEnabled: settings.tablesEnabled !== false,
                    autoFreeTableAfterPayment: settings.autoFreeTableAfterPayment === true
                };
                db.prepare("UPDATE settings SET value = ?, updated_at = datetime('now') WHERE key = 'pos'")
                    .run(JSON.stringify(next));
            } catch {
                db.prepare("UPDATE settings SET value = ? WHERE key = 'pos'")
                    .run(JSON.stringify({ tablesEnabled: true, autoFreeTableAfterPayment: false }));
            }
        }
    }
};
