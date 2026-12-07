import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import type { Database } from 'better-sqlite3';
import { getJwtSecret } from '../config/security';
import { resolveDbPath } from '../db/connection';
import { getOrCreateDatabaseEpoch } from '../db/databaseEpoch';
import { AppError } from '../errors/errorContract';
import { AccessScopeService } from './accessScopeService';
import { BackupService } from './backupService';
import { DMS_API_COMPATIBILITY } from '@dms/shared';

export type DeviceAgentIdentity = {
    id: string;
    installationId: string;
    deviceKey: string;
    displayName: string;
    stationType: 'POS' | 'KDS' | 'ADMIN' | 'MULTI';
    branchId: number | null;
};

export type HostLifecycle = 'STARTING' | 'READY' | 'DEGRADED' | 'STOPPED' | 'UPDATING';

type PairingInput = {
    code: string;
    clientInstallationId: string;
    deviceKey: string;
    displayName: string;
    capabilities?: Record<string, unknown>;
};

const hmac = (value: string): string => crypto
    .createHmac('sha256', getJwtSecret())
    .update(value)
    .digest('hex');

const safeJson = (value: unknown): string => JSON.stringify(value ?? {});

export class LanIdentityService {
    private static readonly credentialLifetimeDays = 90;
    private static readonly credentialRotationWindowDays = 7;
    private static readonly PAIR_WINDOW_MS = 5 * 60_000;
    private static readonly PAIR_MAX_PER_IP = 5;
    private static readonly PAIR_MAX_PER_CLIENT = 5;
    private static readonly PAIR_MAX_GLOBAL = 30;
    private static readonly MAX_RATE_LIMIT_BUCKETS = 2000;
    private static readonly pairingAttempts = new Map<string, { count: number; resetAt: number }>();

    private readonly accessScope: AccessScopeService;

    constructor(private readonly db: Database) {
        this.accessScope = new AccessScopeService(db);
    }

    static resetPairingRateLimiter(): void {
        this.pairingAttempts.clear();
    }

    private static consumePairingRateBucket(key: string, maxAttempts: number): void {
        const now = Date.now();
        if (this.pairingAttempts.size > this.MAX_RATE_LIMIT_BUCKETS) {
            for (const [entryKey, bucket] of this.pairingAttempts.entries()) {
                if (bucket.resetAt <= now) {
                    this.pairingAttempts.delete(entryKey);
                }
            }
        }
        const existing = this.pairingAttempts.get(key);
        if (!existing || existing.resetAt <= now) {
            this.pairingAttempts.set(key, { count: 1, resetAt: now + this.PAIR_WINDOW_MS });
            return;
        }
        if (existing.count >= maxAttempts) {
            const retryAfterSeconds = Math.max(1, Math.ceil((existing.resetAt - now) / 1000));
            throw new AppError('PAIRING_RATE_LIMIT_EXCEEDED', 429, { retryAfterSeconds });
        }
        existing.count += 1;
    }

    private assertPairingRateLimit(remoteAddress: string | null | undefined, clientInstallationId: string): void {
        const normalizedIp = String(remoteAddress || 'unknown').trim() || 'unknown';
        LanIdentityService.consumePairingRateBucket(`ip:${normalizedIp}`, LanIdentityService.PAIR_MAX_PER_IP);
        LanIdentityService.consumePairingRateBucket(`client:${clientInstallationId}`, LanIdentityService.PAIR_MAX_PER_CLIENT);
        LanIdentityService.consumePairingRateBucket('global', LanIdentityService.PAIR_MAX_GLOBAL);
    }

    getServerIdentity(): string {
        const row = this.db.prepare(`
            SELECT installation_id FROM server_identity WHERE singleton_id = 1
        `).get() as { installation_id: string } | undefined;
        if (!row?.installation_id) throw new Error('Server installation identity is not initialized.');
        return row.installation_id;
    }

