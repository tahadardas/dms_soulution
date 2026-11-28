import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import Database, { Database as DatabaseType } from 'better-sqlite3';
import { resolveDbPath, resetDatabaseInstance } from '../db/connection';
import { resolveBackupDirectory } from '../config/storagePaths';
import { AppError } from '../errors/errorContract';
import {
    enterRestoreLock,
    exitRestoreLock,
    markRestartRequired,
    waitForRestoreDrain
} from '../runtime/runtimeLifecycle';

export interface BackupInfo {
    filename: string;
    size: number;
    createdAt: string;
}

export class BackupService {
    private db: DatabaseType;

    constructor(db: DatabaseType) {
        this.db = db;
    }

    private getBackupDir(): string {
        const row = this.db.prepare("SELECT value FROM settings WHERE key = 'backup'").get() as { value: string } | undefined;
        let backupPath = '';
        if (row) {
            try {
                const settings = JSON.parse(row.value);
                backupPath = settings.backupPath;
            } catch {
                // ignore malformed JSON
            }
        }

        if (!backupPath) {
            backupPath = resolveBackupDirectory(path.resolve(process.cwd(), 'backups'));
        }

        if (!fs.existsSync(backupPath)) {
            fs.mkdirSync(backupPath, { recursive: true });
        }
        return backupPath;
    }

    private resolveBackupFile(filename: string): string {
        if (!filename || filename !== path.basename(filename)) {
            throw new Error('Invalid backup filename');
        }

        const backupDir = this.getBackupDir();
        const backupPath = path.resolve(backupDir, filename);
        const normalizedDir = path.resolve(backupDir);

        if (!backupPath.startsWith(`${normalizedDir}${path.sep}`)) {
            throw new Error('Invalid backup filename');
        }

        return backupPath;
    }

    private assertIntegrity(filePath: string): void {
        const candidate = new Database(filePath, { readonly: true, fileMustExist: true });
        try {
            const result = candidate.pragma('integrity_check', { simple: true });
            if (String(result).toLowerCase() !== 'ok') {
                throw new AppError('BACKUP_INTEGRITY_FAILED', 422, { reason: String(result) });
            }
        } finally {
            candidate.close();
        }
    }

    private removeSidecarFiles(dbPath: string): void {
        for (const suffix of ['-wal', '-shm']) {
            const sidecar = `${dbPath}${suffix}`;
            if (fs.existsSync(sidecar)) {
                fs.rmSync(sidecar, { force: true });
            }
        }
    }

    async createBackup(): Promise<string> {
        const dbPath = resolveDbPath();
        if (dbPath === ':memory:') {
            throw new Error('Cannot backup an in-memory database');
        }
        if (!this.db.open) {
            throw new AppError('RESTORE_RESTART_REQUIRED', 503);
        }

        const backupDir = this.getBackupDir();
        const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
        const backupFileName = `dms-backup-${timestamp}.sqlite`;
        const backupPath = path.join(backupDir, backupFileName);
        const tempPath = path.join(backupDir, `.${backupFileName}.${crypto.randomUUID()}.tmp`);

        try {
            await this.db.backup(tempPath);
            this.assertIntegrity(tempPath);
            fs.renameSync(tempPath, backupPath);
            return backupFileName;
        } catch (error) {
            fs.rmSync(tempPath, { force: true });
            fs.rmSync(backupPath, { force: true });
            throw error;
        }
    }

    listBackups(): BackupInfo[] {
        const backupDir = this.getBackupDir();
        const files = fs.readdirSync(backupDir);

        return files
            .filter(f => f.endsWith('.sqlite') || f.endsWith('.db'))
            .map(f => {
                const fullPath = path.join(backupDir, f);
                const stats = fs.statSync(fullPath);
                return {
                    filename: f,
                    size: stats.size,
                    createdAt: stats.birthtime.toISOString()
                };
            })
            .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    }

