/**
 * POS Print Engine - Local Persistent Job Store
 * Manages Print Jobs and Idempotency Keys locally to prevent duplicate printing
 */

import fs from 'fs';
import path from 'path';
import os from 'os';
import crypto from 'crypto';
import { IPrintJobStore, PrintJob, PrintJobState, PrintAudit } from './types';

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

const assertSafeDictionaryKey = (key: string, label: string): string => {
    if (!key || FORBIDDEN_KEYS.has(key)) {
        throw new Error(`Invalid ${label}: '${key}'`);
    }
    return key;
};

const toNullProtoRecord = <T>(source?: Record<string, T> | null): Record<string, T> => {
    const target: Record<string, T> = Object.create(null);
    if (!source || typeof source !== 'object') {
        return target;
    }
    for (const [k, v] of Object.entries(source)) {
        if (!FORBIDDEN_KEYS.has(k)) {
            target[k] = v;
        }
    }
    return target;
};

interface StorageSchema {
    jobs: Record<string, PrintJob>;
    idempotencyIndex: Record<string, string>; // idempotencyKey -> jobId
    audits: PrintAudit[];
}

export class FilePrintJobStore implements IPrintJobStore {
    private filePath: string;
    private memoryCache: StorageSchema = {
        jobs: Object.create(null),
        idempotencyIndex: Object.create(null),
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
                    jobs: toNullProtoRecord(parsed.jobs),
                    idempotencyIndex: toNullProtoRecord(parsed.idempotencyIndex),
                    audits: Array.isArray(parsed.audits) ? parsed.audits : []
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
            const tmpPath = `${this.filePath}.tmp.${process.pid}.${crypto.randomUUID()}`;
            await fs.promises.writeFile(tmpPath, JSON.stringify(this.memoryCache, null, 2), 'utf-8');
            await fs.promises.rename(tmpPath, this.filePath);
        } catch (err) {
            console.error(`[FilePrintJobStore] Failed flushing store to ${this.filePath}:`, err);
        }
    }

    async saveJob(job: PrintJob): Promise<void> {
        const safeId = assertSafeDictionaryKey(job.id, 'job id');
        const safeIdempotencyKey = assertSafeDictionaryKey(job.idempotencyKey, 'idempotency key');
        await this.ensureLoaded();
        this.memoryCache.jobs[safeId] = { ...job };
        this.memoryCache.idempotencyIndex[safeIdempotencyKey] = safeId;
        await this.flush();
    }

    async getJobByIdempotencyKey(key: string): Promise<PrintJob | null> {
        if (!key || FORBIDDEN_KEYS.has(key)) return null;
        await this.ensureLoaded();
        const jobId = Object.hasOwn(this.memoryCache.idempotencyIndex, key)
            ? this.memoryCache.idempotencyIndex[key]
            : undefined;
        if (!jobId || FORBIDDEN_KEYS.has(jobId)) return null;
        const job = Object.hasOwn(this.memoryCache.jobs, jobId)
            ? this.memoryCache.jobs[jobId]
            : undefined;
        return job ? { ...job } : null;
    }

    async getJobById(id: string): Promise<PrintJob | null> {
        if (!id || FORBIDDEN_KEYS.has(id)) return null;
        await this.ensureLoaded();
        const job = Object.hasOwn(this.memoryCache.jobs, id)
            ? this.memoryCache.jobs[id]
            : undefined;
        return job ? { ...job } : null;
    }

    async updateJobState(id: string, state: PrintJobState, error?: string): Promise<void> {
        const safeId = assertSafeDictionaryKey(id, 'job id');
        await this.ensureLoaded();
        const job = Object.hasOwn(this.memoryCache.jobs, safeId)
            ? this.memoryCache.jobs[safeId]
            : undefined;
        if (!job) {
            throw new Error(`PrintJob with id '${safeId}' not found`);
        }
        job.jobState = state;
        job.updatedAt = new Date().toISOString();
        if (error !== undefined) {
            job.lastError = error;
        }
        await this.flush();
    }

    async incrementAttempts(id: string): Promise<number> {
        const safeId = assertSafeDictionaryKey(id, 'job id');
        await this.ensureLoaded();
        const job = Object.hasOwn(this.memoryCache.jobs, safeId)
            ? this.memoryCache.jobs[safeId]
            : undefined;
        if (!job) {
            throw new Error(`PrintJob with id '${safeId}' not found`);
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