    getServerInfo() {
        const onboarding = this.db.prepare(`
            SELECT completed, onboarding_version FROM system_onboarding WHERE id = 1
        `).get() as { completed?: number; onboarding_version?: number } | undefined;
        const runtime = this.getRuntimeState();
        const isTlsActive = process.env.DMS_TLS_ENABLED === 'true'
            && Boolean(process.env.DMS_TLS_KEY_PATH && process.env.DMS_TLS_CERT_PATH);
        return {
            product: 'DMS Restaurant POS',
            serverName: String(process.env.DMS_SERVER_NAME || 'DMS HOST').slice(0, 120),
            installationId: this.getServerIdentity(),
            databaseEpoch: getOrCreateDatabaseEpoch(),
            installationMode: process.env.DMS_INSTALLATION_MODE === 'HOST' ? 'HOST' : 'SINGLE_PC',
            version: process.env.DMS_APP_VERSION || process.env.npm_package_version || '0.0.1',
            apiCompatibility: DMS_API_COMPATIBILITY,
            onboardingCompleted: Number(onboarding?.completed || 0) === 1,
            onboardingVersion: Number(onboarding?.onboarding_version || 1),
            browserEnabled: process.env.DMS_SERVE_WEB === 'true',
            maintenanceMode: runtime.maintenanceMode,
            hostLifecycle: runtime.hostLifecycle,
            transportSecurity: isTlsActive ? 'TLS' : 'LAN_HTTP',
            timestamp: new Date().toISOString()
        };
    }

    createPairingCode(input: {
        branchId: number | null;
        stationType: DeviceAgentIdentity['stationType'];
        createdBy: number;
        ttlMinutes?: number;
    }) {
        const scope = this.accessScope.resolveUserScope(input.createdBy);
        const scopedBranchId = scope.isAdmin
            ? input.branchId
            : this.accessScope.resolveRequiredBranch(input.createdBy, input.branchId);
        const ttlMinutes = Math.min(Math.max(Math.floor(input.ttlMinutes || 10), 2), 30);
        const code = String(crypto.randomInt(100000, 1000000));
        const id = crypto.randomUUID();
        this.db.prepare(`
            INSERT INTO workstation_pairing_codes (
                id, code_hash, display_code_suffix, branch_id, station_type,
                expires_at, created_by
            ) VALUES (?, ?, ?, ?, ?, datetime('now', ?), ?)
        `).run(id, hmac(code), code.slice(-2), scopedBranchId, input.stationType, `+${ttlMinutes} minutes`, input.createdBy);
        this.audit({ userId: input.createdBy, action: 'LAN.PairingCodeCreated', branchId: scopedBranchId, details: { id, stationType: input.stationType, ttlMinutes } });
        return { id, code, expiresInSeconds: ttlMinutes * 60, branchId: scopedBranchId, stationType: input.stationType };
    }

