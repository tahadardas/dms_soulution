import {
    outboxStore,
    OutboxEntry,
    OutboxScope,
    buildOutboxScopeKey,
    type AttemptLease,
    type DurableQueueResult,
    type OutboxBookkeeping
} from './outboxStore';
import { fingerprintFinancialPayload, sanitizeFinancialOperationPayload, canonicalizeFinancialPayload } from './financialPayload';
import {
    buildDispatchResponseProof,
    buildServerLookupProof,
    type ServerOperationLookup,
    type ServerReconciliationProof,
    type TransitionRequest
} from './financialStateEngine';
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

/** A badge refresh failing must never be reported as a failed durable write. */
async function emitPendingCountSafely(): Promise<void> {
    try {
        await emitPendingCount();
    } catch (error) {
        console.warn('[outbox] pending counters could not be refreshed', error);
    }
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
        lease?: AttemptLease;
    }
): Promise<DurableQueueResult> {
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
    const outcome = await persistQueueEntry(entry, options?.atomicWithOperation, {
        errorCode: options?.errorCode || (options?.requiresApproval ? 'MANAGER_APPROVAL_REQUIRED' : 'OPERATION_UNCERTAIN'),
        requiresApproval: options?.requiresApproval,
        lease: options?.lease
    });
    await emitPendingCountSafely();
    return outcome;
}

async function persistQueueEntry(
    entry: OutboxEntry,
    atomicWithOperation: boolean | undefined,
    options: { errorCode: string; requiresApproval?: boolean; lease?: AttemptLease }
): Promise<DurableQueueResult> {
    if (atomicWithOperation) {
        return outboxStore.saveEntryWithUncertainOperation(entry, options.errorCode, options.requiresApproval, options.lease);
    }
    await outboxStore.add(entry);
    return { status: 'QUEUED', operationId: entry.clientOrderUuid };
}

export async function saveAddItemsOffline(
    orderId: string,
    items: Record<string, unknown>,
    clientOperationUuid: string,
    scope?: OutboxScope,
    options?: { atomicWithOperation?: boolean; errorCode?: string; lease?: AttemptLease }
): Promise<DurableQueueResult> {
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
    const outcome = await persistQueueEntry(entry, options?.atomicWithOperation, {
        errorCode: options?.errorCode || 'OPERATION_UNCERTAIN',
        lease: options?.lease
    });
    await emitPendingCountSafely();
    return outcome;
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
): Promise<ServerOperationLookup> {
    try {
        return await apiFetch<ServerOperationLookup>(
            baseUrl,
            `/operations/${encodeURIComponent(operationType)}/${encodeURIComponent(operationId)}`,
            { method: 'GET', skipAuthRefresh: true },
            token
        );
    } catch (err) {
        if (err instanceof ApiError && err.status === 404) {
            return { status: 'NOT_FOUND' };
        }
        throw err;
    }
}

const entryOperationType = (entry: OutboxEntry): FinancialOperationType =>
    entry.kind === 'add-items' ? 'POS_ADD_ITEMS' : 'POS_ORDER';

const entryIdentity = (entry: OutboxEntry) => ({
    operationId: entry.clientOrderUuid,
    operationType: entryOperationType(entry),
    installationId: entry.scope?.installationId ?? '',
    databaseEpoch: entry.scope?.databaseEpoch ?? '',
    branchId: Number(entry.scope?.branchId)
});

/** Applies a settled server answer to the queued entry. Returns false while the outcome is open. */
async function settleEntryFromLookup(entry: OutboxEntry, lookup: ServerOperationLookup): Promise<boolean> {
    const proof = buildServerLookupProof(entryIdentity(entry), lookup);
    if (!proof) return false;
    if (proof.outcome === 'COMMITTED') {
        await finalizeOutboxOperation(entry, proof);
        return true;
    }
    const code = proof.errorCode || 'REJECTED';
    await outboxStore.recordAttemptOutcome(
        entry.id,
        { target: 'REJECTED', proof },
        { status: 'needs-attention', errorCode: 'REJECTED', error: code, lastAttemptAt: new Date().toISOString() },
        code
    );
    return true;
}

