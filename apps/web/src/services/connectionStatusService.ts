import { useEffect, useState } from 'react';
import { apiFetch } from '../lib/api';

export type ConnectionState =
    | 'CONNECTED'
    | 'RECONNECTING'
    | 'OFFLINE'
    | 'MAINTENANCE'
    | 'IDENTITY_MISMATCH';

export interface ConnectionSnapshot {
    state: ConnectionState;
    lastCheckedAt: number | null;
    lastSuccessAt: number | null;
    installationId: string | null;
}

const POLL_INTERVAL_MS = 8000;

class ConnectionStatusStore {
    private snapshot: ConnectionSnapshot = {
        state: typeof navigator !== 'undefined' && navigator.onLine === false ? 'OFFLINE' : 'RECONNECTING',
        lastCheckedAt: null,
        lastSuccessAt: null,
        installationId: null,
    };
    private listeners = new Set<(snap: ConnectionSnapshot) => void>();
    private timer: number | undefined;
    private activeCount = 0;
    private config: { apiUrl: string; expectedInstallationId?: string | null; enabled: boolean } = {
        apiUrl: '',
        expectedInstallationId: null,
        enabled: false,
    };
    private inFlight: Promise<void> | null = null;
    private onlineHandler = () => {
        if (this.config.enabled) void this.checkNow();
    };
    private offlineHandler = () => {
        this.emit({ ...this.snapshot, state: 'OFFLINE', lastCheckedAt: Date.now() });
    };

    getSnapshot(): ConnectionSnapshot {
        return this.snapshot;
    }

    configure(apiUrl: string, expectedInstallationId: string | null | undefined, enabled: boolean): void {
        const changed =
            this.config.apiUrl !== apiUrl
            || (this.config.expectedInstallationId ?? null) !== (expectedInstallationId ?? null)
            || this.config.enabled !== enabled;
        this.config = {
            apiUrl,
            expectedInstallationId: expectedInstallationId ?? null,
            enabled,
        };
        if (changed && enabled && this.activeCount > 0) {
            void this.checkNow();
        }
    }

    subscribe(listener: (snap: ConnectionSnapshot) => void): () => void {
        this.listeners.add(listener);
        if (this.activeCount === 0 && typeof window !== 'undefined') {
            window.addEventListener('online', this.onlineHandler);
            window.addEventListener('offline', this.offlineHandler);
        }
        this.activeCount += 1;
        if (this.config.enabled && !this.timer) {
            void this.checkNow();
        }
        return () => {
            this.listeners.delete(listener);
            this.activeCount = Math.max(0, this.activeCount - 1);
            if (this.activeCount === 0) {
                if (this.timer && typeof window !== 'undefined') {
                    window.clearTimeout(this.timer);
                    this.timer = undefined;
                }
                if (typeof window !== 'undefined') {
                    window.removeEventListener('online', this.onlineHandler);
                    window.removeEventListener('offline', this.offlineHandler);
                }
            }
        };
    }

    private emit(next: ConnectionSnapshot): void {
        this.snapshot = next;
        this.listeners.forEach((listener) => listener(next));
    }

    async checkNow(): Promise<void> {
        if (!this.config.enabled || !this.config.apiUrl) return;
        if (typeof navigator !== 'undefined' && navigator.onLine === false) {
            this.emit({ ...this.snapshot, state: 'OFFLINE', lastCheckedAt: Date.now() });
            this.scheduleNext();
            return;
        }
        if (this.inFlight) return this.inFlight;
        this.inFlight = (async () => {
            try {
                const info = await apiFetch<{ installationId?: string; maintenanceMode?: boolean }>(
                    this.config.apiUrl,
                    '/server-info',
                    { timeoutMs: 4000, skipAuthRefresh: true }
                );
                const now = Date.now();
                const expected = this.config.expectedInstallationId;
                const mismatch = Boolean(expected && info?.installationId && info.installationId !== expected);
                const nextState: ConnectionState = mismatch
                    ? 'IDENTITY_MISMATCH'
                    : info?.maintenanceMode
                        ? 'MAINTENANCE'
                        : 'CONNECTED';
                this.emit({
                    state: nextState,
                    lastCheckedAt: now,
                    lastSuccessAt: nextState === 'CONNECTED' || nextState === 'MAINTENANCE' ? now : this.snapshot.lastSuccessAt,
                    installationId: info?.installationId ?? this.snapshot.installationId,
                });
            } catch {
                const prev = this.snapshot.state;
                const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
                this.emit({
                    ...this.snapshot,
                    state: offline ? 'OFFLINE' : prev === 'CONNECTED' ? 'RECONNECTING' : 'OFFLINE',
                    lastCheckedAt: Date.now(),
                });
            } finally {
                this.inFlight = null;
                this.scheduleNext();
            }
        })();
        return this.inFlight;
    }

    private scheduleNext(): void {
        if (typeof window === 'undefined' || this.activeCount === 0 || !this.config.enabled) return;
        if (this.timer) window.clearTimeout(this.timer);
        this.timer = window.setTimeout(() => {
            this.timer = undefined;
            void this.checkNow();
        }, POLL_INTERVAL_MS);
    }
}

export const connectionStatusStore = new ConnectionStatusStore();

export const useConnectionStatus = (
    apiUrl: string,
    expectedInstallationId?: string | null,
    enabled = true
): ConnectionSnapshot => {
    const [snapshot, setSnapshot] = useState<ConnectionSnapshot>(() => connectionStatusStore.getSnapshot());

    useEffect(() => {
        connectionStatusStore.configure(apiUrl, expectedInstallationId, enabled);
    }, [apiUrl, expectedInstallationId, enabled]);

    useEffect(() => {
        if (!enabled) return;
        return connectionStatusStore.subscribe(setSnapshot);
    }, [enabled]);

    return snapshot;
};
