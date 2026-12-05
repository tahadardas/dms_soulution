import { createHash, randomUUID } from 'crypto';
import type { Database } from 'better-sqlite3';
import { AppError } from '../errors/errorContract';
import { getOrCreateDatabaseEpoch } from '../db/databaseEpoch';

export type OperationLookupStatus = 'COMMITTED' | 'PENDING' | 'REJECTED' | 'NOT_FOUND';

export interface OperationScope {
    operationType: string;
    userId: number;
    branchId: number;
    sessionId?: string;
    stationId?: string;
}

export interface StoredOperationRow {
    id: string;
    operation_scope: string;
    idempotency_key: string;
    payload_hash: string;
    payload_hash_version?: number | null;
    resource_type: string;
    resource_id: string;
    response_json: string | null;
    status?: string | null;
    error_code?: string | null;
    user_id?: number | null;
    branch_id?: number | null;
    session_id?: string | null;
    station_id?: string | null;
}

export function canonicalizePayload(value: unknown): string {
    if (value === null || value === undefined || typeof value !== 'object') {
        return JSON.stringify(value ?? null);
    }
    if (Array.isArray(value)) {
        return '[' + value.map(item => canonicalizePayload(item)).join(',') + ']';
    }
    const entries = Object.entries(value as Record<string, unknown>)
        .filter(([, v]) => v !== undefined)
        .sort(([a], [b]) => a.localeCompare(b));
    return '{' + entries.map(([k, v]) => JSON.stringify(k) + ':' + canonicalizePayload(v)).join(',') + '}';
}

export function hashOperationPayload(payload: unknown): string {
    return createHash('sha256').update(canonicalizePayload(payload)).digest('hex');
}

/**
 * Binds an operation to its installation and database epoch, so a restored or foreign database can
 * never replay a stored result.
 */
export function hashBoundOperationPayload(db: Database, operationType: string, intent: unknown): string {
    const identity = db.prepare(
        'SELECT installation_id FROM server_identity WHERE singleton_id = 1'
    ).get() as { installation_id?: string } | undefined;
    return hashOperationPayload({
        installationId: identity?.installation_id ?? null,
        databaseEpoch: getOrCreateDatabaseEpoch(),
        operationType,
        intent
    });
}

export class OperationIdempotencyService {
    constructor(private readonly db: Database) {}

    private assertIdempotencySchemaReady(): { hasStatusColumn: boolean } {
        const tableRow = this.db.prepare(
            "SELECT 1 as ok FROM sqlite_master WHERE type = 'table' AND name = 'operation_idempotency'"
        ).get() as { ok: number } | undefined;
        if (!tableRow?.ok) {
            throw new AppError('DATABASE_UPGRADE_REQUIRED', 503, {
                reason: 'operation_idempotency_table_missing'
            });
        }

        const cols = this.db.prepare('PRAGMA table_info(operation_idempotency)').all() as Array<{ name: string }>;
        const names = new Set(cols.map(c => c.name));
        if (!names.has('user_id') || !names.has('branch_id') || !names.has('session_id') || !names.has('station_id') || !names.has('payload_hash_version')) {
            throw new AppError('DATABASE_UPGRADE_REQUIRED', 503, {
                reason: 'operation_idempotency_ownership_columns_missing'
            });
        }
        return {
            hasStatusColumn: names.has('status') && names.has('error_code')
        };
    }