    pair(input: PairingInput, remoteAddress?: string | null) {
        this.assertPairingRateLimit(remoteAddress, input.clientInstallationId);

        const code = String(input.code || '').replace(/\s+/g, '');
        if (!/^\d{6}$/.test(code)) throw new Error('رمز الربط غير صالح.');
        const deviceKey = String(input.deviceKey || '').trim();
        const displayName = String(input.displayName || '').trim();
        if (!deviceKey || !displayName) throw new Error('بيانات المحطة غير مكتملة.');

        const pair = this.db.transaction(() => {
            const pairingCode = this.db.prepare(`
                SELECT * FROM workstation_pairing_codes
                WHERE code_hash = ? AND used_at IS NULL AND expires_at > datetime('now')
            `).get(hmac(code)) as any;
            if (!pairingCode) throw new Error('رمز الربط منتهي أو مستخدم.');

            const consume = this.db.prepare(`
                UPDATE workstation_pairing_codes
                SET used_at = datetime('now')
                WHERE id = ? AND used_at IS NULL AND expires_at > datetime('now')
            `).run(pairingCode.id);
            if (consume.changes !== 1) {
                throw new Error('رمز الربط منتهي أو مستخدم.');
            }

            const collision = this.db.prepare(`
                SELECT id, installation_id, device_key, state
                FROM workstations
                WHERE (device_key = ? OR installation_id = ?)
                  AND state = 'ACTIVE'
            `).get(deviceKey, input.clientInstallationId) as any;
            if (collision) throw new Error('هذه المحطة مرتبطة بالفعل. ألغِ تسجيلها من الخادم قبل إعادة الربط.');

            const revokedMatches = this.db.prepare(`
                SELECT id, installation_id, device_key, state
                FROM workstations
                WHERE (device_key = ? OR installation_id = ?)
                  AND state != 'ACTIVE'
                ORDER BY updated_at DESC
            `).all(deviceKey, input.clientInstallationId) as Array<{
                id: string;
                installation_id: string | null;
                device_key: string;
                state: string;
            }>;
            if (revokedMatches.length > 1) {
                throw new Error('توجد سجلات ملغاة متعارضة لهذه المحطة؛ تواصل مع الدعم الفني لمراجعة السجل قبل إعادة الربط.');
            }

            const existingRevoked = revokedMatches[0];
            const id = existingRevoked ? existingRevoked.id : crypto.randomUUID();
            const secret = crypto.randomBytes(32).toString('base64url');
            const credential = `${id}.${secret}`;
            const currentEpoch = getOrCreateDatabaseEpoch();
            const hasEpochColumn = this.hasCredentialDatabaseEpochColumn();
            if (existingRevoked) {
                if (hasEpochColumn) {
                    this.db.prepare(`
                        UPDATE workstations
                        SET name = ?,
                            device_key = ?,
                            branch_id = ?,
                            is_active = 1,
                            last_seen_at = datetime('now'),
                            installation_id = ?,
                            station_type = ?,
                            capabilities_json = ?,
                            state = 'ACTIVE',
                            revoked_at = NULL,
                            credential_hash = ?,
                            credential_issued_at = datetime('now'),
                            credential_expires_at = datetime('now', '+90 days'),
                            credential_database_epoch = ?,
                            security_metadata = ?,
                            updated_at = datetime('now')
                        WHERE id = ?
                    `).run(
                        displayName.slice(0, 120),
                        deviceKey.slice(0, 200),
                        pairingCode.branch_id,
                        input.clientInstallationId,
                        pairingCode.station_type,
                        safeJson(input.capabilities),
                        hmac(credential),
                        currentEpoch,
                        safeJson({ pairedFrom: remoteAddress || null, repaired: true }),
                        id
                    );
                } else {
                    this.db.prepare(`
                        UPDATE workstations
                        SET name = ?,
                            device_key = ?,
                            branch_id = ?,
                            is_active = 1,
                            last_seen_at = datetime('now'),
                            installation_id = ?,
                            station_type = ?,
                            capabilities_json = ?,
                            state = 'ACTIVE',
                            revoked_at = NULL,
                            credential_hash = ?,
                            credential_issued_at = datetime('now'),
                            credential_expires_at = datetime('now', '+90 days'),
                            security_metadata = ?,
                            updated_at = datetime('now')
                        WHERE id = ?
                    `).run(
                        displayName.slice(0, 120),
                        deviceKey.slice(0, 200),
                        pairingCode.branch_id,
                        input.clientInstallationId,
                        pairingCode.station_type,
                        safeJson(input.capabilities),
                        hmac(credential),
                        safeJson({ pairedFrom: remoteAddress || null, repaired: true }),
                        id
                    );
                }
            } else if (hasEpochColumn) {
                this.db.prepare(`
                    INSERT INTO workstations (
                        id, name, device_key, branch_id, is_active, last_seen_at, created_at,
                        installation_id, station_type, capabilities_json, state, revoked_at,
                        credential_hash, credential_issued_at, credential_expires_at,
                        credential_database_epoch, security_metadata, updated_at
                    ) VALUES (?, ?, ?, ?, 1, datetime('now'), datetime('now'), ?, ?, ?, 'ACTIVE', NULL, ?, datetime('now'), datetime('now', '+90 days'), ?, ?, datetime('now'))
                `).run(
                    id, displayName.slice(0, 120), deviceKey.slice(0, 200), pairingCode.branch_id,
                    input.clientInstallationId, pairingCode.station_type, safeJson(input.capabilities),
                    hmac(credential), currentEpoch, safeJson({ pairedFrom: remoteAddress || null })
                );
            } else {
                this.db.prepare(`
                    INSERT INTO workstations (
                        id, name, device_key, branch_id, is_active, last_seen_at, created_at,
                        installation_id, station_type, capabilities_json, state, revoked_at,
                        credential_hash, credential_issued_at, credential_expires_at,
                        security_metadata, updated_at
                    ) VALUES (?, ?, ?, ?, 1, datetime('now'), datetime('now'), ?, ?, ?, 'ACTIVE', NULL, ?, datetime('now'), datetime('now', '+90 days'), ?, datetime('now'))
                `).run(
                    id, displayName.slice(0, 120), deviceKey.slice(0, 200), pairingCode.branch_id,
                    input.clientInstallationId, pairingCode.station_type, safeJson(input.capabilities),
                    hmac(credential), safeJson({ pairedFrom: remoteAddress || null })
                );
            }
            this.audit({ action: 'LAN.WorkstationPaired', branchId: pairingCode.branch_id, deviceId: deviceKey, details: { workstationId: id, stationType: pairingCode.station_type, remoteAddress } });
            const credentialRow = this.db.prepare('SELECT credential_expires_at FROM workstations WHERE id = ?')
                .get(id) as { credential_expires_at: string };
            return {
                credential,
                workstation: {
                    id,
                    installationId: input.clientInstallationId,
                    deviceKey,
                    displayName,
                    stationType: pairingCode.station_type,
                    branchId: pairingCode.branch_id
                },
                serverInstallationId: this.getServerIdentity(),
                credentialExpiresAt: credentialRow.credential_expires_at
            };
        });

        return pair();
    }

