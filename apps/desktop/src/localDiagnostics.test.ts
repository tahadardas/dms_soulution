import { describe, expect, it } from 'vitest';
import { createLocalDiagnosticsSnapshot } from './localDiagnostics';

describe('createLocalDiagnosticsSnapshot', () => {
    it('exports only the technical allowlist and excludes injected PII or credentials', () => {
        const snapshot = createLocalDiagnosticsSnapshot({
            generatedAt: '2026-09-28T12:00:00.000Z',
            version: '1.4.8',
            packaged: true,
            platform: 'win32',
            architecture: 'x64',
            installationMode: 'HOST',
            stationType: 'MULTI',
            networkSetupCompleted: true,
            hasConfiguredServer: false,
            connectionStatus: 'CONNECTED',
            connectionCheckedAt: '2026-09-28T11:59:00.000Z',
            pollingActive: true,
            pollingBusy: false,
            databaseAvailable: true,
            databaseIntegrity: 'ok',
            updateStatus: 'IDLE',
            updateEnabled: false,
            updateReasonCode: 'DISABLED_BY_POLICY',
            updateChannel: 'stable',
            updateCheckedAt: null,
            customerName: 'طه',
            phone: '0999999999',
            token: 'secret-jwt',
            databasePath: 'C:\\DMS\\data\\dms.db'
        } as never);

        const serialized = JSON.stringify(snapshot);
        expect(serialized).not.toContain('طه');
        expect(serialized).not.toContain('0999999999');
        expect(serialized).not.toContain('secret-jwt');
        expect(serialized).not.toContain('dms.db');
        expect(snapshot.privacy.includesCustomerData).toBe(false);
        expect(snapshot.database.integrity).toBe('ok');
    });
});
