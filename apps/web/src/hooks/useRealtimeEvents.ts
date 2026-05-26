import { useEffect } from 'react';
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

    useEffect(() => {
        if (!accessToken) return;
        const separator = path.includes('?') ? '&' : '?';
        const url = buildApiUrl(apiUrl, `${path}${separator}token=${encodeURIComponent(accessToken)}`);
        const source = new EventSource(url);

        const listeners = eventTypes.map(type => {
            const listener = (message: MessageEvent) => {
                try {
                    onEvent(JSON.parse(message.data) as RealtimeEvent);
                } catch {
                    // Ignore malformed event payloads from interrupted SSE frames.
                }
            };
            source.addEventListener(type, listener);
            return { type, listener };
        });

        return () => {
            for (const { type, listener } of listeners) {
                source.removeEventListener(type, listener);
            }
            source.close();
        };
    }, [accessToken, apiUrl, eventTypes, onEvent, path]);
};
