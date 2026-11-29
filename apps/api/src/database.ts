import { Database as DatabaseType } from 'better-sqlite3';
import { getDatabaseInstance, openDatabase, resetDatabaseInstance, resolveDbPath } from './db/connection';
import { migrateDatabase } from './db/migrate';
import { seedDatabase } from './db/seed';
import { getOrCreateDatabaseEpoch } from './db/databaseEpoch';
import { recoverInterruptedRestore, removeRestoreManifest, writeRestoreManifest, readRestoreManifest } from './db/restoreRecovery';

const recordApplicationRelease = (db: DatabaseType): void => {
    const version = process.env.DMS_APP_VERSION?.trim();
    if (!version) return;
    db.prepare(`
        INSERT INTO application_releases (version, first_started_at, last_started_at)
        VALUES (?, datetime('now'), datetime('now'))
        ON CONFLICT(version) DO UPDATE SET last_started_at = datetime('now')
    `).run(version);
};

export const initDB = (): DatabaseType => {
    const dbPath = resolveDbPath();
    recoverInterruptedRestore(dbPath);
    const pendingManifest = dbPath !== ':memory:' ? readRestoreManifest(dbPath) : null;
    const db = openDatabase(dbPath);
    migrateDatabase(db, { dbPath });
    seedDatabase(db);
    getOrCreateDatabaseEpoch(dbPath);
    if (pendingManifest && pendingManifest.stage === 'RESTORED') {
        writeRestoreManifest({ ...pendingManifest, stage: 'COMPLETED' });
        removeRestoreManifest(dbPath);
    }
    // SQLite 3.46+ bounds the ANALYZE work performed by optimize. The 0x10002
    // startup mask also considers tables not queried by this fresh connection,
    // keeping planner statistics current after additive application upgrades.
    db.pragma('optimize = 0x10002');
    recordApplicationRelease(db);
    return db;
};

export const getDB = (): DatabaseType => {
    return getDatabaseInstance(initDB);
};

export const resetDB = (): void => {
    resetDatabaseInstance();
};
