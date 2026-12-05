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
    | 'ROLLED_BACK_AWAITING_STARTUP'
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

const VALID_STAGES = new Set<RestoreStage>([
    'PREPARED',
    'SWAPPING',
    'RESTORED',
    'ROLLBACK_REQUIRED',
    'ROLLED_BACK_AWAITING_STARTUP',
    'COMPLETED'
]);

const REQUIRED_DMS_TABLES = [
    'schema_migrations',
    'users',
    'settings',
    'accounts',
    'orders',
    'pos_sessions',
    'products'
] as const;

const MAX_SUPPORTED_MIGRATION_VERSION = 79;

export function getRestoreManifestPath(dbPath: string): string {
    return `${dbPath}.restore-manifest.json`;
}

function getApprovedRestoreDirectories(dbPath: string): string[] {
    const dbDir = path.resolve(path.dirname(dbPath));
    const configuredBackupDir = process.env.DMS_BACKUP_DIR
        ? path.resolve(process.env.DMS_BACKUP_DIR)
        : path.resolve(dbDir, 'backups');
    return Array.from(new Set([dbDir, configuredBackupDir]));
}

function isWithinApprovedDirectory(candidatePath: string, approvedDirs: string[]): boolean {
    const resolved = path.resolve(candidatePath);
    if (fs.existsSync(resolved)) {
        const lstat = fs.lstatSync(resolved);
        if (lstat.isSymbolicLink()) return false;
        const canonical = fs.realpathSync(resolved);
        return approvedDirs.some((dir) => {
            const canonicalDir = fs.existsSync(dir) ? fs.realpathSync(dir) : path.resolve(dir);
            const rel = path.relative(
                process.platform === 'win32' ? canonicalDir.toLowerCase() : canonicalDir,
                process.platform === 'win32' ? canonical.toLowerCase() : canonical
            );
            return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
        });
    }
    const parent = path.dirname(resolved);
    if (fs.existsSync(parent)) {
        if (fs.lstatSync(parent).isSymbolicLink()) return false;
    }
    return approvedDirs.some((dir) => {
        const normalizedDir = dir.endsWith(path.sep) ? dir : `${dir}${path.sep}`;
        return resolved.startsWith(normalizedDir);
    });
}

function validateManifestContract(parsed: RestoreManifest, expectedDbPath: string): void {
    if (!parsed || typeof parsed !== 'object' || !parsed.restoreId || !VALID_STAGES.has(parsed.stage)) {
        throw new Error('Invalid restore manifest format or stage');
    }
    if (path.resolve(String(parsed.dbPath || '')) !== path.resolve(expectedDbPath)) {
        throw new Error('Restore manifest dbPath mismatch');
    }
    const approvedDirs = getApprovedRestoreDirectories(expectedDbPath);
    const pathsToCheck = [
        parsed.safetyBackupPath,
        parsed.stagedRestorePath,
        parsed.displacedOriginalPath
    ].filter((p): p is string => typeof p === 'string' && p.trim().length > 0);
    if (pathsToCheck.length === 0) {
        throw new Error('Restore manifest missing artifact paths');
    }
    for (const p of pathsToCheck) {
        if (!isWithinApprovedDirectory(p, approvedDirs)) {
            throw new Error(`Restore manifest artifact path outside approved directory: ${p}`);
        }
    }
}

