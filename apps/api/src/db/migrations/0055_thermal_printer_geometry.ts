import type { Database } from 'better-sqlite3';
import { ensureColumn } from '../introspect';
import type { Migration } from '../migrate';

export const migration: Migration = {
    version: '0055',
    name: 'thermal_printer_geometry',
    up(db: Database): void {
        ensureColumn(db, 'printers', 'printable_width_mm', 'REAL');
        ensureColumn(db, 'printers', 'margin_top_mm', 'REAL DEFAULT 1');
        ensureColumn(db, 'printers', 'margin_bottom_mm', 'REAL DEFAULT 1');
        ensureColumn(db, 'printers', 'cut_margin_mm', 'REAL DEFAULT 4');
        ensureColumn(db, 'printers', 'max_page_height_mm', 'REAL DEFAULT 2000');

        db.exec(`
            UPDATE printers
            SET printable_width_mm = CASE WHEN paper_width = 58 THEN 48 ELSE 72 END
            WHERE printable_width_mm IS NULL
               OR printable_width_mm <= 0
               OR printable_width_mm > COALESCE(paper_width, 80);

            UPDATE printers SET margin_top_mm = 1 WHERE margin_top_mm IS NULL;
            UPDATE printers SET margin_bottom_mm = 1 WHERE margin_bottom_mm IS NULL;
            UPDATE printers SET cut_margin_mm = 4 WHERE cut_margin_mm IS NULL;
            UPDATE printers SET max_page_height_mm = 2000 WHERE max_page_height_mm IS NULL;
        `);
    }
};

export default migration;
