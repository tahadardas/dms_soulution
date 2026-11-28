import { createHash, randomUUID } from 'crypto';
import type { Database } from 'better-sqlite3';
import { AppError } from '../errors/errorContract';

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

export class OperationIdempotencyService {
    constructor(private readonly db: Database) {}

    private hasTable(): boolean {
        const row = this.db.prepare(
            "SELECT 1 as ok FROM sqlite_master WHERE type = 'table' AND name = 'operation_idempotency'"
        ).get() as { ok: number } | undefined;
        return Boolean(row?.ok);
    }

    private hasOwnershipColumns(): boolean {
        const cols = this.db.prepare('PRAGMA table_info(operation_idempotency)').all() as Array<{ name: string }>;
        const names = new Set(cols.map(c => c.name));
        return names.has('user_id') && names.has('branch_id') && names.has('payload_hash_version');
    }

    private resolveOwnerFromLinkedResource(row: StoredOperationRow): { userId: number | null; branchId: number | null } {
        if (row.resource_type === 'CASH_MOVEMENT') {
            const cm = this.db.prepare(`
                SELECT COALESCE(cm.created_by, ps.user_id) AS user_id,
                       COALESCE(cm.branch_id, ps.branch_id) AS branch_id
                FROM cash_movements cm
                LEFT JOIN pos_sessions ps ON ps.id = cm.session_id
                WHERE cm.id = ?
            `).get(row.resource_id) as { user_id: number | null; branch_id: number | null } | undefined;
            if (cm) return { userId: cm.user_id ?? null, branchId: cm.branch_id ?? null };
        }
        if (row.resource_type === 'RETURN') {
            const ret = this.db.prepare(`
                SELECT r.created_by AS user_id,
                       COALESCE(o.branch_id, ps.branch_id) AS branch_id
                FROM returns r
                JOIN orders o ON o.id = r.original_order_id
                LEFT JOIN pos_sessions ps ON ps.id = o.session_id
                WHERE r.id = ?
            `).get(row.resource_id) as { user_id: number | null; branch_id: number | null } | undefined;
            if (ret) return { userId: ret.user_id ?? null, branchId: ret.branch_id ?? null };
        }
        if (row.resource_type === 'INVENTORY_ADJUST' || row.resource_type === 'INVENTORY_TRANSFER') {
            const mv = this.db.prepare(`
                SELECT created_by AS user_id, branch_id
                FROM inventory_movements
                WHERE reference_id = ? OR id = ?
                ORDER BY id ASC
                LIMIT 1
            `).get(row.resource_id, row.resource_id) as { user_id: number | null; branch_id: number | null } | undefined;
            if (mv) return { userId: mv.user_id ?? null, branchId: mv.branch_id ?? null };
        }
        return { userId: null, branchId: null };
    }

    lookup<T>(
        scope: OperationScope,
        key: string | undefined,
        payloadHash: string,
        options: {
            legacyHashes?: string[];
            allowAdminBranchReplay?: boolean;
        } = {}
    ): { hit: true; response: T; resourceType: string; resourceId: string } | { hit: false } {
        if (!key || !this.hasTable()) {
            return { hit: false };
        }

        const hasCols = this.hasOwnershipColumns();
        const row = this.db.prepare(
            hasCols
                ? `SELECT id, operation_scope, idempotency_key, payload_hash, payload_hash_version,
                          resource_type, resource_id, response_json, user_id, branch_id, session_id, station_id
                   FROM operation_idempotency
                   WHERE operation_scope = ? AND idempotency_key = ?`
                : `SELECT id, operation_scope, idempotency_key, payload_hash, 1 AS payload_hash_version,
                          resource_type, resource_id, response_json, NULL AS user_id, NULL AS branch_id,
                          NULL AS session_id, NULL AS station_id
                   FROM operation_idempotency
                   WHERE operation_scope = ? AND idempotency_key = ?`
        ).get(scope.operationType, key) as StoredOperationRow | undefined;

        if (!row) {
            return { hit: false };
        }

        // Verify ownership & branch scope BEFORE inspecting or reporting payload hash conflicts
        // so cross-user or cross-branch probes never infer original operation contents.
        let ownerUserId = row.user_id !== null && row.user_id !== undefined ? Number(row.user_id) : null;
        let ownerBranchId = row.branch_id !== null && row.branch_id !== undefined ? Number(row.branch_id) : null;
        if (ownerUserId === null || ownerBranchId === null) {
            const derived = this.resolveOwnerFromLinkedResource(row);
            if (ownerUserId === null) ownerUserId = derived.userId;
            if (ownerBranchId === null) ownerBranchId = derived.branchId;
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
        const acceptedHashes = storedVersion < 2
            ? [payloadHash, ...(options.legacyHashes || [])]
            : [payloadHash];
        if (!acceptedHashes.includes(row.payload_hash)) {
            throw new AppError('IDEMPOTENCY_CONFLICT', 409, {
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

    findAnyByKeyForActor(
        key: string,
        actor: { userId: number; branchId: number | null; isAdmin: boolean }
    ): {
        found: boolean;
        operationType?: string;
        resourceType?: string;
        resourceId?: string;
        result?: unknown;
    } {
        if (!key || !this.hasTable()) return { found: false };
        const hasCols = this.hasOwnershipColumns();
        const rows = this.db.prepare(
            hasCols
                ? `SELECT * FROM operation_idempotency WHERE idempotency_key = ? ORDER BY created_at DESC`
                : `SELECT *, NULL AS user_id, NULL AS branch_id, NULL AS session_id, NULL AS station_id, 1 AS payload_hash_version
                   FROM operation_idempotency WHERE idempotency_key = ? ORDER BY created_at DESC`
        ).all(key) as StoredOperationRow[];

        for (const row of rows) {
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
            return {
                found: true,
                operationType: row.operation_scope,
                resourceType: row.resource_type,
                resourceId: row.resource_id,
                result: row.response_json ? JSON.parse(row.response_json) : null
            };
        }

        return { found: false };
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
        if (!key || !this.hasTable()) return;
        const hasCols = this.hasOwnershipColumns();
        if (hasCols) {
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
            return;
        }

        this.db.prepare(`
            INSERT INTO operation_idempotency (
                id, operation_scope, idempotency_key, payload_hash, resource_type, resource_id, response_json
            ) VALUES (?, ?, ?, ?, ?, ?, ?)
        `).run(
            randomUUID(),
            scope.operationType,
            key,
            payloadHash,
            resourceType,
            resourceId,
            JSON.stringify(response)
        );
    }
}
