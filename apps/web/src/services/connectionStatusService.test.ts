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
});
