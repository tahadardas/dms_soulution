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
