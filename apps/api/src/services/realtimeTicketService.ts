import crypto from 'crypto';
import type { TokenPayload } from './auth';

export type RealtimeScope = 'ALL' | 'KDS';
type TicketRecord = { user: TokenPayload; scope: RealtimeScope; expiresAt: number };

export class RealtimeTicketService {
    private static readonly tickets = new Map<string, TicketRecord>();
    private static readonly ttlMs = 30_000;

    static issue(user: TokenPayload, scope: RealtimeScope) {
        this.prune();
        const ticket = crypto.randomBytes(32).toString('base64url');
        const expiresAt = Date.now() + this.ttlMs;
        this.tickets.set(ticket, { user: { ...user }, scope, expiresAt });
        return { ticket, expiresAt: new Date(expiresAt).toISOString() };
    }

    static consume(ticket: string, scope: RealtimeScope): TokenPayload | null {
        this.prune();
        const record = this.tickets.get(ticket);
        this.tickets.delete(ticket);
        if (!record || record.scope !== scope || record.expiresAt <= Date.now()) return null;
        return record.user;
    }

    private static prune() {
        const now = Date.now();
        for (const [ticket, record] of this.tickets.entries()) {
            if (record.expiresAt <= now) this.tickets.delete(ticket);
        }
    }
}

