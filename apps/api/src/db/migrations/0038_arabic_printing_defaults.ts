import type { Database } from 'better-sqlite3';
import {
    DEFAULT_PRINT_TEMPLATES,
    LEGACY_DEFAULT_PRINT_TEMPLATES
} from '../../config/defaultPrintTemplates';
import type { Migration } from '../migrate';

export const migration: Migration = {
    version: '0038',
    name: 'arabic_printing_defaults',
    up(db: Database): void {
        const replaceLegacyTemplate = db.prepare(`
            UPDATE print_templates
            SET name = ?,
                content = ?,
                updated_at = datetime('now')
            WHERE name = ?
              AND type = ?
              AND content = ?
        `);

        for (const legacyTemplate of LEGACY_DEFAULT_PRINT_TEMPLATES) {
            const arabicTemplate = DEFAULT_PRINT_TEMPLATES.find(
                template => template.type === legacyTemplate.type
            );
            if (!arabicTemplate) continue;
            replaceLegacyTemplate.run(
                arabicTemplate.name,
                arabicTemplate.content,
                legacyTemplate.name,
                legacyTemplate.type,
                legacyTemplate.content
            );
        }

        db.prepare(`
            UPDATE printers
            SET is_active = 0
            WHERE device_id IS NULL
              AND windows_printer_name IS NULL
              AND (
                  (name = 'Cashier Printer' AND target = 'CASHIER' AND ip_address = '192.168.1.200')
                  OR (name = 'Kitchen Printer' AND target = 'KITCHEN' AND ip_address = '192.168.1.201')
                  OR (name = 'Bar Printer' AND target = 'BAR' AND ip_address = '192.168.1.202')
              )
        `).run();
    }
};