    private hasCredentialDatabaseEpochColumn(): boolean {
        const cols = this.db.prepare('PRAGMA table_info(workstations)').all() as Array<{ name: string }>;
        return cols.some(col => col.name === 'credential_database_epoch');
    }

    isRepairingRequiredForCredential(credential: string): boolean {
        const normalized = String(credential || '').trim();
        const [id, secret, ...rest] = normalized.split('.');
        if (!id || !secret || rest.length > 0) return false;
        const hasEpochCol = this.hasCredentialDatabaseEpochColumn();
        const row = this.db.prepare(`
            SELECT state, revoked_at, credential_hash
                   ${hasEpochCol ? ', credential_database_epoch' : ''}
            FROM workstations
            WHERE id = ?
        `).get(id) as {
            state?: string;
            revoked_at?: string | null;
            credential_hash?: string | null;
            credential_database_epoch?: string | null;
        } | undefined;
        if (!row) return false;
        if (row.state === 'REVOKED' || row.revoked_at) return true;
        if (hasEpochCol && (!row.credential_database_epoch || row.credential_database_epoch !== getOrCreateDatabaseEpoch())) {
            return true;
        }
        return false;
    }

    authenticateAgent(credential: string, remoteAddress?: string | null): DeviceAgentIdentity | null {
        const normalized = String(credential || '').trim();
        const [id, secret, ...rest] = normalized.split('.');
        if (!id || !secret || rest.length > 0) return null;
        const hasEpochCol = this.hasCredentialDatabaseEpochColumn();
        const row = this.db.prepare(`
            SELECT id, installation_id, device_key, name, station_type, branch_id,
                   credential_hash, credential_expires_at, state, revoked_at, is_active
                   ${hasEpochCol ? ', credential_database_epoch' : ''}
            FROM workstations
            WHERE id = ?
        `).get(id) as any;
        const supplied = hmac(normalized);
        const stored = String(row?.credential_hash || '0'.repeat(64));
        const validHash = supplied.length === stored.length
            && crypto.timingSafeEqual(Buffer.from(supplied), Buffer.from(stored));
        const credentialExpired = row?.credential_expires_at
            ? Date.parse(String(row.credential_expires_at).replace(' ', 'T') + 'Z') <= Date.now()
            : true;
        if (!row || !validHash || credentialExpired || row.state !== 'ACTIVE' || row.revoked_at || Number(row.is_active) !== 1) {
            this.audit({ action: 'LAN.AgentAuthenticationRejected', deviceId: row?.device_key || id, branchId: row?.branch_id ?? null, details: { remoteAddress } });
            return null;
        }
        if (hasEpochCol) {
            const currentEpoch = getOrCreateDatabaseEpoch();
            if (!row.credential_database_epoch || row.credential_database_epoch !== currentEpoch) {
                this.audit({
                    action: 'LAN.AgentAuthenticationRejected',
                    deviceId: row.device_key || id,
                    branchId: row.branch_id ?? null,
                    details: { remoteAddress, reason: 'database_epoch_mismatch' }
                });
                return null;
            }
        }
        return {
            id: row.id,
            installationId: row.installation_id,
            deviceKey: row.device_key,
            displayName: row.name,
            stationType: row.station_type,
            branchId: row.branch_id ?? null
        };
    }

