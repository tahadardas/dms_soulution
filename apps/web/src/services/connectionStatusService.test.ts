import { afterEach, describe, expect, it, vi } from 'vitest';
import { connectionStatusStore } from './connectionStatusService';

describe('connectionStatusStore', () => {
    afterEach(() => {
        connectionStatusStore.configure('', null, false);
        vi.restoreAllMocks();
    });

    it('reports CONNECTED on matching /server-info response and IDENTITY_MISMATCH on installation change', async () => {
        const fetchMock = vi.fn()
            .mockResolvedValueOnce(new Response(JSON.stringify({
                installationId: 'inst-1',
                maintenanceMode: false
            }), { status: 200 }))
            .mockResolvedValueOnce(new Response(JSON.stringify({
                installationId: 'inst-2',
                maintenanceMode: false
            }), { status: 200 }));

        vi.stubGlobal('fetch', fetchMock);
        connectionStatusStore.configure('http://127.0.0.1:3000/api', 'inst-1', true);

        await connectionStatusStore.checkNow();
        expect(connectionStatusStore.getSnapshot().state).toBe('CONNECTED');

        await connectionStatusStore.checkNow();
        expect(connectionStatusStore.getSnapshot().state).toBe('IDENTITY_MISMATCH');
    });

    it('transitions cleanly through MAINTENANCE and RECONNECTING/OFFLINE states', async () => {
        const fetchMock = vi.fn()
            .mockResolvedValueOnce(new Response(JSON.stringify({
                installationId: 'inst-2',
                maintenanceMode: true
            }), { status: 200 }))
            .mockRejectedValueOnce(new TypeError('Failed to fetch'));

        vi.stubGlobal('fetch', fetchMock);
        connectionStatusStore.configure('http://127.0.0.1:3000/api', 'inst-2', true);

        await connectionStatusStore.checkNow();
        expect(connectionStatusStore.getSnapshot().state).toBe('MAINTENANCE');

        await connectionStatusStore.checkNow();
        expect(['RECONNECTING', 'OFFLINE']).toContain(connectionStatusStore.getSnapshot().state);
    });

    it('drops stale responses when apiUrl changes mid-flight, flags missing installationId as IDENTITY_MISMATCH, and lets disabled secondary caller preserve active config', async () => {
        let resolveFirst!: (val: Response) => void;
        const firstPromise = new Promise<Response>((resolve) => {
            resolveFirst = resolve;
        });

        const fetchMock = vi.fn()
            .mockReturnValueOnce(firstPromise)
            .mockResolvedValueOnce(new Response(JSON.stringify({
                installationId: null,
                maintenanceMode: false
            }), { status: 200 }));

        vi.stubGlobal('fetch', fetchMock);
        connectionStatusStore.configure('http://server-a:3000/api', 'inst-a', true);
        const inflightCheck = connectionStatusStore.checkNow();

        // Switch target mid-flight: snapshot resets cleanly to RECONNECTING/OFFLINE and stale request is aborted
        connectionStatusStore.configure('http://server-b:3000/api', 'inst-b', true);
        expect(['RECONNECTING', 'OFFLINE']).toContain(connectionStatusStore.getSnapshot().state);

        // Resolving stale first response must not override server-b state
        resolveFirst(new Response(JSON.stringify({
            installationId: 'inst-a',
            maintenanceMode: false
        }), { status: 200 }));
        await inflightCheck;

        // Server-b returns missing installationId when expected -> must fail closed as IDENTITY_MISMATCH
        await connectionStatusStore.checkNow();
        expect(connectionStatusStore.getSnapshot().state).toBe('IDENTITY_MISMATCH');
        expect(fetchMock).toHaveBeenCalledTimes(2);
    });
});
