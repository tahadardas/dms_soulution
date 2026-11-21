export interface ElectronPrinter {
    name: string;
    displayName: string;
    description: string;
    status: number;
    isDefault: boolean;
    options: any;
}

export interface PrinterConfig {
    receiptPrinter: string | null;
    kitchenPrinter: string | null;
}

export interface PrinterPaperAssessment {
    status: 'match' | 'mismatch' | 'unknown';
    expectedPaperWidthMm: 58 | 80;
    expectedPrintableWidthMm: number;
    actualWidthMm: number | null;
    actualHeightMm: number | null;
    paperName: string | null;
    matchesExpected: boolean;
}

export interface PrinterPaperCheckResult {
    success: boolean;
    supported: boolean;
    printerName?: string;
    paperName?: string | null;
    widthMm?: number | null;
    heightMm?: number | null;
    rawKind?: number | null;
    error?: string | null;
    assessment?: PrinterPaperAssessment | null;
}

export interface DeviceInfo {
    deviceKey: string;
    name: string;
    apiUrl: string;
    platform: string;
    hostname: string;
    runtimeConfig: RuntimeConfig;
}

export type InstallationMode = 'SINGLE_PC' | 'HOST' | 'WORKSTATION';
export type StationType = 'POS' | 'KDS' | 'ADMIN' | 'MULTI';
export interface RuntimeConfig {
    installationMode: InstallationMode;
    serverUrl: string | null;
    serverInstallationId: string | null;
    stationId: string | null;
    stationName: string | null;
    stationType: StationType;
    branchId: number | null;
    networkSetupCompleted: boolean;
}

export interface ServerInfo {
    product: string;
    serverName: string;
    installationId: string;
    installationMode: string;
    version: string;
    apiCompatibility: number;
    onboardingCompleted: boolean;
    onboardingVersion: number;
    maintenanceMode: boolean;
    transportSecurity: 'TLS' | 'LAN_HTTP';
    serverUrl: string;
}

export interface PrintJobPollingOptions {
    apiUrl?: string;
    accessToken?: string;
    intervalMs?: number;
    deviceName?: string;
    branchId?: number | null;
}

export interface ThermalPrintLayout {
    printableWidthMm?: number;
    marginTopMm?: number;
    marginBottomMm?: number;
    cutMarginMm?: number;
    maxPageHeightMm?: number;
}

export interface DesktopUpdateState {
    status: 'DISABLED' | 'IDLE' | 'CHECKING' | 'UP_TO_DATE' | 'AVAILABLE' | 'DOWNLOADING' | 'DOWNLOADED' | 'INSTALLING' | 'BLOCKED' | 'ERROR';
    enabled: boolean;
    reasonCode: string;
    currentVersion: string;
    availableVersion: string | null;
    channel: 'stable' | 'beta';
    progressPercent: number | null;
    messageCode: string | null;
    checkedAt: string | null;
    backupPath: string | null;
}

export interface ElectronAPI {
    getConfig: () => Promise<{ apiUrl: string; kioskMode: boolean; language: string; deviceKey?: string; runtimeConfig: RuntimeConfig; connectionState: { status: string; message?: string; checkedAt?: string } }>;
    saveConfig: (config: { apiUrl: string; kioskMode: boolean; language?: string }) => Promise<{ success: boolean }>;
    testServer: (serverUrl: string) => Promise<ServerInfo>;
    pairWorkstation: (input: { serverUrl: string; pairingCode: string; stationName: string; stationType: StationType }) => Promise<{ runtime: RuntimeConfig; server: ServerInfo }>;
    configureLocalRuntime: (input: { installationMode: 'SINGLE_PC' | 'HOST'; stationName?: string; stationType?: StationType; confirmDataMigration?: boolean; configureFirewall?: boolean; hostPort?: number }) => Promise<{ success: boolean; runtime: RuntimeConfig; backupPath: string | null; requiresRestart: boolean }>;
    getRuntimeStatus: () => Promise<{ runtime: RuntimeConfig; connection: { status: string; message?: string; checkedAt?: string }; hostTask: { installed: boolean; running: boolean; mechanism: string } }>;
    requestRuntimeModeSelection: () => Promise<{ success: boolean; runtime: RuntimeConfig; requiresRestart: boolean }>;
    switchToSingleRuntime: (input: { confirmed: boolean }) => Promise<{ success: boolean; runtime: RuntimeConfig; backupPath: string | null; requiresRestart: boolean }>;
    toggleKiosk: () => void;
    onConfigUpdated: (callback: (config: any) => void) => () => void;
    getLanguage: () => Promise<string>;
    saveLanguage: (language: string) => Promise<{ success: boolean }>;
    getDeviceInfo: () => Promise<DeviceInfo>;
    getPrinters: () => Promise<ElectronPrinter[]>;
    checkPrinterPaper: (printerName: string, expectedPaperWidth?: 58 | 80) => Promise<PrinterPaperCheckResult>;
    printHtml: (printerName: string, html: string, paperWidth?: number, layout?: ThermalPrintLayout) => Promise<{ success: boolean; error?: string }>;
    printText: (printerName: string, text: string, paperWidth?: number, layout?: ThermalPrintLayout) => Promise<{ success: boolean; error?: string }>;
    printData: (printerName: string, data: string, type?: 'html' | 'raw', paperWidth?: number, layout?: ThermalPrintLayout) => Promise<{ success: boolean; error?: string }>;
    createPrintDiagnostic: (content: string, contentType: 'html' | 'text', paperWidth?: number, layout?: ThermalPrintLayout) => Promise<{ success: boolean; outputPath?: string; page?: Record<string, number>; error?: string }>;
    getPrinterConfig: () => Promise<PrinterConfig>;
    savePrinterConfig: (config: Partial<PrinterConfig>) => Promise<{ success: boolean }>;
    startPrintJobPolling: (options: PrintJobPollingOptions) => Promise<{ success: boolean; deviceKey?: string; intervalMs?: number; error?: string }>;
    stopPrintJobPolling: () => Promise<{ success: boolean }>;
    getPollingStatus: () => Promise<{ isPolling: boolean; isBusy: boolean; deviceKey: string }>;
    getUpdateStatus: () => Promise<DesktopUpdateState>;
    checkForUpdates: () => Promise<DesktopUpdateState>;
    downloadUpdate: () => Promise<DesktopUpdateState>;
    installUpdate: () => Promise<DesktopUpdateState>;
    exportLocalDiagnostics: () => Promise<{ success: boolean; canceled: boolean; fileName?: string }>;
    onUpdateStatus: (callback: (state: DesktopUpdateState) => void) => () => void;
    restartApp: () => Promise<{ success: boolean }>;
    openWhatsApp: (url: string) => Promise<{ success: boolean; deliveryState: 'NOT_SENT' }>;
}

declare global {
    interface Window {
        electronAPI?: ElectronAPI;
    }
}