async function finalizeOutboxOperation(
    entry: OutboxEntry,
    proof: ServerReconciliationProof
): Promise<void> {
    await outboxStore.finalizeOperationInSingleTransaction(entry.id, proof, new Date().toISOString());
}

export class DispatchRefusedError extends Error {
    readonly code = 'DISPATCH_REFUSED';
    constructor(readonly reason: string) {
        super(`DISPATCH_REFUSED:${reason}`);
        this.name = 'DispatchRefusedError';
    }
}

export interface OwnedDispatchRequest {
    operationId: string;
    lease: { ownerId: string; attemptId: string };
    path: string;
    /** The wire body. Any field also present in the frozen operation payload must equal it. */
    body: Record<string, unknown>;
    baseUrl?: string;
    timeoutMs?: number;
    /** Extra conditions of the caller (sync cycle identity, cross-tab lock) checked before each send. */
    assertStillValid?: () => Promise<boolean>;
    refreshAuth?: ((baseUrl: string) => Promise<string | null>) | null;
    /** Persists a confirmed success. Defaults to committing the pending operation. */
    commit?: (proof: ServerReconciliationProof) => Promise<unknown>;
}

const DEFAULT_DISPATCH_TIMEOUT_MS = 30_000;
const LEASE_SAFETY_MARGIN_MS = 5_000;
const RUNTIME_SCOPED_TYPES = new Set<FinancialOperationType>(['POS_ORDER', 'POS_ADD_ITEMS']);

async function authorizeDispatch(request: OwnedDispatchRequest, baseUrl: string, token: string | null): Promise<PendingFinancialOperation> {
    if (!token) throw new DispatchRefusedError('AUTH_SESSION_MISSING');
    if (request.assertStillValid && !(await request.assertStillValid())) {
        throw new DispatchRefusedError('CYCLE_NO_LONGER_VALID');
    }
    let operation = await pendingFinancialOperationService.getById(request.operationId);
    if (!verifyOwnedActiveLease(operation, request.lease.ownerId, request.lease.attemptId)) {
        throw new DispatchRefusedError('SUBMISSION_LEASE_MISMATCH');
    }
    const identity = await ensureServerIdentityInfo(baseUrl, { preferCached: true });
    if (identity?.installationId !== operation.installationId || identity.databaseEpoch !== operation.databaseEpoch) {
        throw new DispatchRefusedError('DATABASE_IDENTITY_CHANGED');
    }
    const sessionUser = readAuthSession<{ id?: number | string }>(
        typeof sessionStorage !== 'undefined' ? sessionStorage : undefined
    ).user;
    if (sessionUser?.id !== undefined && Number(sessionUser.id) !== Number(operation.userId)) {
        throw new DispatchRefusedError('USER_CHANGED');
    }
    const runtime = RUNTIME_SCOPED_TYPES.has(operation.operationType) ? runtimeScopeProvider?.() : null;
    if (runtime && (
        Number(runtime.userId) !== Number(operation.userId)
        || Number(runtime.branchId) !== Number(operation.branchId)
        || (operation.stationId && runtime.stationId !== operation.stationId)
        || (operation.sessionId && runtime.sessionId !== operation.sessionId)
    )) {
        throw new DispatchRefusedError('SCOPE_CHANGED');
    }
    assertFrozenPayload(operation, request.body);
    const required = (request.timeoutMs ?? DEFAULT_DISPATCH_TIMEOUT_MS) + LEASE_SAFETY_MARGIN_MS;
    if ((operation.submissionLeaseUntil || 0) - Date.now() < required) {
        operation = await pendingFinancialOperationService.renewSubmissionLease(
            request.operationId,
            { ...request.lease, leaseTtlMs: required + LEASE_SAFETY_MARGIN_MS }
        );
        if (!verifyOwnedActiveLease(operation, request.lease.ownerId, request.lease.attemptId)) {
            throw new DispatchRefusedError('SUBMISSION_LEASE_MISMATCH');
        }
    }
    return operation;
}

