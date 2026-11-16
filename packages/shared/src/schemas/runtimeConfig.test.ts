import { describe, expect, it } from 'vitest';
import { normalizeLanServerUrl, RuntimeConfigSchema } from './runtimeConfig';

describe('LAN runtime configuration', () => {
    it('accepts private LAN hosts and normalizes the API suffix', () => {
        expect(normalizeLanServerUrl('http://192.168.1.10:4780/api/')).toBe('http://192.168.1.10:4780');
        expect(normalizeLanServerUrl('https://dms-host.local:4780')).toBe('https://dms-host.local:4780');
        expect(normalizeLanServerUrl('192.168.1.10:4780')).toBe('http://192.168.1.10:4780');
        expect(normalizeLanServerUrl('http://pos-server.lan:4780')).toBe('http://pos-server.lan:4780');
        expect(normalizeLanServerUrl('http://100.64.1.5:4780')).toBe('http://100.64.1.5:4780');
    });

    it('rejects unsafe and public destinations', () => {
        expect(() => normalizeLanServerUrl('javascript:alert(1)')).toThrow();
        expect(() => normalizeLanServerUrl('http://user:pass@192.168.1.10:4780')).toThrow();
        expect(() => normalizeLanServerUrl('http://8.8.8.8:4780')).toThrow(/LAN/);
    });

    it('requires paired identity for completed workstations', () => {
        const result = RuntimeConfigSchema.safeParse({
            installationMode: 'WORKSTATION', serverUrl: 'http://192.168.1.10:4780',
            serverInstallationId: null, stationId: null, stationName: 'المطبخ',
            stationType: 'KDS', branchId: 1, networkSetupCompleted: true
        });
        expect(result.success).toBe(false);
    });
});
