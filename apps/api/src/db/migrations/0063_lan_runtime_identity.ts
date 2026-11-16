import crypto from 'crypto';
import type { Database } from 'better-sqlite3';
import { ensureColumn } from '../introspect';
import type { Migration } from '../migrate';

export const migration: Migration = {
    version: '0063',
    name: 'lan_runtime_identity',
    up(db: Database): void {
        db.exec(`
            CREATE TABLE IF NOT EXISTS server_identity (
                singleton_id INTEGER PRIMARY KEY CHECK (singleton_id = 1),
                installation_id TEXT NOT NULL UNIQUE,
                created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
            );

            CREATE TABLE IF NOT EXISTS workstation_pairing_codes (
                id TEXT PRIMARY KEY,
                code_hash TEXT NOT NULL UNIQUE,
                display_code_suffix TEXT NOT NULL,
                branch_id INTEGER,
                station_type TEXT NOT NULL CHECK (station_type IN ('POS', 'KDS', 'ADMIN', 'MULTI')),
                expires_at TEXT NOT NULL,
                used_at TEXT,
                created_by INTEGER NOT NULL,
                created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                FOREIGN KEY (branch_id) REFERENCES branches(id),
                FOREIGN KEY (created_by) REFERENCES users(id)
            );

            CREATE TABLE IF NOT EXISTS server_runtime_state (
                singleton_id INTEGER PRIMARY KEY CHECK (singleton_id = 1),
                maintenance_mode INTEGER NOT NULL DEFAULT 0,
                maintenance_reason TEXT,
                changed_by INTEGER,
                changed_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                FOREIGN KEY (changed_by) REFERENCES users(id)
            );

            INSERT OR IGNORE INTO server_runtime_state (singleton_id, maintenance_mode)
            VALUES (1, 0);
        `);

        const identity = db.prepare('SELECT installation_id FROM server_identity WHERE singleton_id = 1').get();
        if (!identity) {
            db.prepare(`
                INSERT INTO server_identity (singleton_id, installation_id)
                VALUES (1, ?)
            `).run(crypto.randomUUID());
        }

        ensureColumn(db, 'workstations', 'installation_id', 'TEXT');
        ensureColumn(db, 'workstations', 'station_type', "TEXT NOT NULL DEFAULT 'MULTI'");
        ensureColumn(db, 'workstations', 'capabilities_json', 'TEXT');
        ensureColumn(db, 'workstations', 'state', "TEXT NOT NULL DEFAULT 'ACTIVE'");
        ensureColumn(db, 'workstations', 'revoked_at', 'TEXT');
        ensureColumn(db, 'workstations', 'credential_hash', 'TEXT');
        ensureColumn(db, 'workstations', 'credential_issued_at', 'TEXT');
        ensureColumn(db, 'workstations', 'security_metadata', 'TEXT');
        ensureColumn(db, 'workstations', 'updated_at', 'TEXT');

        db.exec(`
            UPDATE workstations
            SET installation_id = COALESCE(installation_id, id),
                state = CASE WHEN is_active = 1 THEN 'ACTIVE' ELSE 'REVOKED' END,
                updated_at = COALESCE(updated_at, created_at, CURRENT_TIMESTAMP)
            WHERE installation_id IS NULL OR updated_at IS NULL;

            CREATE UNIQUE INDEX IF NOT EXISTS idx_workstations_installation_id
            ON workstations(installation_id) WHERE installation_id IS NOT NULL;
            CREATE INDEX IF NOT EXISTS idx_workstations_state_branch
            ON workstations(state, branch_id, station_type);
            CREATE INDEX IF NOT EXISTS idx_pairing_codes_expiry
            ON workstation_pairing_codes(expires_at, used_at);
        `);
    }
};

export default migration;

