import { outboxStore, OutboxEntry } from './outboxStore';
import { apiFetch } from '../lib/api';
import { getDefaultApiBaseUrl } from '../config/apiConfig';
import { readAuthSession } from '../lib/authSessionStorage';

const SYNC_INTERVAL_MS = 30000;
const MAX_RETRIES = 5;

let configuredApiBaseUrl: string | null = null;

export function setOutboxSyncBaseUrl(url: string | null): void {
    configuredApiBaseUrl = url;
}

export function resolveActiveApiBaseUrl(): string {
    if (configuredApiBaseUrl && configuredApiBaseUrl.trim()) {
        return configuredApiBaseUrl.trim();
    }
    try {
        const stored = typeof localStorage !== 'undefined' ? localStorage.getItem('dms-app-config') : null;
        if (stored) {
            const parsed = JSON.parse(stored);
            if (parsed.apiUrl && typeof parsed.apiUrl === 'string' && parsed.apiUrl.trim()) {
                return parsed.apiUrl.trim();
            }
        }
    } catch {
        // Fall back to default
    }
    return getDefaultApiBaseUrl();
}

let syncTimer: ReturnType<typeof setInterval> | null = null;
let syncInFlight: Promise<void> | null = null;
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
        attemptCount: 0,
        kind: 'order'
    };
    await outboxStore.add(entry);
    await emitPendingCount();
}

export async function saveAddItemsOffline(
    orderId: string,
    items: Record<string, unknown>,
    clientOperationUuid: string
): Promise<void> {
    const entry: OutboxEntry = {
        id: clientOperationUuid,
        clientOrderUuid: clientOperationUuid,
        data: items,
        status: 'pending',
        createdAt: new Date().toISOString(),
        attemptCount: 0,
        kind: 'add-items',
        orderId
    };
    await outboxStore.add(entry);
    await emitPendingCount();
}

function getAccessToken(): string | null {
    return readAuthSession(sessionStorage).accessToken;
}

async function performPendingOrderSync(): Promise<void> {
    // An application shutdown can leave an entry in `syncing`. Requeue such
    // entries on the next run; API idempotency via clientOrderUuid makes this
    // safe even if the server committed before the previous shutdown.
    const interrupted = await outboxStore.getAll('syncing');
    for (const entry of interrupted) {
        await outboxStore.update(entry.id, { status: 'pending' });
    }

    const pending = await outboxStore.getAll('pending');
    if (pending.length === 0) {
        await emitPendingCount();
        return;
    }

    const token = getAccessToken();
    if (!token) {
        await emitPendingCount();
        return;
    }

    const baseUrl = resolveActiveApiBaseUrl();
    for (const entry of pending) {
        await outboxStore.update(entry.id, { status: 'syncing' });
        try {
            // Add-items entries replay against the same open check; the server
            // dedupes by client_operation_uuid so a retried replay never doubles
            // lines, stock moves, or KDS tickets.
            const path = entry.kind === 'add-items' && entry.orderId
                ? `/pos/orders/${entry.orderId}/add-items`
                : '/pos/orders';
            const result = await apiFetch<Record<string, unknown>>(baseUrl, path, {
                method: 'POST',
                body: JSON.stringify(entry.data),
                headers: { 'Content-Type': 'application/json' }
            }, token);
            await outboxStore.update(entry.id, {
                status: 'synced',
                syncedAt: new Date().toISOString(),
                serverResult: result,
                error: undefined
            });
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
                    status: 'needs-attention',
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

export async function syncPendingOrders(): Promise<void> {
    if (syncInFlight) return syncInFlight;
    syncInFlight = performPendingOrderSync();
    try {
        await syncInFlight;
    } finally {
        syncInFlight = null;
    }
}

export function startSyncScheduler(): void {
    if (syncTimer) return;
    void syncPendingOrders();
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
    const [attention, legacyFailed] = await Promise.all([
        outboxStore.getAll('needs-attention'),
        outboxStore.getAll('failed')
    ]);
    return [...attention, ...legacyFailed];
}

export async function clearFailedOrders(): Promise<void> {
    const failed = await getFailedOrders();
    for (const entry of failed) {
        await outboxStore.remove(entry.id);
    }
    await emitPendingCount();
}