    private resolveOwnerFromLinkedResource(row: StoredOperationRow): {
        userId: number | null;
        branchId: number | null;
        sessionId: string | null;
    } {
        if (row.resource_type === 'CASH_MOVEMENT') {
            const cm = this.db.prepare(`
                SELECT COALESCE(cm.created_by, ps.user_id) AS user_id,
                       COALESCE(cm.branch_id, ps.branch_id) AS branch_id,
                       cm.session_id AS session_id
                FROM cash_movements cm
                LEFT JOIN pos_sessions ps ON ps.id = cm.session_id
                WHERE cm.id = ?
            `).get(row.resource_id) as { user_id: number | null; branch_id: number | null; session_id: string | null } | undefined;
            if (cm) return { userId: cm.user_id ?? null, branchId: cm.branch_id ?? null, sessionId: cm.session_id ?? null };
        }
        if (row.resource_type === 'RETURN') {
            const ret = this.db.prepare(`
                SELECT r.created_by AS user_id,
                       COALESCE(o.branch_id, ps.branch_id) AS branch_id,
                       o.session_id AS session_id
                FROM returns r
                JOIN orders o ON o.id = r.original_order_id
                LEFT JOIN pos_sessions ps ON ps.id = o.session_id
                WHERE r.id = ?
            `).get(row.resource_id) as { user_id: number | null; branch_id: number | null; session_id: string | null } | undefined;
            if (ret) return { userId: ret.user_id ?? null, branchId: ret.branch_id ?? null, sessionId: ret.session_id ?? null };
        }
        if (row.resource_type === 'ORDER') {
            const ord = this.db.prepare(`
                SELECT o.session_id,
                       COALESCE(o.branch_id, ps.branch_id) AS branch_id,
                       ps.user_id AS user_id
                FROM orders o
                LEFT JOIN pos_sessions ps ON ps.id = o.session_id
                WHERE o.id = ?
            `).get(row.resource_id) as { user_id: number | null; branch_id: number | null; session_id: string | null } | undefined;
            if (ord) return { userId: ord.user_id ?? null, branchId: ord.branch_id ?? null, sessionId: ord.session_id ?? null };
        }
        if (row.resource_type === 'INVENTORY_ADJUST' || row.resource_type === 'INVENTORY_TRANSFER') {
            const mv = this.db.prepare(`
                SELECT created_by AS user_id, branch_id
                FROM inventory_movements
                WHERE reference_id = ? OR id = ?
                ORDER BY id ASC
                LIMIT 1
            `).get(row.resource_id, row.resource_id) as { user_id: number | null; branch_id: number | null } | undefined;
            if (mv) return { userId: mv.user_id ?? null, branchId: mv.branch_id ?? null, sessionId: null };
        }
        return { userId: null, branchId: null, sessionId: null };
    }

    /**
     * Runs a mutation at most once per operation id. The result is stored in the same transaction
     * as its effects, so a request whose answer was lost replays that result instead of acting again.
     */
    executeOnce<T extends object>(
        scope: OperationScope,
        key: string | undefined,
        intent: unknown,
        resourceType: string,
        run: () => { resourceId: string; response: T }
    ): T & { replayed?: boolean } {
        return this.db.transaction((): T & { replayed?: boolean } => {
            if (!key) return run().response;
            const payloadHash = hashBoundOperationPayload(this.db, scope.operationType, intent);
            const replay = this.lookup<T>(scope, key, payloadHash);
            if (replay.hit) return { ...replay.response, replayed: true };
            const { resourceId, response } = run();
            this.save(scope, key, payloadHash, resourceType, resourceId, response);
            return response;
        })();
    }

