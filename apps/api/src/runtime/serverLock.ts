import fs from 'fs';
import path from 'path';

export type ServerLock = { path: string; release: () => void };

const processIsAlive = (pid: number): boolean => {
    if (!Number.isInteger(pid) || pid <= 0) return false;
    try {
        process.kill(pid, 0);
        return true;
    } catch {
        return false;
    }
};

export const acquireServerLock = (dbPath: string): ServerLock | null => {
    if (!dbPath || dbPath === ':memory:') return null;
    const lockPath = `${path.resolve(dbPath)}.server.lock`;
    fs.mkdirSync(path.dirname(lockPath), { recursive: true });

    const attempt = (): number => fs.openSync(lockPath, 'wx', 0o600);
    let descriptor: number;
    try {
        descriptor = attempt();
    } catch (error: any) {
        if (error?.code !== 'EEXIST') throw error;
        let existingPid = 0;
        try {
            const existing = JSON.parse(fs.readFileSync(lockPath, 'utf8')) as { pid?: number };
            existingPid = Number(existing.pid || 0);
        } catch {
            existingPid = 0;
        }
        if (processIsAlive(existingPid)) {
            throw new Error(`DMS database is already owned by server process ${existingPid}.`);
        }
        fs.rmSync(lockPath, { force: true });
        descriptor = attempt();
    }

    fs.writeFileSync(descriptor, JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() }), 'utf8');
    let released = false;
    return {
        path: lockPath,
        release: () => {
            if (released) return;
            released = true;
            try { fs.closeSync(descriptor); } catch { /* already closed */ }
            try {
                const current = JSON.parse(fs.readFileSync(lockPath, 'utf8')) as { pid?: number };
                if (Number(current.pid) === process.pid) fs.rmSync(lockPath, { force: true });
            } catch { /* never mask shutdown */ }
        }
    };
};