    heartbeat(agent: DeviceAgentIdentity, capabilities?: Record<string, unknown>) {
        const result = this.db.prepare(`
            UPDATE workstations
            SET last_seen_at = datetime('now'),
                capabilities_json = COALESCE(?, capabilities_json),
                updated_at = datetime('now')
            WHERE id = ? AND state = 'ACTIVE' AND revoked_at IS NULL
        `).run(capabilities ? safeJson(capabilities) : null, agent.id);
        if (result.changes !== 1) throw new Error('المحطة ملغاة أو غير مسجلة.');
        const expiry = this.db.prepare('SELECT credential_expires_at FROM workstations WHERE id = ?').get(agent.id) as { credential_expires_at?: string } | undefined;
        const expiresAtMs = expiry?.credential_expires_at
            ? Date.parse(String(expiry.credential_expires_at).replace(' ', 'T') + 'Z')
            : 0;
        return {
            success: true,
            serverInstallationId: this.getServerIdentity(),
            maintenanceMode: this.getRuntimeState().maintenanceMode,
            credentialExpiresAt: expiry?.credential_expires_at || null,
            credentialRotationRequired: expiresAtMs - Date.now() <= LanIdentityService.credentialRotationWindowDays * 86_400_000
        };
    }

    rotateAgentCredential(agent: DeviceAgentIdentity) {
        const secret = crypto.randomBytes(32).toString('base64url');
        const credential = `${agent.id}.${secret}`;
        const currentEpoch = getOrCreateDatabaseEpoch();
        const hasEpochCol = this.hasCredentialDatabaseEpochColumn();
        const result = hasEpochCol
            ? this.db.prepare(`
                UPDATE workstations
                SET credential_hash = ?, credential_issued_at = datetime('now'),
                    credential_expires_at = datetime('now', ?),
                    credential_database_epoch = ?,
                    credential_rotation_count = credential_rotation_count + 1,
                    updated_at = datetime('now')
                WHERE id = ? AND state = 'ACTIVE' AND revoked_at IS NULL AND is_active = 1
                  AND credential_database_epoch = ?
            `).run(hmac(credential), `+${LanIdentityService.credentialLifetimeDays} days`, currentEpoch, agent.id, currentEpoch)
            : this.db.prepare(`
                UPDATE workstations
                SET credential_hash = ?, credential_issued_at = datetime('now'),
                    credential_expires_at = datetime('now', ?),
                    credential_rotation_count = credential_rotation_count + 1,
                    updated_at = datetime('now')
                WHERE id = ? AND state = 'ACTIVE' AND revoked_at IS NULL AND is_active = 1
            `).run(hmac(credential), `+${LanIdentityService.credentialLifetimeDays} days`, agent.id);
        if (result.changes !== 1) throw new Error('المحطة ملغاة أو غير مسجلة.');
        const row = this.db.prepare('SELECT credential_expires_at FROM workstations WHERE id = ?').get(agent.id) as any;
        this.audit({ action: 'LAN.AgentCredentialRotated', branchId: agent.branchId, deviceId: agent.deviceKey, details: { workstationId: agent.id } });
        return { credential, credentialExpiresAt: row.credential_expires_at };
    }

