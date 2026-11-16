import type { Database } from 'better-sqlite3';
import { ensureColumn } from '../introspect';
import type { Migration } from '../migrate';

export const migration: Migration = {
    version: '0046',
    name: 'payment_currency_and_refund_tender',
    up(db: Database): void {
        ensureColumn(db, 'payments', 'base_currency_code', "TEXT NOT NULL DEFAULT 'SYP'");
        ensureColumn(db, 'payments', 'total_before_discount', 'REAL NOT NULL DEFAULT 0');
        ensureColumn(db, 'payments', 'base_total_amount', 'REAL NOT NULL DEFAULT 0');
        ensureColumn(db, 'returns', 'refund_method', 'TEXT');

        db.exec(`
            UPDATE payments
            SET total_before_discount = CASE
                    WHEN total_before_discount = 0 THEN ABS(amount)
                    ELSE total_before_discount
                END,
                base_total_amount = CASE
                    WHEN base_total_amount = 0 THEN ABS(amount) * COALESCE(NULLIF(exchange_rate, 0), 1)
                    ELSE base_total_amount
                END,
                base_currency_code = COALESCE(NULLIF(base_currency_code, ''), 'SYP');

            UPDATE returns
            SET refund_method = COALESCE(
                refund_method,
                (SELECT p.method FROM payments p
                 WHERE p.order_id = returns.original_order_id AND p.type = 'PAYMENT'
                 ORDER BY p.created_at, p.id LIMIT 1),
                'CASH'
            );
        `);
    }
};

export default migration;
