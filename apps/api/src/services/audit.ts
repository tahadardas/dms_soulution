import { getDB } from '../database';

export interface AuditEntry {
    userId: number;
    action: string;
    branchId?: number;
    deviceId?: string;
    outcome?: 'ATTEMPT' | 'SUCCESS' | 'DENIED' | 'FAILED';
    details?: object;
}

const REDACTED_KEY_PATTERN = /(password|token|secret|recovery.?code|authorization|api.?key|cookie|credential)/i;

export function redactAuditDetails(value: unknown): unknown {
    if (value === null || value === undefined || typeof value !== 'object') {
        return value;
    }
    if (Array.isArray(value)) {
        return value.map(item => redactAuditDetails(item));
    }
    const clean: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
        if (REDACTED_KEY_PATTERN.test(k)) {
            clean[k] = '[REDACTED]';
        } else {
            clean[k] = redactAuditDetails(v);
        }
    }
    return clean;
}

export class AuditService {
    static log(entry: AuditEntry) {
        const db = getDB();
        try {
            const sanitized = redactAuditDetails({
                ...(entry.details || {}),
                ...(entry.outcome ? { outcome: entry.outcome } : {})
            });
            db.prepare(`
                INSERT INTO audit_logs (user_id, action, branch_id, device_id, details)
                VALUES (@userId, @action, @branchId, @deviceId, @details)
            `).run({
                userId: entry.userId,
                action: entry.action,
                branchId: entry.branchId || null,
                deviceId: entry.deviceId || 'unknown',
                details: JSON.stringify(sanitized)
            });
        } catch (err) {
            console.error('Failed to log audit event', err);
        }
    }

    static getLogs(filters: { userId?: number; branchId?: number; limit?: number; startDate?: string; endDate?: string }) {
        const db = getDB();
        let query = `
            SELECT al.*, u.username, b.name as branch_name
            FROM audit_logs al
            LEFT JOIN users u ON al.user_id = u.id
            LEFT JOIN branches b ON al.branch_id = b.id
            WHERE 1=1
        `;
        const params: any[] = [];

        if (filters.userId) {
            query += ' AND al.user_id = ?';
            params.push(filters.userId);
        }
        if (filters.branchId) {
            query += ' AND al.branch_id = ?';
            params.push(filters.branchId);
        }
        if (filters.startDate) {
            query += ' AND al.created_at >= ?';
            params.push(filters.startDate);
        }
        if (filters.endDate) {
            query += ' AND al.created_at <= ?';
            params.push(filters.endDate);
        }

        query += ' ORDER BY al.created_at DESC LIMIT ?';
        params.push(filters.limit || 100);

        return db.prepare(query).all(...params);
    }
}
