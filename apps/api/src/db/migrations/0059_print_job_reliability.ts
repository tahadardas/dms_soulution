import type { Database } from 'better-sqlite3';
import { ensureColumn } from '../introspect';
import type { Migration } from '../migrate';

export const migration: Migration = {
    version: '0059',
    name: 'print_job_reliability',
    up(db: Database): void {
        // Distinguish "claimed but never sent to Windows" (LOCKED, fast auto-recovery)
        // from "sent to the Windows spooler, server confirmation pending" (PRINTING,
        // reconciled by a human, never blindly reprinted). Purely additive: no job,
        // history, template, or route row is modified or deleted.
        ensureColumn(db, 'print_jobs', 'spooler_accepted_at', 'TEXT');

        db.exec(`
            CREATE TABLE IF NOT EXISTS print_job_attempts (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                job_id TEXT NOT NULL,
                device_key TEXT,
                outcome TEXT NOT NULL,
                error_message TEXT,
                created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                FOREIGN KEY(job_id) REFERENCES print_jobs(id)
            );

            CREATE INDEX IF NOT EXISTS idx_print_job_attempts_job ON print_job_attempts(job_id, created_at);
        `);
    }
};

export default migration;
