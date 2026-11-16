import type { Database } from 'better-sqlite3';
import { ensureColumn } from '../introspect';
import type { Migration } from '../migrate';

export const migration: Migration = {
    version: '0052',
    name: 'opening_balances_and_discount_links',
    up(db: Database): void {
        const equityRoot = db.prepare("SELECT id FROM accounts WHERE code = '3000'").get() as { id: number } | undefined;
        db.prepare(`
            INSERT OR IGNORE INTO accounts (
                code, name, type, parent_id, is_system, is_active, system_role
            ) VALUES ('3300', 'فروقات الأرصدة الافتتاحية', 'EQUITY', ?, 1, 1, 'OPENING_BALANCE_EQUITY')
        `).run(equityRoot?.id ?? null);
        db.prepare(`
            UPDATE accounts
            SET system_role = 'OPENING_BALANCE_EQUITY',
                is_system = 1,
                is_active = 1
            WHERE code = '3300'
        `).run();

        ensureColumn(db, 'orders', 'discount_rule_id', 'INTEGER');
        db.exec(`
            CREATE INDEX IF NOT EXISTS idx_orders_discount_rule
                ON orders(discount_rule_id, created_at);
            CREATE INDEX IF NOT EXISTS idx_journal_entries_opening_balance
                ON journal_entries(source_type, branch_id, date)
                WHERE source_type = 'OPENING_BALANCE';
        `);
    }
};

export default migration;