    listWorkstations(actorUserId?: number) {
        let branchFilter: number | null = null;
        if (actorUserId !== undefined) {
            const scope = this.accessScope.resolveUserScope(actorUserId);
            if (!scope.isAdmin) {
                branchFilter = this.accessScope.resolveRequiredBranch(actorUserId);
            }
        }
        const whereClause = branchFilter !== null ? 'WHERE branch_id = ?' : '';
        const params = branchFilter !== null ? [branchFilter] : [];
        return this.db.prepare(`
            SELECT id, installation_id, name, device_key, branch_id, station_type,
                   capabilities_json, state, revoked_at, last_seen_at, created_at, updated_at,
                   credential_issued_at, credential_expires_at, credential_rotation_count,
                   CASE WHEN state = 'ACTIVE' AND last_seen_at >= datetime('now', '-90 seconds') THEN 1 ELSE 0 END AS is_online
            FROM workstations
            ${whereClause}
            ORDER BY state = 'ACTIVE' DESC, last_seen_at DESC, created_at DESC
        `).all(...params).map((row: any) => ({
            ...row,
            capabilities: (() => { try { return JSON.parse(row.capabilities_json || '{}'); } catch { return {}; } })()
        }));
    }

    revokeWorkstation(id: string, userId: number) {
        const scope = this.accessScope.resolveUserScope(userId);
        const row = this.db.prepare('SELECT device_key, branch_id FROM workstations WHERE id = ?').get(id) as any;
        if (!row) throw new Error('المحطة غير موجودة.');
        if (!scope.isAdmin && (row.branch_id === null || Number(row.branch_id) !== Number(scope.branchId))) {
            throw new AppError('BRANCH_ACCESS_DENIED', 403, {
                userBranchId: scope.branchId,
                resourceBranchId: row.branch_id ?? null
            });
        }
        this.db.prepare(`
            UPDATE workstations
            SET state = 'REVOKED', revoked_at = datetime('now'), is_active = 0,
                credential_hash = NULL, updated_at = datetime('now')
            WHERE id = ?
        `).run(id);
        this.audit({ userId, action: 'LAN.WorkstationRevoked', branchId: row.branch_id, deviceId: row.device_key, details: { workstationId: id } });
        return { success: true };
    }

    recordAgentViolation(agent: DeviceAgentIdentity, attemptedDeviceKey: string, action: string) {
        this.audit({
            action: 'LAN.AgentScopeViolation',
            branchId: agent.branchId,
            deviceId: agent.deviceKey,
            details: { workstationId: agent.id, attemptedDeviceKey, action }
        });
    }

    getRuntimeState() {
        const row = this.db.prepare(`
            SELECT maintenance_mode, maintenance_reason, changed_at,
                   lifecycle_status, process_id, last_heartbeat_at, last_error
            FROM server_runtime_state WHERE singleton_id = 1
        `).get() as any;
        const maintenanceMode = Number(row?.maintenance_mode || 0) === 1;
        const heartbeatMs = row?.last_heartbeat_at
            ? Date.parse(String(row.last_heartbeat_at).replace(' ', 'T') + 'Z')
            : 0;
        let hostLifecycle = (row?.lifecycle_status || 'STOPPED') as HostLifecycle;
        if (maintenanceMode) hostLifecycle = 'UPDATING';
        else if (hostLifecycle === 'READY' && heartbeatMs > 0 && Date.now() - heartbeatMs > 45_000) hostLifecycle = 'DEGRADED';
        return {
            maintenanceMode,
            maintenanceReason: row?.maintenance_reason || null,
            changedAt: row?.changed_at || null,
            hostLifecycle,
            processId: row?.process_id ?? null,
            lastHeartbeatAt: row?.last_heartbeat_at || null,
            lastError: row?.last_error || null
        };
    }

    setHostLifecycle(status: HostLifecycle, processId: number | null = null, lastError: string | null = null) {
        this.db.prepare(`
            UPDATE server_runtime_state
            SET lifecycle_status = ?, process_id = ?, last_error = ?,
                last_heartbeat_at = CASE WHEN ? IN ('STARTING', 'READY', 'UPDATING') THEN datetime('now') ELSE last_heartbeat_at END,
                changed_at = datetime('now')
            WHERE singleton_id = 1
        `).run(status, processId, lastError ? String(lastError).slice(0, 1000) : null, status);
        return this.getRuntimeState();
    }

    heartbeatHost(processId: number) {
        this.db.prepare(`
            UPDATE server_runtime_state
            SET process_id = ?, last_heartbeat_at = datetime('now'),
                lifecycle_status = CASE WHEN maintenance_mode = 1 THEN 'UPDATING' ELSE 'READY' END,
                last_error = NULL
            WHERE singleton_id = 1
        `).run(processId);
    }

