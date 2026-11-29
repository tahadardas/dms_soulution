import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import type { Database } from 'better-sqlite3';
import { AppError } from '../errors/errorContract';
import { resolveDbPath } from './connection';

interface EpochPayload {
    databaseEpoch: string;
    updatedAt: string;
}

const memoryEpochs = new Map<string, string>();

export const DATABASE_EPOCH_HEADER = 'X-DMS-Database-Epoch';
export const INSTALLATION_ID_HEADER = 'X-DMS-Installation-Id';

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

export function assertOperationDatabaseEpoch(
    suppliedEpoch: string | undefined,
    currentEpoch: string
): void {
    const normalized = typeof suppliedEpoch === 'string' ? suppliedEpoch.trim() : '';
    if (!normalized || normalized === 'unknown') {
        throw new AppError('DATABASE_EPOCH_UNVERIFIED', 409);
    }
    if (normalized !== currentEpoch) {
        throw new AppError('DATABASE_EPOCH_MISMATCH', 409, {
            expectedEpoch: currentEpoch,
            suppliedEpoch: normalized
        });
    }
}

export function isProtectedFinancialMutationRoute(method: string, url: string): boolean {
    if (String(method || '').toUpperCase() !== 'POST') {
        return false;
    }
    const rawPath = String(url || '').split('?')[0];
    const normalizedPath = rawPath.replace(/^\/api(?=\/|$)/, '') || '/';
    return (
        normalizedPath === '/pos/orders'
        || /^\/pos\/orders\/[^/]+\/add-items$/.test(normalizedPath)
        || /^\/pos\/orders\/[^/]+\/settle$/.test(normalizedPath)
        || /^\/pos\/orders\/[^/]+\/collect-delivery$/.test(normalizedPath)
        || /^\/pos\/orders\/[^/]+\/void$/.test(normalizedPath)
        || normalizedPath === '/pos/returns'
        || normalizedPath === '/pos/cash-in'
        || normalizedPath === '/pos/cash-out'
        || normalizedPath === '/inventory/movements'
        || normalizedPath === '/inventory/adjustments'
        || normalizedPath === '/inventory/transfers'
    );
}

function readSingleHeader(headers: Record<string, string | string[] | undefined>, key: string): string | undefined {
    const direct = headers[key] ?? headers[key.toLowerCase()];
    if (Array.isArray(direct)) return direct[0]?.trim();
    return typeof direct === 'string' ? direct.trim() : undefined;
}

export function assertFinancialRequestIdentity(
    headers: Record<string, string | string[] | undefined>,
    db: Database,
    dbPath = resolveDbPath()
): void {
    const suppliedEpoch = readSingleHeader(headers, DATABASE_EPOCH_HEADER);
    const currentEpoch = getOrCreateDatabaseEpoch(dbPath);
    assertOperationDatabaseEpoch(suppliedEpoch, currentEpoch);

    const suppliedInst = readSingleHeader(headers, INSTALLATION_ID_HEADER);
    if (!suppliedInst || suppliedInst === 'local') {
        throw new AppError('DATABASE_EPOCH_UNVERIFIED', 409, {
            reason: 'installation_id_required'
        });
    }
    const row = db.prepare(
        'SELECT installation_id FROM server_identity WHERE singleton_id = 1'
    ).get() as { installation_id?: string } | undefined;
    const currentInst = row?.installation_id;
    if (currentInst && suppliedInst !== currentInst) {
        throw new AppError('DATABASE_EPOCH_MISMATCH', 409, {
            reason: 'installation_id_mismatch'
        });
    }
}
