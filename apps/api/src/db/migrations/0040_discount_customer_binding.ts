import type { Database } from 'better-sqlite3';
import { ensureColumn } from '../introspect';
import type { Migration } from '../migrate';

export const migration: Migration = {
    version: '0040',
    name: 'discount_customer_binding',
    up(db: Database): void {
        // Add customer binding to discount_rules for auto-apply per-customer discounts
        ensureColumn(db, 'discount_rules', 'customer_id', 'INTEGER');
        ensureColumn(db, 'discount_rules', 'customer_name_snapshot', 'TEXT');
        db.exec(`
            CREATE INDEX IF NOT EXISTS idx_discount_rules_customer
                ON discount_rules(customer_id, is_active);
            CREATE INDEX IF NOT EXISTS idx_coupons_customer
                ON coupons(customer_id, is_active);
        `);
        // Backfill snapshot for existing customer-bound coupons (denormalized for display)
        try {
            db.exec(`
                UPDATE discount_rules
                SET customer_name_snapshot = (
                    SELECT c.name FROM customers c WHERE c.id = discount_rules.customer_id
                )
                WHERE customer_id IS NOT NULL AND customer_name_snapshot IS NULL
            `);
        } catch {}
    }
};