    async restoreBackup(filename: string): Promise<void> {
        const backupPath = this.resolveBackupFile(filename);
        const dbPath = resolveDbPath();

        if (!fs.existsSync(backupPath)) {
            throw new Error('Backup file not found');
        }

        if (dbPath === ':memory:') {
            throw new Error('Cannot restore to an in-memory database');
        }

        if (!this.db.open) {
            throw new AppError('RESTORE_RESTART_REQUIRED', 503);
        }

        this.assertIntegrity(backupPath);

        const openSession = this.db.prepare(`
            SELECT id
            FROM pos_sessions
            WHERE status = 'OPEN'
            LIMIT 1
        `).get();

        if (openSession) {
            throw new AppError('POS_SESSIONS_OPEN', 409, { message: 'Cannot restore backup while POS sessions are open' });
        }

        enterRestoreLock();
        let connectionClosed = false;
        const safetyBackupPath = path.join(
            path.dirname(dbPath),
            `.restore-safety-${process.pid}-${crypto.randomUUID()}.sqlite`
        );
        const stagedRestorePath = `${dbPath}.restore-${crypto.randomUUID()}.tmp`;

        try {
            await waitForRestoreDrain();

            // Capture a consistent safety snapshot (including WAL committed frames) before closing SQLite.
            await this.db.backup(safetyBackupPath);
            this.assertIntegrity(safetyBackupPath);

            // Close SQLite connections before manipulating DB/WAL/SHM files.
            resetDatabaseInstance();
            if (this.db.open) {
                this.db.close();
            }
            connectionClosed = true;
            // Keep restore lock active until process restart or rollback finishes.
            enterRestoreLock();

            // Clear old WAL/SHM after connection close so stale frames are never replayed over restored DB.
            this.removeSidecarFiles(dbPath);

            try {
                fs.copyFileSync(backupPath, stagedRestorePath);
                this.assertIntegrity(stagedRestorePath);
                fs.rmSync(dbPath, { force: true });
                fs.renameSync(stagedRestorePath, dbPath);
                this.assertIntegrity(dbPath);
                fs.rmSync(safetyBackupPath, { force: true });
                markRestartRequired();
            } catch (err) {
                fs.rmSync(stagedRestorePath, { force: true });
                this.removeSidecarFiles(dbPath);
                if (fs.existsSync(safetyBackupPath)) {
                    fs.copyFileSync(safetyBackupPath, dbPath);
                    this.assertIntegrity(dbPath);
                    fs.rmSync(safetyBackupPath, { force: true });
                }
                throw err;
            }
        } catch (err) {
            fs.rmSync(stagedRestorePath, { force: true });
            fs.rmSync(safetyBackupPath, { force: true });
            if (!connectionClosed) {
                exitRestoreLock();
            } else {
                // Connection is closed; callers must not continue using the closed connection.
                markRestartRequired();
            }
            throw err;
        }
    }

    deleteBackup(filename: string): void {
        const backupPath = this.resolveBackupFile(filename);
        if (fs.existsSync(backupPath)) {
            fs.unlinkSync(backupPath);
        }
    }

    updateBackupConfig(backupPath: string): void {
        const normalizedPath = path.resolve(backupPath);
        if (!fs.existsSync(normalizedPath)) {
            fs.mkdirSync(normalizedPath, { recursive: true });
        }

        const valueJson = JSON.stringify({ backupPath: normalizedPath });
        this.db.prepare(`
            INSERT INTO settings (key, value, version, updated_at)
            VALUES (?, ?, 1, CURRENT_TIMESTAMP)
            ON CONFLICT(key) DO UPDATE SET
                value = excluded.value,
                version = settings.version + 1,
                updated_at = excluded.updated_at
        `).run('backup', valueJson);
    }

    getBackupConfig(): { backupPath: string } {
        const row = this.db.prepare("SELECT value FROM settings WHERE key = 'backup'").get() as { value: string } | undefined;
        if (row) {
            try {
                return JSON.parse(row.value);
            } catch {
                // ignore
            }
        }
        return { backupPath: resolveBackupDirectory(path.resolve(process.cwd(), 'backups')) };
    }
}
