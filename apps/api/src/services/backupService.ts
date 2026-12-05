import fs from 'fs';
import os from 'os';
import path from 'path';
import crypto from 'crypto';
import Database, { Database as DatabaseType } from 'better-sqlite3';
import { resolveDbPath, resetDatabaseInstance } from '../db/connection';
import { resolveBackupDirectory } from '../config/storagePaths';
import { AppError } from '../errors/errorContract';
import { getOrCreateDatabaseEpoch, setDatabaseEpoch } from '../db/databaseEpoch';
import { AuditService } from './audit';
import { RealtimeService } from './realtime.service';
import {
    getRestoreManifestPath,
    removeRestoreManifest,
    type RestoreManifest,
    verifyValidDmsDatabase,
    writeRestoreManifest
} from '../db/restoreRecovery';
import {
    enterRestoreLock,
    exitRestoreLock,
    isRestartRequired,
    isRestoreInProgress,
    markRecoveryRequired,
    markRestartRequired,
    tryEnterRestoreLock,
    waitForRestoreDrain
} from '../runtime/runtimeLifecycle';

let backupOpQueue: Promise<void> = Promise.resolve();

async function withBackupMutationLock<T>(fn: () => Promise<T>): Promise<T> {
    const previous = backupOpQueue;
    let release!: () => void;
    backupOpQueue = new Promise<void>(resolve => {
        release = resolve;
    });
    await previous.catch(() => undefined);
    try {
        return await fn();
    } finally {
        release();
    }
}

export interface BackupInfo {
    filename: string;
    size: number;
    createdAt: string;
    sha256?: string;
    verified?: boolean;
    sourceDir?: string;
}

const SAFE_BACKUP_FILENAME_RE = /^[A-Za-z0-9._-]+\.(sqlite|db)$/;

