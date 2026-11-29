import Database from 'better-sqlite3';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { AppError } from '../errors/errorContract';
import { markRecoveryRequired } from '../runtime/runtimeLifecycle';
import { getOrCreateDatabaseEpoch, setDatabaseEpoch } from './databaseEpoch';

export type RestoreStage =
    | 'PREPARED'
    | 'SWAPPING'
    | 'RESTORED'
    | 'ROLLBACK_REQUIRED'
    | 'COMPLETED';

export interface RestoreManifest {
    restoreId: string;
    dbPath: string;
    safetyBackupPath: string;
    stagedRestorePath: string;
    displacedOriginalPath?: string;
    previousEpoch?: string;
    nextEpoch?: string;
    stage: RestoreStage;
    createdAt: string;
    updatedAt: string;
}

export function getRestoreManifestPath(dbPath: string): string {
    return `${dbPath}.restore-manifest.json`;
}

export function writeRestoreManifest(manifest: RestoreManifest): void {
    const manifestPath = getRestoreManifestPath(manifest.dbPath);
    fs.mkdirSync(path.dirname(manifestPath), { recursive: true });
    const tempPath = `${manifestPath}.${process.pid}.${crypto.randomUUID()}.tmp`;
    const serialized = JSON.stringify(
        {
            ...manifest,
            updatedAt: new Date().toISOString()
        },
        null,
        2
    );
    const fd = fs.openSync(tempPath, 'w', 0o600);
    try {
        fs.writeFileSync(fd, serialized, 'utf8');
        fs.fsyncSync(fd);
    } finally {
        fs.closeSync(fd);
    }
    fs.renameSync(tempPath, manifestPath);
}

export function readRestoreManifest(dbPath: string): RestoreManifest | null {
    const manifestPath = getRestoreManifestPath(dbPath);
    if (!fs.existsSync(manifestPath)) return null;
    try {
        const parsed = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as RestoreManifest;
        if (!parsed || typeof parsed !== 'object' || !parsed.restoreId || !parsed.stage) {
            throw new Error('Invalid restore manifest format');
        }
        return parsed;
    } catch (error) {
        markRecoveryRequired();
        throw new AppError('RESTORE_RECOVERY_REQUIRED', 503, {
            reason: 'corrupt_restore_manifest',
            manifestPath
        });
    }
}

export function removeRestoreManifest(dbPath: string): void {
    const manifestPath = getRestoreManifestPath(dbPath);
    fs.rmSync(manifestPath, { force: true });
}

export function removeDbSidecars(dbPath: string): void {
    fs.rmSync(`${dbPath}-wal`, { force: true });
    fs.rmSync(`${dbPath}-shm`, { force: true });
}

export function verifySqliteFileIntegrity(filePath: string): void {
    if (!fs.existsSync(filePath)) {
        throw new Error(`Database file missing: ${filePath}`);
    }
    const stats = fs.statSync(filePath);
    if (!stats.isFile() || stats.size === 0) {
        throw new Error(`Database file is empty: ${filePath}`);
    }
    const ro = new Database(filePath, { readonly: true, fileMustExist: true });
    try {
        const result = ro.pragma('integrity_check', { simple: true });
        if (String(result).toLowerCase() !== 'ok') {
            throw new Error(`SQLite integrity_check failed for ${filePath}: ${String(result)}`);
        }
    } finally {
        ro.close();
    }
}

function tryVerifySqliteFile(filePath?: string): boolean {
    if (!filePath || !fs.existsSync(filePath)) return false;
    try {
        verifySqliteFileIntegrity(filePath);
        return true;
    } catch {
        return false;
    }
}

function replaceTargetWithVerifiedFile(sourcePath: string, targetPath: string): void {
    verifySqliteFileIntegrity(sourcePath);
    removeDbSidecars(targetPath);
    const stagingCopy = `${targetPath}.recover-${crypto.randomUUID()}.tmp`;
    fs.copyFileSync(sourcePath, stagingCopy);
    try {
        verifySqliteFileIntegrity(stagingCopy);
        if (fs.existsSync(targetPath)) {
            fs.rmSync(targetPath, { force: true });
        }
        fs.renameSync(stagingCopy, targetPath);
        verifySqliteFileIntegrity(targetPath);
    } catch (err) {
        fs.rmSync(stagingCopy, { force: true });
        throw err;
    }
}

