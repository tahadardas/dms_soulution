/**
 * POS Print Engine - Commercial SQLite Print Job Store
 * Implements transaction-safe idempotency tracking and audit logging in SQLite
 */

import { IPrintJobStore, PrintJob, PrintJobState, PrintAudit } from './types';

export class SqlitePrintJobStore implements IPrintJobStore {
    private db: any;

    constructor(dbInstance: any) {
        this.db = dbInstance;
        this.initSchema();
    }

    private initSchema(): void {
        this.db.exec(`
            CREATE TABLE IF NOT EXISTS print_jobs (
                id TEXT PRIMARY KEY,
                idempotency_key TEXT NOT NULL UNIQUE,
                document_id TEXT NOT NULL,
                printer_id TEXT NOT NULL,
                job_type TEXT NOT NULL,
                job_state TEXT NOT NULL,
                payload_json TEXT NOT NULL,
                attempts INTEGER NOT NULL DEFAULT 0,
                last_error TEXT,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_print_jobs_printer_state ON print_jobs(printer_id, job_state);

            CREATE TABLE IF NOT EXISTS print_audit (
                id TEXT PRIMARY KEY,
                print_job_id TEXT NOT NULL,
                actor_id TEXT,
                action TEXT NOT NULL,
                reason TEXT,
                created_at TEXT NOT NULL
            );
        `);
    }

    async saveJob(job: PrintJob): Promise<void> {
        const stmt = this.db.prepare(`
            INSERT INTO print_jobs (
                id, idempotency_key, document_id, printer_id, job_type, job_state,
                payload_json, attempts, last_error, created_at, updated_at
            ) VALUES (
                @id, @idempotencyKey, @documentId, @printerId, @jobType, @jobState,
                @payloadJson, @attempts, @lastError, @createdAt, @updatedAt
            )
            ON CONFLICT(idempotency_key) DO UPDATE SET
                job_state = excluded.job_state,
                attempts = excluded.attempts,
                last_error = excluded.last_error,
                updated_at = excluded.updated_at
        `);

        stmt.run({
            id: job.id,
            idempotencyKey: job.idempotencyKey,
            documentId: job.documentId,
            printerId: job.printerId,
            jobType: job.jobType,
            jobState: job.jobState,
            payloadJson: JSON.stringify(job.payload),
            attempts: job.attempts || 0,
            lastError: job.lastError || null,
            createdAt: job.createdAt,
            updatedAt: job.updatedAt
        });
    }

    async getJobByIdempotencyKey(key: string): Promise<PrintJob | null> {
        const row = this.db.prepare(`SELECT * FROM print_jobs WHERE idempotency_key = ?`).get(key);
        if (!row) return null;
        return this.mapRow(row);
    }

    async getJobById(id: string): Promise<PrintJob | null> {
        const row = this.db.prepare(`SELECT * FROM print_jobs WHERE id = ?`).get(id);
        if (!row) return null;
        return this.mapRow(row);
    }

    async updateJobState(id: string, state: PrintJobState, error?: string): Promise<void> {
        const now = new Date().toISOString();
        if (error !== undefined) {
            this.db.prepare(`
                UPDATE print_jobs
                SET job_state = ?, last_error = ?, updated_at = ?
                WHERE id = ?
            `).run(state, error, now, id);
        } else {
            this.db.prepare(`
                UPDATE print_jobs
                SET job_state = ?, updated_at = ?
                WHERE id = ?
            `).run(state, now, id);
        }
    }

    async incrementAttempts(id: string): Promise<number> {
        const now = new Date().toISOString();
        this.db.prepare(`
            UPDATE print_jobs
            SET attempts = attempts + 1, updated_at = ?
            WHERE id = ?
        `).run(now, id);

        const row = this.db.prepare(`SELECT attempts FROM print_jobs WHERE id = ?`).get(id);
        return row ? row.attempts : 1;
    }

    async recordAudit(audit: PrintAudit): Promise<void> {
        this.db.prepare(`
            INSERT INTO print_audit (id, print_job_id, actor_id, action, reason, created_at)
            VALUES (?, ?, ?, ?, ?, ?)
        `).run(
            audit.id,
            audit.printJobId,
            audit.actorId || null,
            audit.action,
            audit.reason || null,
            audit.createdAt
        );
    }

    async listPendingJobs(printerId?: string): Promise<PrintJob[]> {
        let rows: any[];
        if (printerId) {
            rows = this.db.prepare(`
                SELECT * FROM print_jobs
                WHERE job_state IN ('queued', 'rendering') AND printer_id = ?
                ORDER BY created_at ASC
            `).all(printerId);
        } else {
            rows = this.db.prepare(`
                SELECT * FROM print_jobs
                WHERE job_state IN ('queued', 'rendering')
                ORDER BY created_at ASC
            `).all();
        }
        return rows.map(r => this.mapRow(r));
    }

    private mapRow(row: any): PrintJob {
        return {
            id: row.id,
            idempotencyKey: row.idempotency_key,
            documentId: row.document_id,
            printerId: row.printer_id,
            jobType: row.job_type as any,
            jobState: row.job_state as any,
            payload: JSON.parse(row.payload_json),
            attempts: row.attempts,
            lastError: row.last_error || undefined,
            createdAt: row.created_at,
            updatedAt: row.updated_at
        };
    }
}
