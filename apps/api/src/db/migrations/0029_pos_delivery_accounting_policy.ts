import type { Database } from 'better-sqlite3';
import type { Migration } from '../migrate';

function updateJsonSetting(db: Database, key: string, update: (value: Record<string, any>) => Record<string, any>): void {
    const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value?: string } | undefined;
    if (!row) {
        return;
    }
    const current = row?.value ? JSON.parse(row.value) : {};
    const next = update(current);

    db.prepare('UPDATE settings SET value = ? WHERE key = ?').run(JSON.stringify(next), key);
}

export const migration: Migration = {
    version: '0029',
    name: 'pos_delivery_accounting_policy',
    up(db: Database): void {
        updateJsonSetting(db, 'pos', (settings) => ({
            ...settings,
            deliveryAccountingPolicy: settings.deliveryAccountingPolicy || 'RECOGNIZE_ON_COLLECTION'
        }));

        updateJsonSetting(db, 'accounting', (settings) => ({
            ...settings,
            chartOfAccountsMapping: {
                ...(settings.chartOfAccountsMapping || {}),
                deliveryReceivable: settings.chartOfAccountsMapping?.deliveryReceivable || '1110'
            }
        }));
    }
};
