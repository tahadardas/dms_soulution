import { outboxStore, OutboxEntry, OutboxScope, buildOutboxScopeKey } from './outboxStore';
import { ApiError, apiFetch, NetworkError } from '../lib/api';
import { getDefaultApiBaseUrl } from '../config/apiConfig';
import { readAuthSession } from '../lib/authSessionStorage';

const SYNC_INTERVAL_MS = 30000;
const MAX_RETRIES = 5;
const INSTALLATION_ID_STORAGE_KEY = 'dms-outbox-installation-map';
const CROSS_TAB_LOCK_KEY = 'dms-outbox-sync-lease';
const CROSS_TAB_LOCK_TTL_MS = 45000;

export const ORDER_OUTBOX_ALLOWED_KEYS = [
    'sessionId',
    'items',
    'tableId',
    'tableNumber',
    'notes',
    'orderType',
    'paymentMode',
    'paymentMethod',
    'customerId',
    'customerName',
    'customerPhone',
    'deliveryPersonName',
    'deliveryPhone',
    'deliveryAddress',
    'deliveryNotes',
    'deliveryCourierId',
    'deliveryCourierOneTime',
    'deliveryCommissionAmount',
    'deliveryCommissionType',
    'discountAmount',
    'discountType',
    'discountRuleId',
    'couponCode',
    'serviceCharge',
    'tipsAmount',
    'clientOrderUuid',
    'clientSubmittedAt',
    'receiptIntent',
    'kitchenIntent',
    'printNow',
    'printTypes'
] as const;

export const ADD_ITEMS_OUTBOX_ALLOWED_KEYS = [
    'items',
    'notes',
    'clientOperationUuid'
] as const;

const FORBIDDEN_SECRET_KEYS = new Set([
    'managerUsername',
    'managerPassword',
    'password',
    'currentPassword',
    'newPassword',
    'accessToken',
    'refreshToken',
    'token',
    'recoveryCode',
    'authorization'
]);

export function sanitizeOrderOutboxPayload(orderData: Record<string, unknown>): Record<string, unknown> {
    const clean: Record<string, unknown> = {};
    for (const key of ORDER_OUTBOX_ALLOWED_KEYS) {
        if (FORBIDDEN_SECRET_KEYS.has(key)) continue;
        if (Object.prototype.hasOwnProperty.call(orderData, key) && orderData[key] !== undefined) {
            clean[key] = orderData[key];
        }
    }
    return clean;
}

export function sanitizeAddItemsOutboxPayload(payload: Record<string, unknown>): Record<string, unknown> {
    const clean: Record<string, unknown> = {};
    for (const key of ADD_ITEMS_OUTBOX_ALLOWED_KEYS) {
        if (FORBIDDEN_SECRET_KEYS.has(key)) continue;
        if (Object.prototype.hasOwnProperty.call(payload, key) && payload[key] !== undefined) {
            clean[key] = payload[key];
        }
    }
    return clean;
}

export interface OutboxCounts {
    pending: number;
    syncing: number;
    needsAttention: number;
}

let configuredApiBaseUrl: string | null = null;
let runtimeScopeProvider: (() => Omit<OutboxScope, 'installationId'> | null) | null = null;
let outboxAuthRefreshHandler: ((baseUrl: string) => Promise<string | null>) | null = null;

export function setOutboxSyncBaseUrl(url: string | null): void {
    configuredApiBaseUrl = url;
}

export function setOutboxRuntimeScopeProvider(
    provider: (() => Omit<OutboxScope, 'installationId'> | null) | null
): void {
    runtimeScopeProvider = provider;
}