function isSubpath(parentCanonical: string, candidateCanonical: string): boolean {
    const normalizeCase = (value: string) => (process.platform === 'win32' ? value.toLowerCase() : value);
    const rel = path.relative(normalizeCase(parentCanonical), normalizeCase(candidateCanonical));
    return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

function isSameOrSubpath(parentCanonical: string, candidateCanonical: string): boolean {
    const normalizeCase = (value: string) => (process.platform === 'win32' ? value.toLowerCase() : value);
    const p = normalizeCase(parentCanonical);
    const c = normalizeCase(candidateCanonical);
    return p === c || isSubpath(parentCanonical, candidateCanonical);
}

function computeFileSha256Stream(filePath: string): Promise<string> {
    return new Promise((resolve, reject) => {
        const hash = crypto.createHash('sha256');
        const stream = fs.createReadStream(filePath);
        stream.on('data', chunk => hash.update(chunk));
        stream.on('error', reject);
        stream.on('end', () => resolve(hash.digest('hex')));
    });
}

export class BackupService {
    private db: DatabaseType;

    constructor(db: DatabaseType) {
        this.db = db;
    }

    private hasBackupArtifactsTable(): boolean {
        const row = this.db.prepare(
            "SELECT 1 as ok FROM sqlite_master WHERE type = 'table' AND name = 'backup_artifacts'"
        ).get() as { ok: number } | undefined;
        return Boolean(row?.ok);
    }

    private assertNoSymlinkSegments(targetPath: string, stopAt?: string): void {
        let current = path.resolve(targetPath);
        const stopCanonical = stopAt ? path.resolve(stopAt) : null;
        while (true) {
            if (fs.existsSync(current)) {
                const stat = fs.lstatSync(current);
                if (stat.isSymbolicLink()) {
                    throw new AppError('BACKUP_PATH_NOT_ALLOWED', 403, {
                        reason: 'symlink_or_junction_forbidden',
                        path: current
                    });
                }
            }
            if (stopCanonical && current.toLowerCase() === stopCanonical.toLowerCase()) break;
            const parent = path.dirname(current);
            if (parent === current) break;
            current = parent;
        }
    }

    private assertConfiguredPathAllowed(candidatePath: string): string {
        const raw = String(candidatePath || '').trim();
        if (!raw) {
            throw new AppError('BACKUP_PATH_NOT_ALLOWED', 403, { reason: 'empty_backup_path' });
        }
        const resolved = path.resolve(raw);
        if (resolved === path.parse(resolved).root) {
            throw new AppError('BACKUP_PATH_NOT_ALLOWED', 403, { reason: 'filesystem_root_forbidden' });
        }

        this.assertNoSymlinkSegments(resolved);

        const forbiddenRoots = [
            process.env.SystemRoot,
            process.env.WINDIR,
            process.env.ProgramFiles,
            process.env['ProgramFiles(x86)'],
            '/etc',
            '/usr',
            '/bin',
            '/sbin',
            '/System',
            '/Library'
        ]
            .filter((entry): entry is string => Boolean(entry && entry.trim()))
            .map(entry => path.resolve(entry));

        const dbPath = resolveDbPath();
        const dbDir = dbPath && dbPath !== ':memory:' ? path.resolve(path.dirname(dbPath)) : null;

        for (const root of forbiddenRoots) {
            if (isSameOrSubpath(root, resolved)) {
                throw new AppError('BACKUP_PATH_NOT_ALLOWED', 403, { reason: 'system_directory_forbidden' });
            }
        }
        if (dbDir && resolved.toLowerCase() === dbDir.toLowerCase()) {
            throw new AppError('BACKUP_PATH_NOT_ALLOWED', 403, { reason: 'active_db_directory_forbidden' });
        }

        const explicitRootsEnv = process.env.DMS_ALLOWED_BACKUP_ROOTS;
        const approvedRoots = explicitRootsEnv
            ? explicitRootsEnv
                .split(',')
                .map(entry => entry.trim())
                .filter(Boolean)
                .map(entry => path.resolve(entry))
            : Array.from(new Set([
                resolveBackupDirectory(path.resolve(process.cwd(), 'backups')),
                path.resolve(process.cwd(), 'backups'),
                ...(dbDir ? [path.resolve(dbDir, 'backups')] : []),
                ...(process.env.DMS_BACKUP_DIR ? [path.resolve(process.env.DMS_BACKUP_DIR)] : []),
                ...(process.env.DMS_TEST_BACKUP_ROOT ? [path.resolve(process.env.DMS_TEST_BACKUP_ROOT)] : []),
                ...(process.env.USERPROFILE ? [path.resolve(process.env.USERPROFILE)] : []),
                ...(process.env.HOME ? [path.resolve(process.env.HOME)] : []),
                ...(process.env.APPDATA ? [path.resolve(process.env.APPDATA)] : []),
                ...(process.env.LOCALAPPDATA ? [path.resolve(process.env.LOCALAPPDATA)] : []),
                ...(process.env.NODE_ENV === 'test' || dbPath === ':memory:' ? [os.tmpdir()] : [])
            ]));

        const inApproved = approvedRoots.some(root => {
            const canonicalRoot = fs.existsSync(root) ? fs.realpathSync(root) : path.resolve(root);
            const canonicalCandidate = fs.existsSync(resolved) ? fs.realpathSync(resolved) : resolved;
            return isSameOrSubpath(canonicalRoot, canonicalCandidate);
        });
        if (!inApproved) {
            throw new AppError('BACKUP_PATH_NOT_ALLOWED', 403, {
                reason: 'outside_approved_backup_roots',
                path: resolved
            });
        }
        return resolved;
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

        const resolved = path.resolve(backupPath);
        if (!fs.existsSync(resolved)) {
            fs.mkdirSync(resolved, { recursive: true });
        }
        this.assertNoSymlinkSegments(resolved);
        return fs.realpathSync(resolved);
    }

    private assertNotProtectedDatabaseArtifact(canonicalPath: string): void {
        const dbPath = resolveDbPath();
        const filename = path.basename(canonicalPath).toLowerCase();
        if (
            filename.endsWith('-wal')
            || filename.endsWith('-shm')
            || filename.endsWith('.tmp')
            || filename.includes('.restore-manifest')
            || filename.startsWith('.restore-safety-')
            || filename.startsWith('.restore-displaced-')
        ) {
            throw new AppError('BACKUP_PATH_NOT_ALLOWED', 403, { reason: 'protected_system_artifact' });
        }
        if (dbPath && dbPath !== ':memory:') {
            const protectedPaths = [
                dbPath,
                `${dbPath}-wal`,
                `${dbPath}-shm`,
                getRestoreManifestPath(dbPath)
            ].map(p => (fs.existsSync(p) ? fs.realpathSync(p) : path.resolve(p)));
            if (protectedPaths.some(p => p.toLowerCase() === canonicalPath.toLowerCase())) {
                throw new AppError('BACKUP_PATH_NOT_ALLOWED', 403, { reason: 'active_database_file_forbidden' });
            }
        }
    }

    private resolveBackupFile(filename: string, options: { allowArchivedPathLookup?: boolean } = {}): string {
        const cleanName = String(filename || '').trim();
        if (
            !cleanName
            || cleanName !== path.basename(cleanName)
            || cleanName.includes('..')
            || cleanName.includes('/')
            || cleanName.includes('\\')
            || !SAFE_BACKUP_FILENAME_RE.test(cleanName)
        ) {
            throw new AppError('BACKUP_PATH_NOT_ALLOWED', 403, { reason: 'invalid_backup_filename' });
        }

        const canonicalDir = this.getBackupDir();
        const candidatePath = path.resolve(canonicalDir, cleanName);

        if (fs.existsSync(candidatePath)) {
            const lstat = fs.lstatSync(candidatePath);
            if (lstat.isSymbolicLink() || !lstat.isFile()) {
                throw new AppError('BACKUP_PATH_NOT_ALLOWED', 403, { reason: 'symlink_or_non_file_forbidden' });
            }
            const canonicalTarget = fs.realpathSync(candidatePath);
            if (!isSubpath(canonicalDir, canonicalTarget)) {
                throw new AppError('BACKUP_PATH_NOT_ALLOWED', 403, { reason: 'path_escape_detected' });
            }
            this.assertNotProtectedDatabaseArtifact(canonicalTarget);
            return canonicalTarget;
        }

        if (options.allowArchivedPathLookup && this.hasBackupArtifactsTable()) {
            const archived = this.db.prepare(`
                SELECT canonical_path
                FROM backup_artifacts
                WHERE filename = ? AND status = 'AVAILABLE'
                ORDER BY created_at DESC
                LIMIT 1
            `).get(cleanName) as { canonical_path: string } | undefined;
            if (archived?.canonical_path && fs.existsSync(archived.canonical_path)) {
                const lstat = fs.lstatSync(archived.canonical_path);
                if (lstat.isSymbolicLink() || !lstat.isFile()) {
                    throw new AppError('BACKUP_PATH_NOT_ALLOWED', 403, { reason: 'symlink_or_non_file_forbidden' });
                }
                const canonicalArchived = fs.realpathSync(archived.canonical_path);
                if (canonicalArchived.toLowerCase() !== path.resolve(archived.canonical_path).toLowerCase()) {
                    throw new AppError('BACKUP_PATH_NOT_ALLOWED', 403, { reason: 'canonical_path_mismatch' });
                }
                this.assertNotProtectedDatabaseArtifact(canonicalArchived);
                return canonicalArchived;
            }
        }

        if (!isSubpath(canonicalDir, candidatePath)) {
            throw new AppError('BACKUP_PATH_NOT_ALLOWED', 403, { reason: 'path_escape_detected' });
        }
        this.assertNotProtectedDatabaseArtifact(candidatePath);
        return candidatePath;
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

    private registerArtifactRecord(params: {
        filename: string;
        canonicalPath: string;
        sha256: string;
        sizeBytes: number;
        createdBy?: number | null;
    }): void {
        if (!this.hasBackupArtifactsTable()) return;
        this.db.prepare(`
            UPDATE backup_artifacts
            SET status = 'DELETED'
            WHERE (filename = ? OR canonical_path = ?) AND status = 'AVAILABLE'
        `).run(params.filename, params.canonicalPath);

        this.db.prepare(`
            INSERT INTO backup_artifacts (
                id, filename, canonical_path, sha256, size_bytes, created_at, created_by, status
            ) VALUES (?, ?, ?, ?, ?, datetime('now'), ?, 'AVAILABLE')
        `).run(
            crypto.randomUUID(),
            params.filename,
            params.canonicalPath,
            params.sha256,
            params.sizeBytes,
            params.createdBy ?? null
        );
    }

    async createBackup(createdBy: number | null = null): Promise<string> {
        return withBackupMutationLock(async () => {
            if (isRestoreInProgress() || isRestartRequired()) {
                throw new AppError('MAINTENANCE_MODE', 503);
            }
            const dbPath = resolveDbPath();
            if (dbPath === ':memory:') {
                throw new Error('Cannot backup an in-memory database');
            }
            if (!this.db.open) {
                throw new AppError('RESTORE_RESTART_REQUIRED', 503);
            }

            const backupDir = this.getBackupDir();
            const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
            const backupFileName = `dms-backup-${timestamp}-${crypto.randomUUID().slice(0, 8)}.sqlite`;
            const backupPath = path.join(backupDir, backupFileName);
            const tempPath = path.join(backupDir, `.${backupFileName}.${crypto.randomUUID()}.tmp`);
            let createdFinalBackup = false;

            try {
                await this.db.backup(tempPath);
                this.assertIntegrity(tempPath);
                fs.renameSync(tempPath, backupPath);
                createdFinalBackup = true;
                const canonicalPath = fs.realpathSync(backupPath);
                const sha256 = await computeFileSha256Stream(canonicalPath);
                const sizeBytes = fs.statSync(canonicalPath).size;
                this.registerArtifactRecord({
                    filename: backupFileName,
                    canonicalPath,
                    sha256,
                    sizeBytes,
                    createdBy
                });
                return backupFileName;
            } catch (error) {
                fs.rmSync(tempPath, { force: true });
                if (createdFinalBackup) {
                    fs.rmSync(backupPath, { force: true });
                }
                throw error;
            }
        });
    }

    async importBackupArtifact(filename: string, createdBy: number | null = null) {
        return withBackupMutationLock(async () => {
            if (isRestoreInProgress() || isRestartRequired()) {
                throw new AppError('MAINTENANCE_MODE', 503);
            }
            const candidatePath = this.resolveBackupFile(filename);
            if (!fs.existsSync(candidatePath)) {
                throw new AppError('NOT_FOUND', 404, { reason: 'backup_file_not_found' });
            }
            verifyValidDmsDatabase(candidatePath);
            const sha256 = await computeFileSha256Stream(candidatePath);
            const sizeBytes = fs.statSync(candidatePath).size;
            this.registerArtifactRecord({
                filename: path.basename(candidatePath),
                canonicalPath: candidatePath,
                sha256,
                sizeBytes,
                createdBy
            });
            if (createdBy) {
                AuditService.log({
                    userId: createdBy,
                    action: 'Admin.BackupImport',
                    details: { filename: path.basename(candidatePath), sha256, sizeBytes }
                });
            }
            return {
                filename: path.basename(candidatePath),
                sha256,
                size: sizeBytes
            };
        });
    }

    listBackups(): BackupInfo[] {
        const backupDir = this.getBackupDir();
        const files = fs.readdirSync(backupDir);
        const artifactsByPath = new Map<string, { id: string; sha256: string; status: string }>();
        const activeTrackedRows: Array<{ id: string; filename: string; canonical_path: string; sha256: string; size_bytes: number; created_at: string }> = [];

        if (this.hasBackupArtifactsTable()) {
            const rows = this.db.prepare(`
                SELECT id, filename, canonical_path, sha256, size_bytes, created_at, status
                FROM backup_artifacts
                WHERE status = 'AVAILABLE'
                ORDER BY created_at DESC
            `).all() as Array<{ id: string; filename: string; canonical_path: string; sha256: string; size_bytes: number; created_at: string; status: string }>;
            for (const row of rows) {
                if (!fs.existsSync(row.canonical_path)) {
                    try {
                        this.db.prepare(`
                            UPDATE backup_artifacts
                            SET status = 'MISSING'
                            WHERE id = ? AND status = 'AVAILABLE'
                        `).run(row.id);
                    } catch {
                        // Best-effort registry reconciliation during read
                    }
                    continue;
                }
                artifactsByPath.set(path.resolve(row.canonical_path).toLowerCase(), {
                    id: row.id,
                    sha256: row.sha256,
                    status: row.status
                });
                activeTrackedRows.push(row);
            }
        }

        const seenPaths = new Set<string>();
        const items: BackupInfo[] = files
            .filter(f => f.endsWith('.sqlite') || f.endsWith('.db'))
            .flatMap(f => {
                const fullPath = path.join(backupDir, f);
                const lstat = fs.lstatSync(fullPath);
                if (lstat.isSymbolicLink() || !lstat.isFile()) return [];
                const canonical = fs.realpathSync(fullPath);
                seenPaths.add(canonical.toLowerCase());
                const artifact = artifactsByPath.get(canonical.toLowerCase());
                return [{
                    filename: f,
                    size: lstat.size,
                    createdAt: lstat.birthtime.toISOString(),
                    sha256: artifact?.sha256,
                    verified: Boolean(artifact && artifact.status === 'AVAILABLE'),
                    sourceDir: backupDir
                }];
            });

        for (const row of activeTrackedRows) {
            const canonical = path.resolve(row.canonical_path).toLowerCase();
            if (seenPaths.has(canonical)) continue;
            if (!fs.existsSync(row.canonical_path)) continue;
            try {
                const lstat = fs.lstatSync(row.canonical_path);
                if (lstat.isSymbolicLink() || !lstat.isFile()) continue;
                seenPaths.add(canonical);
                items.push({
                    filename: row.filename,
                    size: lstat.size,
                    createdAt: lstat.birthtime.toISOString(),
                    sha256: row.sha256,
                    verified: true,
                    sourceDir: path.dirname(row.canonical_path)
                });
            } catch {
                // Skip inaccessible historical paths safely
            }
        }

        return items.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    }

    async restoreBackup(filename: string): Promise<void> {
        const dbPath = resolveDbPath();
        if (dbPath === ':memory:') {
            throw new Error('Cannot restore to an in-memory database');
        }
        if (!this.db.open) {
            throw new AppError('RESTORE_RESTART_REQUIRED', 503);
        }

        // Acquire restore lock BEFORE any await so concurrent restore requests fail deterministically.
        if (!tryEnterRestoreLock()) {
            throw new AppError('CONFLICT', 409, { reason: 'restore_already_in_progress' });
        }

        const restoreId = crypto.randomUUID();
        const previousEpoch = getOrCreateDatabaseEpoch(dbPath);
        const nextEpoch = crypto.randomUUID();
        const nowIso = new Date().toISOString();

        let connectionClosed = false;
        let safetyBackupVerified = false;
        let restoreSucceeded = false;
        let rollbackSucceeded = false;
        let restartRequired = false;

        const safetyBackupPath = path.join(
            path.dirname(dbPath),
            `.restore-safety-${process.pid}-${restoreId}.sqlite`
        );
        const displacedOriginalPath = path.join(
            path.dirname(dbPath),
            `.restore-displaced-${process.pid}-${restoreId}.sqlite`
        );
        const stagedRestorePath = `${dbPath}.restore-${restoreId}.tmp`;

        const baseManifest = (): RestoreManifest => ({
            restoreId,
            dbPath,
            safetyBackupPath,
            stagedRestorePath,
            displacedOriginalPath,
            previousEpoch,
            nextEpoch,
            stage: 'PREPARED',
            createdAt: nowIso,
            updatedAt: new Date().toISOString()
        });

        try {
            const backupPath = this.resolveBackupFile(filename, { allowArchivedPathLookup: true });
            if (!fs.existsSync(backupPath)) {
                throw new AppError('NOT_FOUND', 404, { reason: 'backup_file_not_found' });
            }
            if (this.hasBackupArtifactsTable()) {
                const artifact = this.db.prepare(`
                    SELECT id, sha256, status
                    FROM backup_artifacts
                    WHERE canonical_path = ? AND status = 'AVAILABLE'
                    ORDER BY created_at DESC
                    LIMIT 1
                `).get(backupPath) as { id: string; sha256: string; status: string } | undefined;
                if (!artifact) {
                    throw new AppError('BACKUP_ARTIFACT_UNVERIFIED', 409, {
                        reason: 'untracked_backup_artifact',
                        filename: path.basename(backupPath)
                    });
                }
                const actualSha256 = await computeFileSha256Stream(backupPath);
                if (actualSha256 !== artifact.sha256) {
                    throw new AppError('BACKUP_ARTIFACT_UNVERIFIED', 409, {
                        reason: 'sha256_mismatch',
                        filename: path.basename(backupPath)
                    });
                }
            }
            verifyValidDmsDatabase(backupPath);

            RealtimeService.disconnectAll('DATABASE_RESTORE');
            await waitForRestoreDrain();

            // Re-verify open POS sessions after all active operations (including reads) have drained.
            const openSession = this.db.prepare(`
                SELECT id
                FROM pos_sessions
                WHERE status = 'OPEN'
                LIMIT 1
            `).get();
            if (openSession) {
                throw new AppError('POS_SESSIONS_OPEN', 409, { message: 'Cannot restore backup while POS sessions are open' });
            }

            // Capture and verify consistent safety snapshot BEFORE touching active DB file.
            await this.db.backup(safetyBackupPath);
            verifyValidDmsDatabase(safetyBackupPath);
            safetyBackupVerified = true;

            // Create and verify staged restore file before closing SQLite and swapping.
            fs.copyFileSync(backupPath, stagedRestorePath);
            verifyValidDmsDatabase(stagedRestorePath);

            // Revoke restored auth sessions, pairing codes, and workstation credentials on staged snapshot before swapping.
            const stagedDb = new Database(stagedRestorePath);
            try {
                if (stagedDb.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = 'auth_sessions'").get()) {
                    stagedDb.prepare(`
                        UPDATE auth_sessions
                        SET revoked_at = COALESCE(revoked_at, datetime('now')),
                            revoked_reason = COALESCE(revoked_reason, 'DATABASE_RESTORED')
                        WHERE revoked_at IS NULL
                    `).run();
                }
                if (stagedDb.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = 'workstation_pairing_codes'").get()) {
                    stagedDb.prepare(`
                        UPDATE workstation_pairing_codes
                        SET used_at = COALESCE(used_at, datetime('now'))
                        WHERE used_at IS NULL
                    `).run();
                }
                if (stagedDb.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = 'workstations'").get()) {
                    const wsCols = stagedDb.prepare('PRAGMA table_info(workstations)').all() as Array<{ name: string }>;
                    const hasEpochCol = wsCols.some(col => col.name === 'credential_database_epoch');
                    if (hasEpochCol) {
                        stagedDb.prepare(`
                            UPDATE workstations
                            SET state = 'REVOKED',
                                revoked_at = COALESCE(revoked_at, datetime('now')),
                                is_active = 0,
                                credential_hash = NULL,
                                credential_database_epoch = NULL,
                                updated_at = datetime('now')
                            WHERE state != 'REVOKED'
                               OR credential_hash IS NOT NULL
                               OR credential_database_epoch IS NOT NULL
                        `).run();
                    } else {
                        stagedDb.prepare(`
                            UPDATE workstations
                            SET state = 'REVOKED',
                                revoked_at = COALESCE(revoked_at, datetime('now')),
                                is_active = 0,
                                credential_hash = NULL,
                                updated_at = datetime('now')
                            WHERE state != 'REVOKED' OR credential_hash IS NOT NULL
                        `).run();
                    }
                }
                stagedDb.pragma('wal_checkpoint(TRUNCATE)');
            } finally {
                stagedDb.close();
            }
            this.removeSidecarFiles(stagedRestorePath);

            writeRestoreManifest({ ...baseManifest(), stage: 'PREPARED' });

            // Close SQLite connections before manipulating DB/WAL/SHM files, preserving restore lock.
            resetDatabaseInstance({ preserveRestoreLock: true });
            if (this.db.open) {
                this.db.close();
            }
            connectionClosed = true;
            enterRestoreLock();

            // Clear old WAL/SHM after connection close so stale frames are never replayed over restored DB.
            this.removeSidecarFiles(dbPath);

            try {
                writeRestoreManifest({ ...baseManifest(), stage: 'SWAPPING' });
                if (fs.existsSync(dbPath)) {
                    fs.renameSync(dbPath, displacedOriginalPath);
                }
                fs.renameSync(stagedRestorePath, dbPath);
                verifyValidDmsDatabase(dbPath);

                setDatabaseEpoch(dbPath, nextEpoch);
                writeRestoreManifest({ ...baseManifest(), stage: 'RESTORED' });

                restoreSucceeded = true;
                restartRequired = true;
                markRestartRequired();
                // Rescue files and RESTORED manifest are preserved intentionally until API startup finalizes restore.
            } catch (restoreErr) {
                fs.rmSync(stagedRestorePath, { force: true });
                this.removeSidecarFiles(dbPath);
                try {
                    writeRestoreManifest({ ...baseManifest(), stage: 'ROLLBACK_REQUIRED' });
                } catch {
                    // Best-effort manifest transition during emergency rollback
                }

                const rescueCandidates: Array<{ path: string; kind: 'DISPLACED' | 'SAFETY' }> = [];
                if (fs.existsSync(displacedOriginalPath)) {
                    rescueCandidates.push({ path: displacedOriginalPath, kind: 'DISPLACED' });
                }
                if (safetyBackupVerified && fs.existsSync(safetyBackupPath)) {
                    rescueCandidates.push({ path: safetyBackupPath, kind: 'SAFETY' });
                }

                if (rescueCandidates.length > 0) {
                    let lastRollbackErr: unknown = null;
                    let restoredCandidateKind: 'DISPLACED' | 'SAFETY' | null = null;
                    for (const candidate of rescueCandidates) {
                        const rollbackStagePath = `${dbPath}.rollback-${restoreId}.tmp`;
                        try {
                            verifyValidDmsDatabase(candidate.path);
                            fs.copyFileSync(candidate.path, rollbackStagePath);
                            verifyValidDmsDatabase(rollbackStagePath);
                            fs.copyFileSync(rollbackStagePath, dbPath);
                            fs.rmSync(rollbackStagePath, { force: true });
                            verifyValidDmsDatabase(dbPath);
                            restoredCandidateKind = candidate.kind;
                            break;
                        } catch (candidateErr) {
                            lastRollbackErr = candidateErr;
                            fs.rmSync(rollbackStagePath, { force: true });
                        }
                    }

                    if (restoredCandidateKind) {
                        const rollbackEpoch = restoredCandidateKind === 'DISPLACED'
                            ? previousEpoch
                            : crypto.randomUUID();
                        setDatabaseEpoch(dbPath, rollbackEpoch);
                        rollbackSucceeded = true;
                        restartRequired = true;
                        markRestartRequired();
                        // Keep rescue artifacts & ROLLED_BACK_AWAITING_STARTUP manifest until startup succeeds cleanly.
                        writeRestoreManifest({
                            ...baseManifest(),
                            nextEpoch: rollbackEpoch,
                            stage: 'ROLLED_BACK_AWAITING_STARTUP'
                        });
                    } else {
                        // Preserve all rescue artifacts (safetyBackupPath + displacedOriginalPath + manifest)
                        console.error(
                            `[RESTORE_ROLLBACK_FAILED] Rescue safety backup preserved at: ${safetyBackupPath}`,
                            lastRollbackErr
                        );
                        enterRestoreLock();
                        markRecoveryRequired();
                        markRestartRequired();
                        throw new AppError('RESTORE_ROLLBACK_FAILED', 500, {
                            rescueBackupFilename: path.basename(safetyBackupPath),
                            safetyBackupPath,
                            displacedOriginalPath
                        });
                    }
                }
                throw restoreErr;
            }
        } catch (err) {
            fs.rmSync(stagedRestorePath, { force: true });
            if (!connectionClosed) {
                if (safetyBackupVerified && fs.existsSync(safetyBackupPath)) {
                    fs.rmSync(safetyBackupPath, { force: true });
                }
                removeRestoreManifest(dbPath);
                exitRestoreLock();
            } else if (!restoreSucceeded && rollbackSucceeded) {
                // Preserve rescue backups and ROLLED_BACK_AWAITING_STARTUP manifest until API startup succeeds cleanly.
                markRestartRequired();
            } else {
                // Preserve rescue backups and manifest on both RESTORED (awaiting startup finalization) and unrecovered failure.
                enterRestoreLock();
                if (!restartRequired) {
                    markRestartRequired();
                }
            }
            throw err;
        }
    }

    async deleteBackup(filename: string, actorUserId: number | null = null): Promise<void> {
        return withBackupMutationLock(async () => {
            if (isRestoreInProgress() || isRestartRequired()) {
                throw new AppError('MAINTENANCE_MODE', 503);
            }
            const backupPath = this.resolveBackupFile(filename);
            if (!this.hasBackupArtifactsTable()) {
                throw new AppError('BACKUP_ARTIFACT_UNVERIFIED', 409);
            }
            const artifact = this.db.prepare(`
                SELECT id, canonical_path, sha256, status
                FROM backup_artifacts
                WHERE canonical_path = ? AND status = 'AVAILABLE'
                ORDER BY created_at DESC
                LIMIT 1
            `).get(backupPath) as {
                id: string;
                canonical_path: string;
                sha256: string;
                status: string;
            } | undefined;
            if (!artifact) {
                throw new AppError('BACKUP_ARTIFACT_UNVERIFIED', 409);
            }
            if (!fs.existsSync(backupPath)) {
                throw new AppError('NOT_FOUND', 404);
            }

            const initialStat = fs.lstatSync(backupPath);
            if (initialStat.isSymbolicLink() || !initialStat.isFile()) {
                throw new AppError('BACKUP_PATH_NOT_ALLOWED', 403, { reason: 'symlink_or_non_file_forbidden' });
            }
            const initialCanonical = fs.realpathSync(backupPath);
            if (initialCanonical.toLowerCase() !== backupPath.toLowerCase()) {
                throw new AppError('BACKUP_PATH_NOT_ALLOWED', 403, { reason: 'canonical_path_mismatch' });
            }

            const currentHash = await computeFileSha256Stream(backupPath);
            if (currentHash !== artifact.sha256) {
                throw new AppError('BACKUP_ARTIFACT_UNVERIFIED', 409, { reason: 'sha256_mismatch' });
            }

            // Revalidate restore state, canonical identity, stat metadata, and artifact status immediately before unlink.
            if (isRestoreInProgress() || isRestartRequired()) {
                throw new AppError('MAINTENANCE_MODE', 503);
            }
            const recheckPath = this.resolveBackupFile(filename);
            if (recheckPath.toLowerCase() !== initialCanonical.toLowerCase()) {
                throw new AppError('BACKUP_PATH_NOT_ALLOWED', 403, { reason: 'canonical_path_changed' });
            }
            if (!fs.existsSync(recheckPath)) {
                throw new AppError('NOT_FOUND', 404);
            }
            const recheckStat = fs.lstatSync(recheckPath);
            if (
                recheckStat.isSymbolicLink()
                || !recheckStat.isFile()
                || recheckStat.size !== initialStat.size
                || recheckStat.mtimeMs !== initialStat.mtimeMs
                || recheckStat.ino !== initialStat.ino
            ) {
                throw new AppError('BACKUP_ARTIFACT_UNVERIFIED', 409, { reason: 'artifact_modified_during_verification' });
            }
            const recheckArtifact = this.db.prepare(`
                SELECT id, sha256, status
                FROM backup_artifacts
                WHERE id = ? AND status = 'AVAILABLE'
            `).get(artifact.id) as { id: string; sha256: string; status: string } | undefined;
            if (!recheckArtifact || recheckArtifact.sha256 !== artifact.sha256) {
                throw new AppError('BACKUP_ARTIFACT_UNVERIFIED', 409);
            }

            fs.unlinkSync(recheckPath);
            this.db.prepare(`
                UPDATE backup_artifacts
                SET status = 'DELETED'
                WHERE id = ? AND status = 'AVAILABLE'
            `).run(artifact.id);

            if (actorUserId) {
                AuditService.log({
                    userId: actorUserId,
                    action: 'Admin.BackupDelete',
                    details: {
                        filename: path.basename(recheckPath),
                        artifactId: artifact.id,
                        sha256: artifact.sha256
                    }
                });
            }
        });
    }

    updateBackupConfig(backupPath: string, actorUserId: number | null = null): void {
        const validatedPath = this.assertConfiguredPathAllowed(backupPath);
        if (!fs.existsSync(validatedPath)) {
            fs.mkdirSync(validatedPath, { recursive: true });
        }
        this.assertNoSymlinkSegments(validatedPath);
        const canonicalPath = this.assertConfiguredPathAllowed(fs.realpathSync(validatedPath));

        const previousDir = (() => {
            try {
                return this.getBackupDir();
            } catch {
                return null;
            }
        })();

        const valueJson = JSON.stringify({ backupPath: canonicalPath });
        this.db.prepare(`
            INSERT INTO settings (key, value, version, updated_at)
            VALUES (?, ?, 1, CURRENT_TIMESTAMP)
            ON CONFLICT(key) DO UPDATE SET
                value = excluded.value,
                version = settings.version + 1,
                updated_at = excluded.updated_at
        `).run('backup', valueJson);

        if (actorUserId) {
            AuditService.log({
                userId: actorUserId,
                action: 'Admin.BackupConfigUpdate',
                details: {
                    previousPath: previousDir,
                    backupPath: canonicalPath
                }
            });
        }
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
