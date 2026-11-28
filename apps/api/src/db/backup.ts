import type { Database } from 'better-sqlite3';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { resolveBackupDirectory } from '../config/storagePaths';

export interface BackupResult {
    created: boolean;
    path?: string;
    reason?: string;
}

function timestamp(): string {
    const now = new Date();
    const pad = (value: number) => String(value).padStart(2, '0');
    return [
        now.getFullYear(),
        pad(now.getMonth() + 1),
        pad(now.getDate()),
        '-',
        pad(now.getHours()),
        pad(now.getMinutes()),
        pad(now.getSeconds())
    ].join('');
}

function hasUserObjects(db: Database): boolean {
    const row = db
        .prepare(
            `SELECT COUNT(*) as count
             FROM sqlite_master
             WHERE type = 'table'
               AND name NOT LIKE 'sqlite_%'
               AND name NOT LIKE '%_fts_%'`
        )
        .get() as { count: number };
    return row.count > 0;
}

function assertDatabaseIntegrity(db: Database, pragma: 'quick_check' | 'integrity_check', label: string): void {
    const result = db.pragma(pragma, { simple: true });
    if (result !== 'ok') {
        throw new Error(`${label} failed SQLite ${pragma}: ${String(result)}`);
    }
}

function assertBackupIntegrity(db: Database, backupPath: string): void {
    let attached = false;
    try {
        db.prepare('ATTACH DATABASE ? AS migration_backup_check').run(backupPath);
        attached = true;
        const result = db.pragma('migration_backup_check.integrity_check', { simple: true });
        if (result !== 'ok') {
            throw new Error(`Backup integrity check failed: ${String(result)}`);
        }
    } finally {
        if (attached) db.exec('DETACH DATABASE migration_backup_check');
    }
}

export function createBackupBeforeMigration(db: Database, dbPath: string): BackupResult {
    if (dbPath === ':memory:') {
        return { created: false, reason: 'in-memory database' };
    }

    if (!fs.existsSync(dbPath)) {
        return { created: false, reason: 'database file does not exist yet' };
    }

    const stat = fs.statSync(dbPath);
    if (stat.size === 0 || !hasUserObjects(db)) {
        return { created: false, reason: 'database is new or empty' };
    }

    // Refuse to modify a damaged database. The old program and the update both
    // remain untouched until an operator restores a known-good backup.
    assertDatabaseIntegrity(db, 'quick_check', 'Source database integrity check');

    const backupDir = resolveBackupDirectory(path.join(path.dirname(dbPath), 'backups'));
    fs.mkdirSync(backupDir, { recursive: true });
    let backupPath = path.join(backupDir, `dms-before-migration-${timestamp()}.db`);
    if (fs.existsSync(backupPath)) {
        backupPath = path.join(backupDir, `dms-before-migration-${timestamp()}-${crypto.randomUUID().slice(0, 8)}.db`);
    }
    const tempPath = path.join(backupDir, `.dms-before-migration-${timestamp()}-${crypto.randomUUID()}.db.tmp`);
    try {
        db.prepare('VACUUM INTO ?').run(tempPath);
        assertBackupIntegrity(db, tempPath);
        fs.renameSync(tempPath, backupPath);
    } catch (error) {
        fs.rmSync(tempPath, { force: true });
        fs.rmSync(backupPath, { force: true });
        throw new Error('The pre-update database backup could not be verified. Migration was cancelled.', { cause: error });
    }
    return { created: true, path: backupPath };
}
