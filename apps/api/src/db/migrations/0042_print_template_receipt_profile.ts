import type { Database } from 'better-sqlite3';
import { ensureColumn } from '../introspect';
import type { Migration } from '../migrate';

export const migration: Migration = {
    version: '0042',
    name: 'print_template_receipt_profile',
    up(db: Database): void {
        ensureColumn(db, 'print_templates', 'restaurant_name', 'TEXT');
        ensureColumn(db, 'print_templates', 'receipt_header', 'TEXT');
        ensureColumn(db, 'print_templates', 'receipt_phone', 'TEXT');
        ensureColumn(db, 'print_templates', 'receipt_address', 'TEXT');
        ensureColumn(db, 'print_templates', 'receipt_footer', 'TEXT');
    }
};
