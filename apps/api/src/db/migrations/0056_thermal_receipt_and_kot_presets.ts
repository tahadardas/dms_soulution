import type { Database } from 'better-sqlite3';
import {
    DEFAULT_PRINT_TEMPLATES,
    LEGACY_COORDINATED_KOT_CONTENT,
    LEGACY_SQUARE_RECEIPT_CONTENT,
    PRINT_TEMPLATE_SYSTEM_KEYS
} from '../../config/defaultPrintTemplates';
import { ensureColumn } from '../introspect';
import type { Migration } from '../migrate';

interface TemplateRow {
    id: number;
    is_default: number;
}

export const migration: Migration = {
    version: '0056',
    name: 'thermal_receipt_and_kot_presets',
    up(db: Database): void {
        ensureColumn(db, 'print_templates', 'system_key', 'TEXT');
        ensureColumn(db, 'print_templates', 'paper_width', 'INTEGER');
        db.exec(`
            CREATE UNIQUE INDEX IF NOT EXISTS idx_print_templates_system_key
            ON print_templates(system_key)
            WHERE system_key IS NOT NULL;
        `);

        const existingCount = db.prepare('SELECT COUNT(*) AS count FROM print_templates')
            .get() as { count: number };
        // A brand-new database is seeded after migrations. Avoid partially seeding it here.
        if (existingCount.count === 0) return;

        const presets = DEFAULT_PRINT_TEMPLATES.filter(template => template.seed !== false && template.systemKey);
        const insertPreset = db.prepare(`
            INSERT INTO print_templates (
                name, type, content, system_key, paper_width,
                is_default, is_active, updated_at
            )
            SELECT @name, @type, @content, @system_key, @paper_width,
                   0, 1, datetime('now')
            WHERE NOT EXISTS (
                SELECT 1 FROM print_templates WHERE system_key = @system_key
            )
        `);
        for (const preset of presets) {
            insertPreset.run({
                name: preset.name,
                type: preset.type,
                content: preset.content,
                system_key: preset.systemKey,
                paper_width: preset.paperWidth ?? null
            });
        }

        const promotePresetWhenSafe = (
            type: 'RECEIPT' | 'KOT',
            legacyName: string,
            legacyContent: string,
            systemKey: string
        ): void => {
            const untouchedLegacy = db.prepare(`
                SELECT id, is_default
                FROM print_templates
                WHERE type = ?
                  AND name = ?
                  AND content = ?
                  AND restaurant_name IS NULL
                  AND receipt_header IS NULL
                  AND receipt_phone IS NULL
                  AND receipt_address IS NULL
                  AND receipt_footer IS NULL
                ORDER BY id
                LIMIT 1
            `).get(type, legacyName, legacyContent) as TemplateRow | undefined;

            const hasDefault = db.prepare(`
                SELECT id FROM print_templates
                WHERE type = ? AND is_default = 1 AND is_active = 1
                LIMIT 1
            `).get(type) as { id: number } | undefined;

            if (untouchedLegacy?.is_default === 1) {
                db.prepare('UPDATE print_templates SET is_default = 0 WHERE id = ?').run(untouchedLegacy.id);
                db.prepare(`
                    UPDATE print_templates
                    SET is_default = 1
                    WHERE system_key = ? AND is_active = 1
                `).run(systemKey);
            } else if (!hasDefault) {
                db.prepare(`
                    UPDATE print_templates
                    SET is_default = 1
                    WHERE system_key = ? AND is_active = 1
                `).run(systemKey);
            }
        };

        // Only byte-for-byte untouched built-ins are promoted. Any custom content or
        // template identity fields remain selected and are never rewritten.
        promotePresetWhenSafe(
            'RECEIPT',
            'إيصال المبيعات العربي - جدول مربّع',
            LEGACY_SQUARE_RECEIPT_CONTENT,
            PRINT_TEMPLATE_SYSTEM_KEYS.receipt80
        );
        promotePresetWhenSafe(
            'KOT',
            'تذكرة المطبخ العربية',
            LEGACY_COORDINATED_KOT_CONTENT,
            PRINT_TEMPLATE_SYSTEM_KEYS.kitchenAdaptive
        );
    }
};

export default migration;
