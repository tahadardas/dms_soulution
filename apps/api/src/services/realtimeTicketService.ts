import crypto from 'crypto';
import type { TokenPayload } from './auth';
import { AppError } from '../errors/errorContract';
import { getOrCreateDatabaseEpoch } from '../db/databaseEpoch';

export type RealtimeScope = 'ALL' | 'KDS';
type TicketRecord = {
    user: TokenPayload;
    scope: RealtimeScope;
    expiresAt: number;
    databaseEpoch: string;
};

export type ConsumedRealtimeTicket = {
    user: TokenPayload;
    scope: RealtimeScope;
    databaseEpoch: string;
};

export class RealtimeTicketService {
    private static readonly tickets = new Map<string, TicketRecord>();
    private static readonly ttlMs = 30_000;
    private static readonly MAX_ACTIVE_TICKETS = 500;
    private static readonly MAX_TICKETS_PER_USER = 5;

    static issue(user: TokenPayload, scope: RealtimeScope) {
        this.prune();
        if (this.tickets.size >= this.MAX_ACTIVE_TICKETS) {
            throw new AppError('SERVICE_UNAVAILABLE', 503, { reason: 'realtime_ticket_pool_full' });
        }
        let userTickets = 0;
        for (const record of this.tickets.values()) {
            if (record.user.userId === user.userId) userTickets += 1;
        }
        if (userTickets >= this.MAX_TICKETS_PER_USER) {
            throw new AppError('TOO_MANY_REQUESTS', 429, { reason: 'realtime_user_ticket_limit' });
        }
        const ticket = crypto.randomBytes(32).toString('base64url');
        const expiresAt = Date.now() + this.ttlMs;
        this.tickets.set(ticket, {
            user: { ...user },
            scope,
            expiresAt,
            databaseEpoch: getOrCreateDatabaseEpoch()
        });
        return { ticket, expiresAt: new Date(expiresAt).toISOString() };
    }

    static consume(ticket: string, scope: RealtimeScope): ConsumedRealtimeTicket | null {
        this.prune();
        const record = this.tickets.get(ticket);
        this.tickets.delete(ticket);
        if (!record || record.scope !== scope || record.expiresAt <= Date.now()) return null;
        return {
            user: record.user,
            scope: record.scope,
            databaseEpoch: record.databaseEpoch
        };
    }

    private static prune() {
        const now = Date.now();
        for (const [ticket, record] of this.tickets.entries()) {
            if (record.expiresAt <= now) this.tickets.delete(ticket);
        }
    }
}

