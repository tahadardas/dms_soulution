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
    private configGeneration = 0;
    private abortController: AbortController | null = null;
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
        const normalizedExpected = expectedInstallationId ?? null;
        const targetChanged =
            this.config.apiUrl !== apiUrl
            || (this.config.expectedInstallationId ?? null) !== normalizedExpected;
        const changed = targetChanged || this.config.enabled !== enabled;

        if (!changed) return;

        this.configGeneration += 1;
        this.abortController?.abort();
        this.abortController = null;
        this.inFlight = null;

        this.config = {
            apiUrl,
            expectedInstallationId: normalizedExpected,
            enabled,
        };

        if (targetChanged) {
            const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
            this.emit({
                state: offline ? 'OFFLINE' : 'RECONNECTING',
                lastCheckedAt: null,
                lastSuccessAt: null,
                installationId: null,
            });
        }

        if (!enabled && this.timer && typeof window !== 'undefined') {
            window.clearTimeout(this.timer);
            this.timer = undefined;
        }

        if (enabled && this.activeCount > 0) {
            void this.checkNow();
        }
    }

    subscribe(listener: (snap: ConnectionSnapshot) => void): () => void {
        this.listeners.add(listener);
        listener(this.snapshot);
        if (this.activeCount === 0 && typeof window !== 'undefined') {
            window.addEventListener('online', this.onlineHandler);
            window.addEventListener('offline', this.offlineHandler);
        }
        this.activeCount += 1;
        if (this.config.enabled && !this.timer && !this.inFlight) {
            void this.checkNow();
        }
        return () => {
            this.listeners.delete(listener);
            this.activeCount = Math.max(0, this.activeCount - 1);
            if (this.activeCount === 0) {
                this.abortController?.abort();
                this.abortController = null;
                this.inFlight = null;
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
        const captured = {
            generation: this.configGeneration,
            apiUrl: this.config.apiUrl,
            expectedInstallationId: this.config.expectedInstallationId ?? null,
            enabled: this.config.enabled,
        };
        if (!captured.enabled || !captured.apiUrl) return;
        if (typeof navigator !== 'undefined' && navigator.onLine === false) {
            if (this.configGeneration === captured.generation) {
                this.emit({ ...this.snapshot, state: 'OFFLINE', lastCheckedAt: Date.now() });
                this.scheduleNext(captured.generation);
            }
            return;
        }
        if (this.inFlight) return this.inFlight;

        const controller = new AbortController();
        this.abortController = controller;

        this.inFlight = (async () => {
            try {
                const info = await apiFetch<{ installationId?: string; maintenanceMode?: boolean }>(
                    captured.apiUrl,
                    '/server-info',
                    { timeoutMs: 4000, skipAuthRefresh: true, signal: controller.signal }
                );
                if (controller.signal.aborted || this.configGeneration !== captured.generation) {
                    return;
                }
                const now = Date.now();
                const expected = captured.expectedInstallationId?.trim() || '';
                const receivedId = info?.installationId?.trim() || '';
                const missingRequiredIdentity = Boolean(expected && !receivedId);
                const mismatch = Boolean(expected && receivedId && receivedId !== expected);

                const nextState: ConnectionState = (mismatch || missingRequiredIdentity)
                    ? 'IDENTITY_MISMATCH'
                    : info?.maintenanceMode
                        ? 'MAINTENANCE'
                        : 'CONNECTED';

                this.emit({
                    state: nextState,
                    lastCheckedAt: now,
                    lastSuccessAt: nextState === 'CONNECTED' || nextState === 'MAINTENANCE' ? now : null,
                    installationId: receivedId || null,
                });
            } catch {
                if (controller.signal.aborted || this.configGeneration !== captured.generation) {
                    return;
                }
                const prev = this.snapshot.state;
                const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
                this.emit({
                    ...this.snapshot,
                    state: offline ? 'OFFLINE' : prev === 'CONNECTED' ? 'RECONNECTING' : 'OFFLINE',
                    lastCheckedAt: Date.now(),
                });
            } finally {
                if (this.abortController === controller) {
                    this.abortController = null;
                }
                if (this.configGeneration === captured.generation) {
                    this.inFlight = null;
                    this.scheduleNext(captured.generation);
                }
            }
        })();
        return this.inFlight;
    }

    private scheduleNext(generation: number): void {
        if (
            typeof window === 'undefined'
            || this.activeCount === 0
            || !this.config.enabled
            || this.configGeneration !== generation
        ) {
            return;
        }
        if (this.timer) window.clearTimeout(this.timer);
        this.timer = window.setTimeout(() => {
            this.timer = undefined;
            if (this.configGeneration === generation) {
                void this.checkNow();
            }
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
        if (!enabled) return;
        connectionStatusStore.configure(apiUrl, expectedInstallationId, true);
    }, [apiUrl, expectedInstallationId, enabled]);

    useEffect(() => {
        if (!enabled) return;
        return connectionStatusStore.subscribe(setSnapshot);
    }, [enabled]);

    return snapshot;
};
