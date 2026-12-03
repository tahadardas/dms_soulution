import { outboxStore, OutboxEntry, OutboxScope, buildOutboxScopeKey } from './outboxStore';
import { ApiError, apiFetch, NetworkError } from '../lib/api';
import { getDefaultApiBaseUrl } from '../config/apiConfig';
import { readAuthSession } from '../lib/authSessionStorage';
import { generateOperationUuid } from '../lib/operationUuid';
import {
    pendingFinancialOperationService,
    hasActiveSubmissionLease,
    verifyOwnedActiveLease,
    isUncertainSubmissionError,
    type FinancialOperationType,
    type PendingCenterScope,
    type PendingFinancialOperation
} from './pendingFinancialOperationService';

const SYNC_INTERVAL_MS = 30000;
const MAX_RETRIES = 5;
const INSTALLATION_ID_STORAGE_KEY = 'dms-outbox-installation-map';
const EPOCH_STORAGE_KEY = 'dms-outbox-epoch-map';
const OUTBOX_AUDIT_STORAGE_KEY = 'dms-outbox-audit-log';
const CROSS_TAB_LOCK_TTL_MS = 45000;
const CROSS_TAB_HEARTBEAT_MS = 10000;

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
    'deliveryCourierPhone',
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
    'discountReason',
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
    'sessionId',
    'clientOperationUuid'
] as const;

const lastReconciledEpochByInstallation = new Map<string, string>();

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
let runtimeScopeProvider: (() => Omit<OutboxScope, 'installationId' | 'databaseEpoch'> | null) | null = null;
let outboxAuthRefreshHandler: ((baseUrl: string) => Promise<string | null>) | null = null;

export function setOutboxSyncBaseUrl(url: string | null): void {
    configuredApiBaseUrl = url;
}

