import type { Database } from 'better-sqlite3';
import { ensureColumn } from '../introspect';
import type { Migration } from '../migrate';

const OPERATION_PERMISSIONS = [
    { code: 'POS.OrderSplit', description: 'Split restaurant bills' },
    { code: 'POS.OrderMerge', description: 'Merge restaurant orders' },
    { code: 'POS.OrderTransferTable', description: 'Transfer POS orders between tables' },
    { code: 'INV.WasteCreate', description: 'Record inventory waste and spoilage' },
    { code: 'INV.WasteView', description: 'View inventory waste and spoilage' },
    { code: 'RPT.WasteView', description: 'View waste reports' },
    { code: 'SET.ManageDiscounts', description: 'Manage discount rules and coupons' },
    { code: 'POS.CouponApply', description: 'Apply POS coupons' }
];

export const migration: Migration = {
    version: '0034',
    name: 'restaurant_operations',
    up(db: Database): void {
        ensureColumn(db, 'orders', 'split_from_order_id', 'TEXT NULL');
        ensureColumn(db, 'orders', 'merged_into_order_id', 'TEXT NULL');
        ensureColumn(db, 'orders', 'coupon_id', 'INTEGER NULL');
        ensureColumn(db, 'orders', 'coupon_code', 'TEXT NULL');

        db.exec(`
            CREATE TABLE IF NOT EXISTS waste_events (
                id TEXT PRIMARY KEY,
                branch_id INTEGER NULL REFERENCES branches(id),
                product_id INTEGER NOT NULL REFERENCES products(id),
                quantity REAL NOT NULL CHECK (quantity > 0),
                reason TEXT NOT NULL,
                reason_code TEXT NOT NULL
                    CHECK (reason_code IN ('EXPIRED', 'DAMAGED', 'KITCHEN_WASTE', 'STAFF_MEAL', 'OTHER')),
                unit_cost REAL DEFAULT 0,
                total_cost REAL DEFAULT 0,
                reference_id TEXT NULL,
                notes TEXT NULL,
                created_by INTEGER NULL REFERENCES users(id),
                created_at TEXT DEFAULT CURRENT_TIMESTAMP
            );

            CREATE INDEX IF NOT EXISTS idx_waste_events_created
                ON waste_events(created_at);
            CREATE INDEX IF NOT EXISTS idx_waste_events_product
                ON waste_events(product_id, created_at);
            CREATE INDEX IF NOT EXISTS idx_waste_events_branch
                ON waste_events(branch_id, created_at);

            CREATE TABLE IF NOT EXISTS discount_rules (
                id INTEGER PRIMARY KEY,
                name TEXT NOT NULL,
                type TEXT NOT NULL CHECK (type IN ('PERCENTAGE', 'FIXED')),
                value REAL NOT NULL CHECK (value >= 0),
                min_order_amount REAL DEFAULT 0,
                max_discount_amount REAL NULL,
                requires_manager_approval INTEGER DEFAULT 0,
                is_active INTEGER DEFAULT 1,
                starts_at TEXT NULL,
                ends_at TEXT NULL
            );

            CREATE TABLE IF NOT EXISTS coupons (
                id INTEGER PRIMARY KEY,
                code TEXT UNIQUE NOT NULL,
                discount_rule_id INTEGER NOT NULL REFERENCES discount_rules(id),
                usage_limit INTEGER NULL,
                used_count INTEGER DEFAULT 0,
                customer_id INTEGER NULL REFERENCES customers(id),
                is_active INTEGER DEFAULT 1,
                starts_at TEXT NULL,
                ends_at TEXT NULL
            );

            CREATE TABLE IF NOT EXISTS coupon_redemptions (
                id INTEGER PRIMARY KEY,
                coupon_id INTEGER NOT NULL REFERENCES coupons(id),
                order_id TEXT NOT NULL REFERENCES orders(id),
                customer_id INTEGER NULL REFERENCES customers(id),
                used_by INTEGER NULL REFERENCES users(id),
                used_at TEXT DEFAULT CURRENT_TIMESTAMP,
                UNIQUE(coupon_id, order_id)
            );

            CREATE INDEX IF NOT EXISTS idx_coupon_redemptions_coupon
                ON coupon_redemptions(coupon_id, used_at);
            CREATE INDEX IF NOT EXISTS idx_coupons_code_active
                ON coupons(code, is_active);
        `);

        const insertPermission = db.prepare('INSERT OR IGNORE INTO permissions (code, description) VALUES (?, ?)');
        for (const permission of OPERATION_PERMISSIONS) {
            insertPermission.run(permission.code, permission.description);
        }

        const grant = db.prepare(`
            INSERT OR IGNORE INTO role_permissions (role_id, permission_code)
            SELECT id, ?
            FROM roles
            WHERE id IN ('admin', 'supervisor')
        `);
        for (const permission of OPERATION_PERMISSIONS) {
            grant.run(permission.code);
        }

        db.prepare(`
            INSERT OR IGNORE INTO role_permissions (role_id, permission_code)
            SELECT id, 'POS.OrderTransferTable'
            FROM roles
            WHERE id = 'cashier'
        `).run();

        db.prepare(`
            INSERT OR IGNORE INTO role_permissions (role_id, permission_code)
            SELECT id, 'POS.CouponApply'
            FROM roles
            WHERE id IN ('cashier', 'supervisor')
        `).run();
    }
};
