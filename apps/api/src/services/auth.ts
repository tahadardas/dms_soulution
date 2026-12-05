import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import { createHash, randomUUID } from 'crypto';
import { getDB } from '../database';
import { getJwtSecret, getRefreshSecret, getRecoveryCode } from '../config/security';
import { getOrCreateDatabaseEpoch } from '../db/databaseEpoch';
import { AuditService } from './audit';
import { PermissionService } from './permissionService';
import { assertStrongPassword } from '../security/passwordPolicy';

const SECRET_KEY = getJwtSecret();
const REFRESH_SECRET_KEY = getRefreshSecret();

// Types
export interface User {
    id: number;
    username: string;
    role_id: string;
    branch_id?: number;
    settings?: string | null;
    is_active?: number;
    token_version?: number;
    must_change_password?: number;
    failed_login_count?: number;
    locked_until?: string | null;
    password_changed_at?: string | null;
    last_password_change_at?: string | null;
}

export interface TokenPayload {
    userId: number;
    username: string;
    role: string;
    branchId?: number;
    mustChangePassword?: boolean;
    tokenVersion: number;
    databaseEpoch?: string;
    sid?: string;
    jti?: string;
}

export interface AuthSessionContext {
    sid?: string;
    ipAddress?: string;
    userAgent?: string;
    deviceLabel?: string;
}

export class AuthService {
    private static readonly MAX_FAILED_ATTEMPTS = 5;
    private static readonly LOCKOUT_MS = 15 * 60 * 1000;

    static parseSettings(value?: string | null) {
        if (!value) return {};
        try {
            return JSON.parse(value);
        } catch {
            return {};
        }
    }

    private static hashRefreshToken(token: string): string {
        return createHash('sha256').update(token).digest('hex');
    }

    private static hasAuthSessionsTable(): boolean {
        const db = getDB();
        const row = db.prepare(
            "SELECT 1 as ok FROM sqlite_master WHERE type = 'table' AND name = 'auth_sessions'"
        ).get() as { ok: number } | undefined;
        return Boolean(row?.ok);
    }

    static async login(username: string, password: string, context?: AuthSessionContext) {
        const db = getDB();
        const user = db.prepare('SELECT * FROM users WHERE username = ?').get(username) as User & { password_hash: string };

        if (!user) {
            throw new Error('Invalid credentials');
        }
        if (user.is_active !== undefined && Number(user.is_active) === 0) {
            throw new Error('Invalid credentials');
        }
        if (user.locked_until && new Date(user.locked_until).getTime() > Date.now()) {
            throw new Error('Account is temporarily locked. Please try again later.');
        }

        const isValid = await bcrypt.compare(password, user.password_hash);
        if (!isValid) {
            this.recordFailedLogin(user.id);
            throw new Error('Invalid credentials');
        }

        this.resetFailedLogin(user.id);
        return this.generateTokens(user, context);
    }

    static async changePassword(userId: number, currentPassword: string, newPassword: string) {
        assertStrongPassword(newPassword);
        const db = getDB();
        const user = db.prepare('SELECT * FROM users WHERE id = ?').get(userId) as (User & { password_hash: string }) | undefined;
        if (!user) {
            throw new Error('User not found');
        }
        const isValid = await bcrypt.compare(currentPassword, user.password_hash);
        if (!isValid) {
            throw new Error('Invalid credentials');
        }
        db.prepare(`
            UPDATE users
            SET password_hash = ?,
                must_change_password = 0,
                token_version = COALESCE(token_version, 0) + 1,
                failed_login_count = 0,
                locked_until = NULL,
                password_changed_at = datetime('now'),
                last_password_change_at = datetime('now')
            WHERE id = ?
        `).run(this.hashPassword(newPassword), userId);
        if (this.hasAuthSessionsTable()) {
            db.prepare(`
                UPDATE auth_sessions
                SET revoked_at = COALESCE(revoked_at, datetime('now')),
                    revoked_reason = COALESCE(revoked_reason, 'PASSWORD_CHANGED')
                WHERE user_id = ? AND revoked_at IS NULL
            `).run(userId);
        }
        const updated = db.prepare('SELECT * FROM users WHERE id = ?').get(userId) as User;
        return this.generateTokens(updated);
    }