export function setOutboxRuntimeScopeProvider(
    provider: (() => Omit<OutboxScope, 'installationId' | 'databaseEpoch'> | null) | null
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

export function getCachedDatabaseEpoch(baseUrl: string = resolveActiveApiBaseUrl()): string | null {
    try {
        if (typeof localStorage === 'undefined') return null;
        const raw = localStorage.getItem(EPOCH_STORAGE_KEY);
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

function setCachedDatabaseEpoch(baseUrl: string, databaseEpoch: string): void {
    try {
        if (typeof localStorage === 'undefined') return;
        const raw = localStorage.getItem(EPOCH_STORAGE_KEY);
        const map = raw ? (JSON.parse(raw) as Record<string, string>) : {};
        map[baseUrl] = databaseEpoch;
        localStorage.setItem(EPOCH_STORAGE_KEY, JSON.stringify(map));
    } catch {
        // Best-effort cache
    }
}

export function getPreviouslyVerifiedIdentity(
    baseUrl: string = resolveActiveApiBaseUrl()
): { installationId: string; databaseEpoch: string } | null {
    const cachedInst = getCachedInstallationId(baseUrl);
    const cachedEpoch = getCachedDatabaseEpoch(baseUrl);
    const inst = typeof cachedInst === 'string' ? cachedInst.trim() : '';
    const epoch = typeof cachedEpoch === 'string' ? cachedEpoch.trim() : '';
    if (!inst || inst === 'local' || !epoch || epoch === 'unknown') {
        return null;
    }
    return { installationId: inst, databaseEpoch: epoch };
}

export async function verifyLiveServerIdentity(
    baseUrl: string = resolveActiveApiBaseUrl(),
    timeoutMs = 4000
): Promise<{ installationId: string; databaseEpoch?: string } | null> {
    try {
        const info = await apiFetch<{ installationId?: string; databaseEpoch?: string }>(baseUrl, '/server-info', {
            method: 'GET',
            timeoutMs,
            skipAuthRefresh: true
        });
        const liveInst = typeof info?.installationId === 'string' ? info.installationId.trim() : '';
        const liveEpoch = typeof info?.databaseEpoch === 'string' ? info.databaseEpoch.trim() : '';
        if (!liveInst || liveInst === 'local') {
            return null;
        }
        setCachedInstallationId(baseUrl, liveInst);
        if (liveEpoch && liveEpoch !== 'unknown') {
            setCachedDatabaseEpoch(baseUrl, liveEpoch);
            if (lastReconciledEpochByInstallation.get(liveInst) !== liveEpoch) {
                lastReconciledEpochByInstallation.set(liveInst, liveEpoch);
                await pendingFinancialOperationService.reconcileDatabaseEpoch(liveInst, liveEpoch);
            }
            return {
                installationId: liveInst,
                databaseEpoch: liveEpoch
            };
        }
        return { installationId: liveInst };
    } catch {
        return null;
    }
}

export async function ensureServerIdentityInfo(
    baseUrl: string = resolveActiveApiBaseUrl(),
    options: { requireLiveIdentity?: boolean; preferCached?: boolean } = {}
): Promise<{ installationId: string; databaseEpoch?: string } | null> {
    const previouslyVerified = getPreviouslyVerifiedIdentity(baseUrl);
    if (options.preferCached && !options.requireLiveIdentity && previouslyVerified) {
        return previouslyVerified;
    }
    if (
        !options.requireLiveIdentity
        && typeof navigator !== 'undefined'
        && navigator.onLine === false
        && previouslyVerified
    ) {
        return previouslyVerified;
    }

    const cachedInst = options.requireLiveIdentity ? null : getCachedInstallationId(baseUrl);
    const cachedEpoch = options.requireLiveIdentity ? null : getCachedDatabaseEpoch(baseUrl);
    const hasCachedInst = Boolean(cachedInst && cachedInst.trim() && cachedInst !== 'local');
    const cachedIdentity: { installationId: string; databaseEpoch?: string } | null = hasCachedInst
        ? {
            installationId: cachedInst!.trim(),
            ...(cachedEpoch && cachedEpoch.trim() && cachedEpoch !== 'unknown'
                ? { databaseEpoch: cachedEpoch.trim() }
                : {})
        }
        : null;

    const live = await verifyLiveServerIdentity(baseUrl);
    if (live) {
        if (options.requireLiveIdentity && (!live.databaseEpoch || live.databaseEpoch === 'unknown')) {
            return null;
        }
        return live;
    }
    return options.requireLiveIdentity ? null : cachedIdentity;
}

export async function requireVerifiedServerIdentity(
    baseUrl: string = resolveActiveApiBaseUrl(),
    options: { requireLiveIdentity?: boolean; preferCached?: boolean } = {}
): Promise<{ installationId: string; databaseEpoch: string }> {
    const identity = await ensureServerIdentityInfo(baseUrl, options);
    if (
        !identity?.installationId || identity.installationId === 'local'
        || !identity.databaseEpoch || identity.databaseEpoch === 'unknown'
    ) {
        throw new Error('DATABASE_EPOCH_UNVERIFIED');
    }
    return {
        installationId: identity.installationId,
        databaseEpoch: identity.databaseEpoch
    };
}

export async function ensureServerInstallationId(
    baseUrl: string = resolveActiveApiBaseUrl(),
    options: { requireLiveIdentity?: boolean; preferCached?: boolean } = {}
): Promise<string | null> {
    const identity = await ensureServerIdentityInfo(baseUrl, options);
    return identity?.installationId ?? null;
}

export function canLookupEntryInCurrentEnvironment(
    entryScope: OutboxScope | undefined,
    currentScope: OutboxScope | null
): { allowed: boolean; reason?: string } {
    if (!currentScope) {
        return { allowed: false, reason: 'OUTBOX_SCOPE_MISMATCH:missing_current_scope' };
    }
    if (!entryScope) {
        return { allowed: false, reason: 'OUTBOX_SCOPE_MISMATCH:missing_scope' };
    }
    if (
        !entryScope.installationId || !currentScope.installationId
        || !Number.isInteger(Number(entryScope.userId)) || Number(entryScope.userId) <= 0
        || !Number.isInteger(Number(currentScope.userId)) || Number(currentScope.userId) <= 0
        || entryScope.branchId === null || entryScope.branchId === undefined
        || currentScope.branchId === null || currentScope.branchId === undefined
    ) {
        return { allowed: false, reason: 'OUTBOX_SCOPE_MISMATCH:incomplete_scope' };
    }
    if (entryScope.installationId !== currentScope.installationId) {
        return { allowed: false, reason: 'OUTBOX_SCOPE_MISMATCH:installation_changed' };
    }
    if (Number(entryScope.userId) !== Number(currentScope.userId)) {
        return { allowed: false, reason: 'OUTBOX_SCOPE_MISMATCH:user_changed' };
    }
    if (Number(entryScope.branchId) !== Number(currentScope.branchId)) {
        return { allowed: false, reason: 'OUTBOX_SCOPE_MISMATCH:branch_changed' };
    }
    return { allowed: true };
}

export function hasMatchingOutboxScope(
    entryScope: OutboxScope | undefined,
    currentScope: OutboxScope | null
): { matches: boolean; reason?: string } {
    const lookupCheck = canLookupEntryInCurrentEnvironment(entryScope, currentScope);
    if (!lookupCheck.allowed) {
        return { matches: false, reason: lookupCheck.reason };
    }
    if (
        !entryScope?.databaseEpoch || !currentScope?.databaseEpoch
        || entryScope.databaseEpoch === 'unknown' || currentScope.databaseEpoch === 'unknown'
    ) {
        return { matches: false, reason: 'DATABASE_EPOCH_UNVERIFIED' };
    }
    if (entryScope.databaseEpoch !== currentScope.databaseEpoch) {
        return { matches: false, reason: 'DATABASE_EPOCH_MISMATCH' };
    }
    if (!entryScope!.stationId || !currentScope!.stationId || !entryScope!.sessionId || !currentScope!.sessionId) {
        return { matches: false, reason: 'OUTBOX_SCOPE_MISMATCH:incomplete_scope' };
    }
    if (entryScope!.stationId !== currentScope!.stationId) {
        return { matches: false, reason: 'OUTBOX_SCOPE_MISMATCH:station_changed' };
    }
    if (entryScope!.sessionId !== currentScope!.sessionId) {
        return { matches: false, reason: 'OUTBOX_SCOPE_MISMATCH:session_changed' };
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
        return { action: 'retry', code: err.code || 'OPERATION_UNCERTAIN', message };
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

    if (isUncertainSubmissionError(err)) {
        return { action: 'retry', code: code || 'OPERATION_UNCERTAIN', message };
    }

    const nonRetryableCodes = new Set([
        'SESSION_CLOSED',
        'SESSION_ALREADY_CLOSED',
        'SESSION_SCOPE_MISMATCH',
        'BRANCH_ACCESS_DENIED',
        'IDEMPOTENCY_CONFLICT',
        'IDEMPOTENCY_SCOPE_MISMATCH',
        'IDEMPOTENCY_OWNERSHIP_REVIEW_REQUIRED',
        'OUTBOX_SCOPE_MISMATCH',
        'DATABASE_EPOCH_MISMATCH',
        'DATABASE_EPOCH_UNVERIFIED',
        'OPERATION_PREVIOUSLY_REJECTED',
        'CURRENCY_CONFIGURATION_INVALID',
        'MANAGER_APPROVAL_REQUIRED',
        'VALIDATION_ERROR',
        'PRODUCT_INACTIVE',
        'FORBIDDEN'
    ]);
    if (code === 'OPERATION_IN_PROGRESS' || code === 'OPERATION_UNCERTAIN') {
        return { action: 'retry', code, message };
    }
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
    const counts: OutboxCounts = await outboxStore.countAllPendingAndAttention();
    for (const cb of onSyncCallbacks) cb(counts.pending);
    for (const cb of onCountsCallbacks) cb(counts);
}

export function generateClientOrderUuid(): string {
    return generateOperationUuid();
}

export async function saveOrderOffline(
    orderData: Record<string, unknown>,
    clientOrderUuid: string,
    scope?: OutboxScope,
    options?: {
        initialStatus?: 'pending' | 'needs-attention';
        requiresApproval?: boolean;
        errorCode?: string;
        error?: string;
        intentId?: string;
        atomicWithOperation?: boolean;
    }
): Promise<void> {
    const cleanData = sanitizeOrderOutboxPayload(orderData);
    const resolvedScope = scope || (() => {
        const runtime = runtimeScopeProvider?.();
        const installationId = getCachedInstallationId();
        const databaseEpoch = getCachedDatabaseEpoch() ?? undefined;
        return runtime && installationId ? { ...runtime, installationId, databaseEpoch } : undefined;
    })();
    const entry: OutboxEntry = {
        id: clientOrderUuid,
        clientOrderUuid,
        data: cleanData,
        status: options?.initialStatus || (options?.requiresApproval ? 'needs-attention' : 'pending'),
        createdAt: new Date().toISOString(),
        attemptCount: 0,
        kind: 'order',
        intentId: options?.intentId,
        scope: resolvedScope,
        scopeKey: resolvedScope ? buildOutboxScopeKey(resolvedScope) : undefined,
        requiresApproval: options?.requiresApproval,
        errorCode: options?.errorCode,
        error: options?.error
    };
    if (options?.atomicWithOperation && typeof indexedDB !== 'undefined') {
        await outboxStore.saveEntryWithUncertainOperation(
            entry,
            options?.errorCode || (options?.requiresApproval ? 'MANAGER_APPROVAL_REQUIRED' : 'OPERATION_UNCERTAIN'),
            options?.requiresApproval
        );
    } else {
        await outboxStore.add(entry);
    }
    await emitPendingCount();
}

export async function saveAddItemsOffline(
    orderId: string,
    items: Record<string, unknown>,
    clientOperationUuid: string,
    scope?: OutboxScope,
    options?: { atomicWithOperation?: boolean; errorCode?: string }
): Promise<void> {
    const cleanData = sanitizeAddItemsOutboxPayload(items);
    const resolvedScope = scope || (() => {
        const runtime = runtimeScopeProvider?.();
        const installationId = getCachedInstallationId();
        const databaseEpoch = getCachedDatabaseEpoch() ?? undefined;
        return runtime && installationId ? { ...runtime, installationId, databaseEpoch } : undefined;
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
    if (options?.atomicWithOperation && typeof indexedDB !== 'undefined') {
        await outboxStore.saveEntryWithUncertainOperation(entry, options?.errorCode || 'OPERATION_UNCERTAIN');
    } else {
        await outboxStore.add(entry);
    }
    await emitPendingCount();
}

function getAccessToken(): string | null {
    return readAuthSession(sessionStorage).accessToken;
}

async function withCrossTabSyncLock(fn: (isLeaseStillValid: () => Promise<boolean>) => Promise<void>): Promise<void> {
    const navLocks = typeof navigator !== 'undefined' ? navigator.locks : undefined;
    if (navLocks?.request) {
        await navLocks.request('dms-pos-outbox-sync', { ifAvailable: true }, async (lock) => {
            if (!lock) return;
            await fn(async () => true);
        });
        return;
    }

    if (typeof indexedDB === 'undefined') {
        await fn(async () => true);
        return;
    }

    const holderId = generateOperationUuid();
    const ownerToken = generateOperationUuid();
    const claimed = await outboxStore.acquireSyncLease(holderId, CROSS_TAB_LOCK_TTL_MS, ownerToken);
    if (!claimed) return;

    let leaseLost = false;
    const heartbeat = setInterval(() => {
        void outboxStore.renewSyncLease(holderId, CROSS_TAB_LOCK_TTL_MS, ownerToken).then(ok => {
            if (!ok) leaseLost = true;
        }).catch(() => {
            leaseLost = true;
        });
    }, CROSS_TAB_HEARTBEAT_MS);

    try {
        await fn(async () => {
            if (leaseLost) return false;
            const held = await outboxStore.isSyncLeaseHeldBy(holderId, ownerToken);
            if (!held) leaseLost = true;
            return held;
        });
    } finally {
        clearInterval(heartbeat);
        await outboxStore.releaseSyncLease(holderId, ownerToken);
    }
}

export async function resolveCurrentRuntimeScope(
    baseUrl: string,
    requireLiveIdentity = false
): Promise<OutboxScope | null> {
    const runtime = runtimeScopeProvider?.();
    if (!runtime) return null;
    const identity = await ensureServerIdentityInfo(baseUrl, { requireLiveIdentity });
    if (!identity?.installationId) return null;
    return {
        ...runtime,
        installationId: identity.installationId,
        databaseEpoch: identity.databaseEpoch
    };
}

async function lookupEntryOperationStatus(
    baseUrl: string,
    token: string,
    operationType: FinancialOperationType,
    operationId: string
): Promise<{ status: 'COMMITTED' | 'PENDING' | 'REJECTED' | 'NOT_FOUND'; result?: Record<string, unknown>; errorCode?: string }> {
    try {
        const res = await apiFetch<{
            found?: boolean;
            status?: 'COMMITTED' | 'PENDING' | 'REJECTED' | 'NOT_FOUND';
            result?: Record<string, unknown>;
            errorCode?: string;
        }>(
            baseUrl,
            `/operations/${encodeURIComponent(operationType)}/${encodeURIComponent(operationId)}`,
            { method: 'GET', skipAuthRefresh: true },
            token
        );
        if (res?.status === 'COMMITTED' || res?.found) {
            return { status: 'COMMITTED', result: res.result || {} };
        }
        if (res?.status === 'REJECTED') {
            return { status: 'REJECTED', errorCode: res.errorCode };
        }
        if (res?.status === 'PENDING') {
            return { status: 'PENDING' };
        }
        return { status: 'NOT_FOUND' };
    } catch (err) {
        if (err instanceof ApiError && err.status === 404) {
            return { status: 'NOT_FOUND' };
        }
        throw err;
    }
}

async function finalizeOutboxOperation(
    entry: OutboxEntry,
    result: Record<string, unknown>
): Promise<void> {
    const syncedAt = new Date().toISOString();
    if (typeof indexedDB !== 'undefined') {
        await outboxStore.finalizeOperationInSingleTransaction(
            entry.id,
            entry.clientOrderUuid,
            result,
            syncedAt
        );
        return;
    }
    await outboxStore.update(entry.id, {
        status: 'synced',
        syncedAt,
        serverResult: result,
        error: undefined,
        errorCode: undefined,
        nextRetryAt: undefined
    });
    const op = await pendingFinancialOperationService.getById(entry.clientOrderUuid);
    if (op) {
        if (op.status === 'DRAFT' || op.status === 'UNCERTAIN') {
            await pendingFinancialOperationService.markCommitted(entry.clientOrderUuid, result, {
                reconciliationVerified: true
            });
        } else {
            await pendingFinancialOperationService.markCommitted(entry.clientOrderUuid, result, {
                reconciliationVerified: true
            });
        }
    }
}

async function verifyCycleStillValid(
    expected: {
        baseUrl: string;
        installationId: string;
        databaseEpoch?: string;
        userId: number;
        branchId: number | null;
        stationId: string;
        sessionId: string | null;
    },
    isLeaseStillValid: () => Promise<boolean>
): Promise<{ ok: true; token: string } | { ok: false }> {
    if (!(await isLeaseStillValid())) return { ok: false };
    const latestToken = getAccessToken();
    if (!latestToken) return { ok: false };
    if (resolveActiveApiBaseUrl() !== expected.baseUrl) return { ok: false };
    const liveScope = await resolveCurrentRuntimeScope(expected.baseUrl, true);
    if (!liveScope || !liveScope.databaseEpoch || liveScope.databaseEpoch === 'unknown') return { ok: false };
    if (
        liveScope.installationId !== expected.installationId
        || liveScope.databaseEpoch !== expected.databaseEpoch
        || Number(liveScope.userId) !== Number(expected.userId)
        || (liveScope.branchId ?? null) !== expected.branchId
        || liveScope.stationId !== expected.stationId
        || (liveScope.sessionId ?? null) !== expected.sessionId
    ) {
        return { ok: false };
    }
    return { ok: true, token: latestToken };
}

export async function recoverPendingFinancialOperations(
    currentScope: OutboxScope | null
): Promise<{ enqueued: number; committed: number; flaggedAttention: number }> {
    let enqueued = 0;
    let committed = 0;
    let flaggedAttention = 0;
    if (!currentScope) {
        return { enqueued, committed, flaggedAttention };
    }

    const candidates = await pendingFinancialOperationService.listByStatuses(['SUBMITTING', 'UNCERTAIN']);
    if (candidates.length === 0) {
        return { enqueued, committed, flaggedAttention };
    }

    const existingOutbox = typeof indexedDB !== 'undefined' ? await outboxStore.getAll() : [];
    const outboxByOpId = new Set(existingOutbox.map(entry => entry.clientOrderUuid));
    const baseUrl = resolveActiveApiBaseUrl();
    const token = getAccessToken();

    for (const op of candidates) {
        if (op.status === 'SUBMITTING' && hasActiveSubmissionLease(op)) {
            continue;
        }
        const expiredLease = op.submissionOwnerId && op.submissionAttemptId
            ? { ownerId: op.submissionOwnerId, attemptId: op.submissionAttemptId }
            : undefined;

        const opStationId = typeof op.stationId === 'string' ? op.stationId.trim() : '';
        const opSessionId = typeof op.sessionId === 'string' && op.sessionId.trim() ? op.sessionId.trim() : null;
        const opScope: OutboxScope = {
            installationId: op.installationId,
            databaseEpoch: op.databaseEpoch,
            branchId: op.branchId,
            userId: op.userId,
            stationId: opStationId,
            sessionId: opSessionId
        };

        if (op.operationType === 'POS_ORDER' || op.operationType === 'POS_ADD_ITEMS') {
            if (outboxByOpId.has(op.operationId)) {
                continue;
            }
            const hasRequiredPosScope = Boolean(
                op.installationId?.trim()
                && op.databaseEpoch?.trim()
                && op.databaseEpoch !== 'unknown'
                && Number.isInteger(Number(op.userId))
                && Number(op.userId) > 0
                && op.branchId !== null
                && op.branchId !== undefined
                && Number.isFinite(Number(op.branchId))
                && opStationId.length > 0
                && opSessionId !== null
            );

            if (!hasRequiredPosScope) {
                const unverifiedEntry: OutboxEntry = {
                    id: op.operationId,
                    clientOrderUuid: op.operationId,
                    data: op.operationType === 'POS_ADD_ITEMS'
                        ? sanitizeAddItemsOutboxPayload({ ...op.payload, clientOperationUuid: op.operationId, sessionId: op.sessionId })
                        : sanitizeOrderOutboxPayload({ ...op.payload, clientOrderUuid: op.operationId, clientSubmittedAt: op.createdAt }),
                    status: 'needs-attention',
                    createdAt: op.createdAt,
                    attemptCount: op.attemptCount || 0,
                    kind: op.operationType === 'POS_ADD_ITEMS' ? 'add-items' : 'order',
                    orderId: op.operationType === 'POS_ADD_ITEMS' ? (op.resourceId || undefined) : undefined,
                    intentId: op.intentId,
                    scope: opScope,
                    scopeKey: buildOutboxScopeKey(opScope),
                    requiresApproval: op.requiresApproval,
                    errorCode: 'OUTBOX_SCOPE_UNVERIFIED',
                    error: 'بيانات الجلسة أو المحطة لهذه العملية غير مكتملة ولا يمكن إعادة إرسالها تلقائياً.'
                };
                if (typeof indexedDB !== 'undefined') {
                    await outboxStore.saveEntryAndMarkNeedsAttention(unverifiedEntry, 'OUTBOX_SCOPE_UNVERIFIED');
                } else {
                    await pendingFinancialOperationService.markNeedsAttention(op.operationId, 'OUTBOX_SCOPE_UNVERIFIED', expiredLease);
                }
                outboxByOpId.add(op.operationId);
                flaggedAttention += 1;
                continue;
            }

            const scopeMatches = hasMatchingOutboxScope(opScope, currentScope).matches;
            const initialStatus: OutboxEntry['status'] = (!scopeMatches || op.requiresApproval) ? 'needs-attention' : 'pending';
            const recoveredEntry: OutboxEntry = {
                id: op.operationId,
                clientOrderUuid: op.operationId,
                data: op.operationType === 'POS_ADD_ITEMS'
                    ? sanitizeAddItemsOutboxPayload({ ...op.payload, clientOperationUuid: op.operationId, sessionId: op.sessionId })
                    : sanitizeOrderOutboxPayload({ ...op.payload, clientOrderUuid: op.operationId, clientSubmittedAt: op.createdAt }),
                status: initialStatus,
                createdAt: op.createdAt,
                attemptCount: op.attemptCount || 0,
                kind: op.operationType === 'POS_ADD_ITEMS' ? 'add-items' : 'order',
                orderId: op.operationType === 'POS_ADD_ITEMS' ? (op.resourceId || undefined) : undefined,
                intentId: op.intentId,
                scope: opScope,
                scopeKey: buildOutboxScopeKey(opScope),
                requiresApproval: op.requiresApproval,
                errorCode: !scopeMatches
                    ? 'OUTBOX_SCOPE_MISMATCH'
                    : (op.requiresApproval ? 'MANAGER_APPROVAL_REQUIRED' : (op.errorCode || 'OPERATION_UNCERTAIN')),
                error: 'تمت استعادة العملية المالية غير المكتملة من السجل المحلي للمتابعة.'
            };
            if (typeof indexedDB !== 'undefined') {
                await outboxStore.saveEntryWithUncertainOperation(
                    recoveredEntry,
                    recoveredEntry.errorCode || 'OPERATION_UNCERTAIN',
                    op.requiresApproval
                );
            }
            outboxByOpId.add(op.operationId);
            enqueued += 1;
            continue;
        }

        if ((op.operationType === 'POS_CASH_IN' || op.operationType === 'POS_CASH_OUT') && (!opStationId || !opSessionId)) {
            await pendingFinancialOperationService.markNeedsAttention(op.operationId, 'OUTBOX_SCOPE_UNVERIFIED', expiredLease);
            flaggedAttention += 1;
            continue;
        }

        const lookupPerm = canLookupEntryInCurrentEnvironment(opScope, currentScope);
        if (!lookupPerm.allowed || !token) continue;
        try {
            const lookup = await lookupEntryOperationStatus(baseUrl, token, op.operationType, op.operationId);
            if (lookup.status === 'COMMITTED') {
                await pendingFinancialOperationService.markCommitted(op.operationId, lookup.result || {}, {
                    reconciliationVerified: true
                });
                committed += 1;
            } else if (lookup.status === 'REJECTED') {
                await pendingFinancialOperationService.markRejected(op.operationId, lookup.errorCode, {
                    serverConfirmedRejection: true,
                    ...(expiredLease || {})
                });
            } else if (op.databaseEpoch !== currentScope.databaseEpoch) {
                await pendingFinancialOperationService.markNeedsAttention(op.operationId, 'DATABASE_EPOCH_MISMATCH', expiredLease);
                flaggedAttention += 1;
            }
        } catch {
            // Keep uncertain until server verification succeeds
        }
    }

    return { enqueued, committed, flaggedAttention };
}

async function performPendingOrderSync(
    isLeaseStillValid: () => Promise<boolean> = async () => true
): Promise<void> {
    const baseUrl = resolveActiveApiBaseUrl();
    const initialToken = getAccessToken();
    const initialScope = initialToken ? await resolveCurrentRuntimeScope(baseUrl, true) : null;
    if (initialScope && await isLeaseStillValid()) {
        await recoverPendingFinancialOperations(initialScope).catch(() => undefined);
    }

    const interrupted = await outboxStore.getAll('syncing');
    for (const entry of interrupted) {
        if (!(await isLeaseStillValid())) return;
        const linkedOp = await pendingFinancialOperationService.getById(entry.clientOrderUuid).catch(() => null);
        if (linkedOp && hasActiveSubmissionLease(linkedOp)) {
            continue;
        }
        await outboxStore.update(entry.id, { status: 'pending' });
    }

    // Reconcile any previously synced outbox entries whose durable financial operation remained unresolved.
    const alreadySynced = await outboxStore.getAll('synced');
    for (const syncedEntry of alreadySynced) {
        if (!(await isLeaseStillValid())) return;
        try {
            const linkedOp = await pendingFinancialOperationService.getById(syncedEntry.clientOrderUuid);
            if (linkedOp && linkedOp.status !== 'COMMITTED' && linkedOp.status !== 'REJECTED') {
                await finalizeOutboxOperation(syncedEntry, syncedEntry.serverResult || {});
            }
        } catch {
            // Skip if store is temporarily unavailable
        }
    }

    const pending = await outboxStore.getAll('pending');
    const attentionApprovalEntries = (await outboxStore.getAll('needs-attention'))
        .filter(e => e.requiresApproval);
    if (pending.length === 0 && attentionApprovalEntries.length === 0) {
        await emitPendingCount();
        return;
    }

    let token = getAccessToken();
    if (!token) {
        await emitPendingCount();
        return;
    }

    const currentScope = initialScope || await resolveCurrentRuntimeScope(baseUrl, true);
    if (!currentScope) {
        await emitPendingCount();
        return;
    }

    const cycleIdentity = {
        baseUrl,
        installationId: currentScope.installationId,
        databaseEpoch: currentScope.databaseEpoch,
        userId: currentScope.userId,
        branchId: currentScope.branchId ?? null,
        stationId: currentScope.stationId,
        sessionId: currentScope.sessionId ?? null
    };

    // First verify if approval-gated uncertain offline orders actually committed on server before.
    for (const approvalEntry of attentionApprovalEntries) {
        const lookupPerm = canLookupEntryInCurrentEnvironment(approvalEntry.scope, currentScope);
        if (!lookupPerm.allowed) continue;
        const verified = await verifyCycleStillValid(cycleIdentity, isLeaseStillValid);
        if (!verified.ok) break;
        const opType: FinancialOperationType = approvalEntry.kind === 'add-items' ? 'POS_ADD_ITEMS' : 'POS_ORDER';
        try {
            const lookup = await lookupEntryOperationStatus(baseUrl, verified.token, opType, approvalEntry.clientOrderUuid);
            if (lookup.status === 'COMMITTED') {
                await finalizeOutboxOperation(approvalEntry, lookup.result || {});
            } else if (lookup.status === 'REJECTED') {
                await outboxStore.update(approvalEntry.id, {
                    status: 'needs-attention',
                    errorCode: lookup.errorCode || 'REJECTED',
                    lastAttemptAt: new Date().toISOString()
                });
                await pendingFinancialOperationService.markRejected(
                    approvalEntry.clientOrderUuid,
                    lookup.errorCode,
                    { serverConfirmedRejection: true }
                ).catch(() => undefined);
            }
        } catch {
            // Leave awaiting manager approval / manual confirmation
        }
    }

    let refreshedThisCycle = false;

    for (const entry of pending) {
        if (entry.nextRetryAt && new Date(entry.nextRetryAt).getTime() > Date.now()) {
            continue;
        }
        const linkedOpBeforeSync = await pendingFinancialOperationService.getById(entry.clientOrderUuid).catch(() => null);
        if (linkedOpBeforeSync && hasActiveSubmissionLease(linkedOpBeforeSync)) {
            continue;
        }

        const preLookupVerify = await verifyCycleStillValid(cycleIdentity, isLeaseStillValid);
        if (!preLookupVerify.ok) {
            break;
        }
        token = preLookupVerify.token;

        const opType: FinancialOperationType = entry.kind === 'add-items' ? 'POS_ADD_ITEMS' : 'POS_ORDER';

        // Phase 5.3 Step 1: Lookup is allowed even if old POS session closed or epoch rotated, as long as installation/user/branch match.
        const lookupCheck = canLookupEntryInCurrentEnvironment(entry.scope, currentScope);
        if (!lookupCheck.allowed) {
            await outboxStore.update(entry.id, {
                status: 'needs-attention',
                errorCode: lookupCheck.reason?.startsWith('DATABASE_EPOCH_MISMATCH')
                    ? 'DATABASE_EPOCH_MISMATCH'
                    : 'OUTBOX_SCOPE_MISMATCH',
                error: lookupCheck.reason || 'OUTBOX_SCOPE_MISMATCH',
                lastAttemptAt: new Date().toISOString()
            });
            continue;
        }

        try {
            const lookup = await lookupEntryOperationStatus(baseUrl, token, opType, entry.clientOrderUuid);
            if (lookup.status === 'COMMITTED') {
                await finalizeOutboxOperation(entry, lookup.result || {});
                continue;
            }
            if (lookup.status === 'REJECTED') {
                await outboxStore.update(entry.id, {
                    status: 'needs-attention',
                    errorCode: lookup.errorCode || 'REJECTED',
                    error: lookup.errorCode || 'تم رفض العملية على الخادم.',
                    lastAttemptAt: new Date().toISOString()
                });
                await pendingFinancialOperationService.markRejected(
                    entry.clientOrderUuid,
                    lookup.errorCode,
                    { serverConfirmedRejection: true }
                ).catch(() => undefined);
                continue;
            }
        } catch {
            // Proceed only after re-verifying replay scope & lease.
        }

        // Phase 5.3 Step 2: Replay requires exact active session, station, and database epoch match.
        const scopeCheck = hasMatchingOutboxScope(entry.scope, currentScope);
        if (!scopeCheck.matches) {
            const scopeErrorCode = scopeCheck.reason === 'DATABASE_EPOCH_UNVERIFIED'
                ? 'DATABASE_EPOCH_UNVERIFIED'
                : scopeCheck.reason?.startsWith('DATABASE_EPOCH_MISMATCH')
                    ? 'DATABASE_EPOCH_MISMATCH'
                    : 'OUTBOX_SCOPE_MISMATCH';
            await outboxStore.update(entry.id, {
                status: 'needs-attention',
                errorCode: scopeErrorCode,
                error: scopeCheck.reason || scopeErrorCode,
                lastAttemptAt: new Date().toISOString()
            });
            continue;
        }

        if (entry.requiresApproval) {
            await outboxStore.update(entry.id, {
                status: 'needs-attention',
                errorCode: 'MANAGER_APPROVAL_REQUIRED',
                error: 'تتطلب هذه العملية موافقة مدير جديدة قبل إعادة الإرسال.',
                lastAttemptAt: new Date().toISOString()
            });
            continue;
        }

        // Mandatory verified operation lease before any financial POST (NO VERIFIED OPERATION LEASE = NO FINANCIAL POST).
        if (!linkedOpBeforeSync) {
            await outboxStore.update(entry.id, {
                status: 'needs-attention',
                errorCode: 'LEGACY_OPERATION_UNVERIFIED',
                error: 'عملية محلية لا تملك سجل عملية مالية موثقاً — تتطلب مراجعة يدوية قبل إعادة الإرسال.',
                lastAttemptAt: new Date().toISOString()
            });
            continue;
        }
        if (linkedOpBeforeSync.status === 'COMMITTED') {
            await finalizeOutboxOperation(entry, (linkedOpBeforeSync.result as Record<string, unknown>) || {});
            continue;
        }
        if (linkedOpBeforeSync.status === 'REJECTED') {
            await outboxStore.update(entry.id, {
                status: 'needs-attention',
                errorCode: linkedOpBeforeSync.errorCode || 'REJECTED',
                error: linkedOpBeforeSync.errorCode || 'تم رفض العملية على الخادم.',
                lastAttemptAt: new Date().toISOString()
            });
            continue;
        }
        if (linkedOpBeforeSync.status !== 'DRAFT' && linkedOpBeforeSync.status !== 'UNCERTAIN') {
            continue;
        }

        const ownerId = generateOperationUuid();
        const attemptId = generateOperationUuid();
        let leasedOp: PendingFinancialOperation | null = null;
        try {
            leasedOp = await pendingFinancialOperationService.markSubmitting(entry.clientOrderUuid, { ownerId, attemptId });
        } catch (leaseErr) {
            if (leaseErr instanceof Error && leaseErr.message === 'DATABASE_EPOCH_MISMATCH') {
                await outboxStore.update(entry.id, {
                    status: 'needs-attention',
                    errorCode: 'DATABASE_EPOCH_MISMATCH',
                    error: leaseErr.message,
                    lastAttemptAt: new Date().toISOString()
                });
            }
            continue;
        }
        if (!verifyOwnedActiveLease(leasedOp, ownerId, attemptId)) {
            continue;
        }
        const syncLease: { ownerId: string; attemptId: string } = { ownerId, attemptId };

        await outboxStore.update(entry.id, { status: 'syncing' });

        // Re-verify identity, auth session, and operation lease right before POST.
        const prePostVerify = await verifyCycleStillValid(cycleIdentity, isLeaseStillValid);
        if (!prePostVerify.ok) {
            await outboxStore.update(entry.id, { status: 'pending' });
            await pendingFinancialOperationService.markUncertain(
                entry.clientOrderUuid,
                'OPERATION_UNCERTAIN',
                undefined,
                syncLease
            ).catch(() => undefined);
            break;
        }
        token = prePostVerify.token;

        const prePostOp = await pendingFinancialOperationService.getById(entry.clientOrderUuid).catch(() => null);
        if (
            !verifyOwnedActiveLease(prePostOp, syncLease.ownerId, syncLease.attemptId)
            || prePostOp.databaseEpoch !== currentScope.databaseEpoch
            || Number(prePostOp.userId) !== Number(currentScope.userId)
            || Number(prePostOp.branchId) !== Number(currentScope.branchId)
        ) {
            await outboxStore.update(entry.id, { status: 'pending' });
            break;
        }
        if ((prePostOp.submissionLeaseUntil || 0) - Date.now() < 15_000) {
            const renewed = await pendingFinancialOperationService.renewSubmissionLease(entry.clientOrderUuid, syncLease).catch(() => null);
            if (!verifyOwnedActiveLease(renewed, syncLease.ownerId, syncLease.attemptId)) {
                await outboxStore.update(entry.id, { status: 'pending' });
                break;
            }
        }

        const path = entry.kind === 'add-items' && entry.orderId
            ? `/pos/orders/${entry.orderId}/add-items`
            : '/pos/orders';
        const cleanPayload = entry.kind === 'add-items'
            ? sanitizeAddItemsOutboxPayload(entry.data)
            : sanitizeOrderOutboxPayload(entry.data);

        const releaseOpLeaseAfterError = async (classified: ReturnType<typeof classifyOutboxSyncError>) => {
            if (!syncLease) return;
            if (classified.action === 'needs-attention') {
                await pendingFinancialOperationService.markNeedsAttention(
                    entry.clientOrderUuid,
                    classified.code || 'OUTBOX_SYNC_FAILED',
                    syncLease
                ).catch(() => undefined);
            } else {
                await pendingFinancialOperationService.markUncertain(
                    entry.clientOrderUuid,
                    classified.code || 'OPERATION_UNCERTAIN',
                    undefined,
                    syncLease
                ).catch(() => undefined);
            }
        };

        const attemptSync = async (activeToken: string) => apiFetch<Record<string, unknown>>(baseUrl, path, {
            method: 'POST',
            body: JSON.stringify(cleanPayload),
            headers: {
                'Content-Type': 'application/json',
                ...(entry.scope?.databaseEpoch ? { 'X-DMS-Database-Epoch': entry.scope.databaseEpoch } : {}),
                ...(entry.scope?.installationId ? { 'X-DMS-Installation-Id': entry.scope.installationId } : {})
            },
            skipAuthRefresh: true
        }, activeToken);

        try {
            const result = await attemptSync(token);
            await finalizeOutboxOperation(entry, result);
        } catch (err: unknown) {
            const classified = classifyOutboxSyncError(err);
            if (classified.action === 'auth-refresh') {
                if (!refreshedThisCycle && outboxAuthRefreshHandler) {
                    refreshedThisCycle = true;
                    const nextToken = await outboxAuthRefreshHandler(baseUrl).catch(() => null);
                    const postRefreshVerify = nextToken
                        ? await verifyCycleStillValid(cycleIdentity, isLeaseStillValid)
                        : { ok: false as const };
                    if (nextToken && postRefreshVerify.ok) {
                        token = postRefreshVerify.token;
                        try {
                            const retryResult = await attemptSync(token);
                            await finalizeOutboxOperation(entry, retryResult);
                            continue;
                        } catch (retryErr) {
                            const retryClassified = classifyOutboxSyncError(retryErr);
                            if (retryClassified.action === 'auth-refresh') {
                                await releaseOpLeaseAfterError(retryClassified);
                                await outboxStore.update(entry.id, {
                                    status: 'pending',
                                    errorCode: 'UNAUTHORIZED',
                                    error: 'انتهت صلاحية الجلسة. يرجى إعادة تسجيل الدخول.',
                                    lastAttemptAt: new Date().toISOString()
                                });
                                break;
                            }
                            await releaseOpLeaseAfterError(retryClassified);
                            await handleFailureClassification(entry, retryClassified);
                            continue;
                        }
                    }
                }
                await releaseOpLeaseAfterError(classified);
                await outboxStore.update(entry.id, {
                    status: 'pending',
                    errorCode: 'UNAUTHORIZED',
                    error: 'انتهت صلاحية الجلسة. يرجى إعادة تسجيل الدخول.',
                    lastAttemptAt: new Date().toISOString()
                });
                break;
            }

            await releaseOpLeaseAfterError(classified);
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
    syncInFlight = withCrossTabSyncLock((isLeaseValid) => performPendingOrderSync(isLeaseValid));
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

export type UnifiedPendingBucket = 'savedLocally' | 'syncing' | 'needsApproval' | 'uncertain' | 'needsReview';

export interface UnifiedPendingCenterItem {
    compositeKey: string;
    operationId: string;
    installationId: string;
    databaseEpoch: string;
    bucket: UnifiedPendingBucket;
    outboxEntry?: OutboxEntry;
    financialOp?: PendingFinancialOperation;
    retryAllowed: boolean;
    retryBlockedReason?: string;
    discardAllowed: boolean;
    discardReason?: string;
}

const NON_RETRYABLE_OUTBOX_CODES = new Set([
    'DATABASE_EPOCH_MISMATCH',
    'DATABASE_EPOCH_UNVERIFIED',
    'OUTBOX_SCOPE_MISMATCH',
    'OUTBOX_SCOPE_UNVERIFIED',
    'LEGACY_OPERATION_UNVERIFIED',
    'MANAGER_APPROVAL_REQUIRED',
    'REJECTED'
]);

export function evaluateOutboxEntryActions(
    entry: OutboxEntry | undefined,
    op: PendingFinancialOperation | undefined,
    scope: PendingCenterScope
): {
    retryAllowed: boolean;
    retryBlockedReason?: string;
    discardAllowed: boolean;
    discardReason?: string;
} {
    const isBlockedCode = Boolean(
        (entry?.errorCode && NON_RETRYABLE_OUTBOX_CODES.has(entry.errorCode))
        || (op?.errorCode && NON_RETRYABLE_OUTBOX_CODES.has(op.errorCode))
    );
    const epochMismatch = Boolean(
        (entry?.scope?.databaseEpoch && entry.scope.databaseEpoch !== scope.databaseEpoch)
        || (op?.databaseEpoch && op.databaseEpoch !== scope.databaseEpoch)
    );
    const scopeMismatch = Boolean(
        entry?.scope
        && (
            entry.scope.installationId !== scope.installationId
            || Number(entry.scope.userId) !== Number(scope.userId)
            || Number(entry.scope.branchId) !== Number(scope.branchId)
        )
    );
    const missingOriginalOp = !op;

    let retryBlockedReason: string | undefined;
    if (missingOriginalOp) {
        retryBlockedReason = 'لا يوجد سجل عملية مالية موثق لهذه المعاملة.';
    } else if (epochMismatch || entry?.errorCode === 'DATABASE_EPOCH_MISMATCH' || op?.errorCode === 'DATABASE_EPOCH_MISMATCH') {
        retryBlockedReason = 'تغيرت نسخة قاعدة البيانات؛ تجب المراجعة قبل أي إجراء.';
    } else if (scopeMismatch || entry?.errorCode === 'OUTBOX_SCOPE_MISMATCH' || entry?.errorCode === 'OUTBOX_SCOPE_UNVERIFIED') {
        retryBlockedReason = 'نطاق العملية لا يطابق الجلسة أو الفرع الحالي.';
    } else if (entry?.requiresApproval || op?.requiresApproval || entry?.errorCode === 'MANAGER_APPROVAL_REQUIRED') {
        retryBlockedReason = 'تتطلب العملية موافقة مدير جديدة.';
    } else if (hasActiveSubmissionLease(op)) {
        retryBlockedReason = 'العملية قيد الإرسال حالياً بقفل نشط.';
    } else if (isBlockedCode) {
        retryBlockedReason = entry?.errorCode || op?.errorCode;
    }

    const retryAllowed = Boolean(
        entry
        && !retryBlockedReason
        && (entry.status === 'pending' || entry.status === 'failed')
    );

    const discardAllowed = Boolean(entry && isEntrySafeToDiscard(entry));
    const discardReason = discardAllowed
        ? (entry?.status === 'synced' ? 'العملية مزامنة بالكامل على الخادم.' : 'العملية مرفوضة نهائياً من الخادم.')
        : undefined;

    return { retryAllowed, retryBlockedReason, discardAllowed, discardReason };
}

export async function getUnifiedPendingCenterItems(
    scope: PendingCenterScope | null | undefined,
    options: { includeBranchOperations?: boolean } = {}
): Promise<UnifiedPendingCenterItem[]> {
    if (
        !scope
        || !scope.installationId?.trim()
        || !scope.databaseEpoch?.trim()
        || scope.databaseEpoch === 'unknown'
        || !Number.isInteger(Number(scope.userId))
        || Number(scope.userId) <= 0
        || !Number.isInteger(Number(scope.branchId))
        || Number(scope.branchId) <= 0
    ) {
        return [];
    }

    const [allOutbox, scopedOps] = await Promise.all([
        typeof indexedDB !== 'undefined' ? outboxStore.getAll() : Promise.resolve<OutboxEntry[]>([]),
        pendingFinancialOperationService.listUnresolvedScoped(scope, options)
    ]);

    const scopedOutbox = allOutbox.filter((entry) => {
        if (entry.status === 'synced') return false;
        const entryScope = entry.scope;
        if (!entryScope) return false;
        if (entryScope.installationId !== scope.installationId) return false;
        if (entryScope.databaseEpoch !== scope.databaseEpoch) return false;
        if (Number(entryScope.branchId) !== Number(scope.branchId)) return false;
        if (!options.includeBranchOperations && Number(entryScope.userId) !== Number(scope.userId)) return false;
        return true;
    });

    const merged = new Map<string, { entry?: OutboxEntry; op?: PendingFinancialOperation }>();
    const makeKey = (inst: string, epoch: string, opId: string) => `${inst}::${epoch}::${opId}`;

    for (const entry of scopedOutbox) {
        const inst = entry.scope!.installationId;
        const epoch = entry.scope!.databaseEpoch!;
        const key = makeKey(inst, epoch, entry.clientOrderUuid);
        merged.set(key, { entry });
    }

    for (const op of scopedOps) {
        const key = makeKey(op.installationId, op.databaseEpoch, op.operationId);
        const existing = merged.get(key) || {};
        merged.set(key, { ...existing, op });
    }

    const items: UnifiedPendingCenterItem[] = [];
    for (const [compositeKey, { entry, op }] of merged.entries()) {
        const operationId = op?.operationId || entry!.clientOrderUuid;
        const installationId = op?.installationId || entry!.scope!.installationId;
        const databaseEpoch = op?.databaseEpoch || entry!.scope!.databaseEpoch!;

        let bucket: UnifiedPendingBucket = 'savedLocally';
        if (op?.status === 'NEEDS_ATTENTION' || entry?.status === 'needs-attention' || entry?.status === 'failed') {
            bucket = 'needsReview';
        } else if (op?.requiresApproval || entry?.requiresApproval || op?.errorCode === 'MANAGER_APPROVAL_REQUIRED' || entry?.errorCode === 'MANAGER_APPROVAL_REQUIRED') {
            bucket = 'needsApproval';
        } else if (op?.status === 'SUBMITTING' || entry?.status === 'syncing') {
            bucket = 'syncing';
        } else if (op?.status === 'UNCERTAIN') {
            bucket = 'uncertain';
        }

        const actionState = evaluateOutboxEntryActions(entry, op, scope);
        items.push({
            compositeKey,
            operationId,
            installationId,
            databaseEpoch,
            bucket,
            outboxEntry: entry,
            financialOp: op,
            ...actionState
        });
    }

    return items;
}

export async function retryOutboxEntry(id: string): Promise<void> {
    const entries = await outboxStore.getAll();
    const entry = entries.find(e => e.id === id);
    if (!entry) return;
    if (entry.status === 'synced') return;
    if (entry.errorCode && NON_RETRYABLE_OUTBOX_CODES.has(entry.errorCode)) {
        throw new Error(`لا يمكن إعادة المحاولة تلقائياً للعملية (${entry.errorCode}).`);
    }
    const op = await pendingFinancialOperationService.getById(entry.clientOrderUuid).catch(() => null);
    if (!op) {
        throw new Error('لا يمكن إعادة المحاولة: سجل العملية المالية غير موجود.');
    }
    if (op.status === 'COMMITTED' || op.status === 'REJECTED' || op.status === 'NEEDS_ATTENTION') {
        throw new Error(`حالة العملية (${op.status}) لا تسمح بإعادة الإرسال التلقائي.`);
    }
    if (hasActiveSubmissionLease(op)) {
        throw new Error('OPERATION_ALREADY_SUBMITTING');
    }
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

function appendOutboxAuditRecord(record: Record<string, unknown>): void {
    try {
        if (typeof localStorage === 'undefined') return;
        const raw = localStorage.getItem(OUTBOX_AUDIT_STORAGE_KEY);
        const list = raw ? (JSON.parse(raw) as Array<Record<string, unknown>>) : [];
        list.push({ ...record, recordedAt: new Date().toISOString() });
        localStorage.setItem(OUTBOX_AUDIT_STORAGE_KEY, JSON.stringify(list.slice(-200)));
    } catch {
        // Best effort audit trail
    }
}

export function isEntrySafeToDiscard(
    entry: OutboxEntry,
    options?: { serverSettlementRef?: string; serverSettlementVerified?: boolean }
): boolean {
    if (entry.status === 'synced') return true;
    if (entry.errorCode === 'REJECTED') return true;
    return Boolean(
        options?.serverSettlementVerified === true
        && options?.serverSettlementRef
        && options.serverSettlementRef.trim().length > 0
        && entry.serverResult
    );
}

export async function discardOutboxEntry(
    id: string,
    options?: { serverSettlementRef?: string; serverSettlementVerified?: boolean }
): Promise<void> {
    const entries = await outboxStore.getAll();
    const entry = entries.find(e => e.id === id);
    if (!entry) return;
    if (!isEntrySafeToDiscard(entry, options)) {
        throw new Error('لا يمكن حذف عملية مالية غير محسومة قبل وجود تأكيد أو مرجع تسوية موثق من الخادم.');
    }
    appendOutboxAuditRecord({
        action: 'OUTBOX_ENTRY_CLOSED',
        operationId: entry.clientOrderUuid,
        previousStatus: entry.status,
        errorCode: entry.errorCode || null,
        reason: options?.serverSettlementRef || entry.status
    });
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

export async function clearFailedOrders(): Promise<number> {
    const entries = await outboxStore.getAll();
    let removed = 0;
    for (const entry of entries) {
        if (entry.status === 'synced' || entry.errorCode === 'REJECTED') {
            appendOutboxAuditRecord({
                action: 'OUTBOX_CLEANUP_FINALIZED',
                operationId: entry.clientOrderUuid,
                previousStatus: entry.status,
                errorCode: entry.errorCode || null
            });
            await outboxStore.remove(entry.id);
            removed += 1;
        }
    }
    await emitPendingCount();
    return removed;
}
