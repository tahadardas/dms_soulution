import type { Database } from 'better-sqlite3';
import { ensureColumn } from '../introspect';
import type { Migration } from '../migrate';

const KDS_PERMISSIONS = [
    { code: 'KDS.View', description: 'View kitchen display tickets' },
    { code: 'KDS.Update', description: 'Update kitchen display ticket status' },
    { code: 'KDS.ManageStations', description: 'Manage kitchen stations' }
];

export const migration: Migration = {
    version: '0033',
    name: 'kds_realtime',
    up(db: Database): void {
        ensureColumn(db, 'products', 'requires_kitchen', 'INTEGER DEFAULT 1');
        ensureColumn(db, 'products', 'kitchen_station_id', 'INTEGER NULL');

        db.exec(`
            CREATE TABLE IF NOT EXISTS kitchen_stations (
                id INTEGER PRIMARY KEY,
                name TEXT NOT NULL,
                code TEXT UNIQUE,
                is_active INTEGER DEFAULT 1,
                sort_order INTEGER DEFAULT 0
            );

            CREATE TABLE IF NOT EXISTS kitchen_tickets (
                id TEXT PRIMARY KEY,
                order_id TEXT NOT NULL REFERENCES orders(id),
                ticket_number TEXT NOT NULL,
                station_id INTEGER NULL REFERENCES kitchen_stations(id),
                status TEXT NOT NULL DEFAULT 'PENDING'
                    CHECK (status IN ('PENDING', 'PREPARING', 'READY', 'SERVED', 'CANCELLED')),
                priority TEXT DEFAULT 'NORMAL'
                    CHECK (priority IN ('LOW', 'NORMAL', 'HIGH', 'URGENT')),
                created_at TEXT DEFAULT CURRENT_TIMESTAMP,
                started_at TEXT NULL,
                ready_at TEXT NULL,
                served_at TEXT NULL,
                cancelled_at TEXT NULL,
                notes TEXT NULL
            );

            CREATE TABLE IF NOT EXISTS kitchen_ticket_lines (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                ticket_id TEXT NOT NULL REFERENCES kitchen_tickets(id) ON DELETE CASCADE,
                order_line_id INTEGER NOT NULL REFERENCES order_lines(id),
                product_id INTEGER NOT NULL REFERENCES products(id),
                product_name TEXT NOT NULL,
                quantity REAL NOT NULL,
                note TEXT NULL,
                status TEXT NOT NULL DEFAULT 'PENDING'
                    CHECK (status IN ('PENDING', 'PREPARING', 'READY', 'CANCELLED')),
                created_at TEXT DEFAULT CURRENT_TIMESTAMP
            );

            CREATE INDEX IF NOT EXISTS idx_kitchen_tickets_status_created
                ON kitchen_tickets(status, created_at);
            CREATE INDEX IF NOT EXISTS idx_kitchen_tickets_station_status
                ON kitchen_tickets(station_id, status, created_at);
            CREATE INDEX IF NOT EXISTS idx_kitchen_tickets_order
                ON kitchen_tickets(order_id);
            CREATE INDEX IF NOT EXISTS idx_kitchen_ticket_lines_ticket
                ON kitchen_ticket_lines(ticket_id);
            CREATE INDEX IF NOT EXISTS idx_products_kitchen_station
                ON products(kitchen_station_id, requires_kitchen);
        `);

        const insertPermission = db.prepare(`
            INSERT OR IGNORE INTO permissions (code, description)
            VALUES (?, ?)
        `);
        for (const permission of KDS_PERMISSIONS) {
            insertPermission.run(permission.code, permission.description);
        }

        db.prepare(`
            INSERT OR IGNORE INTO roles (id, name, description)
            VALUES ('kitchen', 'Kitchen', 'Kitchen display operators')
        `).run();

        db.prepare(`
            INSERT OR IGNORE INTO role_permissions (role_id, permission_code)
            SELECT id, 'KDS.View'
            FROM roles
            WHERE id IN ('admin', 'supervisor', 'kitchen')
        `).run();

        db.prepare(`
            INSERT OR IGNORE INTO role_permissions (role_id, permission_code)
            SELECT id, 'KDS.Update'
            FROM roles
            WHERE id IN ('admin', 'supervisor', 'kitchen')
        `).run();

        db.prepare(`
            INSERT OR IGNORE INTO role_permissions (role_id, permission_code)
            SELECT id, 'KDS.ManageStations'
            FROM roles
            WHERE id IN ('admin', 'supervisor')
        `).run();
    }
};
