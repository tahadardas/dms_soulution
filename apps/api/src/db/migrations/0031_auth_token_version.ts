import type { Database } from 'better-sqlite3';
import { ensureColumn } from '../introspect';
import type { Migration } from '../migrate';

export const migration: Migration = {
    version: '0031',
    name: 'auth_token_version',
    up(db: Database): void {
        ensureColumn(db, 'users', 'token_version', 'INTEGER NOT NULL DEFAULT 0');
        ensureColumn(db, 'users', 'last_password_change_at', 'TEXT');

        db.exec(`
            UPDATE users
            SET token_version = COALESCE(token_version, 0),
                last_password_change_at = COALESCE(last_password_change_at, password_changed_at)
            WHERE token_version IS NULL OR last_password_change_at IS NULL;

            CREATE INDEX IF NOT EXISTS idx_users_token_version
                ON users(id, token_version);
        `);
    }
};