    static logoutSession(userId: number, sid?: string): void {
        if (!sid || !this.hasAuthSessionsTable()) return;
        const db = getDB();
        db.prepare(`
            UPDATE auth_sessions
            SET revoked_at = COALESCE(revoked_at, datetime('now')),
                revoked_reason = COALESCE(revoked_reason, 'LOGOUT')
            WHERE id = ? AND user_id = ? AND revoked_at IS NULL
        `).run(sid, userId);
    }

    static async refreshToken(token: string, context?: AuthSessionContext) {
        try {
            const payload = jwt.verify(token, REFRESH_SECRET_KEY) as TokenPayload;
            const db = getDB();
            const user = db.prepare('SELECT * FROM users WHERE id = ?').get(payload.userId) as User;

            if (!user || Number(user.is_active ?? 1) === 0) {
                throw new Error('User not found');
            }
            if (Number(user.token_version || 0) !== Number(payload.tokenVersion)) {
                throw new Error('Token has been revoked');
            }
            const currentEpoch = getOrCreateDatabaseEpoch();
            if (!payload.databaseEpoch || payload.databaseEpoch !== currentEpoch) {
                throw new Error('AUTH_SESSION_EPOCH_MISMATCH');
            }

            if (!payload.sid || !this.hasAuthSessionsTable()) {
                throw new Error('Refresh rejected: missing session');
            }
            const incomingHash = this.hashRefreshToken(token);
            const rotate = db.transaction(() => {
                const sessionRow = db.prepare(`
                    SELECT id, user_id, refresh_token_hash, revoked_at, expires_at
                    FROM auth_sessions
                    WHERE id = ? AND user_id = ?
                `).get(payload.sid, user.id) as {
                    id: string;
                    user_id: number;
                    refresh_token_hash: string;
                    revoked_at: string | null;
                    expires_at: string;
                } | undefined;
                if (!sessionRow || sessionRow.revoked_at) {
                    return { status: 'revoked' as const };
                }
                const expMs = new Date(sessionRow.expires_at.replace(' ', 'T') + (sessionRow.expires_at.includes('Z') ? '' : 'Z')).getTime();
                if (Number.isFinite(expMs) && expMs <= Date.now()) {
                    return { status: 'expired' as const };
                }
                if (sessionRow.refresh_token_hash !== incomingHash) {
                    db.prepare(`
                        UPDATE auth_sessions
                        SET revoked_at = datetime('now'), revoked_reason = 'TOKEN_REUSE_DETECTED'
                        WHERE id = ?
                    `).run(sessionRow.id);
                    return { status: 'reused' as const };
                }
                return {
                    status: 'ok' as const,
                    tokens: this.generateTokens(user, { ...context, sid: payload.sid })
                };
            });
            const outcome = rotate();
            if (outcome.status !== 'ok') {
                throw new Error(`Refresh rejected: ${outcome.status}`);
            }
            return outcome.tokens;
        } catch (error) {
            throw new Error('Invalid refresh token');
        }
    }

    static getPermissionsForRole(roleId: string): string[] {
        const db = getDB();
        return new PermissionService(db).getRolePermissions(roleId);
    }

    static getPermissionsForUser(userId: number, roleId: string): string[] {
        const db = getDB();
        return new PermissionService(db).getEffectivePermissions(userId, roleId);
    }

    static generateTokens(user: User, context?: AuthSessionContext) {
        const sid = context?.sid || randomUUID();
        const jti = randomUUID();
        const databaseEpoch = getOrCreateDatabaseEpoch();
        const payload: TokenPayload = {
            userId: user.id,
            username: user.username,
            role: user.role_id,
            branchId: user.branch_id,
            mustChangePassword: Number(user.must_change_password || 0) === 1,
            tokenVersion: Number(user.token_version || 0),
            databaseEpoch,
            sid,
            jti
        };

        const accessToken = jwt.sign(payload, SECRET_KEY, { expiresIn: '15m' });
        const refreshToken = jwt.sign(payload, REFRESH_SECRET_KEY, { expiresIn: '7d' });

        if (this.hasAuthSessionsTable()) {
            const db = getDB();
            const refreshHash = this.hashRefreshToken(refreshToken);
            if (context?.sid) {
                const updated = db.prepare(`
                    UPDATE auth_sessions
                    SET refresh_token_hash = ?,
                        last_refreshed_at = datetime('now'),
                        expires_at = datetime('now', '+7 days'),
                        ip_address = COALESCE(?, ip_address),
                        user_agent = COALESCE(?, user_agent)
                    WHERE id = ? AND user_id = ? AND revoked_at IS NULL
                `).run(refreshHash, context?.ipAddress || null, context?.userAgent || null, sid, user.id);
                if (updated.changes === 0) {
                    throw new Error('Session revoked');
                }
            } else {
                db.prepare(`
                    INSERT INTO auth_sessions (
                        id, user_id, refresh_token_hash, device_label, ip_address, user_agent, created_at, expires_at, last_refreshed_at
                    ) VALUES (?, ?, ?, ?, ?, ?, datetime('now'), datetime('now', '+7 days'), datetime('now'))
                `).run(
                    sid,
                    user.id,
                    refreshHash,
                    context?.deviceLabel || null,
                    context?.ipAddress || null,
                    context?.userAgent || null
                );
            }
        }

        const permissions = this.getPermissionsForUser(user.id, user.role_id);

        return {
            user: {
                id: user.id,
                username: user.username,
                role: user.role_id,
                branch_id: user.branch_id,
                settings: this.parseSettings(user.settings),
                mustChangePassword: Number(user.must_change_password || 0) === 1
            },
            accessToken,
            refreshToken,
            permissions,
            sessionId: sid
        };
    }