export function recoverInterruptedRestore(dbPath: string): { recovered: boolean; action?: string } {
    if (!dbPath || dbPath === ':memory:') {
        return { recovered: false };
    }
    const manifest = readRestoreManifest(dbPath);
    if (!manifest) {
        return { recovered: false };
    }

    const cleanupLeftovers = () => {
        fs.rmSync(manifest.stagedRestorePath, { force: true });
        if (manifest.displacedOriginalPath) fs.rmSync(manifest.displacedOriginalPath, { force: true });
        if (manifest.safetyBackupPath) fs.rmSync(manifest.safetyBackupPath, { force: true });
        removeRestoreManifest(dbPath);
    };

    try {
        if (manifest.stage === 'COMPLETED') {
            if (!tryVerifySqliteFile(dbPath)) {
                throw new Error('Completed restore target database failed integrity check');
            }
            if (manifest.nextEpoch) {
                setDatabaseEpoch(dbPath, manifest.nextEpoch);
            }
            cleanupLeftovers();
            return { recovered: true, action: 'FINALIZED_COMPLETED_CLEANUP' };
        }

        if (manifest.stage === 'RESTORED') {
            if (tryVerifySqliteFile(dbPath)) {
                setDatabaseEpoch(dbPath, manifest.nextEpoch || getOrCreateDatabaseEpoch(dbPath));
                cleanupLeftovers();
                return { recovered: true, action: 'COMMITTED_RESTORED_EPOCH' };
            }
            // Restored DB turned out bad — fall through to rollback recovery below
        }

        if (manifest.stage === 'SWAPPING') {
            // Case 1: Swap completed onto dbPath before manifest updated to RESTORED.
            if (tryVerifySqliteFile(dbPath) && (!fs.existsSync(manifest.stagedRestorePath) || manifest.displacedOriginalPath && fs.existsSync(manifest.displacedOriginalPath))) {
                setDatabaseEpoch(dbPath, manifest.nextEpoch || crypto.randomUUID());
                cleanupLeftovers();
                return { recovered: true, action: 'COMPLETED_INTERRUPTED_SWAP_TARGET' };
            }
            // Case 2: Displaced original moved away (dbPath missing or partial), staged restore is intact -> finish swap.
            if (tryVerifySqliteFile(manifest.stagedRestorePath)) {
                removeDbSidecars(dbPath);
                if (fs.existsSync(dbPath)) {
                    fs.rmSync(dbPath, { force: true });
                }
                fs.renameSync(manifest.stagedRestorePath, dbPath);
                verifySqliteFileIntegrity(dbPath);
                setDatabaseEpoch(dbPath, manifest.nextEpoch || crypto.randomUUID());
                cleanupLeftovers();
                return { recovered: true, action: 'PROMOTED_STAGED_RESTORE' };
            }
        }

        if (manifest.stage === 'PREPARED') {
            if (tryVerifySqliteFile(dbPath)) {
                if (manifest.previousEpoch) {
                    setDatabaseEpoch(dbPath, manifest.previousEpoch);
                }
                fs.rmSync(manifest.stagedRestorePath, { force: true });
                if (manifest.safetyBackupPath) fs.rmSync(manifest.safetyBackupPath, { force: true });
                removeRestoreManifest(dbPath);
                return { recovered: true, action: 'ABORTED_PREPARED_RESTORE' };
            }
        }

        // Rollback recovery path (SWAPPING failure, ROLLBACK_REQUIRED, or damaged dbPath)
        if (tryVerifySqliteFile(manifest.displacedOriginalPath)) {
            replaceTargetWithVerifiedFile(manifest.displacedOriginalPath!, dbPath);
            if (manifest.previousEpoch) setDatabaseEpoch(dbPath, manifest.previousEpoch);
            cleanupLeftovers();
            return { recovered: true, action: 'ROLLED_BACK_FROM_DISPLACED_ORIGINAL' };
        }
        if (tryVerifySqliteFile(manifest.safetyBackupPath)) {
            replaceTargetWithVerifiedFile(manifest.safetyBackupPath, dbPath);
            if (manifest.previousEpoch) setDatabaseEpoch(dbPath, manifest.previousEpoch);
            cleanupLeftovers();
            return { recovered: true, action: 'ROLLED_BACK_FROM_SAFETY_BACKUP' };
        }

        markRecoveryRequired();
        throw new AppError('RESTORE_RECOVERY_REQUIRED', 503, {
            reason: 'no_valid_database_or_rescue_backup',
            restoreId: manifest.restoreId,
            safetyBackupPath: manifest.safetyBackupPath,
            displacedOriginalPath: manifest.displacedOriginalPath || null
        });
    } catch (err) {
        if (err instanceof AppError && err.code === 'RESTORE_RECOVERY_REQUIRED') {
            throw err;
        }
        markRecoveryRequired();
        throw new AppError('RESTORE_RECOVERY_REQUIRED', 503, {
            reason: 'restore_recovery_exception',
            restoreId: manifest.restoreId,
            message: err instanceof Error ? err.message : String(err),
            safetyBackupPath: manifest.safetyBackupPath
        });
    }
}
