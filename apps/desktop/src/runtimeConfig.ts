import crypto from 'crypto';
import fs from 'fs';
import type Store from 'electron-store';
import {
    DEFAULT_RUNTIME_CONFIG,
    DMS_API_COMPATIBILITY,
    normalizeLanServerUrl,
    RuntimeConfig,
    RuntimeConfigSchema
} from '@dms/shared';

const CONFIG_KEY = 'runtimeConfig';
const MODE_SELECTION_VERSION_KEY = 'lanModeSelectionVersion';
export const LAN_MODE_SELECTION_VERSION = 1;

export const getClientInstallationId = (store: Store): string => {
    const existing = String(store.get('clientInstallationId', '') || '');
    if (/^[0-9a-f-]{36}$/i.test(existing)) return existing;
    const created = crypto.randomUUID();
    store.set('clientInstallationId', created);
    return created;
};

export const loadRuntimeConfig = (store: Store, options: { isDev: boolean; legacyDbPath: string }): RuntimeConfig => {
    const parsed = RuntimeConfigSchema.safeParse(store.get(CONFIG_KEY));
    if (parsed.success) {
        const modeSelectionVersion = Number(store.get(MODE_SELECTION_VERSION_KEY, 0) || 0);
        // Releases predating LAN Edition silently behaved as SINGLE_PC. Show the
        // role selector exactly once after upgrading them, without deleting or
        // moving their existing restaurant database. HOST/WORKSTATION installs
        // already made an explicit role decision and must never be interrupted.
        if (
            parsed.data.installationMode === 'SINGLE_PC'
            && parsed.data.networkSetupCompleted
            && modeSelectionVersion < LAN_MODE_SELECTION_VERSION
        ) {
            return { ...parsed.data, networkSetupCompleted: false };
        }
        return parsed.data;
    }

    const hasLegacyState = options.isDev
        || fs.existsSync(options.legacyDbPath)
        || store.has('apiUrl')
        || store.has('deviceKey')
        || store.has('receiptPrinter')
        || store.has('kitchenPrinter');
    const config: RuntimeConfig = {
        ...DEFAULT_RUNTIME_CONFIG,
        // A legacy database is preserved and SINGLE_PC remains preselected, but
        // the owner must now see and confirm the three deployment choices.
        networkSetupCompleted: false
    };
    if (hasLegacyState) store.set(CONFIG_KEY, config);
    return config;
};

export const saveRuntimeConfig = (store: Store, value: RuntimeConfig): RuntimeConfig => {
    const normalized: RuntimeConfig = {
        ...value,
        serverUrl: value.installationMode === 'WORKSTATION' && value.serverUrl
            ? normalizeLanServerUrl(value.serverUrl)
            : null,
        serverInstallationId: value.installationMode === 'WORKSTATION' ? value.serverInstallationId : null,
        stationId: value.installationMode === 'WORKSTATION' ? value.stationId : null,
        branchId: value.installationMode === 'WORKSTATION' ? value.branchId : null
    };
    const validated = RuntimeConfigSchema.parse(normalized);
    store.set(CONFIG_KEY, validated);
    store.set(MODE_SELECTION_VERSION_KEY, LAN_MODE_SELECTION_VERSION);
    if (validated.installationMode === 'WORKSTATION') store.set('apiUrl', validated.serverUrl);
    else store.delete('apiUrl');
    return validated;
};

export const requestRuntimeModeSelection = (store: Store): RuntimeConfig => {
    const current = RuntimeConfigSchema.parse(store.get(CONFIG_KEY));
    if (current.installationMode !== 'SINGLE_PC') {
        throw new Error('إعادة اختيار الوضع من داخل البرنامج متاحة فقط لجهاز واحد قبل تحويله إلى HOST.');
    }
    const pending = RuntimeConfigSchema.parse({ ...current, networkSetupCompleted: false });
    store.set(CONFIG_KEY, pending);
    store.delete(MODE_SELECTION_VERSION_KEY);
    return pending;
};

export const resolveRuntimeApiUrl = (config: RuntimeConfig, isDev: boolean, port: number): string => {
    if (config.installationMode === 'WORKSTATION' && config.serverUrl) return config.serverUrl;
    if (isDev) return process.env.DMS_API_URL || 'http://localhost:3000';
    return `http://127.0.0.1:${port}`;
};

export type RuntimeStartupAction =
    | 'SETUP_ONLY'
    | 'START_SINGLE_PC_API'
    | 'ENSURE_HOST_SERVICE'
    | 'START_HOST_API'
    | 'CONNECT_WORKSTATION';

export type RuntimeServerHandshake = {
    product: string;
    installationId: string;
    apiCompatibility: number;
};

export class RuntimeServerValidationError extends Error {
    constructor(
        public readonly code: 'INVALID_SERVER' | 'INCOMPATIBLE_API' | 'IDENTITY_MISMATCH',
        message: string
    ) {
        super(message);
        this.name = 'RuntimeServerValidationError';
    }
}

/** Validates the non-secret identity returned by the Host before a configured
 * workstation is allowed to trust an address. */
export const validateRuntimeServer = (
    healthStatus: string | undefined,
    info: RuntimeServerHandshake,
    expectedInstallationId?: string | null
): void => {
    if (healthStatus !== 'ok' || info.product !== 'DMS Restaurant POS' || !info.installationId) {
        throw new RuntimeServerValidationError('INVALID_SERVER', 'العنوان لا يشير إلى خادم DMS صالح.');
    }
    if (info.apiCompatibility !== DMS_API_COMPATIBILITY) {
        throw new RuntimeServerValidationError(
            'INCOMPATIBLE_API',
            `إصدار الشبكة غير متوافق (الخادم ${info.apiCompatibility}، المحطة ${DMS_API_COMPATIBILITY}). حدّث البرنامج قبل الربط.`
        );
    }
    if (expectedInstallationId && info.installationId !== expectedInstallationId) {
        throw new RuntimeServerValidationError('IDENTITY_MISMATCH', 'تم رفض الاتصال: عنوان الشبكة يشير إلى مطعم آخر.');
    }
};

/** Pure startup policy used by main.ts and tests to prevent a workstation from
 * ever acquiring the SQLite database or spawning the bundled API. */
export const decideRuntimeStartup = (
    config: RuntimeConfig,
    isHostServiceProcess: boolean
): RuntimeStartupAction => {
    if (!config.networkSetupCompleted) return 'SETUP_ONLY';
    if (isHostServiceProcess) {
        return config.installationMode === 'HOST' ? 'START_HOST_API' : 'SETUP_ONLY';
    }
    if (config.installationMode === 'SINGLE_PC') return 'START_SINGLE_PC_API';
    if (config.installationMode === 'HOST') return 'ENSURE_HOST_SERVICE';
    return 'CONNECT_WORKSTATION';
};