    static async forgotPassword(username: string, recoveryCode: string): Promise<{ username: string; message: string }> {
        const validCode = getRecoveryCode();
        const db = getDB();
        const user = db.prepare('SELECT * FROM users WHERE username = ?').get(username) as User | undefined;
        if (!user || Number(user.is_active ?? 1) === 0 || recoveryCode !== validCode) {
            if (user?.id) {
                AuditService.log({
                    userId: user.id,
                    action: 'AUTH.FORGOT_PASSWORD_FAILED',
                    details: { username }
                });
            }
            throw new Error('بيانات الاسترجاع غير صحيحة.');
        }

        return { username: user.username, message: 'تم التحقق. يمكنك الآن تعيين كلمة مرور جديدة.' };
    }

    static async resetPassword(username: string, recoveryCode: string, newPassword: string) {
        const validCode = getRecoveryCode();
        const db = getDB();
        const user = db.prepare('SELECT * FROM users WHERE username = ?').get(username) as (User & { password_hash: string }) | undefined;
        if (!user || Number(user.is_active ?? 1) === 0 || recoveryCode !== validCode) {
            throw new Error('بيانات الاسترجاع غير صحيحة.');
        }

        assertStrongPassword(newPassword);

        db.prepare(`
            UPDATE users
            SET password_hash = ?,
                must_change_password = 0,
                token_version = COALESCE(token_version, 0) + 1,
                failed_login_count = 0,
                locked_until = NULL,
                password_changed_at = datetime('now'),
                last_password_change_at = datetime('now')
            WHERE id = ?
        `).run(this.hashPassword(newPassword), user.id);

        if (this.hasAuthSessionsTable()) {
            db.prepare(`
                UPDATE auth_sessions
                SET revoked_at = COALESCE(revoked_at, datetime('now')),
                    revoked_reason = COALESCE(revoked_reason, 'PASSWORD_RESET')
                WHERE user_id = ? AND revoked_at IS NULL
            `).run(user.id);
        }

        AuditService.log({
            userId: user.id,
            action: 'AUTH.PASSWORD_RESET',
            details: { username, method: 'recovery_code' }
        });

        const updated = db.prepare('SELECT * FROM users WHERE id = ?').get(user.id) as User;
        return this.generateTokens(updated);
    }

    static hashPassword(password: string) {
        return bcrypt.hashSync(password, 10);
    }

    private static recordFailedLogin(userId: number): void {
        const db = getDB();
        const row = db.prepare('SELECT failed_login_count FROM users WHERE id = ?').get(userId) as { failed_login_count: number } | undefined;
        const nextCount = Number(row?.failed_login_count || 0) + 1;
        const lockedUntil = nextCount >= this.MAX_FAILED_ATTEMPTS
            ? new Date(Date.now() + this.LOCKOUT_MS).toISOString()
            : null;
        db.prepare(`
            UPDATE users
            SET failed_login_count = ?,
                locked_until = ?,
                last_failed_login_at = datetime('now')
            WHERE id = ?
        `).run(nextCount, lockedUntil, userId);
    }

    private static resetFailedLogin(userId: number): void {
        const db = getDB();
        db.prepare(`
            UPDATE users
            SET failed_login_count = 0,
                locked_until = NULL,
                last_failed_login_at = NULL
            WHERE id = ?
        `).run(userId);
    }
}
