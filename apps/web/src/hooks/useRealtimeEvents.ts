import { useEffect, useRef, useMemo } from 'react';
import { buildApiUrl } from '../lib/api';
import { useAppConfig } from '../context/AppConfigContext';
import { useAuth } from '../context/AuthContext';

export type RealtimeEvent = {
    id: string;
    type: string;
    createdAt: string;
    payload: Record<string, unknown>;
};

export const useRealtimeEvents = (
    path: string,
    eventTypes: string[],
    onEvent: (event: RealtimeEvent) => void
) => {
    const { apiUrl } = useAppConfig();
    const { accessToken } = useAuth();
    const onEventRef = useRef(onEvent);
    onEventRef.current = onEvent;

    const typesKey = useMemo(() => eventTypes.slice().sort().join(','), [eventTypes]);

    useEffect(() => {
        if (!accessToken) return;
        let source: EventSource | null = null;
        let disposed = false;
        let reconnectTimeout: number | undefined;

        const scope = path.includes('/kds/') ? 'KDS' : 'ALL';
        const types = typesKey ? typesKey.split(',') : [];

        const connect = () => {
            if (disposed) return;
            fetch(buildApiUrl(apiUrl, '/events/ticket'), {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${accessToken}` },
                body: JSON.stringify({ scope })
            }).then(async response => {
                if (!response.ok) throw new Error(`Realtime ticket failed: ${response.status}`);
                const data = await response.json() as { ticket: string };
                if (disposed) return;
                const separator = path.includes('?') ? '&' : '?';
                source = new EventSource(buildApiUrl(apiUrl, `${path}${separator}ticket=${encodeURIComponent(data.ticket)}`));

                for (const type of types) {
                    source.addEventListener(type, (message: MessageEvent) => {
                        try {
                            onEventRef.current(JSON.parse(message.data) as RealtimeEvent);
                        } catch {
                            // Ignore malformed event payloads from interrupted SSE frames.
                        }
                    });
                }

                source.onerror = () => {
                    if (source) {
                        source.close();
                        source = null;
                    }
                    if (!disposed && !reconnectTimeout) {
                        reconnectTimeout = window.setTimeout(() => {
                            reconnectTimeout = undefined;
                            connect();
                        }, 5000);
                    }
                };
            }).catch(() => {
                if (!disposed && !reconnectTimeout) {
                    reconnectTimeout = window.setTimeout(() => {
                        reconnectTimeout = undefined;
                        connect();
                    }, 5000);
                }
            });
        };

        connect();

        return () => {
            disposed = true;
            if (reconnectTimeout) window.clearTimeout(reconnectTimeout);
            if (source) {
                source.close();
                source = null;
            }
        };
    }, [accessToken, apiUrl, path, typesKey]);
};
