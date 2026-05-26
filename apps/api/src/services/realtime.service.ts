import type { ServerResponse } from 'http';

export type RealtimeEvent = {
    id: string;
    type: string;
    createdAt: string;
    payload: Record<string, unknown>;
};

type Client = {
    id: string;
    response: ServerResponse;
    filter?: (event: RealtimeEvent) => boolean;
    keepAlive: NodeJS.Timeout;
};

export class RealtimeService {
    private static clients = new Map<string, Client>();
    private static sequence = 0;

    static subscribe(response: ServerResponse, filter?: (event: RealtimeEvent) => boolean): () => void {
        const id = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
        const keepAlive = setInterval(() => {
            if (!response.writableEnded) {
                response.write(': keep-alive\n\n');
            }
        }, 25_000);

        const client: Client = { id, response, filter, keepAlive };
        this.clients.set(id, client);
        response.write('retry: 3000\n\n');

        return () => {
            clearInterval(keepAlive);
            this.clients.delete(id);
            if (!response.writableEnded) {
                response.end();
            }
        };
    }

    static emit(type: string, payload: Record<string, unknown> = {}): RealtimeEvent {
        const event: RealtimeEvent = {
            id: String(++this.sequence),
            type,
            createdAt: new Date().toISOString(),
            payload
        };

        const serialized = `id: ${event.id}\nevent: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;
        for (const client of this.clients.values()) {
            if (client.response.writableEnded) {
                clearInterval(client.keepAlive);
                this.clients.delete(client.id);
                continue;
            }
            if (!client.filter || client.filter(event)) {
                client.response.write(serialized);
            }
        }

        return event;
    }
}
