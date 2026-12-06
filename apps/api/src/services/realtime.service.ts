import type { ServerResponse } from 'http';
import { AppError } from '../errors/errorContract';

export type RealtimeEvent = {
    id: string;
    type: string;
    createdAt: string;
    payload: Record<string, unknown>;
};

export type RealtimeClientMeta = {
    userId?: number;
    sid?: string;
    tokenVersion?: number;
    branchId?: number | null;
    role?: string;
    revalidate?: () => boolean;
};

type Client = {
    id: string;
    response: ServerResponse;
    filter?: (event: RealtimeEvent) => boolean;
    keepAlive: NodeJS.Timeout;
    revalidateTimer?: NodeJS.Timeout;
    meta?: RealtimeClientMeta;
    closed: boolean;
};

export class RealtimeService {
    private static clients = new Map<string, Client>();
    private static sequence = 0;
    private static readonly MAX_GLOBAL_CLIENTS = 100;
    private static readonly MAX_CLIENTS_PER_USER = 5;
    private static readonly MAX_WRITE_BUFFER_BYTES = 1024 * 1024;

    static getActiveClientCount(): number {
        return this.clients.size;
    }

    static assertCapacity(userId?: number): void {
        if (this.clients.size >= this.MAX_GLOBAL_CLIENTS) {
            throw new AppError('SERVICE_UNAVAILABLE', 503, { reason: 'realtime_global_connection_limit' });
        }
        if (userId !== undefined) {
            let userCount = 0;
            for (const client of this.clients.values()) {
                if (client.meta?.userId === userId) userCount += 1;
            }
            if (userCount >= this.MAX_CLIENTS_PER_USER) {
                throw new AppError('TOO_MANY_REQUESTS', 429, { reason: 'realtime_user_connection_limit' });
            }
        }
    }

    static subscribe(
        response: ServerResponse,
        filter?: (event: RealtimeEvent) => boolean,
        meta?: RealtimeClientMeta
    ): () => void {
        this.assertCapacity(meta?.userId);
        const id = `${Date.now()}-${Math.random().toString(36).slice(2)}`;

        const cleanupClient = (client: Client) => {
            if (client.closed) return;
            client.closed = true;
            clearInterval(client.keepAlive);
            if (client.revalidateTimer) clearInterval(client.revalidateTimer);
            this.clients.delete(client.id);
            if (!client.response.writableEnded) {
                try {
                    client.response.end();
                } catch {
                    // ignore closed socket error
                }
            }
        };

        const keepAlive = setInterval(() => {
            if (client.closed || response.writableEnded || response.destroyed) {
                cleanupClient(client);
                return;
            }
            if (meta?.revalidate && !meta.revalidate()) {
                this.closeClientWithReason(client, 'SESSION_REVOKED');
                return;
            }
            if (response.writableLength > this.MAX_WRITE_BUFFER_BYTES) {
                cleanupClient(client);
                return;
            }
            try {
                response.write(': keep-alive\n\n');
            } catch {
                cleanupClient(client);
            }
        }, 25_000);
        keepAlive.unref?.();

        const revalidateTimer = meta?.revalidate
            ? setInterval(() => {
                if (client.closed || response.writableEnded || response.destroyed) {
                    cleanupClient(client);
                    return;
                }
                try {
                    if (!meta.revalidate!()) {
                        this.closeClientWithReason(client, 'SESSION_REVOKED');
                    }
                } catch {
                    this.closeClientWithReason(client, 'SESSION_REVALIDATION_FAILED');
                }
            }, 15_000)
            : undefined;
        revalidateTimer?.unref?.();

        const client: Client = { id, response, filter, keepAlive, revalidateTimer, meta, closed: false };
        this.clients.set(id, client);
        try {
            response.write('retry: 3000\n\n');
        } catch {
            cleanupClient(client);
        }

        return () => cleanupClient(client);
    }

    private static closeClientWithReason(client: Client, reason: string): void {
        if (client.closed) return;
        client.closed = true;
        clearInterval(client.keepAlive);
        if (client.revalidateTimer) clearInterval(client.revalidateTimer);
        this.clients.delete(client.id);
        if (!client.response.writableEnded && !client.response.destroyed) {
            try {
                client.response.write(`event: system.disconnect\ndata: ${JSON.stringify({ reason })}\n\n`);
                client.response.end();
            } catch {
                // ignore socket close failure
            }
        }
    }

    static disconnectUser(userId: number, reason = 'USER_SECURITY_UPDATE'): number {
        let disconnected = 0;
        for (const client of Array.from(this.clients.values())) {
            if (client.meta?.userId === userId) {
                this.closeClientWithReason(client, reason);
                disconnected += 1;
            }
        }
        return disconnected;
    }

    static disconnectAll(reason = 'SERVER_MAINTENANCE'): number {
        let disconnected = 0;
        for (const client of Array.from(this.clients.values())) {
            this.closeClientWithReason(client, reason);
            disconnected += 1;
        }
        return disconnected;
    }

    private static pendingByDb = new WeakMap<object, Array<{ type: string; payload: Record<string, unknown> }>>();

    static emitAfterCommit(db: { inTransaction?: boolean } | null | undefined, type: string, payload: Record<string, unknown> = {}): void {
        if (db && db.inTransaction) {
            const queue = this.pendingByDb.get(db) || [];
            queue.push({ type, payload });
            this.pendingByDb.set(db, queue);
            return;
        }
        this.emit(type, payload);
    }

    static flushPendingForDb(db: { inTransaction?: boolean } | null | undefined): void {
        if (!db || db.inTransaction) return;
        const queue = this.pendingByDb.get(db);
        if (!queue || queue.length === 0) return;
        this.pendingByDb.delete(db);
        for (const item of queue) {
            try {
                this.emit(item.type, item.payload);
            } catch (err) {
                console.error(`[RealtimeService] Post-commit emit failed (${item.type}):`, err);
            }
        }
    }

    static discardPendingForDb(db: object | null | undefined): void {
        if (!db) return;
        this.pendingByDb.delete(db);
    }

    static emit(type: string, payload: Record<string, unknown> = {}): RealtimeEvent {
        const event: RealtimeEvent = {
            id: String(++this.sequence),
            type,
            createdAt: new Date().toISOString(),
            payload
        };

        const serialized = `id: ${event.id}\nevent: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;
        for (const client of Array.from(this.clients.values())) {
            if (client.closed || client.response.writableEnded || client.response.destroyed) {
                clearInterval(client.keepAlive);
                if (client.revalidateTimer) clearInterval(client.revalidateTimer);
                this.clients.delete(client.id);
                continue;
            }
            if (client.meta?.revalidate) {
                let valid = false;
                try {
                    valid = client.meta.revalidate();
                } catch {
                    valid = false;
                }
                if (!valid) {
                    this.closeClientWithReason(client, 'SESSION_REVOKED');
                    continue;
                }
            }
            if (client.response.writableLength > this.MAX_WRITE_BUFFER_BYTES) {
                this.closeClientWithReason(client, 'BACKPRESSURE_DISCONNECT');
                continue;
            }
            if (!client.filter || client.filter(event)) {
                try {
                    client.response.write(serialized);
                } catch {
                    clearInterval(client.keepAlive);
                    if (client.revalidateTimer) clearInterval(client.revalidateTimer);
                    this.clients.delete(client.id);
                }
            }
        }

        return event;
    }
}
