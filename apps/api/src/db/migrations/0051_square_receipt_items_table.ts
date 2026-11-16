import type { Database } from 'better-sqlite3';
import { DEFAULT_PRINT_TEMPLATES } from '../../config/defaultPrintTemplates';
import type { Migration } from '../migrate';

export const PREVIOUS_ARABIC_RECEIPT = [
    '{{restaurant_name}}',
    '{{receipt_header}}',
    '{{branch_name}}',
    '{{receipt_address}}',
    'هاتف: {{receipt_phone}}',
    '================================',
    'إيصال بيع',
    'رقم الطلب: {{order_number}}',
    'التاريخ: {{created_at}}',
    'الموظف: {{cashier}}',
    'نوع الطلب: {{order_type}}',
    'الطاولة: {{table_number}}',
    '--------------------------------',
    '{{receipt_items}}',
    '--------------------------------',
    'المجموع الفرعي: {{subtotal}} {{currency_code}}',
    'الخصم: {{discount}} {{currency_code}}',
    'الخدمة: {{service_charge}} {{currency_code}}',
    'الإكرامية: {{tips}} {{currency_code}}',
    'الإجمالي: {{total}} {{currency_code}}',
    'حالة الدفع: {{payment_status}}',
    '{{payment_notice}}',
    '================================',
    '{{footer_message}}'
].join('\n');

export const migration: Migration = {
    version: '0051',
    name: 'square_receipt_items_table',
    up(db: Database): void {
        const next = DEFAULT_PRINT_TEMPLATES.find(template => template.type === 'RECEIPT');
        if (!next) return;

        // Upgrade only the untouched built-in Arabic receipt. A user-edited
        // template has different content and is intentionally preserved.
        db.prepare(`
            UPDATE print_templates
            SET name = ?, content = ?, updated_at = datetime('now')
            WHERE type = 'RECEIPT'
              AND content = ?
        `).run(next.name, next.content, PREVIOUS_ARABIC_RECEIPT);
    }
};

export default migration;