    getDashboard(actorUserId?: number) {
        let branchFilter: number | null = null;
        if (actorUserId !== undefined) {
            const scope = this.accessScope.resolveUserScope(actorUserId);
            if (!scope.isAdmin) {
                branchFilter = this.accessScope.resolveRequiredBranch(actorUserId);
            }
        }
        const workstations = this.listWorkstations(actorUserId) as any[];
        const integrityRows = this.db.pragma('quick_check') as Array<Record<string, unknown>>;
        const integrity = integrityRows.every(row => Object.values(row).every(value => String(value).toLowerCase() === 'ok'));
        let disk: { freeBytes: number; totalBytes: number } | null = null;
        try {
            const dbPath = resolveDbPath();
            if (dbPath !== ':memory:') {
                const stat = fs.statfsSync(path.dirname(dbPath));
                disk = { freeBytes: Number(stat.bavail) * Number(stat.bsize), totalBytes: Number(stat.blocks) * Number(stat.bsize) };
            }
        } catch { /* diagnostics may be unavailable on older Windows builds */ }
        let lastBackup = null;
        try { lastBackup = new BackupService(this.db).listBackups()[0] || null; } catch { /* no backup directory yet */ }
        const kds = branchFilter !== null
            ? this.db.prepare(`
                SELECT COUNT(*) AS count
                FROM kitchen_tickets kt
                JOIN orders o ON o.id = kt.order_id
                WHERE kt.status NOT IN ('READY', 'SERVED', 'CANCELLED')
                  AND o.branch_id = ?
            `).get(branchFilter) as any
            : this.db.prepare(`SELECT COUNT(*) AS count FROM kitchen_tickets WHERE status NOT IN ('READY', 'SERVED', 'CANCELLED')`).get() as any;
        const printers = branchFilter !== null
            ? this.db.prepare(`
                SELECT COUNT(*) AS configured,
                       SUM(CASE WHEN is_active = 1 AND (last_seen_at IS NULL OR last_seen_at >= datetime('now', '-5 minutes')) THEN 1 ELSE 0 END) AS available
                FROM printers
                WHERE branch_id IS NULL OR branch_id = ?
            `).get(branchFilter) as any
            : this.db.prepare(`
                SELECT COUNT(*) AS configured,
                       SUM(CASE WHEN is_active = 1 AND (last_seen_at IS NULL OR last_seen_at >= datetime('now', '-5 minutes')) THEN 1 ELSE 0 END) AS available
                FROM printers
            `).get() as any;
        return {
            server: this.getServerInfo(),
            runtime: this.getRuntimeState(),
            clients: { total: workstations.length, online: workstations.filter(item => Number(item.is_online) === 1).length },
            kds: { activeTickets: Number(kds?.count || 0) },
            printers: { configured: Number(printers?.configured || 0), available: Number(printers?.available || 0) },
            database: { healthy: integrity, check: integrityRows },
            lastBackup,
            disk
        };
    }

    setMaintenanceMode(enabled: boolean, reason: string | null, userId: number) {
        this.db.prepare(`
            UPDATE server_runtime_state
            SET maintenance_mode = ?, maintenance_reason = ?, changed_by = ?, changed_at = datetime('now'),
                lifecycle_status = ?, last_heartbeat_at = datetime('now')
            WHERE singleton_id = 1
        `).run(
            enabled ? 1 : 0,
            enabled ? String(reason || 'صيانة مجدولة').slice(0, 500) : null,
            userId,
            enabled ? 'UPDATING' : 'READY'
        );
        this.audit({ userId, action: enabled ? 'LAN.MaintenanceStarted' : 'LAN.MaintenanceEnded', details: { reason } });
        return this.getRuntimeState();
    }

    private audit(input: { userId?: number | null; action: string; branchId?: number | null; deviceId?: string | null; details?: unknown }) {
        this.db.prepare(`
            INSERT INTO audit_logs (user_id, action, branch_id, device_id, details)
            VALUES (?, ?, ?, ?, ?)
        `).run(input.userId ?? null, input.action, input.branchId ?? null, input.deviceId ?? 'unknown', safeJson(input.details));
    }
}