export function setOutboxAuthRefreshHandler(
    handler: ((baseUrl: string) => Promise<string | null>) | null
): void {
    outboxAuthRefreshHandler = handler;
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

export function getCachedInstallationId(baseUrl: string = resolveActiveApiBaseUrl()): string | null {
    try {
        if (typeof localStorage === 'undefined') return null;
        const raw = localStorage.getItem(INSTALLATION_ID_STORAGE_KEY);
        if (!raw) return null;
        const map = JSON.parse(raw) as Record<string, string>;
        return map[baseUrl] || null;
    } catch {
        return null;
    }
}

function setCachedInstallationId(baseUrl: string, installationId: string): void {
    try {
        if (typeof localStorage === 'undefined') return;
        const raw = localStorage.getItem(INSTALLATION_ID_STORAGE_KEY);
        const map = raw ? (JSON.parse(raw) as Record<string, string>) : {};
        map[baseUrl] = installationId;
        localStorage.setItem(INSTALLATION_ID_STORAGE_KEY, JSON.stringify(map));
    } catch {
        // Best-effort cache
    }
}

export async function ensureServerInstallationId(baseUrl: string = resolveActiveApiBaseUrl()): Promise<string | null> {
    const cached = getCachedInstallationId(baseUrl);
    try {
        const info = await apiFetch<{ installationId?: string }>(baseUrl, '/server-info', {
            method: 'GET',
            timeoutMs: 4000,
            skipAuthRefresh: true
        });
        if (info?.installationId) {
            setCachedInstallationId(baseUrl, info.installationId);
            return info.installationId;
        }
    } catch {
        return cached;
    }
    return cached;
}

export function hasMatchingOutboxScope(
    entryScope: OutboxScope | undefined,
    currentScope: OutboxScope | null
): { matches: boolean; reason?: string } {
    if (!currentScope) {
        return { matches: true };
    }
    if (!entryScope) {
        return { matches: false, reason: 'OUTBOX_SCOPE_MISMATCH:missing_scope' };
    }
    if (entryScope.installationId !== currentScope.installationId) {
        return { matches: false, reason: 'OUTBOX_SCOPE_MISMATCH:installation_changed' };
    }
    if (Number(entryScope.userId) !== Number(currentScope.userId)) {
        return { matches: false, reason: 'OUTBOX_SCOPE_MISMATCH:user_changed' };
    }
    if (entryScope.stationId !== currentScope.stationId) {
        return { matches: false, reason: 'OUTBOX_SCOPE_MISMATCH:station_changed' };
    }
    if (
        entryScope.branchId !== null &&
        entryScope.branchId !== undefined &&
        currentScope.branchId !== null &&
        currentScope.branchId !== undefined &&
        Number(entryScope.branchId) !== Number(currentScope.branchId)
    ) {
        return { matches: false, reason: 'OUTBOX_SCOPE_MISMATCH:branch_changed' };
    }
    return { matches: true };
}

export function classifyOutboxSyncError(err: unknown): {
    action: 'retry' | 'needs-attention' | 'auth-refresh' | 'rate-limit';
    retryAfterMs?: number;
    code?: string;
    message: string;
} {
    const message = err instanceof Error ? err.message : String(err);
    if (err instanceof NetworkError) {
        return { action: 'retry', code: err.code, message };
    }
    const status = err instanceof ApiError
        ? err.status
        : Number((err as { status?: number })?.status || 0);
    const code = err instanceof ApiError
        ? err.code
        : (err as { code?: string })?.code;
    const details = err instanceof ApiError
        ? (err.details as Record<string, unknown> | undefined)
        : undefined;

    if (status === 429) {
        const retryAfterSec = Number(details?.retryAfterSeconds || details?.retryAfter || 60);
        return {
            action: 'rate-limit',
            retryAfterMs: Math.max(5_000, (Number.isFinite(retryAfterSec) ? retryAfterSec : 60) * 1000),
            code: code || 'RATE_LIMITED',
            message
        };
    }
    if (status === 401) {
        return { action: 'auth-refresh', code: code || 'UNAUTHORIZED', message };
    }

    const nonRetryableCodes = new Set([
        'SESSION_CLOSED',
        'SESSION_ALREADY_CLOSED',
        'SESSION_SCOPE_MISMATCH',
        'BRANCH_ACCESS_DENIED',
        'IDEMPOTENCY_CONFLICT',
        'OUTBOX_SCOPE_MISMATCH',
        'CURRENCY_CONFIGURATION_INVALID',
        'VALIDATION_ERROR',
        'FORBIDDEN'
    ]);
    if (
        (status >= 400 && status < 500 && status !== 408 && status !== 429) ||
        (code && nonRetryableCodes.has(code))
    ) {
        return { action: 'needs-attention', code, message };
    }

    return { action: 'retry', code, message };
}

let syncTimer: ReturnType<typeof setInterval> | null = null;
let syncInFlight: Promise<void> | null = null;
let onSyncCallbacks: Array<(count: number) => void> = [];
let onCountsCallbacks: Array<(counts: OutboxCounts) => void> = [];

export function onPendingCountChanged(cb: (count: number) => void): () => void {
    onSyncCallbacks.push(cb);
    return () => {
        onSyncCallbacks = onSyncCallbacks.filter(fn => fn !== cb);
    };
}

export function onOutboxCountsChanged(cb: (counts: OutboxCounts) => void): () => void {
    onCountsCallbacks.push(cb);
    return () => {
        onCountsCallbacks = onCountsCallbacks.filter(fn => fn !== cb);
    };
}

async function emitPendingCount(): Promise<void> {
    const entries = await outboxStore.getAll();
    const counts: OutboxCounts = {
        pending: entries.filter(e => e.status === 'pending').length,
        syncing: entries.filter(e => e.status === 'syncing').length,
        needsAttention: entries.filter(e => e.status === 'needs-attention' || e.status === 'failed').length
    };
    for (const cb of onSyncCallbacks) cb(counts.pending);
    for (const cb of onCountsCallbacks) cb(counts);
}

export function generateClientOrderUuid(): string {
    return crypto.randomUUID();
}

export async function saveOrderOffline(
    orderData: Record<string, unknown>,
    clientOrderUuid: string,
    scope?: OutboxScope
): Promise<void> {
    const cleanData = sanitizeOrderOutboxPayload(orderData);
    const resolvedScope = scope || (() => {
        const runtime = runtimeScopeProvider?.();
        const installationId = getCachedInstallationId();
        return runtime && installationId ? { ...runtime, installationId } : undefined;
    })();
    const entry: OutboxEntry = {
        id: clientOrderUuid,
        clientOrderUuid,
        data: cleanData,
        status: 'pending',
        createdAt: new Date().toISOString(),
        attemptCount: 0,
        kind: 'order',
        scope: resolvedScope,
        scopeKey: resolvedScope ? buildOutboxScopeKey(resolvedScope) : undefined
    };
    await outboxStore.add(entry);
    await emitPendingCount();
}

export async function saveAddItemsOffline(
    orderId: string,
    items: Record<string, unknown>,
    clientOperationUuid: string,
    scope?: OutboxScope
): Promise<void> {
    const cleanData = sanitizeAddItemsOutboxPayload(items);
    const resolvedScope = scope || (() => {
        const runtime = runtimeScopeProvider?.();
        const installationId = getCachedInstallationId();
        return runtime && installationId ? { ...runtime, installationId } : undefined;
    })();
    const entry: OutboxEntry = {
        id: clientOperationUuid,
        clientOrderUuid: clientOperationUuid,
        data: cleanData,
        status: 'pending',
        createdAt: new Date().toISOString(),
        attemptCount: 0,
        kind: 'add-items',
        orderId,
        scope: resolvedScope,
        scopeKey: resolvedScope ? buildOutboxScopeKey(resolvedScope) : undefined
    };
    await outboxStore.add(entry);
    await emitPendingCount();
}

function getAccessToken(): string | null {
    return readAuthSession(sessionStorage).accessToken;
}

async function withCrossTabSyncLock(fn: () => Promise<void>): Promise<void> {
    const navLocks = typeof navigator !== 'undefined' ? navigator.locks : undefined;
    if (navLocks?.request) {
        await navLocks.request('dms-pos-outbox-sync', { ifAvailable: true }, async (lock) => {
            if (!lock) return;
            await fn();
        });
        return;
    }

    const holderId = typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : String(Math.random());
    const now = Date.now();
    try {
        if (typeof localStorage !== 'undefined') {
            const existingRaw = localStorage.getItem(CROSS_TAB_LOCK_KEY);
            if (existingRaw) {
                const existing = JSON.parse(existingRaw) as { expiresAt: number };
                if (existing.expiresAt > now) {
                    return;
                }
            }
            localStorage.setItem(CROSS_TAB_LOCK_KEY, JSON.stringify({
                holderId,
                expiresAt: now + CROSS_TAB_LOCK_TTL_MS
            }));
        }
        await fn();
    } finally {
        try {
            if (typeof localStorage !== 'undefined') {
                const currentRaw = localStorage.getItem(CROSS_TAB_LOCK_KEY);
                const current = currentRaw ? (JSON.parse(currentRaw) as { holderId?: string }) : null;
                if (current?.holderId === holderId) {
                    localStorage.removeItem(CROSS_TAB_LOCK_KEY);
                }
            }
        } catch {
            // Ignore cleanup errors
        }
    }
}

async function resolveCurrentRuntimeScope(baseUrl: string): Promise<OutboxScope | null> {
    const runtime = runtimeScopeProvider?.();
    if (!runtime) return null;
    const installationId = await ensureServerInstallationId(baseUrl);
    if (!installationId) return null;
    return {
        ...runtime,
        installationId
    };
}

async function performPendingOrderSync(): Promise<void> {
    const interrupted = await outboxStore.getAll('syncing');
    for (const entry of interrupted) {
        await outboxStore.update(entry.id, { status: 'pending' });
    }

    const pending = await outboxStore.getAll('pending');
    if (pending.length === 0) {
        await emitPendingCount();
        return;
    }

    let token = getAccessToken();
    if (!token) {
        await emitPendingCount();
        return;
    }

    const baseUrl = resolveActiveApiBaseUrl();
    const currentScope = await resolveCurrentRuntimeScope(baseUrl);
    let refreshedThisCycle = false;

    for (const entry of pending) {
        if (entry.nextRetryAt && new Date(entry.nextRetryAt).getTime() > Date.now()) {
            continue;
        }

        const scopeCheck = hasMatchingOutboxScope(entry.scope, currentScope);
        if (!scopeCheck.matches) {
            await outboxStore.update(entry.id, {
                status: 'needs-attention',
                errorCode: 'OUTBOX_SCOPE_MISMATCH',
                error: scopeCheck.reason || 'OUTBOX_SCOPE_MISMATCH',
                lastAttemptAt: new Date().toISOString()
            });
            continue;
        }

        await outboxStore.update(entry.id, { status: 'syncing' });
        const path = entry.kind === 'add-items' && entry.orderId
            ? `/pos/orders/${entry.orderId}/add-items`
            : '/pos/orders';
        const cleanPayload = entry.kind === 'add-items'
            ? sanitizeAddItemsOutboxPayload(entry.data)
            : sanitizeOrderOutboxPayload(entry.data);

        const attemptSync = async (activeToken: string) => apiFetch<Record<string, unknown>>(baseUrl, path, {
            method: 'POST',
            body: JSON.stringify(cleanPayload),
            headers: { 'Content-Type': 'application/json' },
            skipAuthRefresh: true
        }, activeToken);

        try {
            const result = await attemptSync(token);
            await outboxStore.update(entry.id, {
                status: 'synced',
                syncedAt: new Date().toISOString(),
                serverResult: result,
                error: undefined,
                errorCode: undefined,
                nextRetryAt: undefined
            });
        } catch (err: unknown) {
            const classified = classifyOutboxSyncError(err);
            if (classified.action === 'auth-refresh') {
                if (!refreshedThisCycle && outboxAuthRefreshHandler) {
                    refreshedThisCycle = true;
                    const nextToken = await outboxAuthRefreshHandler(baseUrl).catch(() => null);
                    if (nextToken) {
                        token = nextToken;
                        try {
                            const retryResult = await attemptSync(token);
                            await outboxStore.update(entry.id, {
                                status: 'synced',
                                syncedAt: new Date().toISOString(),
                                serverResult: retryResult,
                                error: undefined,
                                errorCode: undefined,
                                nextRetryAt: undefined
                            });
                            continue;
                        } catch (retryErr) {
                            const retryClassified = classifyOutboxSyncError(retryErr);
                            if (retryClassified.action === 'auth-refresh') {
                                await outboxStore.update(entry.id, {
                                    status: 'pending',
                                    errorCode: 'UNAUTHORIZED',
                                    error: 'انتهت صلاحية الجلسة. يرجى إعادة تسجيل الدخول.',
                                    lastAttemptAt: new Date().toISOString()
                                });
                                break;
                            }
                            await handleFailureClassification(entry, retryClassified);
                            continue;
                        }
                    }
                }
                await outboxStore.update(entry.id, {
                    status: 'pending',
                    errorCode: 'UNAUTHORIZED',
                    error: 'انتهت صلاحية الجلسة. يرجى إعادة تسجيل الدخول.',
                    lastAttemptAt: new Date().toISOString()
                });
                break;
            }

            await handleFailureClassification(entry, classified);
        }
    }

    await emitPendingCount();
}

async function handleFailureClassification(
    entry: OutboxEntry,
    classified: ReturnType<typeof classifyOutboxSyncError>
): Promise<void> {
    const nowIso = new Date().toISOString();
    if (classified.action === 'rate-limit') {
        const delay = classified.retryAfterMs ?? 60_000;
        await outboxStore.update(entry.id, {
            status: 'pending',
            errorCode: classified.code,
            error: classified.message,
            lastAttemptAt: nowIso,
            nextRetryAt: new Date(Date.now() + delay).toISOString()
        });
        return;
    }

    const newAttempts = entry.attemptCount + 1;
    if (classified.action === 'needs-attention' || newAttempts >= MAX_RETRIES) {
        await outboxStore.update(entry.id, {
            status: 'needs-attention',
            errorCode: classified.code,
            error: classified.message,
            lastAttemptAt: nowIso,
            attemptCount: newAttempts
        });
        return;
    }

    const backoffMs = Math.min(300_000, 5_000 * Math.pow(2, newAttempts - 1));
    await outboxStore.update(entry.id, {
        status: 'pending',
        errorCode: classified.code,
        error: classified.message,
        lastAttemptAt: nowIso,
        attemptCount: newAttempts,
        nextRetryAt: new Date(Date.now() + backoffMs).toISOString()
    });
}

export async function syncPendingOrders(): Promise<void> {
    if (syncInFlight) return syncInFlight;
    syncInFlight = withCrossTabSyncLock(() => performPendingOrderSync());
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

export async function getNeedsAttentionCount(): Promise<number> {
    const failed = await getFailedOrders();
    return failed.length;
}

export async function getOutboxEntries(): Promise<OutboxEntry[]> {
    return outboxStore.getAll();
}

export async function retryOutboxEntry(id: string): Promise<void> {
    await outboxStore.update(id, {
        status: 'pending',
        attemptCount: 0,
        nextRetryAt: undefined,
        error: undefined,
        errorCode: undefined
    });
    await emitPendingCount();
    await syncPendingOrders();
}

export async function discardOutboxEntry(id: string): Promise<void> {
    await outboxStore.remove(id);
    await emitPendingCount();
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
