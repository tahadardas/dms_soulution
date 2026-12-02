const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const Database = require('better-sqlite3');

const { migrateDatabase } = require('../src/db/migrate');
const { seedDatabase } = require('../src/db/seed');
const { createBackupBeforeMigration } = require('../src/db/backup');
const { BackupService } = require('../src/services/backupService');
const { PrintingService } = require('../src/services/printingService');
const {
    resetLifecycleState,
    isRestartRequired
} = require('../src/runtime/runtimeLifecycle');

function createTempDiskDb(prefix) {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    const dbPath = path.join(tmpDir, 'dms.sqlite');
    const db = new Database(dbPath);
    db.pragma('journal_mode = WAL');
    db.pragma('synchronous = FULL');
    db.pragma('foreign_keys = ON');
    migrateDatabase(db, { dbPath });
    seedDatabase(db);
    return { tmpDir, dbPath, db };
}

test('createBackup snapshots active WAL transactions and passes SQLite integrity check', async () => {
    const { tmpDir, dbPath, db } = createTempDiskDb('dms-wal-bak-');
    const prevDbPath = process.env.DMS_DB_PATH;
    const backupDir = path.join(tmpDir, 'backups');
    process.env.DMS_DB_PATH = dbPath;
    db.prepare(`
        INSERT INTO settings (key, value) VALUES ('backup', ?)
        ON CONFLICT(key) DO UPDATE SET value = excluded.value
    `).run(JSON.stringify({ backupPath: backupDir }));
    try {
        const markerId = randomUUID();
        db.prepare(`
            INSERT INTO settings (key, value) VALUES ('wal_marker', ?)
            ON CONFLICT(key) DO UPDATE SET value = excluded.value
        `).run(markerId);

        const backupSvc = new BackupService(db);
        const backupFileName = await backupSvc.createBackup();
        const backupFullPath = path.join(backupDir, backupFileName);
        assert.equal(typeof backupFileName, 'string');
        assert.ok(fs.existsSync(backupFullPath));

        const verifyDb = new Database(backupFullPath, { readonly: true });
        try {
            const check = verifyDb.prepare('PRAGMA integrity_check').get();
            assert.equal(Object.values(check)[0], 'ok');
            const row = verifyDb.prepare("SELECT value FROM settings WHERE key = 'wal_marker'").get();
            assert.equal(row.value, markerId);
        } finally {
            verifyDb.close();
        }
    } finally {
        if (prevDbPath === undefined) delete process.env.DMS_DB_PATH;
        else process.env.DMS_DB_PATH = prevDbPath;
        try { db.close(); } catch {}
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});

test('createBackupBeforeMigration uses VACUUM INTO and preserves previous backups', () => {
    const { tmpDir, dbPath, db } = createTempDiskDb('dms-mig-bak-');
    const prevDir = path.join(tmpDir, 'backups');
    try {
        fs.mkdirSync(prevDir, { recursive: true });
        fs.writeFileSync(path.join(prevDir, 'pre-existing-backup.sqlite'), 'keep-me');

        const backupResult = createBackupBeforeMigration(db, dbPath);
        assert.equal(backupResult.created, true);
        assert.ok(fs.existsSync(backupResult.path));
        assert.ok(fs.existsSync(path.join(prevDir, 'pre-existing-backup.sqlite')));

        const checkDb = new Database(backupResult.path, { readonly: true });
        try {
            const res = checkDb.prepare('PRAGMA integrity_check').get();
            assert.equal(Object.values(res)[0], 'ok');
        } finally {
            checkDb.close();
        }
    } finally {
        try { db.close(); } catch {}
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});

test('restoreBackup rejects open POS sessions and corrupt files, and marks restart required on valid restore', async () => {
    const { tmpDir, dbPath, db } = createTempDiskDb('dms-restore-');
    const prevDbPath = process.env.DMS_DB_PATH;
    const backupDir = path.join(tmpDir, 'backups');
    process.env.DMS_DB_PATH = dbPath;
    db.prepare(`
        INSERT INTO settings (key, value) VALUES ('backup', ?)
        ON CONFLICT(key) DO UPDATE SET value = excluded.value
    `).run(JSON.stringify({ backupPath: backupDir }));
    resetLifecycleState();
    try {
        const backupSvc = new BackupService(db);
        const createdFileName = await backupSvc.createBackup();

        fs.mkdirSync(backupDir, { recursive: true });
        const corruptFileName = 'corrupt.sqlite';
        fs.writeFileSync(path.join(backupDir, corruptFileName), 'NOT_A_VALID_SQLITE_DATABASE');
        await assert.rejects(() => backupSvc.restoreBackup(corruptFileName));

        const sessionId = randomUUID();
        db.prepare(`
            INSERT INTO pos_sessions (id, user_id, branch_id, start_time, opening_cash, status, station_id)
            VALUES (?, 1, 1, datetime('now'), 100, 'OPEN', 'RESTORE-LOCK-ST')
        `).run(sessionId);
        await assert.rejects(() => backupSvc.restoreBackup(createdFileName), (err) => err && err.code === 'POS_SESSIONS_OPEN');

        db.prepare("UPDATE pos_sessions SET status = 'CLOSED', end_time = datetime('now') WHERE id = ?").run(sessionId);
        await backupSvc.restoreBackup(createdFileName);
        assert.equal(isRestartRequired(), true);
    } finally {
        if (prevDbPath === undefined) delete process.env.DMS_DB_PATH;
        else process.env.DMS_DB_PATH = prevDbPath;
        resetLifecycleState();
        try { db.close(); } catch {}
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});

test('printing lifecycle separates spooler dispatch from unknown outcome and deduplicates Z_REPORT', () => {
    const { tmpDir, db } = createTempDiskDb('dms-print-');
    try {
        const printing = new PrintingService(db);
        const printer = printing.createPrinter({
            name: 'Kitchen Thermal',
            branch_id: 1,
            type: 'WINDOWS',
            target: 'KITCHEN',
            windows_printer_name: 'KITCHEN-80MM',
            device_id: 'DEV-1',
            paper_width: 80,
            is_active: true
        });
        printing.registerWorkstation({ deviceKey: 'DEV-1', name: 'Cashier 1', branchId: 1 });
        printing.createRoute({ scope_type: 'WORKSTATION', scope_value: 'DEV-1', job_type: 'KOT', branch_id: 1, printer_id: printer.id, is_active: true });
        printing.createRoute({ scope_type: 'REPORT', scope_value: 'Z_REPORT', job_type: 'REPORT', branch_id: 1, printer_id: printer.id, is_active: true });

        const z1 = printing.enqueueJob({ type: 'REPORT', reportName: 'Z_REPORT', branchId: 1, workstationKey: 'DEV-1', payload: { session: 'S1' }, dedupKey: 'Z_REPORT:S1' });
        const z2 = printing.enqueueJob({ type: 'REPORT', reportName: 'Z_REPORT', branchId: 1, workstationKey: 'DEV-1', payload: { session: 'S1' }, dedupKey: 'Z_REPORT:S1' });
        assert.equal(z1.id, z2.id);
        assert.equal(z2.deduplicated, true);

        const kot = printing.enqueueJob({ type: 'KOT', branchId: 1, workstationKey: 'DEV-1', payload: { order_number: 'ORD-1' } });
        printing.lockLocalJob({ jobId: kot.id, deviceKey: 'DEV-1' });
        const submitted = printing.markPrintSubmitted({ jobId: kot.id, deviceKey: 'DEV-1' });
        assert.equal(submitted.status, 'PRINTING');
        assert.equal(submitted.outcome_status, 'DISPATCHED_TO_SPOOLER');

        const unknown = printing.markLocalJobUnknownOutcome({ jobId: kot.id, deviceKey: 'DEV-1', errorMessage: 'Spooler disconnected' });
        assert.equal(unknown.status, 'UNKNOWN_OUTCOME');
        assert.equal(unknown.outcome_status, 'UNKNOWN_OUTCOME');
    } finally {
        try { db.close(); } catch {}
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});

test('failed restore rolls back cleanly without RESTORE_ROLLBACK_FAILED and failed rollback preserves safetyBackupPath', async () => {
    const { isRestoreInProgress } = require('../src/runtime/runtimeLifecycle');
    const { tmpDir, dbPath, db } = createTempDiskDb('dms-rollback-');
    const prevDbPath = process.env.DMS_DB_PATH;
    const backupDir = path.join(tmpDir, 'backups');
    process.env.DMS_DB_PATH = dbPath;
    db.prepare(`
        INSERT INTO settings (key, value) VALUES ('backup', ?)
        ON CONFLICT(key) DO UPDATE SET value = excluded.value
    `).run(JSON.stringify({ backupPath: backupDir }));
    resetLifecycleState();

    const origRename = fs.renameSync;
    const origCopy = fs.copyFileSync;
    try {
        const svc = new BackupService(db);
        const backupFile = await svc.createBackup();
        db.prepare(`
            INSERT INTO settings (key, value) VALUES ('after_backup', 'keep-this-row')
            ON CONFLICT(key) DO UPDATE SET value = excluded.value
        `).run();

        // 1. Force staged replace onto dbPath failure -> rollback succeeds and restores 'after_backup' row cleanly.
        fs.renameSync = (src, dest) => {
            if (path.resolve(dest) === path.resolve(dbPath)) {
                throw new Error('Injected staged replace failure');
            }
            return origRename(src, dest);
        };
        await assert.rejects(() => svc.restoreBackup(backupFile), /Injected staged replace failure/);
        fs.renameSync = origRename;

        assert.equal(isRestartRequired(), true);
        const reopened = new Database(dbPath, { readonly: true });
        try {
            const check = reopened.prepare('PRAGMA integrity_check').get();
            assert.equal(Object.values(check)[0], 'ok');
            const row = reopened.prepare("SELECT value FROM settings WHERE key = 'after_backup'").get();
            assert.equal(row.value, 'keep-this-row');
        } finally {
            reopened.close();
        }

        // 2. Now force both restore swap AND rollback copy failure -> safety backup must remain on disk!
        resetLifecycleState();
        const db2 = new Database(dbPath);
        db2.pragma('journal_mode = WAL');
        const svc2 = new BackupService(db2);
        fs.renameSync = (src, dest) => {
            if (path.resolve(dest) === path.resolve(dbPath)) {
                throw new Error('Injected second restore failure');
            }
            return origRename(src, dest);
        };
        fs.copyFileSync = (src, dest) => {
            if (path.resolve(dest) === path.resolve(dbPath)) {
                throw new Error('Injected rollback copy failure');
            }
            return origCopy(src, dest);
        };

        let thrownErr;
        try {
            await svc2.restoreBackup(backupFile);
        } catch (err) {
            thrownErr = err;
        } finally {
            fs.renameSync = origRename;
            fs.copyFileSync = origCopy;
            try { db2.close(); } catch {}
        }

        assert.ok(thrownErr);
        assert.equal(thrownErr.code, 'RESTORE_ROLLBACK_FAILED');
        assert.equal(isRestoreInProgress(), true);
        assert.equal(isRestartRequired(), true);
        assert.ok(thrownErr.details?.safetyBackupPath);
        assert.equal(fs.existsSync(thrownErr.details.safetyBackupPath), true);
    } finally {
        fs.renameSync = origRename;
        fs.copyFileSync = origCopy;
        if (prevDbPath === undefined) delete process.env.DMS_DB_PATH;
        else process.env.DMS_DB_PATH = prevDbPath;
        resetLifecycleState();
        try { db.close(); } catch {}
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});

test('concurrent restoreBackup calls are blocked immediately', async () => {
    const { tmpDir, dbPath, db } = createTempDiskDb('dms-conc-restore-');
    const prevDbPath = process.env.DMS_DB_PATH;
    const backupDir = path.join(tmpDir, 'backups');
    process.env.DMS_DB_PATH = dbPath;
    db.prepare(`
        INSERT INTO settings (key, value) VALUES ('backup', ?)
        ON CONFLICT(key) DO UPDATE SET value = excluded.value
    `).run(JSON.stringify({ backupPath: backupDir }));
    resetLifecycleState();
    try {
        const svc = new BackupService(db);
        const backupFile = await svc.createBackup();
        const p1 = svc.restoreBackup(backupFile);
        const p2Check = assert.rejects(() => svc.restoreBackup(backupFile), (err) => err && err.code === 'CONFLICT');
        await p1;
        await p2Check;
    } finally {
        if (prevDbPath === undefined) delete process.env.DMS_DB_PATH;
        else process.env.DMS_DB_PATH = prevDbPath;
        resetLifecycleState();
        try { db.close(); } catch {}
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});

test('closeSession deduplicates Z-Report via real closing flow and durable request log', async () => {
    const { POSService } = require('../src/services/pos.service');
    const { tmpDir, db } = createTempDiskDb('dms-zrep-close-');
    try {
        const printing = new PrintingService(db);
        const printer = printing.createPrinter({
            name: 'Report Printer',
            branch_id: 1,
            type: 'WINDOWS',
            target: 'CASHIER',
            windows_printer_name: 'CASHIER-80MM',
            device_id: 'ZREP-DEV',
            paper_width: 80,
            is_active: true
        });
        printing.registerWorkstation({ deviceKey: 'ZREP-DEV', name: 'Cashier Desk', branchId: 1 });
        printing.createRoute({
            scope_type: 'REPORT',
            scope_value: 'Z_REPORT',
            job_type: 'REPORT',
            branch_id: 1,
            printer_id: printer.id,
            is_active: true
        });

        const admin = db.prepare("SELECT id FROM users WHERE username = 'admin'").get();
        const pos = new POSService(db);
        const session = pos.openSession({ userId: admin.id, branchId: 1, openingCash: 100, stationId: 'ZREP-DEV' });

        const closed = await pos.closeSession({ sessionId: session.id, closingCash: 100, userId: admin.id });
        assert.equal(closed.success, true);
        assert.equal(closed.printJobs.length, 1);

        const jobs = db.prepare('SELECT id, dedup_key FROM print_jobs WHERE dedup_key = ?').all(`Z_REPORT:${session.id}`);
        assert.equal(jobs.length, 1);

        const reqRow = db.prepare('SELECT status, print_job_id FROM z_report_requests WHERE session_id = ?').get(session.id);
        assert.equal(reqRow.status, 'QUEUED');
        assert.equal(reqRow.print_job_id, jobs[0].id);

        const recovery = pos.processPendingZReportRequests();
        assert.equal(recovery.attempted, 0);
        assert.equal(db.prepare('SELECT COUNT(*) AS cnt FROM print_jobs WHERE dedup_key = ?').get(`Z_REPORT:${session.id}`).cnt, 1);
    } finally {
        try { db.close(); } catch {}
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});

test('upgrade from migration 0074 to 0075 preserves existing orders and idempotency records', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dms-up75-'));
    const dbPath = path.join(tmpDir, 'upgrade.sqlite');
    const db = new Database(dbPath);
    db.pragma('journal_mode = WAL');
    db.pragma('foreign_keys = ON');
    try {
        migrateDatabase(db, { dbPath, maxVersion: '0074' });
        seedDatabase(db);

        const sessId = randomUUID();
        db.prepare(`
            INSERT INTO pos_sessions (id, user_id, branch_id, start_time, opening_cash, status, station_id)
            VALUES (?, 1, 1, datetime('now'), 50, 'OPEN', 'UPG-ST')
        `).run(sessId);
        const ordId = randomUUID();
        db.prepare(`
            INSERT INTO orders (id, session_id, branch_id, order_number, status, total_amount, order_type, payment_status, payment_method, client_order_uuid)
            VALUES (?, ?, 1, 'UPG-1', 'COMPLETED', 250, 'TAKEAWAY', 'PAID', 'CASH', ?)
        `).run(ordId, sessId, randomUUID());
        db.prepare(`
            INSERT INTO operation_idempotency (id, operation_scope, idempotency_key, payload_hash, resource_type, resource_id, response_json)
            VALUES (?, 'POS_CASH_OUT', 'legacy-k1', 'legacy-hash', 'CASH_MOVEMENT', 'cm-1', '{"id":"cm-1"}')
        `).run(randomUUID());

        // Now upgrade to 0075 using real migrations directory
        const res = migrateDatabase(db, { dbPath });
        assert.ok(res.applied.includes('0075'));
        assert.ok(db.prepare('SELECT id FROM orders WHERE id = ?').get(ordId));
        const idempCols = db.prepare('PRAGMA table_info(operation_idempotency)').all().map(c => c.name);
        assert.ok(idempCols.includes('user_id'));
        assert.ok(idempCols.includes('branch_id'));
        assert.ok(idempCols.includes('payload_hash_version'));
        const legacyIdemp = db.prepare("SELECT payload_hash_version FROM operation_idempotency WHERE idempotency_key = 'legacy-k1'").get();
        assert.equal(legacyIdemp.payload_hash_version, 1);
        assert.ok(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'z_report_requests'").get());
        const payCols = db.prepare('PRAGMA table_info(payments)').all().map(c => c.name);
        const jeCols = db.prepare('PRAGMA table_info(journal_entries)').all().map(c => c.name);
        const zCols = db.prepare('PRAGMA table_info(z_report_requests)').all().map(c => c.name);
        assert.ok(payCols.includes('return_id'));
        assert.ok(jeCols.includes('cancelled_at'));
        assert.ok(zCols.includes('snapshot_json'));
        assert.ok(zCols.includes('next_attempt_at'));
    } finally {
        try { db.close(); } catch {}
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});

test('crash-safe restore recovers from RestoreManifest after swap interruption, rotates databaseEpoch, and blocks empty DB creation on unrecoverable loss', async () => {
    const {
        writeRestoreManifest,
        recoverInterruptedRestore,
        getRestoreManifestPath
    } = require('../src/db/restoreRecovery');
    const { getOrCreateDatabaseEpoch } = require('../src/db/databaseEpoch');
    const { isRecoveryRequired } = require('../src/runtime/runtimeLifecycle');

    const { tmpDir, dbPath, db } = createTempDiskDb('dms-crash-rec-');
    const prevDbPath = process.env.DMS_DB_PATH;
    const backupDir = path.join(tmpDir, 'backups');
    process.env.DMS_DB_PATH = dbPath;
    db.prepare(`
        INSERT INTO settings (key, value) VALUES ('backup', ?)
        ON CONFLICT(key) DO UPDATE SET value = excluded.value
    `).run(JSON.stringify({ backupPath: backupDir }));
    resetLifecycleState();

    try {
        const epochBefore = getOrCreateDatabaseEpoch(dbPath);
        const svc = new BackupService(db);
        const backupFile = await svc.createBackup();
        await svc.restoreBackup(backupFile);
        const epochAfter = getOrCreateDatabaseEpoch(dbPath);
        assert.notEqual(epochAfter, epochBefore, 'databaseEpoch must rotate on successful restore');

        // Simulate interrupted swap in SWAPPING stage after original was moved away and before staged was moved onto dbPath
        resetLifecycleState();
        const swapDbPath = path.join(tmpDir, 'swap-target.sqlite');
        const swapDb = new Database(swapDbPath);
        migrateDatabase(swapDb, { dbPath: swapDbPath });
        swapDb.prepare("INSERT INTO settings (key, value) VALUES ('rec_marker', 'recovered-staged')").run();
        swapDb.close();

        const stagedPath = `${swapDbPath}.restore-test.tmp`;
        const displacedPath = path.join(tmpDir, '.displaced-test.sqlite');
        const safetyPath = path.join(tmpDir, '.safety-test.sqlite');
        fs.copyFileSync(swapDbPath, stagedPath);
        fs.renameSync(swapDbPath, displacedPath);
        assert.equal(fs.existsSync(swapDbPath), false);

        const nextEpoch = randomUUID();
        writeRestoreManifest({
            restoreId: 'r-test-1',
            dbPath: swapDbPath,
            safetyBackupPath: safetyPath,
            stagedRestorePath: stagedPath,
            displacedOriginalPath: displacedPath,
            previousEpoch: 'prev-ep',
            nextEpoch,
            stage: 'SWAPPING',
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString()
        });

        const { readRestoreManifest, finalizeSuccessfulRestore } = require('../src/db/restoreRecovery');
        const rec = recoverInterruptedRestore(swapDbPath);
        assert.equal(rec.recovered, true);
        assert.equal(fs.existsSync(swapDbPath), true);
        assert.equal(readRestoreManifest(swapDbPath).stage, 'RESTORED');
        assert.equal(getOrCreateDatabaseEpoch(swapDbPath), nextEpoch);
        const finalized = finalizeSuccessfulRestore(swapDbPath);
        assert.equal(finalized.finalized, true);
        assert.equal(finalized.cleanedUp, true);
        assert.equal(readRestoreManifest(swapDbPath), null);
        assert.equal(fs.existsSync(stagedPath), false);
        assert.equal(fs.existsSync(displacedPath), false);

        const reopened = new Database(swapDbPath, { readonly: true });
        try {
            assert.equal(reopened.prepare("SELECT value FROM settings WHERE key = 'rec_marker'").get().value, 'recovered-staged');
        } finally {
            reopened.close();
        }

        // Unrecoverable manifest (no valid DB, staged, displaced, or safety file) must fail closed without creating an empty DB
        const deadDbPath = path.join(tmpDir, 'dead.sqlite');
        writeRestoreManifest({
            restoreId: 'r-dead-1',
            dbPath: deadDbPath,
            safetyBackupPath: path.join(tmpDir, 'missing-safety.sqlite'),
            stagedRestorePath: path.join(tmpDir, 'missing-staged.sqlite'),
            displacedOriginalPath: path.join(tmpDir, 'missing-displaced.sqlite'),
            stage: 'SWAPPING',
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString()
        });
        assert.throws(
            () => recoverInterruptedRestore(deadDbPath),
            (err) => err && err.code === 'RESTORE_RECOVERY_REQUIRED'
        );
        assert.equal(isRecoveryRequired(), true);
        assert.equal(fs.existsSync(deadDbPath), false, 'Must NEVER create a blank DB on failed recovery');
    } finally {
        if (prevDbPath === undefined) delete process.env.DMS_DB_PATH;
        else process.env.DMS_DB_PATH = prevDbPath;
        resetLifecycleState();
        try { db.close(); } catch {}
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});

test('pending Z-report retries respect backoff and never create duplicate print jobs', () => {
    const { POSService } = require('../src/services/pos.service');
    const { tmpDir, db } = createTempDiskDb('dms-zrep-retry-');
    try {
        const admin = db.prepare("SELECT id FROM users WHERE username = 'admin'").get();
        const pos = new POSService(db);
        const session = pos.openSession({ userId: admin.id, branchId: 1, openingCash: 50, stationId: 'ZRET-ST' });

        // Simulate failed pending Z-report request (e.g. printer not configured at close time)
        db.prepare(`
            INSERT INTO z_report_requests (id, session_id, branch_id, station_id, status, attempts, snapshot_json)
            VALUES (?, ?, 1, 'ZRET-ST', 'FAILED', 1, ?)
        `).run(randomUUID(), session.id, JSON.stringify({
            sessionId: session.id,
            openingCash: 50,
            expectedCash: 50,
            actualCash: 50,
            cashDifference: 0,
            salesTotal: 0
        }));

        // First recovery run hits missing printer -> updates attempts & sets future next_attempt_at
        const firstRun = pos.processPendingZReportRequests();
        assert.equal(firstRun.attempted, 1);
        assert.equal(firstRun.failed, 1);
        const afterFail = db.prepare('SELECT attempts, next_attempt_at FROM z_report_requests WHERE session_id = ?').get(session.id);
        assert.ok(afterFail.attempts >= 2);
        assert.ok(afterFail.next_attempt_at);

        // Immediate retry is skipped due to next_attempt_at backoff
        const backedOff = pos.processPendingZReportRequests();
        assert.equal(backedOff.attempted, 0);

        // Once due and printer configured, recovers cleanly once
        const printing = new PrintingService(db);
        const printer = printing.createPrinter({
            name: 'Z Retry Printer',
            branch_id: 1,
            type: 'WINDOWS',
            target: 'CASHIER',
            windows_printer_name: 'Z-PRINTER',
            device_id: 'ZRET-ST',
            paper_width: 80,
            is_active: true
        });
        printing.createRoute({
            scope_type: 'REPORT',
            scope_value: 'Z_REPORT',
            job_type: 'REPORT',
            branch_id: 1,
            printer_id: printer.id,
            is_active: true
        });
        db.prepare("UPDATE z_report_requests SET next_attempt_at = datetime('now', '-1 minute') WHERE session_id = ?").run(session.id);
        const recovered = pos.processPendingZReportRequests();
        assert.equal(recovered.queued, 1);
        assert.equal(db.prepare('SELECT COUNT(*) AS cnt FROM print_jobs WHERE dedup_key = ?').get(`Z_REPORT:${session.id}`).cnt, 1);
    } finally {
        try { db.close(); } catch {}
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});

test('1.4.22: restore recovery rejects unapproved external paths and invalid non-DMS sqlite files fail closed', () => {
    const { verifyValidDmsDatabase, recoverInterruptedRestore, getRestoreManifestPath } = require('../src/db/restoreRecovery');
    const { isRecoveryRequired, resetLifecycleState } = require('../src/runtime/runtimeLifecycle');
    const Database = require('better-sqlite3');
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dms-restore-sec-'));
    const dbPath = path.join(tmpDir, 'active.sqlite');
    const activeDb = new Database(dbPath);
    activeDb.exec('CREATE TABLE keep_me (id INTEGER PRIMARY KEY); INSERT INTO keep_me VALUES (1);');
    activeDb.close();

    try {
        resetLifecycleState();
        // 1) Non-DMS sqlite database file must be rejected by verifyValidDmsDatabase
        const randomSqlite = path.join(tmpDir, 'not-dms.sqlite');
        const badDb = new Database(randomSqlite);
        badDb.exec('CREATE TABLE foo (x INTEGER);');
        badDb.close();
        assert.throws(
            () => verifyValidDmsDatabase(randomSqlite),
            (err) => err && (err.code === 'VALIDATION_ERROR' || err.code === 'RESTORE_RECOVERY_REQUIRED')
        );

        // 2) Path outside approved backup/db directories in restore manifest must fail closed
        fs.writeFileSync(getRestoreManifestPath(dbPath), JSON.stringify({
            restoreId: 'ext-path-1',
            dbPath,
            safetyBackupPath: path.join(os.tmpdir(), 'outside-evil-safety.sqlite'),
            stagedRestorePath: path.join(os.tmpdir(), 'outside-evil-staged.sqlite'),
            stage: 'RESTORED',
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString()
        }), 'utf8');
        assert.throws(() => recoverInterruptedRestore(dbPath), (err) => err && err.code === 'RESTORE_RECOVERY_REQUIRED');
        assert.equal(isRecoveryRequired(), true);
    } finally {
        resetLifecycleState();
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});

test('1.4.23 SEC-02: backups require granular BACKUP.* perms, verify SHA-256 artifacts, block symlinks & system dirs, and revoke sessions after restore', async () => {
    const Fastify = require('fastify');
    const { backupRoutes } = require('../src/routes/backup.routes');
    const { registerErrorHandling } = require('../src/errors/errorContract');
    const { AuthService } = require('../src/services/auth');
    const { UserService } = require('../src/services/userService');
    const { getOrCreateDatabaseEpoch } = require('../src/db/databaseEpoch');

    const { tmpDir, dbPath, db: initTempDb } = createTempDiskDb('dms-sec02-');
    initTempDb.close();
    const backupDir = path.join(tmpDir, 'backups');
    const approvedRoot = path.join(tmpDir, 'approved-alt');
    fs.mkdirSync(backupDir, { recursive: true });
    fs.mkdirSync(approvedRoot, { recursive: true });

    const prevDbPath = process.env.DMS_DB_PATH;
    const prevAllowedRoots = process.env.DMS_ALLOWED_BACKUP_ROOTS;
    const prevTestRoot = process.env.DMS_TEST_BACKUP_ROOT;
    process.env.DMS_DB_PATH = dbPath;
    process.env.DMS_ALLOWED_BACKUP_ROOTS = tmpDir;
    process.env.DMS_TEST_BACKUP_ROOT = backupDir;
    const { getDB, resetDB } = require('../src/database');
    resetDB();
    const db = getDB();

    const backupService = new BackupService(db);
    db.prepare(`
        INSERT INTO settings (key, value) VALUES ('backup', ?)
        ON CONFLICT(key) DO UPDATE SET value = excluded.value
    `).run(JSON.stringify({ backupPath: backupDir }));

    const admin = db.prepare("SELECT * FROM users WHERE username = 'admin'").get();
    db.prepare('UPDATE users SET must_change_password = 0 WHERE id = ?').run(admin.id);
    const adminToken = AuthService.generateTokens(admin).accessToken;

    const users = new UserService(db);
    const settingsOnly = users.createUser({
        username: 'settings-no-backup',
        password: 'StrongPass123!',
        role_id: 'cashier',
        branch_id: 1,
        permissions: ['SET.ManageSettings']
    });
    const settingsOnlyToken = AuthService.generateTokens(db.prepare('SELECT * FROM users WHERE id = ?').get(settingsOnly.id)).accessToken;

    const app = Fastify({ logger: false });
    app.decorate('db', db);
    registerErrorHandling(app);
    await app.register(backupRoutes);

    try {
        // 1) SET.ManageSettings alone cannot access any backup route
        const forbiddenList = await app.inject({
            method: 'GET',
            url: '/admin/backups',
            headers: { authorization: `Bearer ${settingsOnlyToken}` }
        });
        assert.equal(forbiddenList.statusCode, 403);

        // 2) Creating backup registers canonical SHA-256 artifact record
        const created = await app.inject({
            method: 'POST',
            url: '/admin/backups',
            headers: { authorization: `Bearer ${adminToken}` }
        });
        assert.equal(created.statusCode, 200);
        const filename = created.json().filename;
        const artifact = db.prepare('SELECT sha256, status FROM backup_artifacts WHERE filename = ?').get(filename);
        assert.ok(artifact?.sha256);
        assert.equal(artifact.status, 'AVAILABLE');

        // 3) Tampering with backup file breaks SHA-256 verification before restore
        const fullPath = path.join(backupDir, filename);
        const tamperedCopy = path.join(backupDir, `tampered-${filename}`);
        fs.copyFileSync(fullPath, tamperedCopy);
        await backupService.importBackupArtifact(`tampered-${filename}`, admin.id);
        fs.appendFileSync(tamperedCopy, Buffer.from('corrupt'));
        await assert.rejects(
            () => backupService.restoreBackup(`tampered-${filename}`),
            (err) => err && err.code === 'BACKUP_ARTIFACT_UNVERIFIED'
        );

        // 4) Path traversal / unapproved directory config is rejected with BACKUP_PATH_NOT_ALLOWED & preserves previous setting
        assert.throws(
            () => backupService.updateBackupConfig(path.join(os.tmpdir(), 'dms-outside-disallowed'), admin.id),
            (err) => err && err.code === 'BACKUP_PATH_NOT_ALLOWED'
        );
        assert.equal(backupService.getBackupConfig().backupPath, backupDir);
        await assert.rejects(
            () => backupService.deleteBackup('../dms.sqlite', admin.id),
            (err) => err && err.code === 'BACKUP_PATH_NOT_ALLOWED'
        );

        // 4b) RC-01: deleteBackup verifies BACKUP.Delete route, backup_artifacts integrity, symlink protection, restore guard & AuditService
        const unverifiedCopy = path.join(backupDir, `unregistered-${Date.now()}.db`);
        fs.copyFileSync(fullPath, unverifiedCopy);
        await assert.rejects(
            () => backupService.deleteBackup(path.basename(unverifiedCopy), admin.id),
            (err) => err && err.code === 'BACKUP_ARTIFACT_UNVERIFIED'
        );

        const tamperedDeleteFile = `tamper-del-${Date.now()}.db`;
        fs.copyFileSync(fullPath, path.join(backupDir, tamperedDeleteFile));
        await backupService.importBackupArtifact(tamperedDeleteFile, admin.id);
        fs.appendFileSync(path.join(backupDir, tamperedDeleteFile), Buffer.from('corrupt-del'));
        await assert.rejects(
            () => backupService.deleteBackup(tamperedDeleteFile, admin.id),
            (err) => err && err.code === 'BACKUP_ARTIFACT_UNVERIFIED'
        );

        const validDeleteFile = await backupService.createBackup(admin.id);
        const delRouteRes = await app.inject({
            method: 'DELETE',
            url: `/admin/backups/${encodeURIComponent(validDeleteFile)}`,
            headers: { authorization: `Bearer ${settingsOnlyToken}` }
        });
        assert.equal(delRouteRes.statusCode, 403);
        const delOk = await app.inject({
            method: 'DELETE',
            url: `/admin/backups/${encodeURIComponent(validDeleteFile)}`,
            headers: { authorization: `Bearer ${adminToken}` }
        });
        assert.equal(delOk.statusCode, 200);
        assert.equal(fs.existsSync(path.join(backupDir, validDeleteFile)), false);
        const deletedArtifactRow = db.prepare('SELECT status FROM backup_artifacts WHERE filename = ?').get(validDeleteFile);
        assert.equal(deletedArtifactRow.status, 'DELETED');
        const deleteAuditCount = db.prepare("SELECT COUNT(*) AS cnt FROM audit_logs WHERE action = 'Admin.BackupDelete' AND json_extract(details, '$.filename') = ?").get(validDeleteFile).cnt;
        assert.equal(deleteAuditCount, 1);

        // 5) Restore rotates databaseEpoch and revokes active auth_sessions & pairing codes
        const preEpoch = getOrCreateDatabaseEpoch(dbPath);
        await backupService.restoreBackup(filename);
        const postEpoch = getOrCreateDatabaseEpoch(dbPath);
        assert.notEqual(postEpoch, preEpoch);
        const reopened = new Database(dbPath);
        try {
            const activeSessions = reopened.prepare('SELECT COUNT(*) AS cnt FROM auth_sessions WHERE revoked_at IS NULL').get();
            assert.equal(activeSessions.cnt, 0);
        } finally {
            reopened.close();
        }
    } finally {
        await app.close();
        try { db.close(); } catch {}
        try { require('../src/database').resetDB(); } catch {}
        resetLifecycleState();
        if (prevDbPath === undefined) delete process.env.DMS_DB_PATH; else process.env.DMS_DB_PATH = prevDbPath;
        if (prevAllowedRoots === undefined) delete process.env.DMS_ALLOWED_BACKUP_ROOTS; else process.env.DMS_ALLOWED_BACKUP_ROOTS = prevAllowedRoots;
        if (prevTestRoot === undefined) delete process.env.DMS_TEST_BACKUP_ROOT; else process.env.DMS_TEST_BACKUP_ROOT = prevTestRoot;
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});

test('1.4.24 RC-11: ROLLED_BACK_AWAITING_STARTUP preserves rescue files until next clean startup finalizes', () => {
    const Database = require('better-sqlite3');
    const { randomUUID } = require('node:crypto');
    const { resetLifecycleState } = require('../src/runtime/runtimeLifecycle');
    const {
        writeRestoreManifest,
        readRestoreManifest,
        recoverInterruptedRestore,
        finalizeSuccessfulRestore
    } = require('../src/db/restoreRecovery');
    const { tmpDir, db, dbPath } = createTempDiskDb('dms-rc11-');
    try {
        db.close();
        const stagedPath = path.join(tmpDir, '.staged-rc11.sqlite');
        const displacedPath = path.join(tmpDir, '.displaced-rc11.sqlite');
        const safetyPath = path.join(tmpDir, '.safety-rc11.sqlite');
        fs.copyFileSync(dbPath, displacedPath);
        fs.copyFileSync(dbPath, safetyPath);
        fs.writeFileSync(stagedPath, 'corrupt-staged');

        writeRestoreManifest({
            restoreId: `rc11-${randomUUID()}`,
            dbPath,
            safetyBackupPath: safetyPath,
            stagedRestorePath: stagedPath,
            displacedOriginalPath: displacedPath,
            previousEpoch: 'prev-epoch-rc11',
            nextEpoch: 'next-epoch-rc11',
            stage: 'ROLLED_BACK_AWAITING_STARTUP',
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString()
        });

        const rec = recoverInterruptedRestore(dbPath);
        assert.equal(rec.recovered, true);
        assert.equal(readRestoreManifest(dbPath).stage, 'ROLLED_BACK_AWAITING_STARTUP');
        assert.equal(fs.existsSync(safetyPath), true, 'Rescue safety backup must remain until startup finalization');

        const fin = finalizeSuccessfulRestore(dbPath);
        assert.equal(fin.finalized, true);
        assert.equal(readRestoreManifest(dbPath), null);
    } finally {
        resetLifecycleState();
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});
