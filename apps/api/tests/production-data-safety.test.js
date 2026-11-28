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

        // 1. Force staged replace failure -> rollback succeeds and restores 'after_backup' row cleanly.
        fs.renameSync = () => {
            throw new Error('Injected staged replace failure');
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

        // 2. Now force both restore AND rollback copy failure -> safety backup must remain on disk!
        resetLifecycleState();
        const db2 = new Database(dbPath);
        db2.pragma('journal_mode = WAL');
        const svc2 = new BackupService(db2);
        fs.renameSync = () => {
            throw new Error('Injected second restore failure');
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
    } finally {
        try { db.close(); } catch {}
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});
