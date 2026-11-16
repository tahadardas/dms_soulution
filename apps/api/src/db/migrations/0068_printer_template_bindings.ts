import type { Database } from 'better-sqlite3';
import { ensureColumn } from '../introspect';
import type { Migration } from '../migrate';

export const migration: Migration = {
    version: '0068',
    name: 'printer_template_bindings',
    up(db: Database): void {
        // A printer may carry its own default template per document type. Route
        // templates still win when explicitly set, so this is purely additive:
        // existing routes, jobs, and templates are never rewritten.
        ensureColumn(db, 'printers', 'receipt_template_id', 'INTEGER');
        ensureColumn(db, 'printers', 'kot_template_id', 'INTEGER');
        ensureColumn(db, 'printers', 'report_template_id', 'INTEGER');

        db.exec(`
            CREATE INDEX IF NOT EXISTS idx_printers_receipt_template ON printers(receipt_template_id);
            CREATE INDEX IF NOT EXISTS idx_printers_kot_template ON printers(kot_template_id);
            CREATE INDEX IF NOT EXISTS idx_printers_report_template ON printers(report_template_id);
        `);
    }
};

export default migration;
