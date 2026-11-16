import type { Database } from 'better-sqlite3';
import type { Migration } from '../migrate';

export const migration: Migration = {
    version: '0043',
    name: 'user_permission_overrides',
    up(db: Database): void {
        db.exec(`
            CREATE TABLE IF NOT EXISTS user_permission_overrides (
                user_id INTEGER NOT NULL,
                permission_code TEXT NOT NULL,
                effect TEXT NOT NULL CHECK (effect IN ('ALLOW', 'DENY')),
                created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                PRIMARY KEY (user_id, permission_code),
                FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
                FOREIGN KEY (permission_code) REFERENCES permissions(code) ON DELETE CASCADE
            );

            CREATE INDEX IF NOT EXISTS idx_user_permission_overrides_user
                ON user_permission_overrides(user_id);
        `);
    }
};

export default migration;