    lookup<T>(
        scope: OperationScope,
        key: string | undefined,
        payloadHash: string,
        options: {
            legacyHashes?: string[];
        } = {}
    ): { hit: true; response: T; resourceType: string; resourceId: string } | { hit: false } {
        if (!key) {
            return { hit: false };
        }
        const schema = this.assertIdempotencySchemaReady();

        const statusSelect = schema.hasStatusColumn
            ? "COALESCE(status, 'COMMITTED') AS status, error_code"
            : "'COMMITTED' AS status, NULL AS error_code";

        const row = this.db.prepare(`
            SELECT id, operation_scope, idempotency_key, payload_hash, payload_hash_version,
                   resource_type, resource_id, response_json, ${statusSelect},
                   user_id, branch_id, session_id, station_id
            FROM operation_idempotency
            WHERE operation_scope = ?
              AND idempotency_key = ?
            LIMIT 1
        `).get(scope.operationType, key) as StoredOperationRow | undefined;

        if (!row) {
            return { hit: false };
        }

        let ownerUserId = row.user_id !== null && row.user_id !== undefined ? Number(row.user_id) : null;
        let ownerBranchId = row.branch_id !== null && row.branch_id !== undefined ? Number(row.branch_id) : null;
        let ownerSessionId = row.session_id ?? null;
        if (ownerUserId === null || ownerBranchId === null) {
            const derived = this.resolveOwnerFromLinkedResource(row);
            if (ownerUserId === null) ownerUserId = derived.userId;
            if (ownerBranchId === null) ownerBranchId = derived.branchId;
            if (!ownerSessionId) ownerSessionId = derived.sessionId;
        }

        if (ownerUserId === null || ownerBranchId === null) {
            throw new AppError('IDEMPOTENCY_OWNERSHIP_REVIEW_REQUIRED', 403, {
                reason: 'missing_legacy_ownership'
            });
        }

        if (Number(ownerBranchId) !== Number(scope.branchId)) {
            throw new AppError('BRANCH_ACCESS_DENIED', 403, {
                reason: 'idempotency_branch_mismatch'
            });
        }

        if (Number(ownerUserId) !== Number(scope.userId)) {
            throw new AppError('FORBIDDEN', 403, {
                reason: 'idempotency_owner_mismatch'
            });
        }

        const storedVersion = Number(row.payload_hash_version ?? 1);
        const requiresFullPosScope = new Set([
            'POS_ORDER',
            'POS_ADD_ITEMS',
            'POS_CASH_IN',
            'POS_CASH_OUT',
            'POS_TABLE_SETTLEMENT',
            'POS_DELIVERY_COLLECTION',
            'POS_VOID'
        ]).has(scope.operationType);

        if (requiresFullPosScope) {
            if (storedVersion < 2 && (ownerSessionId === null || row.station_id === null || row.station_id === undefined)) {
                if (ownerSessionId === null) {
                    throw new AppError('IDEMPOTENCY_OWNERSHIP_REVIEW_REQUIRED', 403, {
                        reason: 'missing_legacy_session_scope'
                    });
                }
            }
            if ((scope.sessionId ?? null) !== (ownerSessionId ?? null)) {
                throw new AppError('IDEMPOTENCY_SCOPE_MISMATCH', 409, {
                    reason: 'idempotency_session_mismatch',
                    expectedSessionId: ownerSessionId,
                    actualSessionId: scope.sessionId ?? null
                });
            }
            if (scope.stationId !== undefined && row.station_id !== null && row.station_id !== undefined) {
                if (String(row.station_id) !== String(scope.stationId)) {
                    throw new AppError('IDEMPOTENCY_SCOPE_MISMATCH', 409, {
                        reason: 'idempotency_station_mismatch',
                        expectedStationId: row.station_id,
                        actualStationId: scope.stationId
                    });
                }
            } else if (storedVersion >= 2 && (scope.stationId ?? null) !== (row.station_id ?? null)) {
                throw new AppError('IDEMPOTENCY_SCOPE_MISMATCH', 409, {
                    reason: 'idempotency_station_mismatch',
                    expectedStationId: row.station_id ?? null,
                    actualStationId: scope.stationId ?? null
                });
            }
        } else {
            if (scope.sessionId && ownerSessionId && String(ownerSessionId) !== String(scope.sessionId)) {
                throw new AppError('IDEMPOTENCY_SCOPE_MISMATCH', 409, {
                    reason: 'idempotency_session_mismatch',
                    expectedSessionId: ownerSessionId,
                    actualSessionId: scope.sessionId
                });
            }
            if (scope.stationId && row.station_id && String(row.station_id) !== String(scope.stationId)) {
                throw new AppError('IDEMPOTENCY_SCOPE_MISMATCH', 409, {
                    reason: 'idempotency_station_mismatch',
                    expectedStationId: row.station_id,
                    actualStationId: scope.stationId
                });
            }
        }

        const acceptedHashes = storedVersion < 2
            ? [payloadHash, ...(options.legacyHashes || [])]
            : [payloadHash];
        if (!acceptedHashes.includes(row.payload_hash)) {
            throw new AppError('IDEMPOTENCY_CONFLICT', 409, {
                operationType: scope.operationType
            });
        }

        if (row.status === 'PENDING') {
            throw new AppError('OPERATION_IN_PROGRESS', 409, {
                operationType: scope.operationType
            });
        }
        if (row.status === 'REJECTED') {
            throw new AppError('OPERATION_PREVIOUSLY_REJECTED', 409, {
                operationType: scope.operationType,
                errorCode: row.error_code ?? null
            });
        }
        if (row.status !== 'COMMITTED') {
            throw new AppError('OPERATION_UNCERTAIN', 409, {
                operationType: scope.operationType
            });
        }

        const parsed = row.response_json ? (JSON.parse(row.response_json) as T) : null;
        if (!parsed) {
            return { hit: false };
        }
        return {
            hit: true,
            response: parsed,
            resourceType: row.resource_type,
            resourceId: row.resource_id
        };
    }

