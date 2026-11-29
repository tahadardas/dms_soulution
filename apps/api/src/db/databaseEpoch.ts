import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { resolveDbPath } from './connection';

interface EpochPayload {
    databaseEpoch: string;
    updatedAt: string;
}

const memoryEpochs = new Map<string, string>();

export function getDatabaseEpochPath(dbPath = resolveDbPath()): string | null {
    if (!dbPath || dbPath === ':memory:') return null;
    return `${dbPath}.epoch.json`;
}

function writeJsonAtomicSync(targetPath: string, data: unknown): void {
    fs.mkdirSync(path.dirname(targetPath), { recursive: true });
    const tempPath = `${targetPath}.${process.pid}.${crypto.randomUUID()}.tmp`;
    const serialized = JSON.stringify(data, null, 2);
    const fd = fs.openSync(tempPath, 'w', 0o600);
    try {
        fs.writeFileSync(fd, serialized, 'utf8');
        fs.fsyncSync(fd);
    } finally {
        fs.closeSync(fd);
    }
    fs.renameSync(tempPath, targetPath);
}

export function getOrCreateDatabaseEpoch(dbPath = resolveDbPath()): string {
    const epochPath = getDatabaseEpochPath(dbPath);
    if (!epochPath) {
        const existing = memoryEpochs.get(':memory:');
        if (existing) return existing;
        const created = crypto.randomUUID();
        memoryEpochs.set(':memory:', created);
        return created;
    }

    if (fs.existsSync(epochPath)) {
        try {
            const parsed = JSON.parse(fs.readFileSync(epochPath, 'utf8')) as Partial<EpochPayload>;
            if (typeof parsed.databaseEpoch === 'string' && parsed.databaseEpoch.trim().length > 0) {
                return parsed.databaseEpoch.trim();
            }
        } catch {
            // Fall through to re-generate missing/corrupt epoch metadata cleanly once
        }
    }

    const nextEpoch = crypto.randomUUID();
    writeJsonAtomicSync(epochPath, {
        databaseEpoch: nextEpoch,
        updatedAt: new Date().toISOString()
    } satisfies EpochPayload);
    return nextEpoch;
}

export function setDatabaseEpoch(dbPath = resolveDbPath(), epoch: string): string {
    const normalized = String(epoch || '').trim();
    if (!normalized) {
        throw new Error('databaseEpoch must not be empty');
    }
    const epochPath = getDatabaseEpochPath(dbPath);
    if (!epochPath) {
        memoryEpochs.set(':memory:', normalized);
        return normalized;
    }
    writeJsonAtomicSync(epochPath, {
        databaseEpoch: normalized,
        updatedAt: new Date().toISOString()
    } satisfies EpochPayload);
    return normalized;
}

export function rotateDatabaseEpoch(dbPath = resolveDbPath()): string {
    const nextEpoch = crypto.randomUUID();
    return setDatabaseEpoch(dbPath, nextEpoch);
}