export function writeRestoreManifest(manifest: RestoreManifest): void {
    validateManifestContract(manifest, manifest.dbPath);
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
        validateManifestContract(parsed, dbPath);
        return parsed;
    } catch (error) {
        markRecoveryRequired();
        throw new AppError('RESTORE_RECOVERY_REQUIRED', 503, {
            reason: 'corrupt_restore_manifest',
            manifestPath,
            detail: error instanceof Error ? error.message : String(error)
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

export function verifyValidDmsDatabase(filePath: string): void {
    verifySqliteFileIntegrity(filePath);
    const ro = new Database(filePath, { readonly: true, fileMustExist: true });
    try {
        const tables = ro.prepare(
            "SELECT name FROM sqlite_master WHERE type = 'table'"
        ).all() as Array<{ name: string }>;
        const tableSet = new Set(tables.map(t => t.name));
        const missingTables = REQUIRED_DMS_TABLES.filter(name => !tableSet.has(name));
        if (missingTables.length > 0) {
            throw new AppError('VALIDATION_ERROR', 422, {
                reason: 'invalid_dms_database_backup',
                missingTables: missingTables.join(',')
            });
        }
        const migrations = ro.prepare('SELECT version FROM schema_migrations').all() as Array<{ version: string }>;
        if (!migrations || migrations.length === 0) {
            throw new AppError('VALIDATION_ERROR', 422, {
                reason: 'invalid_dms_database_backup_no_migrations'
            });
        }
        for (const row of migrations) {
            const parsed = Number.parseInt(String(row.version || ''), 10);
            if (!Number.isFinite(parsed) || parsed <= 0 || parsed > MAX_SUPPORTED_MIGRATION_VERSION) {
                throw new AppError('VALIDATION_ERROR', 422, {
                    reason: 'unsupported_database_migration_version',
                    version: String(row.version || '')
                });
            }
        }
    } finally {
        ro.close();
    }
}

function tryVerifySqliteFile(filePath?: string): boolean {
    if (!filePath || !fs.existsSync(filePath)) return false;
    try {
        verifyValidDmsDatabase(filePath);
        return true;
    } catch {
        return false;
    }
}

function replaceTargetWithVerifiedFile(sourcePath: string, targetPath: string): void {
    verifyValidDmsDatabase(sourcePath);
    removeDbSidecars(targetPath);
    const stagingCopy = `${targetPath}.recover-${crypto.randomUUID()}.tmp`;
    fs.copyFileSync(sourcePath, stagingCopy);
    try {
        verifyValidDmsDatabase(stagingCopy);
        if (fs.existsSync(targetPath)) {
            fs.rmSync(targetPath, { force: true });
        }
        fs.renameSync(stagingCopy, targetPath);
        verifyValidDmsDatabase(targetPath);
    } catch (err) {
        fs.rmSync(stagingCopy, { force: true });
        throw err;
    }
}

export function cleanupCompletedRestoreArtifacts(manifest: RestoreManifest): boolean {
    let allRemoved = true;
    const targets = [
        manifest.stagedRestorePath,
        manifest.displacedOriginalPath,
        manifest.safetyBackupPath
    ].filter((p): p is string => Boolean(p));

    for (const filePath of targets) {
        try {
            fs.rmSync(filePath, { force: true });
        } catch {
            allRemoved = false;
        }
    }
    if (allRemoved) {
        try {
            removeRestoreManifest(manifest.dbPath);
        } catch {
            allRemoved = false;
        }
    }
    return allRemoved;
}

export function finalizeSuccessfulRestore(dbPath: string): { finalized: boolean; cleanedUp: boolean } {
    if (!dbPath || dbPath === ':memory:') {
        return { finalized: false, cleanedUp: false };
    }
    const manifest = readRestoreManifest(dbPath);
    if (!manifest || (manifest.stage !== 'RESTORED' && manifest.stage !== 'ROLLED_BACK_AWAITING_STARTUP')) {
        return { finalized: false, cleanedUp: false };
    }
    verifyValidDmsDatabase(dbPath);
    const completedManifest: RestoreManifest = {
        ...manifest,
        stage: 'COMPLETED'
    };
    writeRestoreManifest(completedManifest);
    const cleanedUp = cleanupCompletedRestoreArtifacts(completedManifest);
    return { finalized: true, cleanedUp };
}

export function recoverInterruptedRestore(dbPath: string): { recovered: boolean; action?: string } {
    if (!dbPath || dbPath === ':memory:') {
        return { recovered: false };
    }
    const manifest = readRestoreManifest(dbPath);
    if (!manifest) {
        return { recovered: false };
    }

    try {
        if (manifest.stage === 'COMPLETED') {
            if (!tryVerifySqliteFile(dbPath)) {
                throw new Error('Completed restore target database failed integrity check');
            }
            if (manifest.nextEpoch) {
                setDatabaseEpoch(dbPath, manifest.nextEpoch);
            }
            cleanupCompletedRestoreArtifacts(manifest);
            return { recovered: true, action: 'FINALIZED_COMPLETED_CLEANUP' };
        }

        if (manifest.stage === 'RESTORED') {
            if (tryVerifySqliteFile(dbPath)) {
                setDatabaseEpoch(dbPath, manifest.nextEpoch || getOrCreateDatabaseEpoch(dbPath));
                // Do not delete rescue backups or manifest until API startup succeeds and calls finalizeSuccessfulRestore.
                return { recovered: true, action: 'AWAITING_RESTORE_FINALIZATION' };
            }
            // Restored DB turned out bad — fall through to rollback recovery below
        }

        if (manifest.stage === 'ROLLED_BACK_AWAITING_STARTUP') {
            if (tryVerifySqliteFile(dbPath)) {
                return { recovered: true, action: 'AWAITING_ROLLBACK_FINALIZATION' };
            }
            // Rolled back DB turned out bad — fall through to try rescue candidates
        }

        if (manifest.stage === 'SWAPPING') {
            // Case 1: Swap completed onto dbPath before manifest updated to RESTORED.
            if (
                tryVerifySqliteFile(dbPath)
                && (!fs.existsSync(manifest.stagedRestorePath) || (manifest.displacedOriginalPath && fs.existsSync(manifest.displacedOriginalPath)))
            ) {
                const nextEpoch = manifest.nextEpoch || crypto.randomUUID();
                setDatabaseEpoch(dbPath, nextEpoch);
                writeRestoreManifest({ ...manifest, nextEpoch, stage: 'RESTORED' });
                return { recovered: true, action: 'COMPLETED_INTERRUPTED_SWAP_AWAITING_FINALIZATION' };
            }
            // Case 2: Displaced original moved away, staged restore is intact -> finish swap to RESTORED (keep rescue files!).
            if (tryVerifySqliteFile(manifest.stagedRestorePath)) {
                removeDbSidecars(dbPath);
                if (fs.existsSync(dbPath)) {
                    fs.rmSync(dbPath, { force: true });
                }
                fs.renameSync(manifest.stagedRestorePath, dbPath);
                verifyValidDmsDatabase(dbPath);
                const nextEpoch = manifest.nextEpoch || crypto.randomUUID();
                setDatabaseEpoch(dbPath, nextEpoch);
                writeRestoreManifest({ ...manifest, nextEpoch, stage: 'RESTORED' });
                return { recovered: true, action: 'PROMOTED_STAGED_RESTORE_AWAITING_FINALIZATION' };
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

        // Rollback recovery path (SWAPPING failure, ROLLBACK_REQUIRED, or damaged RESTORED dbPath)
        const rescueCandidates: Array<{ path?: string; action: string }> = [
            { path: manifest.displacedOriginalPath, action: 'ROLLED_BACK_FROM_DISPLACED_ORIGINAL' },
            { path: manifest.safetyBackupPath, action: 'ROLLED_BACK_FROM_SAFETY_BACKUP' }
        ];
        for (const candidate of rescueCandidates) {
            if (!candidate.path || !tryVerifySqliteFile(candidate.path)) {
                continue;
            }
            replaceTargetWithVerifiedFile(candidate.path, dbPath);
            // If we could not prove original file remained isolated and untouched (e.g. had to fall back or post-RESTORED crash),
            // rotate a fresh epoch so no replay from the replacement DB can leak back.
            const rollbackEpoch = (candidate.path === manifest.displacedOriginalPath && manifest.stage === 'SWAPPING' && manifest.previousEpoch)
                ? manifest.previousEpoch
                : crypto.randomUUID();
            setDatabaseEpoch(dbPath, rollbackEpoch);
            writeRestoreManifest({
                ...manifest,
                nextEpoch: rollbackEpoch,
                stage: 'ROLLED_BACK_AWAITING_STARTUP'
            });
            return { recovered: true, action: candidate.action };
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
