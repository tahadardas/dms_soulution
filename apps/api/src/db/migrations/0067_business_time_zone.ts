import type { Database } from 'better-sqlite3';
import type { Migration } from '../migrate';

export const migration: Migration = {
    version: '0067',
    name: 'business_time_zone',
    up(db: Database): void {
        const row = db.prepare("SELECT value FROM settings WHERE key = 'business'").get() as { value: string } | undefined;
        if (!row) return;

        let business: Record<string, unknown>;
        try {
            business = JSON.parse(row.value || '{}');
        } catch {
            return;
        }
        if (typeof business.timeZone === 'string' && business.timeZone.trim()) return;

        business.timeZone = 'Asia/Damascus';
        db.prepare(`
            UPDATE settings
            SET value = ?, version = version + 1, updated_at = CURRENT_TIMESTAMP
            WHERE key = 'business'
        `).run(JSON.stringify(business));
    }
};

export default migration;
