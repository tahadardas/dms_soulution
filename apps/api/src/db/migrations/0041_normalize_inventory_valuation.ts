import type { Database } from 'better-sqlite3';
import type { Migration } from '../migrate';

export const migration: Migration = {
    version: '0041',
    name: 'normalize_inventory_valuation',
    up(db: Database): void {
        const row = db.prepare("SELECT value FROM settings WHERE key = 'inventory'")
            .get() as { value: string } | undefined;
        if (!row) return;

        let current: Record<string, unknown>;
        try {
            const parsed = JSON.parse(row.value);
            if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return;
            current = parsed as Record<string, unknown>;
        } catch {
            // Do not overwrite an unreadable user settings record during migration.
            return;
        }

        if (current.valuationMethod === 'WAC') return;

        db.prepare(`
            UPDATE settings
            SET value = ?,
                version = version + 1,
                updated_at = CURRENT_TIMESTAMP
            WHERE key = 'inventory'
        `).run(JSON.stringify({ ...current, valuationMethod: 'WAC' }));
    }
};