function assertFrozenPayload(operation: PendingFinancialOperation, body: Record<string, unknown>): void {
    if (fingerprintFinancialPayload(operation.operationType, operation.payload) !== operation.payloadFingerprint) {
        throw new DispatchRefusedError('FROZEN_PAYLOAD_ALTERED');
    }
    // Compare through the wire format so omitted and undefined fields are treated alike.
    const wire = sanitizeFinancialOperationPayload(
        operation.operationType,
        JSON.parse(JSON.stringify(body)) as Record<string, unknown>
    );
    for (const [key, value] of Object.entries(wire)) {
        if (key in operation.payload && canonicalizeFinancialPayload(value) !== canonicalizeFinancialPayload(operation.payload[key])) {
            throw new DispatchRefusedError(`PAYLOAD_MISMATCH:${key}`);
        }
    }
}

/**
 * The only path that POSTs a tracked financial operation. Ownership, identity, scope and the frozen
 * payload are re-verified before the first send and again before the send that follows an auth
 * refresh. A timeout proves nothing; the caller keeps the same operation id.
 */
export async function dispatchOwnedFinancialOperation<T = Record<string, unknown>>(
    request: OwnedDispatchRequest
): Promise<{ result: T; proof: ServerReconciliationProof }> {
    const baseUrl = request.baseUrl ?? resolveActiveApiBaseUrl();
    const timeoutMs = request.timeoutMs ?? DEFAULT_DISPATCH_TIMEOUT_MS;
    const send = (operation: PendingFinancialOperation, token: string) => apiFetch<T>(baseUrl, request.path, {
        method: 'POST',
        body: JSON.stringify(request.body),
        headers: {
            'Content-Type': 'application/json',
            'X-DMS-Database-Epoch': operation.databaseEpoch,
            'X-DMS-Installation-Id': operation.installationId
        },
        timeoutMs,
        skipAuthRefresh: true
    }, token);

    let token = getAccessToken();
    let operation = await authorizeDispatch(request, baseUrl, token);
    let result: T;
    try {
        result = await send(operation, token!);
    } catch (error) {
        const refresh = request.refreshAuth === undefined ? outboxAuthRefreshHandler : request.refreshAuth;
        if (!(error instanceof ApiError && error.status === 401) || !refresh) throw error;
        token = await refresh(baseUrl).catch(() => null);
        if (!token) throw error;
        try {
            operation = await authorizeDispatch(request, baseUrl, token);
        } catch (refusal) {
            console.warn('[dispatch] retry after auth refresh refused', refusal);
            throw error;
        }
        result = await send(operation, token);
    }

    const proof = buildDispatchResponseProof(operation, result);
    try {
        if (request.commit) await request.commit(proof);
        else await pendingFinancialOperationService.markCommitted(request.operationId, result, { proof });
    } catch (error) {
        // The server confirmed the operation; a local write failure is reconciled by lookup later.
        console.error('[dispatch] confirmed operation could not be recorded locally', error);
    }
    return { result, proof };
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

    const outboxByOpId = new Set<string>();
    if (typeof indexedDB !== 'undefined') {
        for (const candidate of candidates) {
            if (await outboxStore.get(candidate.operationId)) outboxByOpId.add(candidate.operationId);
        }
    }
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
                    await outboxStore.saveEntryAndMarkNeedsAttention(unverifiedEntry, 'OUTBOX_SCOPE_UNVERIFIED', expiredLease);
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
                    op.requiresApproval,
                    expiredLease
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
            if (op.databaseEpoch !== currentScope.databaseEpoch) {
                // A restored database cannot give evidence about an operation from another epoch.
                await pendingFinancialOperationService.markNeedsAttention(op.operationId, 'DATABASE_EPOCH_MISMATCH', expiredLease);
                flaggedAttention += 1;
                continue;
            }
            const lookup = await lookupEntryOperationStatus(baseUrl, token, op.operationType, op.operationId);
            if (lookup.status === 'COMMITTED' || lookup.status === 'REJECTED') {
                await pendingFinancialOperationService.applyServerLookup(op.operationId, lookup);
                if (lookup.status === 'COMMITTED') committed += 1;
            }
        } catch (error) {
            console.warn('[outbox] operation remains unconfirmed', error);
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
        const linkedOp = await pendingFinancialOperationService.getById(entry.clientOrderUuid);
        if (linkedOp && hasActiveSubmissionLease(linkedOp)) {
            continue;
        }
        const lease = linkedOp
            ? { ownerId: linkedOp.submissionOwnerId, attemptId: linkedOp.submissionAttemptId ?? linkedOp.lastAttemptId }
            : undefined;
        await outboxStore.update(entry.id, { status: 'pending' }, lease);
    }

    // Entries already synced whose operation is still unresolved are settled from server evidence only.
    // Driven by the unresolved operations so the synced history is never loaded.
    if (initialScope && initialToken) {
        for (const unresolved of await pendingFinancialOperationService.listUnresolvedScoped(initialScope as PendingCenterScope)) {
            if (!(await isLeaseStillValid())) return;
            if (unresolved.operationType !== 'POS_ORDER' && unresolved.operationType !== 'POS_ADD_ITEMS') continue;
            const syncedEntry = await outboxStore.get(unresolved.operationId);
            if (syncedEntry?.status !== 'synced') continue;
            try {
                await settleEntryFromLookup(
                    syncedEntry,
                    await lookupEntryOperationStatus(baseUrl, initialToken, unresolved.operationType, unresolved.operationId)
                );
            } catch (error) {
                console.warn('[outbox] synced entry could not be reconciled yet', error);
            }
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
        try {
            await settleEntryFromLookup(
                approvalEntry,
                await lookupEntryOperationStatus(baseUrl, verified.token, entryOperationType(approvalEntry), approvalEntry.clientOrderUuid)
            );
        } catch (error) {
            console.warn('[outbox] approval-gated operation remains unconfirmed', error);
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
            if (await settleEntryFromLookup(entry, await lookupEntryOperationStatus(baseUrl, token, opType, entry.clientOrderUuid))) {
                continue;
            }
        } catch (error) {
            if (error instanceof Error && error.message === 'RECONCILIATION_EVIDENCE_MISMATCH') {
                await outboxStore.update(entry.id, {
                    status: 'needs-attention',
                    errorCode: 'RECONCILIATION_EVIDENCE_MISMATCH',
                    error: 'استجابة التحقق لا تطابق هوية العملية — تتطلب مراجعة.',
                    lastAttemptAt: new Date().toISOString()
                });
                continue;
            }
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
            // The ledger already holds the server-confirmed result; mirror it onto the entry.
            await outboxStore.update(entry.id, {
                status: 'synced',
                syncedAt: new Date().toISOString(),
                serverResult: (linkedOpBeforeSync.result as Record<string, unknown>) || {},
                error: undefined,
                errorCode: undefined
            });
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

        await outboxStore.update(entry.id, { status: 'syncing' }, syncLease);

        const path = entry.kind === 'add-items' && entry.orderId
            ? `/pos/orders/${entry.orderId}/add-items`
            : '/pos/orders';
        const cleanPayload = entry.kind === 'add-items'
            ? sanitizeAddItemsOutboxPayload(entry.data)
            : sanitizeOrderOutboxPayload(entry.data);

        try {
            await dispatchOwnedFinancialOperation({
                operationId: entry.clientOrderUuid,
                lease: syncLease,
                path,
                body: cleanPayload,
                baseUrl,
                assertStillValid: async () => (await verifyCycleStillValid(cycleIdentity, isLeaseStillValid)).ok,
                refreshAuth: refreshedThisCycle || !outboxAuthRefreshHandler
                    ? null
                    : async (url) => {
                        refreshedThisCycle = true;
                        return outboxAuthRefreshHandler ? outboxAuthRefreshHandler(url) : null;
                    },
                commit: (proof) => finalizeOutboxOperation(entry, proof)
            });
        } catch (err: unknown) {
            if (err instanceof DispatchRefusedError) {
                // Nothing was sent by this check; release only what this attempt still owns.
                await outboxStore.recordAttemptOutcome(
                    entry.id,
                    { target: 'UNCERTAIN', ...syncLease },
                    { status: 'pending' },
                    'OPERATION_UNCERTAIN'
                );
                break;
            }
            const classified = classifyOutboxSyncError(err);
            if (classified.action === 'auth-refresh') {
                await outboxStore.recordAttemptOutcome(
                    entry.id,
                    { target: 'UNCERTAIN', ...syncLease },
                    {
                        status: 'pending',
                        errorCode: 'UNAUTHORIZED',
                        error: 'انتهت صلاحية الجلسة. يرجى إعادة تسجيل الدخول.',
                        lastAttemptAt: new Date().toISOString()
                    },
                    'UNAUTHORIZED'
                );
                break;
            }
            await handleFailureClassification(entry, classified, syncLease);
        }
    }

    await emitPendingCount();
}

async function handleFailureClassification(
    entry: OutboxEntry,
    classified: ReturnType<typeof classifyOutboxSyncError>,
    lease: { ownerId: string; attemptId: string }
): Promise<void> {
    const nowIso = new Date().toISOString();
    const base = { errorCode: classified.code, error: classified.message, lastAttemptAt: nowIso };
    const attempts = entry.attemptCount + 1;
    let updates: OutboxBookkeeping;
    if (classified.action === 'rate-limit') {
        updates = { ...base, status: 'pending', nextRetryAt: new Date(Date.now() + (classified.retryAfterMs ?? 60_000)).toISOString() };
    } else if (classified.action === 'needs-attention' || attempts >= MAX_RETRIES) {
        updates = { ...base, status: 'needs-attention', attemptCount: attempts };
    } else {
        const backoffMs = Math.min(300_000, 5_000 * Math.pow(2, attempts - 1));
        updates = { ...base, status: 'pending', attemptCount: attempts, nextRetryAt: new Date(Date.now() + backoffMs).toISOString() };
    }
    const target: TransitionRequest['target'] = classified.action === 'needs-attention' ? 'NEEDS_ATTENTION' : 'UNCERTAIN';
    await outboxStore.recordAttemptOutcome(
        entry.id,
        { target, ...lease },
        updates,
        classified.code || (target === 'NEEDS_ATTENTION' ? 'OUTBOX_SYNC_FAILED' : 'OPERATION_UNCERTAIN')
    );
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

export type UnifiedPendingBucket = 'savedLocally' | 'syncing' | 'needsApproval' | 'uncertain' | 'needsReview' | 'restoreBlocked';

export interface UnifiedPendingCenterItem {
    compositeKey: string;
    operationId: string;
    installationId: string;
    databaseEpoch: string;
    bucket: UnifiedPendingBucket;
    outboxEntry?: OutboxEntry;
    financialOp?: PendingFinancialOperation;
    /** Set instead of the records for restore-blocked items, which expose no payload. */
    blockedSummary?: { operationType: FinancialOperationType; createdAt: string };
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

    const [openOutbox, scopedOps, blockedOps] = await Promise.all([
        listOpenOutboxEntries(),
        pendingFinancialOperationService.listUnresolvedScoped(scope, options),
        pendingFinancialOperationService.listRestoreBlockedScoped(scope, options)
    ]);

    const visibleOutbox = openOutbox.filter((entry) => {
        const entryScope = entry.scope;
        if (!entryScope) return false;
        if (entryScope.installationId !== scope.installationId) return false;
        if (Number(entryScope.branchId) !== Number(scope.branchId)) return false;
        if (!options.includeBranchOperations && Number(entryScope.userId) !== Number(scope.userId)) return false;
        return true;
    });
    const scopedOutbox = visibleOutbox.filter(entry => entry.scope!.databaseEpoch === scope.databaseEpoch);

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

    const blocked = new Map<string, UnifiedPendingCenterItem>();
    const addBlocked = (epoch: string, operationId: string, operationType: FinancialOperationType, createdAt: string) => {
        const compositeKey = makeKey(scope.installationId, epoch, operationId);
        blocked.set(compositeKey, {
            compositeKey,
            operationId,
            installationId: scope.installationId,
            databaseEpoch: epoch,
            bucket: 'restoreBlocked',
            blockedSummary: { operationType, createdAt },
            retryAllowed: false,
            retryBlockedReason: 'محجوبة بسبب استعادة قاعدة البيانات؛ تتطلب مصالحة ولا يمكن إعادة إرسالها.',
            discardAllowed: false
        });
    };
    for (const entry of visibleOutbox) {
        if (entry.scope!.databaseEpoch !== scope.databaseEpoch) {
            addBlocked(entry.scope!.databaseEpoch || 'unknown', entry.clientOrderUuid, entryOperationType(entry), entry.createdAt);
        }
    }
    for (const op of blockedOps) addBlocked(op.databaseEpoch, op.operationId, op.operationType, op.createdAt);

    return [...items, ...blocked.values()];
}

async function listOpenOutboxEntries(): Promise<OutboxEntry[]> {
    if (typeof indexedDB === 'undefined') return [];
    const groups = await Promise.all(
        (['pending', 'syncing', 'needs-attention', 'failed'] as const).map(status => outboxStore.getAll(status))
    );
    return groups.flat();
}

export interface PendingActionActor {
    /** Only an administrator may act on another user's record. */
    isAdmin?: boolean;
}

/** The live scope at the moment of a user action; never the one the screen was rendered with. */
async function resolveActionScope(): Promise<PendingCenterScope> {
    const scope = await resolveCurrentRuntimeScope(resolveActiveApiBaseUrl(), false);
    if (!scope?.databaseEpoch || scope.databaseEpoch === 'unknown' || scope.branchId === null) {
        throw new Error('تعذر التحقق من العمليات المحلية.');
    }
    return scope as PendingCenterScope;
}

function assertActorOwnsEntry(entry: OutboxEntry, scope: PendingCenterScope, actor: PendingActionActor): void {
    if (
        !entry.scope
        || entry.scope.installationId !== scope.installationId
        || entry.scope.databaseEpoch !== scope.databaseEpoch
        || Number(entry.scope.branchId) !== Number(scope.branchId)
        || (!actor.isAdmin && Number(entry.scope.userId) !== Number(scope.userId))
    ) {
        throw new Error('OUTBOX_SCOPE_MISMATCH');
    }
}

export async function retryOutboxEntry(id: string, actor: PendingActionActor = {}): Promise<void> {
    const scope = await resolveActionScope();
    const found = await outboxStore.mutateEntryAtomically(id, (entry, op) => {
        if (entry.status === 'synced') return {};
        assertActorOwnsEntry(entry, scope, actor);
        if (entry.errorCode && NON_RETRYABLE_OUTBOX_CODES.has(entry.errorCode)) {
            throw new Error(`لا يمكن إعادة المحاولة تلقائياً للعملية (${entry.errorCode}).`);
        }
        if (!op) {
            throw new Error('لا يمكن إعادة المحاولة: سجل العملية المالية غير موجود.');
        }
        if (op.status === 'COMMITTED' || op.status === 'REJECTED' || op.status === 'NEEDS_ATTENTION') {
            throw new Error(`حالة العملية (${op.status}) لا تسمح بإعادة الإرسال التلقائي.`);
        }
        if (hasActiveSubmissionLease(op)) {
            throw new Error('OPERATION_ALREADY_SUBMITTING');
        }
        const blockedReason = evaluateOutboxEntryActions(entry, op, scope).retryBlockedReason;
        if (blockedReason) throw new Error(blockedReason);
        return { update: { status: 'pending', attemptCount: 0, nextRetryAt: undefined, error: undefined, errorCode: undefined } };
    });
    if (!found) return;
    await emitPendingCountSafely();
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
    options?: { serverSettlementRef?: string; serverSettlementVerified?: boolean },
    actor: PendingActionActor = {}
): Promise<void> {
    const scope = await resolveActionScope();
    let audit: Record<string, unknown> | null = null;
    await outboxStore.mutateEntryAtomically(id, (entry, op) => {
        assertActorOwnsEntry(entry, scope, actor);
        const settled = !op || op.status === 'COMMITTED' || op.status === 'REJECTED';
        if (!settled || !isEntrySafeToDiscard(entry, options)) {
            throw new Error('لا يمكن حذف عملية مالية غير محسومة قبل وجود تأكيد أو مرجع تسوية موثق من الخادم.');
        }
        audit = {
            action: 'OUTBOX_ENTRY_CLOSED',
            operationId: entry.clientOrderUuid,
            previousStatus: entry.status,
            errorCode: entry.errorCode || null,
            reason: options?.serverSettlementRef || entry.status
        };
        return { remove: true };
    });
    if (!audit) return;
    appendOutboxAuditRecord(audit);
    await emitPendingCountSafely();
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