    findByKeyForActor(
        operationType: string,
        operationId: string,
        actor: { userId: number; branchId: number | null; isAdmin: boolean }
    ): {
        found: boolean;
        status: OperationLookupStatus;
        operationType: string;
        resourceType?: string;
        resourceId?: string;
        branchId?: number;
        errorCode?: string;
        result?: unknown;
    } {
        if (!operationId) {
            return { found: false, status: 'NOT_FOUND', operationType };
        }
        const schema = this.assertIdempotencySchemaReady();
        const statusSelect = schema.hasStatusColumn
            ? "COALESCE(status, 'COMMITTED') AS status, error_code"
            : "'COMMITTED' AS status, NULL AS error_code";

        const row = this.db.prepare(`
            SELECT id, operation_scope, idempotency_key, payload_hash, payload_hash_version,
                   resource_type, resource_id, response_json, ${statusSelect},
                   user_id, branch_id, session_id, station_id
            FROM operation_idempotency
            WHERE operation_scope = ?
              AND idempotency_key = ?
            LIMIT 1
        `).get(operationType, operationId) as StoredOperationRow | undefined;

        if (!row) {
            return { found: false, status: 'NOT_FOUND', operationType };
        }

        let ownerUserId = row.user_id !== null && row.user_id !== undefined ? Number(row.user_id) : null;
        let ownerBranchId = row.branch_id !== null && row.branch_id !== undefined ? Number(row.branch_id) : null;
        if (ownerUserId === null || ownerBranchId === null) {
            const derived = this.resolveOwnerFromLinkedResource(row);
            if (ownerUserId === null) ownerUserId = derived.userId;
            if (ownerBranchId === null) ownerBranchId = derived.branchId;
        }
        if (ownerUserId === null || ownerBranchId === null) {
            throw new AppError('IDEMPOTENCY_OWNERSHIP_REVIEW_REQUIRED', 403);
        }
        if (!actor.isAdmin && actor.branchId !== null && Number(ownerBranchId) !== Number(actor.branchId)) {
            throw new AppError('BRANCH_ACCESS_DENIED', 403);
        }
        if (!actor.isAdmin && Number(ownerUserId) !== Number(actor.userId)) {
            throw new AppError('FORBIDDEN', 403, { reason: 'idempotency_owner_mismatch' });
        }

        const normalizedStatus = (
            row.status === 'PENDING' || row.status === 'REJECTED' ? row.status : 'COMMITTED'
        ) as OperationLookupStatus;

        return {
            found: true,
            status: normalizedStatus,
            operationType: row.operation_scope,
            resourceType: row.resource_type,
            resourceId: row.resource_id,
            branchId: Number(ownerBranchId),
            errorCode: row.error_code ?? undefined,
            result: normalizedStatus === 'COMMITTED' && row.response_json
                ? JSON.parse(row.response_json)
                : null
        };
    }

    save(
        scope: OperationScope,
        key: string | undefined,
        payloadHash: string,
        resourceType: string,
        resourceId: string,
        response: unknown,
        payloadHashVersion = 2
    ): void {
        if (!key) return;
        const schema = this.assertIdempotencySchemaReady();

        if (schema.hasStatusColumn) {
            this.db.prepare(`
                INSERT INTO operation_idempotency (
                    id, operation_scope, idempotency_key, payload_hash, payload_hash_version,
                    resource_type, resource_id, response_json, status, user_id, branch_id, session_id, station_id, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'COMMITTED', ?, ?, ?, ?, datetime('now'))
            `).run(
                randomUUID(),
                scope.operationType,
                key,
                payloadHash,
                payloadHashVersion,
                resourceType,
                resourceId,
                JSON.stringify(response),
                scope.userId,
                scope.branchId,
                scope.sessionId ?? null,
                scope.stationId ?? null
            );
            return;
        }

        this.db.prepare(`
            INSERT INTO operation_idempotency (
                id, operation_scope, idempotency_key, payload_hash, payload_hash_version,
                resource_type, resource_id, response_json, user_id, branch_id, session_id, station_id
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
            randomUUID(),
            scope.operationType,
            key,
            payloadHash,
            payloadHashVersion,
            resourceType,
            resourceId,
            JSON.stringify(response),
            scope.userId,
            scope.branchId,
            scope.sessionId ?? null,
            scope.stationId ?? null
        );
    }
}
