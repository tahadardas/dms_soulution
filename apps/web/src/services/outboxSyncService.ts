import { outboxStore, OutboxEntry } from './outboxStore';
import { apiFetch } from '../lib/api';
import { getDefaultApiBaseUrl } from '../config/apiConfig';

const SYNC_INTERVAL_MS = 30000;
const MAX_RETRIES = 5;

let syncTimer: ReturnType<typeof setInterval> | null = null;
let onSyncCallbacks: Array<(count: number) => void> = [];

export function onPendingCountChanged(cb: (count: number) => void): () => void {
    onSyncCallbacks.push(cb);
    return () => {
        onSyncCallbacks = onSyncCallbacks.filter(fn => fn !== cb);
    };
}

function notify(count: number): void {
    for (const cb of onSyncCallbacks) cb(count);
}

async function emitPendingCount(): Promise<void> {
    notify(await outboxStore.count('pending'));
}

export function generateClientOrderUuid(): string {
    return crypto.randomUUID();
}

export async function saveOrderOffline(orderData: Record<string, unknown>, clientOrderUuid: string): Promise<void> {
    const entry: OutboxEntry = {
        id: clientOrderUuid,
        clientOrderUuid,
        data: orderData,
        status: 'pending',
        createdAt: new Date().toISOString(),
        attemptCount: 0
    };
    await outboxStore.add(entry);
    await emitPendingCount();
}

function getAccessToken(): string | null {
    try {
        const stored = localStorage.getItem('dms-auth');
        if (!stored) return null;
        return JSON.parse(stored).accessToken || null;
    } catch {
        return null;
    }
}

export async function syncPendingOrders(): Promise<void> {
    const pending = await outboxStore.getAll('pending');
    if (pending.length === 0) return;

    const token = getAccessToken();
    if (!token) return;

    const baseUrl = getDefaultApiBaseUrl();
    for (const entry of pending) {
        await outboxStore.update(entry.id, { status: 'syncing' });
        try {
            await apiFetch(baseUrl, '/pos/orders', {
                method: 'POST',
                body: JSON.stringify(entry.data),
                headers: { 'Content-Type': 'application/json' }
            }, token);
            await outboxStore.remove(entry.id);
        } catch (err: unknown) {
            const errObj = err as { status?: number; name?: string };
            if (errObj?.status === 401) {
                await outboxStore.update(entry.id, {
                    status: 'pending',
                    error: 'انتهت صلاحية الجلسة. يرجى إعادة تسجيل الدخول.',
                    lastAttemptAt: new Date().toISOString(),
                    attemptCount: entry.attemptCount + 1
                });
                continue;
            }
            const errorMessage = err instanceof Error ? err.message : String(err);
            const newAttempts = entry.attemptCount + 1;
            if (newAttempts >= MAX_RETRIES) {
                await outboxStore.update(entry.id, {
                    status: 'failed',
                    error: errorMessage,
                    lastAttemptAt: new Date().toISOString(),
                    attemptCount: newAttempts
                });
            } else {
                await outboxStore.update(entry.id, {
                    status: 'pending',
                    error: errorMessage,
                    lastAttemptAt: new Date().toISOString(),
                    attemptCount: newAttempts
                });
            }
        }
    }
    await emitPendingCount();
}

export function startSyncScheduler(): void {
    if (syncTimer) return;
    syncTimer = setInterval(syncPendingOrders, SYNC_INTERVAL_MS);
    window.addEventListener('online', syncPendingOrders);
}

export function stopSyncScheduler(): void {
    if (syncTimer) {
        clearInterval(syncTimer);
        syncTimer = null;
    }
    window.removeEventListener('online', syncPendingOrders);
}

export async function getPendingCount(): Promise<number> {
    return outboxStore.count('pending');
}

export async function getFailedOrders(): Promise<OutboxEntry[]> {
    return outboxStore.getAll('failed');
}

export async function clearFailedOrders(): Promise<void> {
    const failed = await outboxStore.getAll('failed');
    for (const entry of failed) {
        await outboxStore.remove(entry.id);
    }
    await emitPendingCount();
}
