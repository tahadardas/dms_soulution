import type { Database } from 'better-sqlite3';
import { ensureColumn } from '../introspect';
import type { Migration } from '../migrate';

export const migration: Migration = {
    version: '0060',
    name: 'table_service_hardening',
    up(db: Database): void {
        // 1. Idempotency key for table-check additions replayed after network loss.
        // Nullable + additive: existing rows are untouched.
        ensureColumn(db, 'order_lines', 'client_operation_uuid', 'TEXT');
        db.exec(`
            CREATE INDEX IF NOT EXISTS idx_order_lines_operation_uuid
            ON order_lines(order_id, client_operation_uuid);
        `);

        // 2. Race-proof single OPEN table session per table: two cashiers tapping
        // the same FREE table concurrently produce one session, not two.
        db.exec(`
            CREATE UNIQUE INDEX IF NOT EXISTS uq_table_sessions_open_table
            ON table_sessions(table_id) WHERE status = 'OPEN';
        `);

        // 3. Widen orders.status with OPEN_CHECK for unpaid dine-in checks.
        // Data-preserving rebuild (same guarded pattern as 0005): every existing
        // row and value is copied untouched; only the CHECK gains the new status
        // so revenue reports counting COMPLETED never include unpaid checks.
        const tableSql = (db.prepare(
            "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'orders'"
        ).get() as { sql?: string } | undefined)?.sql || '';
        if (!tableSql.includes('OPEN_CHECK')) {
            const before = (db.prepare('SELECT COUNT(*) AS count FROM orders').get() as { count: number }).count;
            const columns = db.prepare('PRAGMA table_info(orders)').all() as Array<{
                name: string; type: string; notnull: number; dflt_value: string | null; pk: number;
            }>;
            const foreignKeys = db.prepare('PRAGMA foreign_key_list(orders)').all() as Array<{
                from: string; table: string; to: string;
            }>;
            const relatedSql = (db.prepare(
                "SELECT sql FROM sqlite_master WHERE tbl_name = 'orders' AND type IN ('index', 'trigger') AND sql IS NOT NULL"
            ).all() as Array<{ sql: string }>).map(row => row.sql);

            const columnDef = (column: { name: string; type: string; notnull: number; dflt_value: string | null; pk: number }): string => {
                if (column.name === 'status') {
                    return `status TEXT NOT NULL DEFAULT 'COMPLETED' CHECK (status IN ('COMPLETED', 'VOID', 'RETURNED', 'PENDING_DELIVERY', 'OPEN_CHECK'))`;
                }
                let definition = `"${column.name}" ${column.type || 'TEXT'}`;
                if (column.pk) definition += ' PRIMARY KEY';
                if (column.notnull) definition += ' NOT NULL';
                if (column.dflt_value !== null && column.dflt_value !== undefined) definition += ` DEFAULT ${column.dflt_value}`;
                return definition;
            };
            const fkDefs = foreignKeys.map(fk => `FOREIGN KEY ("${fk.from}") REFERENCES "${fk.table}"("${fk.to}")`);

            db.exec('PRAGMA foreign_keys = OFF');
            try {
                const run = db.transaction(() => {
                    db.exec(`CREATE TABLE orders_new (${[...columns.map(columnDef), ...fkDefs].join(', ')})`);
                    const names = columns.map(column => `"${column.name}"`).join(', ');
                    db.exec(`INSERT INTO orders_new (${names}) SELECT ${names} FROM orders`);
                    db.exec('DROP TABLE orders');
                    db.exec('ALTER TABLE orders_new RENAME TO orders');
                    for (const sql of relatedSql) db.exec(sql);
                });
                run();
            } finally {
                db.exec('PRAGMA foreign_keys = ON');
            }

            const after = (db.prepare('SELECT COUNT(*) AS count FROM orders').get() as { count: number }).count;
            if (after !== before) {
                throw new Error('orders table rebuild changed row count; refusing to continue.');
            }
        }
    }
};
