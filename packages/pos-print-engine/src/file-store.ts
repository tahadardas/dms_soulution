/**
 * POS Print Engine - Local Persistent Job Store
 * Manages Print Jobs and Idempotency Keys locally to prevent duplicate printing
 */

import fs from 'fs';
import path from 'path';
import os from 'os';
import { IPrintJobStore, PrintJob, PrintJobState, PrintAudit } from './types';

interface StorageSchema {
    jobs: Record<string, PrintJob>;
    idempotencyIndex: Record<string, string>; // idempotencyKey -> jobId
    audits: PrintAudit[];
}

export class FilePrintJobStore implements IPrintJobStore {
    private filePath: string;
    private memoryCache: StorageSchema = {
        jobs: {},
        idempotencyIndex: {},
        audits: []
    };
    private isLoaded = false;

    constructor(customPath?: string) {
        if (customPath) {
            this.filePath = customPath;
        } else {
            const dataDir = process.env.APPDATA
                ? path.join(process.env.APPDATA, 'dms-solution')
                : path.join(os.homedir(), '.dms-solution');
            if (!fs.existsSync(dataDir)) {
                try {
                    fs.mkdirSync(dataDir, { recursive: true });
                } catch {
                    // Ignore directory creation error
                }
            }
            this.filePath = path.join(dataDir, 'print_jobs_store.json');
        }
    }

    private async ensureLoaded(): Promise<void> {
        if (this.isLoaded) return;
        try {
            if (fs.existsSync(this.filePath)) {
                const raw = await fs.promises.readFile(this.filePath, 'utf-8');
                const parsed = JSON.parse(raw);
                this.memoryCache = {
                    jobs: parsed.jobs || {},
                    idempotencyIndex: parsed.idempotencyIndex || {},
                    audits: parsed.audits || []
                };
            }
        } catch (err) {
            console.error(`[FilePrintJobStore] Failed reading store from ${this.filePath}:`, err);
        } finally {
            this.isLoaded = true;
        }
    }

    private async flush(): Promise<void> {
        try {
            const dir = path.dirname(this.filePath);
            if (!fs.existsSync(dir)) {
                await fs.promises.mkdir(dir, { recursive: true });
            }
            const tmpPath = `${this.filePath}.tmp.${Date.now()}`;
            await fs.promises.writeFile(tmpPath, JSON.stringify(this.memoryCache, null, 2), 'utf-8');
            await fs.promises.rename(tmpPath, this.filePath);
        } catch (err) {
            console.error(`[FilePrintJobStore] Failed flushing store to ${this.filePath}:`, err);
        }
    }

    async saveJob(job: PrintJob): Promise<void> {
        await this.ensureLoaded();
        this.memoryCache.jobs[job.id] = { ...job };
        this.memoryCache.idempotencyIndex[job.idempotencyKey] = job.id;
        await this.flush();
    }

    async getJobByIdempotencyKey(key: string): Promise<PrintJob | null> {
        await this.ensureLoaded();
        const jobId = this.memoryCache.idempotencyIndex[key];
        if (!jobId) return null;
        const job = this.memoryCache.jobs[jobId];
        return job ? { ...job } : null;
    }

    async getJobById(id: string): Promise<PrintJob | null> {
        await this.ensureLoaded();
        const job = this.memoryCache.jobs[id];
        return job ? { ...job } : null;
    }

    async updateJobState(id: string, state: PrintJobState, error?: string): Promise<void> {
        await this.ensureLoaded();
        const job = this.memoryCache.jobs[id];
        if (!job) {
            throw new Error(`PrintJob with id '${id}' not found`);
        }
        job.jobState = state;
        job.updatedAt = new Date().toISOString();
        if (error !== undefined) {
            job.lastError = error;
        }
        await this.flush();
    }

    async incrementAttempts(id: string): Promise<number> {
        await this.ensureLoaded();
        const job = this.memoryCache.jobs[id];
        if (!job) {
            throw new Error(`PrintJob with id '${id}' not found`);
        }
        job.attempts = (job.attempts || 0) + 1;
        job.updatedAt = new Date().toISOString();
        await this.flush();
        return job.attempts;
    }

    async recordAudit(audit: PrintAudit): Promise<void> {
        await this.ensureLoaded();
        this.memoryCache.audits.push({ ...audit });
        await this.flush();
    }

    async listPendingJobs(printerId?: string): Promise<PrintJob[]> {
        await this.ensureLoaded();
        const pendingStates: PrintJobState[] = ['queued', 'rendering'];
        return Object.values(this.memoryCache.jobs).filter(j =>
            pendingStates.includes(j.jobState) && (!printerId || j.printerId === printerId)
        );
    }
}
