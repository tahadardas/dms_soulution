import { describe, expect, it } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { DEFAULT_RUNTIME_CONFIG, type RuntimeConfig } from '@dms/shared';
import {
    decideRuntimeStartup,
    LAN_MODE_SELECTION_VERSION,
    loadRuntimeConfig,
    requestRuntimeModeSelection,
    resolveRuntimeApiUrl,
    resolveRuntimeTransport,
    saveRuntimeConfig,
    validateRuntimeServer
} from './runtimeConfig';

const configured = (installationMode: RuntimeConfig['installationMode']): RuntimeConfig => ({
    ...DEFAULT_RUNTIME_CONFIG,
    installationMode,
    networkSetupCompleted: true,
    serverUrl: installationMode === 'WORKSTATION' ? 'http://192.168.1.20:4780' : null,
    serverInstallationId: installationMode === 'WORKSTATION' ? '1f12fb18-4f0f-42fc-a64a-4cbbaeb267b7' : null,
    stationId: installationMode === 'WORKSTATION' ? '7a023ef2-40c9-4bdd-8ceb-a9b1c7b7c669' : null
});

describe('desktop runtime startup policy', () => {
    it('keeps a genuinely clean packaged installation unconfigured and does not persist a guessed mode', () => {
        const values = new Map<string, unknown>();
        const store = {
            get: (key: string, fallback?: unknown) => values.has(key) ? values.get(key) : fallback,
            set: (key: string, value: unknown) => values.set(key, value),
            has: (key: string) => values.has(key)
        } as any;

        const config = loadRuntimeConfig(store, {
            isDev: false,
            legacyDbPath: path.join(os.tmpdir(), `missing-dms-${Date.now()}.db`)
        });

        expect(config).toEqual(DEFAULT_RUNTIME_CONFIG);
        expect(values.has('runtimeConfig')).toBe(false);
    });

    it('preserves a legacy database and opens the one-time LAN role selector', () => {
        const temporaryDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'dms-runtime-config-'));
        const legacyDbPath = path.join(temporaryDirectory, 'dms.db');
        fs.writeFileSync(legacyDbPath, 'legacy-database-marker');
        const values = new Map<string, unknown>();
        const store = {
            get: (key: string, fallback?: unknown) => values.has(key) ? values.get(key) : fallback,
            set: (key: string, value: unknown) => values.set(key, value),
            has: (key: string) => values.has(key)
        } as any;

        try {
            const config = loadRuntimeConfig(store, { isDev: false, legacyDbPath });
            expect(config.installationMode).toBe('SINGLE_PC');
            expect(config.networkSetupCompleted).toBe(false);
            expect(values.get('runtimeConfig')).toEqual(config);
            expect(fs.readFileSync(legacyDbPath, 'utf8')).toBe('legacy-database-marker');
        } finally {
            fs.rmSync(temporaryDirectory, { recursive: true, force: true });
        }
    });

    it('asks an existing implicit Single PC installation once, then remembers the explicit choice', () => {
        const values = new Map<string, unknown>([['runtimeConfig', configured('SINGLE_PC')]]);
        const store = {
            get: (key: string, fallback?: unknown) => values.has(key) ? values.get(key) : fallback,
            set: (key: string, value: unknown) => values.set(key, value),
            delete: (key: string) => values.delete(key),
            has: (key: string) => values.has(key)
        } as any;

        const firstLoad = loadRuntimeConfig(store, { isDev: false, legacyDbPath: 'missing.db' });
        expect(firstLoad.installationMode).toBe('SINGLE_PC');
        expect(firstLoad.networkSetupCompleted).toBe(false);

        const confirmed = saveRuntimeConfig(store, { ...firstLoad, networkSetupCompleted: true });
        expect(values.get('lanModeSelectionVersion')).toBe(LAN_MODE_SELECTION_VERSION);
        expect(loadRuntimeConfig(store, { isDev: false, legacyDbPath: 'missing.db' })).toEqual(confirmed);

        const reopened = requestRuntimeModeSelection(store);
        expect(reopened.networkSetupCompleted).toBe(false);
        expect(values.has('lanModeSelectionVersion')).toBe(false);
        expect(loadRuntimeConfig(store, { isDev: false, legacyDbPath: 'missing.db' }).networkSetupCompleted).toBe(false);
    });

    it('keeps a clean install in setup without starting a database owner', () => {
        expect(decideRuntimeStartup(DEFAULT_RUNTIME_CONFIG, false)).toBe('SETUP_ONLY');
    });

    it('starts the local API only for Single PC and the dedicated Host service', () => {
        expect(decideRuntimeStartup(configured('SINGLE_PC'), false)).toBe('START_SINGLE_PC_API');
        expect(decideRuntimeStartup(configured('HOST'), false)).toBe('ENSURE_HOST_SERVICE');
        expect(decideRuntimeStartup(configured('HOST'), true)).toBe('START_HOST_API');
        expect(decideRuntimeStartup(configured('SINGLE_PC'), true)).toBe('SETUP_ONLY');
    });

    it('never starts a local API or resolves localhost for a workstation', () => {
        const workstation = configured('WORKSTATION');
        expect(decideRuntimeStartup(workstation, false)).toBe('CONNECT_WORKSTATION');
        expect(decideRuntimeStartup(workstation, true)).toBe('SETUP_ONLY');
        expect(resolveRuntimeApiUrl(workstation, false, 4780)).toBe('http://192.168.1.20:4780');
    });

    it('rejects a healthy DMS server when its pinned installation identity changed', () => {
        expect(() => validateRuntimeServer('ok', {
            product: 'DMS Restaurant POS',
            installationId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
            apiCompatibility: 1
        }, 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb')).toThrow(/مطعم آخر/);
    });

    it('rejects an incompatible Host before accepting it as connected', () => {
        expect(() => validateRuntimeServer('ok', {
            product: 'DMS Restaurant POS',
            installationId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
            apiCompatibility: 99
        })).toThrow(/غير متوافق/);
    });

    it('resolves HOST and WORKSTATION TLS and LAN_HTTP transports uniformly and rejects incomplete TLS configuration', () => {
        const host = configured('HOST');
        const httpTransport = resolveRuntimeTransport(host, false, 4780, {}, {});
        expect(httpTransport).toMatchObject({
            protocol: 'http',
            host: '127.0.0.1',
            port: 4780,
            baseUrl: 'http://127.0.0.1:4780',
            tlsEnabled: false,
            transportSecurity: 'LAN_HTTP'
        });

        const tlsTransport = resolveRuntimeTransport(host, false, 4780, {
            tlsEnabled: true,
            tlsHost: 'localhost',
            tlsKeyPath: '/certs/host.key',
            tlsCertPath: '/certs/host.crt',
            tlsCaPath: '/certs/ca.crt'
        }, {});
        expect(tlsTransport).toMatchObject({
            protocol: 'https',
            host: 'localhost',
            port: 4780,
            baseUrl: 'https://localhost:4780',
            tlsEnabled: true,
            caPath: '/certs/ca.crt',
            transportSecurity: 'TLS'
        });

        expect(() => resolveRuntimeTransport(host, false, 4780, { tlsEnabled: true }, {})).toThrow(/TLS key and certificate/);

        const httpsWorkstation: RuntimeConfig = {
            ...configured('WORKSTATION'),
            serverUrl: 'https://pos-host.local:4780'
        };
        const wsTransport = resolveRuntimeTransport(httpsWorkstation, false, 4780, {
            tlsCaPath: '/certs/lan-ca.crt'
        }, {});
        expect(wsTransport).toMatchObject({
            protocol: 'https',
            host: 'pos-host.local',
            port: 4780,
            baseUrl: 'https://pos-host.local:4780',
            tlsEnabled: true,
            caPath: '/certs/lan-ca.crt',
            transportSecurity: 'TLS'
        });
    });
});
