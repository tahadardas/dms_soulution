export interface LocalDiagnosticsInput {
    generatedAt: string;
    version: string;
    packaged: boolean;
    platform: string;
    architecture: string;
    installationMode: string;
    stationType: string;
    networkSetupCompleted: boolean;
    hasConfiguredServer: boolean;
    connectionStatus: string;
    connectionCheckedAt: string | null;
    pollingActive: boolean;
    pollingBusy: boolean;
    databaseAvailable: boolean;
    databaseIntegrity: 'ok' | 'failed' | 'not-applicable';
    updateStatus: string | null;
    updateEnabled: boolean;
    updateReasonCode: string | null;
    updateChannel: string | null;
    updateCheckedAt: string | null;
}

/**
 * Builds an allowlisted support snapshot. Deliberately accepts no business
 * records, raw logs, URLs, paths, credentials, or installation identifiers.
 */
export const createLocalDiagnosticsSnapshot = (input: LocalDiagnosticsInput) => ({
    schemaVersion: 1,
    generatedAt: input.generatedAt,
    application: {
        version: input.version,
        packaged: input.packaged,
        platform: input.platform,
        architecture: input.architecture
    },
    runtime: {
        installationMode: input.installationMode,
        stationType: input.stationType,
        networkSetupCompleted: input.networkSetupCompleted,
        hasConfiguredServer: input.hasConfiguredServer,
        connectionStatus: input.connectionStatus,
        connectionCheckedAt: input.connectionCheckedAt
    },
    printing: {
        pollingActive: input.pollingActive,
        pollingBusy: input.pollingBusy
    },
    database: {
        available: input.databaseAvailable,
        integrity: input.databaseIntegrity
    },
    updates: input.updateStatus ? {
        status: input.updateStatus,
        enabled: input.updateEnabled,
        reasonCode: input.updateReasonCode,
        channel: input.updateChannel,
        checkedAt: input.updateCheckedAt
    } : null,
    privacy: {
        includesBusinessRecords: false,
        includesCustomerData: false,
        includesCredentials: false,
        includesRawLogs: false
    }
});
