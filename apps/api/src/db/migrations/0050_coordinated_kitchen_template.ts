import type { Database } from 'better-sqlite3';
import { DEFAULT_PRINT_TEMPLATES } from '../../config/defaultPrintTemplates';
import type { Migration } from '../migrate';

const PREVIOUS_ARABIC_KOT = [
    'تذكرة المطبخ',
    '{{restaurant_name}} — {{branch_name}}',
    '================================',
    'الطلب: #{{order_number}}',
    'الوقت: {{created_at}}',
    'نوع الطلب: {{order_type}}',
    'الطاولة: {{table_number}}',
    '--------------------------------',
    '{{kitchen_items}}',
    '--------------------------------',
    'ملاحظات الطلب:',
    '{{notes}}',
    '================================'
].join('\n');

export const migration: Migration = {
    version: '0050',
    name: 'coordinated_kitchen_template',
    up(db: Database): void {
        const next = DEFAULT_PRINT_TEMPLATES.find(template => template.type === 'KOT');
        if (!next) return;
        db.prepare(`
            UPDATE print_templates
            SET name = ?, content = ?, updated_at = datetime('now')
            WHERE type = 'KOT'
              AND name = 'تذكرة المطبخ العربية'
              AND content = ?
        `).run(next.name, next.content, PREVIOUS_ARABIC_KOT);
    }
};

export default migration;
