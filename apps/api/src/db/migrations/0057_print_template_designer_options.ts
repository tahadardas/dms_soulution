import type { Database } from 'better-sqlite3';
import { ensureColumn } from '../introspect';
import type { Migration } from '../migrate';

export const migration: Migration = {
    version: '0057',
    name: 'print_template_designer_options',
    up(db: Database): void {
        // Additive defaults preserve every existing/custom template exactly as it was.
        ensureColumn(db, 'print_templates', 'show_phone', 'INTEGER NOT NULL DEFAULT 1');
        ensureColumn(db, 'print_templates', 'show_address', 'INTEGER NOT NULL DEFAULT 1');
        ensureColumn(db, 'print_templates', 'show_zero_tax', 'INTEGER NOT NULL DEFAULT 0');
        ensureColumn(db, 'print_templates', 'show_zero_service', 'INTEGER NOT NULL DEFAULT 0');
    }
};

