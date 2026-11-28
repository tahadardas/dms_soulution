import type { Database } from 'better-sqlite3';
import type { Migration } from '../migrate';

/**
 * Composite indexes for the filter + ordering shapes used by operational
 * screens. This is intentionally additive: no historical index or customer
 * data is replaced during an upgrade.
 */
export const migration: Migration = {
    version: '0073',
    name: 'query_performance_indexes',
    up(db: Database): void {
        db.exec(`
            CREATE INDEX IF NOT EXISTS idx_audit_logs_branch_created
                ON audit_logs(branch_id, created_at DESC);
            CREATE INDEX IF NOT EXISTS idx_audit_logs_user_created
                ON audit_logs(user_id, created_at DESC);

            CREATE INDEX IF NOT EXISTS idx_journal_entries_branch_posted_date
                ON journal_entries(branch_id, posted, date DESC, created_at DESC);
            CREATE INDEX IF NOT EXISTS idx_journal_entries_posted_date
                ON journal_entries(posted, date DESC, created_at DESC);

            CREATE INDEX IF NOT EXISTS idx_purchase_invoices_branch_status_date
                ON purchase_invoices(branch_id, status, date DESC);
            CREATE INDEX IF NOT EXISTS idx_purchase_invoices_supplier_date
                ON purchase_invoices(supplier_id, date DESC);

            CREATE INDEX IF NOT EXISTS idx_orders_branch_created
                ON orders(branch_id, created_at DESC);
            CREATE INDEX IF NOT EXISTS idx_orders_session_created
                ON orders(session_id, created_at DESC);

            CREATE INDEX IF NOT EXISTS idx_pos_sessions_status_branch_start
                ON pos_sessions(status, branch_id, start_time DESC);

            CREATE INDEX IF NOT EXISTS idx_print_jobs_status_type_created
                ON print_jobs(status, type, created_at DESC);
            CREATE INDEX IF NOT EXISTS idx_print_jobs_device_status_created
                ON print_jobs(device_id, status, created_at ASC);
        `);
    }
};

export default migration;
