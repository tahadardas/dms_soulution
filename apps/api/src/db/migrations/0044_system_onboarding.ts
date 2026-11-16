import type { Database } from 'better-sqlite3';
import type { Migration } from '../migrate';

function count(db: Database, table: string, where = ''): number {
    const row = db.prepare(`SELECT COUNT(*) AS count FROM ${table} ${where}`).get() as { count: number };
    return Number(row.count || 0);
}

export const migration: Migration = {
    version: '0044',
    name: 'system_onboarding',
    up(db: Database): void {
        db.exec(`
            CREATE TABLE IF NOT EXISTS system_onboarding (
                id INTEGER PRIMARY KEY CHECK (id = 1),
                onboarding_version INTEGER NOT NULL DEFAULT 1,
                current_step INTEGER NOT NULL DEFAULT 1 CHECK (current_step BETWEEN 1 AND 10),
                completed INTEGER NOT NULL DEFAULT 0 CHECK (completed IN (0, 1)),
                completed_at TEXT NULL,
                branch_id INTEGER NULL REFERENCES branches(id),
                owner_user_id INTEGER NULL REFERENCES users(id),
                draft_json TEXT NOT NULL DEFAULT '{}',
                created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
            );
        `);

        const alreadyConfigured =
            count(db, 'orders') > 0 ||
            count(db, 'products') > 0 ||
            count(db, 'printers') > 0 ||
            count(db, 'users', "WHERE username <> 'admin'") > 0;

        db.prepare(`
            INSERT OR IGNORE INTO system_onboarding (
                id, onboarding_version, current_step, completed, completed_at, draft_json
            ) VALUES (1, 1, ?, ?, ?, '{}')
        `).run(
            alreadyConfigured ? 10 : 1,
            alreadyConfigured ? 1 : 0,
            alreadyConfigured ? new Date().toISOString() : null
        );
    }
};

export default migration;
