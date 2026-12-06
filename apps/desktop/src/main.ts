import { app, BrowserWindow, ipcMain, safeStorage, session, shell } from 'electron';
import path from 'path';
import Store from 'electron-store';
import crypto from 'crypto';
import http from 'http';
import https from 'https';
import os from 'os';
import { spawn, ChildProcess } from 'child_process';
import fs from 'fs';
import { printThermalDocument, resolveJobContentType } from './thermalPrint';
import { PrintEngine, profileRegistry, FilePrintJobStore, ElectronReceiptRenderer } from '@dms/pos-print-engine';
import type { RuntimeConfig, StationType } from '@dms/shared';
import { normalizeLanServerUrl } from '@dms/shared';
import {
    decideRuntimeStartup,
    getClientInstallationId,
    loadRuntimeConfig,
    requestRuntimeModeSelection,
    resolveRuntimeApiUrl,
    resolveRuntimeTransport,
    saveRuntimeConfig,
    validateRuntimeServer,
    type RuntimeTransportOptions
} from './runtimeConfig';
import {
    configurePrivateLanFirewall,
    disableHostRuntime,
    installHostStartupTask,
    queryHostStartupTask,
    startDetachedHostRuntime
} from './hostRuntime';

const store = new Store();
let printPollingTimer: NodeJS.Timeout | null = null;
let printPollingBusy = false;
let apiProcess: ChildProcess | null = null;
const posPrintEngine = new PrintEngine(new FilePrintJobStore());
posPrintEngine.recoverPendingJobs().catch(() => {});
const isDev = !app.isPackaged;
const isDebugEnabled = process.env.DMS_DEBUG === 'true';
const apiPort = 4780;
const isHostServiceProcess = process.argv.includes('--dms-host-service');

type PrintPollingOptions = {
    apiUrl?: string;
    accessToken?: string;
    intervalMs?: number;
    deviceName?: string;
    branchId?: number | null;
};

type PendingPrintJob = {
    id: string;
    content?: string | null;
    printer_name?: string | null;
    windows_printer_name?: string | null;
    paper_width?: number | null;
    printable_width_mm?: number | null;
    margin_top_mm?: number | null;
    margin_bottom_mm?: number | null;
    cut_margin_mm?: number | null;
    max_page_height_mm?: number | null;
    /** Not stored by the API today; honoured when present so a declared type is never second-guessed. */
    content_type?: string | null;
};

const resolveRendererPath = () => {
    const isDev = !app.isPackaged;
    if (isDev) {
        return { type: 'url', target: 'http://localhost:5173' } as const;
    }
    const indexPath = path.join(process.resourcesPath, 'web-dist', 'index.html');
    return { type: 'file', target: indexPath } as const;
};

const readPersistedTlsOptions = (): RuntimeTransportOptions => {
    const storeTls = store.get('tlsConfig', {}) as Record<string, unknown> | undefined;
    let fileRuntime: Record<string, unknown> | undefined;
    try {
        const runtimeFile = path.join('C:\\DMS', 'config', 'host-runtime.json');
        if (fs.existsSync(runtimeFile)) {
            fileRuntime = JSON.parse(fs.readFileSync(runtimeFile, 'utf8')) as Record<string, unknown>;
        }
    } catch {
        fileRuntime = undefined;
    }
    const tlsEnabled = typeof fileRuntime?.tlsEnabled === 'boolean'
        ? fileRuntime.tlsEnabled
        : (typeof storeTls?.tlsEnabled === 'boolean' ? storeTls.tlsEnabled : undefined);
    const tlsHost = String(fileRuntime?.tlsHost || storeTls?.tlsHost || '').trim() || undefined;
    const tlsKeyPath = String(fileRuntime?.tlsKeyPath || storeTls?.tlsKeyPath || '').trim() || undefined;
    const tlsCertPath = String(fileRuntime?.tlsCertPath || storeTls?.tlsCertPath || '').trim() || undefined;
    const tlsCaPath = String(fileRuntime?.tlsCaPath || storeTls?.tlsCaPath || '').trim() || undefined;
    return {
        ...(tlsEnabled !== undefined ? { tlsEnabled } : {}),
        ...(tlsHost ? { tlsHost } : {}),
        ...(tlsKeyPath ? { tlsKeyPath } : {}),
        ...(tlsCertPath ? { tlsCertPath } : {}),
        ...(tlsCaPath ? { tlsCaPath } : {})
    };
};

const getLocalTransport = (port = apiPort) => resolveRuntimeTransport(
    runtimeConfig,
    isDev,
    port,
    readPersistedTlsOptions()
);

const getApiUrl = () => {
    const configuredPort = runtimeConfig?.installationMode === 'HOST'
        ? Number(store.get('hostPort', apiPort) || apiPort)
        : apiPort;
    return resolveRuntimeApiUrl(runtimeConfig, isDev, configuredPort, readPersistedTlsOptions());
};

if (!isDev) {
    // In production on Windows, GUI apps don't have stdout/stderr handles by default.
    // Writing to them via console.log/error throws an EPIPE broken pipe exception.
    console.log = () => {};
    console.error = () => {};
    console.warn = () => {};
    console.info = () => {};
}

const getProductionPaths = () => {
    const baseDir = 'C:\\DMS';
    return {
        data: path.join(baseDir, 'data'),
        backups: path.join(baseDir, 'backups'),
        logs: path.join(baseDir, 'logs'),
        config: path.join(baseDir, 'config'),
        db: path.join(baseDir, 'data', 'dms.db')
    };
};

let runtimeConfig: RuntimeConfig = loadRuntimeConfig(store, {
    isDev,
    legacyDbPath: process.env.DMS_DB_PATH || getProductionPaths().db
});
let connectionState: { status: string; message?: string; checkedAt?: string } = {
    status: runtimeConfig.networkSetupCompleted ? 'STARTING' : 'UNCONFIGURED'
};

const ensureDirectoryStructure = () => {
    if (isDev) return;
    const paths = getProductionPaths();
    Object.values(paths).forEach(p => {
        const dir = path.extname(p) ? path.dirname(p) : p;
        if (!fs.existsSync(dir)) {
            fs.mkdirSync(dir, { recursive: true });
        }
    });
};

type ProductionSecrets = {
    jwtSecret: string;
    refreshSecret: string;
};

const generateSecret = () => crypto.randomBytes(64).toString('hex');

const loadOrCreateProductionSecrets = (): ProductionSecrets => {
    const paths = getProductionPaths();
    fs.mkdirSync(paths.config, { recursive: true });
    const secretsPath = path.join(paths.config, 'secrets.json');

    try {
        if (fs.existsSync(secretsPath)) {
            const parsed = JSON.parse(fs.readFileSync(secretsPath, 'utf8')) as Partial<ProductionSecrets>;
            if (parsed.jwtSecret && parsed.refreshSecret) {
                return {
                    jwtSecret: parsed.jwtSecret,
                    refreshSecret: parsed.refreshSecret
                };
            }
        }
    } catch {
        // Regenerate below if the local secrets file is unreadable or incomplete.
    }

    const secrets = {
        jwtSecret: generateSecret(),
        refreshSecret: generateSecret()
    };
    fs.writeFileSync(secretsPath, JSON.stringify(secrets, null, 2), { encoding: 'utf8', mode: 0o600 });
    return secrets;
};

const startApiProcess = (options: { hostMode?: boolean } = {}): Promise<void> => {
    return new Promise((resolve, reject) => {
        if (isDev) {
            resolve();
            return;
        }

        ensureDirectoryStructure();
        const selectedPort = options.hostMode
            ? Number(store.get('hostPort', apiPort) || apiPort)
            : apiPort;
        const paths = getProductionPaths();
        const secrets = loadOrCreateProductionSecrets();
        
        // In production, the API dist should be in resources/api
        const apiPath = path.join(process.resourcesPath, 'api', 'dist', 'index.js');
        const logFile = path.join(paths.logs, 'api.log');
        const logStream = fs.createWriteStream(logFile, { flags: 'a' });

        const localTransport = getLocalTransport(selectedPort);
        const corsOrigins = Array.from(new Set([
            'dms-app://bundle',
            `${localTransport.protocol}://127.0.0.1:${selectedPort}`,
            `${localTransport.protocol}://localhost:${selectedPort}`,
            `${localTransport.protocol}://${localTransport.host}:${selectedPort}`,
            `http://127.0.0.1:${selectedPort}`
        ])).join(',');

        console.log(`Starting API from: ${apiPath} (${localTransport.baseUrl})`);
        
        apiProcess = spawn(process.execPath, [apiPath], {
            env: {
                ...process.env,
                DMS_PORT: String(selectedPort),
                DMS_HOST: options.hostMode ? '0.0.0.0' : '127.0.0.1',
                DMS_DB_PATH: paths.db,
                DMS_UPLOADS_DIR: path.join(paths.data, 'uploads'),
                DMS_BACKUP_DIR: paths.backups,
                NODE_ENV: 'production',
                NODE_PATH: [
                    path.join(process.resourcesPath, 'app.asar.unpacked', 'node_modules'),
                    path.join(process.resourcesPath, 'app.asar', 'node_modules')
                ].join(path.delimiter),
                ELECTRON_RUN_AS_NODE: '1',
                JWT_SECRET: secrets.jwtSecret,
                REFRESH_SECRET: secrets.refreshSecret,
                DMS_CORS_ORIGINS: options.hostMode
                    ? corsOrigins
                    : `${localTransport.protocol}://${localTransport.host}:${selectedPort}`,
                DMS_DESKTOP: 'true',
                DMS_APP_VERSION: app.getVersion(),
                DMS_INSTALLATION_MODE: options.hostMode ? 'HOST' : 'SINGLE_PC',
                DMS_SERVE_WEB: options.hostMode ? 'true' : 'false',
                DMS_ENABLE_LEGACY_ROOT_ROUTES: 'false',
                DMS_WEB_DIST: path.join(process.resourcesPath, 'web-dist'),
                DMS_TLS_ENABLED: localTransport.tlsEnabled ? 'true' : 'false',
                ...(localTransport.keyPath ? { DMS_TLS_KEY_PATH: localTransport.keyPath } : {}),
                ...(localTransport.certPath ? { DMS_TLS_CERT_PATH: localTransport.certPath } : {}),
                ...(localTransport.caPath ? { DMS_TLS_CA_PATH: localTransport.caPath } : {})
            },
            stdio: ['ignore', 'pipe', 'pipe']
        });

        apiProcess.stdout?.pipe(logStream);
        apiProcess.stderr?.pipe(logStream);

        if (isDev) {
            apiProcess.stdout?.on('data', (data) => {
                console.log(`API STDOUT: ${data}`);
            });
            apiProcess.stderr?.on('data', (data) => {
                console.error(`API STDERR: ${data}`);
            });
        }

        let resolved = false;
        const checkHealth = async () => {
            if (resolved) return;
            try {
                const res = await transportRequest(`${localTransport.baseUrl}/api/health`);
                if (res.statusCode >= 200 && res.statusCode < 300) {
                    resolved = true;
                    console.log('API Health Check: Success');
                    resolve();
                } else {
                    console.log(`API Health Check: Status ${res.statusCode}, retrying...`);
                    setTimeout(checkHealth, 1000);
                }
            } catch (err: any) {
                console.log(`API Health Check: Failed (${err.message}), retrying...`);
                setTimeout(checkHealth, 1000);
            }
        };

        // Reduce retries to 20 seconds for faster feedback during debug
        const timeoutId = setTimeout(() => {
            if (!resolved) {
                resolved = true;
                console.error('API Health Check: Timed out after 20 seconds');
                reject(new Error('API Startup Timeout'));
            }
        }, 20000);

        const originalResolve = resolve;
        resolve = ((value?: void | PromiseLike<void>) => {
            clearTimeout(timeoutId);
            return originalResolve(value);
        }) as any;

        checkHealth();

        apiProcess.on('error', (err) => {
            console.error('Failed to start API process:', err);
            if (!resolved) {
                resolved = true;
                reject(err);
            }
        });

        apiProcess.on('exit', (code) => {
            console.log(`API process exited with code ${code}`);
            if (!resolved) {
                resolved = true;
                reject(new Error(`API process exited with code ${code}`));
            }
        });
    });
};

const getDeviceKey = () => {
    const existing = store.get('deviceKey') as string | undefined;
    if (existing) return existing;
    const normalizedHost = os.hostname().replace(/[^a-zA-Z0-9_-]/g, '-').toUpperCase();
    const generated = `${normalizedHost}-${crypto.randomUUID().slice(0, 8)}`;
    store.set('deviceKey', generated);
    return generated;
};

const setDeviceKey = (deviceKey: string) => {
    const normalized = String(deviceKey || '').trim();
    if (!normalized) {
        throw new Error('deviceKey is required');
    }
    store.set('deviceKey', normalized);
    return normalized;
};

const getDeviceInfo = () => ({
    deviceKey: getDeviceKey(),
    name: (store.get('deviceName', os.hostname()) as string) || os.hostname(),
    apiUrl: getApiUrl(),
    platform: process.platform,
    hostname: os.hostname(),
    runtimeConfig
});

const buildHeaders = (
    accessToken?: string,
    contentType = 'application/json',
    agentCredential?: string
): Record<string, string> => {
    const headers: Record<string, string> = { 'Content-Type': contentType };
    if (agentCredential) headers.Authorization = `DMS-Agent ${agentCredential}`;
    else if (accessToken) headers.Authorization = `Bearer ${accessToken}`;
    return headers;
};

const API_PATH_PREFIX = '/api';

const buildApiUrl = (apiUrl: string, pathName: string): string => {
    const base = String(apiUrl || '').trim().replace(/\/+$/, '');
    const rawPath = String(pathName || '').trim();
    const normalizedPath = rawPath.startsWith('/') ? rawPath : `/${rawPath}`;
    const pathWithoutApiPrefix = normalizedPath === API_PATH_PREFIX
        ? ''
        : normalizedPath.startsWith(`${API_PATH_PREFIX}/`)
            ? normalizedPath.slice(API_PATH_PREFIX.length)
            : normalizedPath;
    const baseHasApiPrefix = base === API_PATH_PREFIX || base.endsWith(API_PATH_PREFIX);
    return `${baseHasApiPrefix ? base : `${base}${API_PATH_PREFIX}`}${pathWithoutApiPrefix}`;
};

const resolveTrustedCaPem = (): string | undefined => {
    const tlsOpts = readPersistedTlsOptions();
    const candidatePath = (tlsOpts.tlsCaPath || tlsOpts.tlsCertPath || process.env.DMS_TLS_CA_PATH || '').trim();
    if (!candidatePath || !fs.existsSync(candidatePath)) return undefined;
    try {
        return fs.readFileSync(candidatePath, 'utf8');
    } catch {
        return undefined;
    }
};

const transportRequest = (
    rawUrl: string,
    options: { method?: string; headers?: Record<string, string>; body?: string; timeoutMs?: number } = {}
): Promise<{ statusCode: number; text: string }> => {
    return new Promise((resolve, reject) => {
        const parsed = new URL(rawUrl);
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
            reject(new Error(`Unsupported transport protocol: ${parsed.protocol}`));
            return;
        }
        const isHttps = parsed.protocol === 'https:';
        const client = isHttps ? https : http;
        const ca = isHttps ? resolveTrustedCaPem() : undefined;
        const req = client.request(parsed, {
            method: options.method || 'GET',
            headers: options.headers,
            timeout: options.timeoutMs ?? 8_000,
            ...(isHttps ? { rejectUnauthorized: true, ...(ca ? { ca } : {}) } : {})
        }, (res) => {
            const chunks: Buffer[] = [];
            res.on('data', chunk => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
            res.on('end', () => {
                resolve({
                    statusCode: res.statusCode || 0,
                    text: Buffer.concat(chunks).toString('utf8')
                });
            });
        });
        req.on('timeout', () => {
            req.destroy(new Error('انتهت مهلة الاتصال بالخادم. تحقق من العنوان والشبكة.'));
        });
        req.on('error', reject);
        if (options.body !== undefined) {
            req.write(options.body);
        }
        req.end();
    });
};

const apiFetch = async <T>(
    apiUrl: string,
    pathName: string,
    options: { method?: string; accessToken?: string; agentCredential?: string; body?: unknown } = {}
): Promise<T> => {
    const method = options.method || 'GET';
    const isPostOrPut = ['POST', 'PUT', 'PATCH'].includes(method);

    // Ensure body is an object if it's a POST/PUT to avoid Fastify "empty body" error
    const body = options.body !== undefined ? options.body : (isPostOrPut ? {} : undefined);

    const response = await transportRequest(buildApiUrl(apiUrl, pathName), {
        method,
        headers: buildHeaders(options.accessToken, 'application/json', options.agentCredential),
        body: body !== undefined ? JSON.stringify(body) : undefined
    });
    const text = response.text;
    const data = text ? JSON.parse(text) : {};
    if (response.statusCode < 200 || response.statusCode >= 300) {
        throw new Error(data?.error || data?.message || `Request failed: ${response.statusCode}`);
    }
    return data as T;
};

type RuntimeServerInfo = {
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
};

type PairWorkstationResult = {
    credential: string;
    workstation: {
        id: string;
        stationType: StationType;
        branchId: number | null;
    };
    serverInstallationId: string;
    credentialExpiresAt: string;
};

const withTimeout = async <T>(promise: Promise<T>, timeoutMs = 8_000): Promise<T> => {
    let timer: NodeJS.Timeout | undefined;
    try {
        return await Promise.race([
            promise,
            new Promise<T>((_resolve, reject) => {
                timer = setTimeout(() => reject(new Error('انتهت مهلة الاتصال بالخادم. تحقق من العنوان والشبكة.')), timeoutMs);
            })
        ]);
    } finally {
        if (timer) clearTimeout(timer);
    }
};

const testRuntimeServer = async (
    rawServerUrl: string,
    expectedInstallationId?: string | null
): Promise<RuntimeServerInfo> => {
    const serverUrl = normalizeLanServerUrl(rawServerUrl);
    const [health, info] = await withTimeout(Promise.all([
        apiFetch<{ status?: string }>(serverUrl, '/health'),
        apiFetch<Omit<RuntimeServerInfo, 'serverUrl'>>(serverUrl, '/server-info')
    ]));
    validateRuntimeServer(health.status, info, expectedInstallationId);
    return { ...info, serverUrl };
};

const updateConnectionState = async (config = runtimeConfig) => {
    if (!config.networkSetupCompleted) {
        connectionState = { status: 'UNCONFIGURED' };
        return connectionState;
    }
    try {
        await testRuntimeServer(getApiUrl(), config.serverInstallationId);
        connectionState = { status: 'CONNECTED', checkedAt: new Date().toISOString() };
    } catch (error: any) {
        connectionState = {
            status: 'DISCONNECTED',
            message: String(error?.message || 'تعذر الاتصال بخادم DMS.'),
            checkedAt: new Date().toISOString()
        };
    }
    return connectionState;
};

const setAgentCredential = (credential: string | null) => {
    if (!credential) {
        store.delete('workstationCredentialEncrypted');
        return;
    }
    if (safeStorage.isEncryptionAvailable()) {
        store.set('workstationCredentialEncrypted', `safe:${safeStorage.encryptString(credential).toString('base64')}`);
        return;
    }
    if (app.isPackaged) {
        throw new Error('تعذر حماية اعتماد المحطة بواسطة Windows. أعد تسجيل الدخول إلى Windows ثم حاول مجددًا.');
    }
    store.set('workstationCredentialEncrypted', `dev:${Buffer.from(credential, 'utf8').toString('base64')}`);
};

const getAgentCredential = (): string | null => {
    const stored = String(store.get('workstationCredentialEncrypted', '') || '');
    if (!stored) return null;
    try {
        if (stored.startsWith('safe:')) {
            return safeStorage.decryptString(Buffer.from(stored.slice(5), 'base64'));
        }
        if (!app.isPackaged && stored.startsWith('dev:')) {
            return Buffer.from(stored.slice(4), 'base64').toString('utf8');
        }
    } catch {
        return null;
    }
    return null;
};

const createRuntimeSafetyBackup = (): string | null => {
    const paths = getProductionPaths();
    if (!fs.existsSync(paths.db)) return null;
    fs.mkdirSync(paths.backups, { recursive: true });
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
    const backupPath = path.join(paths.backups, `before-runtime-mode-${timestamp}.db`);
    fs.copyFileSync(paths.db, backupPath, fs.constants.COPYFILE_EXCL);
    for (const suffix of ['-wal', '-shm']) {
        const source = `${paths.db}${suffix}`;
        if (fs.existsSync(source)) fs.copyFileSync(source, `${backupPath}${suffix}`, fs.constants.COPYFILE_EXCL);
    }
    return backupPath;
};

const writeHostRuntimeConfig = (port: number) => {
    const paths = getProductionPaths();
    fs.mkdirSync(paths.config, { recursive: true });
    const target = path.join(paths.config, 'host-runtime.json');
    const tlsOptions = readPersistedTlsOptions();
    const temporary = `${target}.${process.pid}.${crypto.randomUUID()}.tmp`;
    fs.writeFileSync(temporary, JSON.stringify({
        installationMode: 'HOST',
        port,
        version: app.getVersion(),
        ...(tlsOptions.tlsEnabled !== undefined ? { tlsEnabled: tlsOptions.tlsEnabled } : {}),
        ...(tlsOptions.tlsHost ? { tlsHost: tlsOptions.tlsHost } : {}),
        ...(tlsOptions.tlsKeyPath ? { tlsKeyPath: tlsOptions.tlsKeyPath } : {}),
        ...(tlsOptions.tlsCertPath ? { tlsCertPath: tlsOptions.tlsCertPath } : {}),
        ...(tlsOptions.tlsCaPath ? { tlsCaPath: tlsOptions.tlsCaPath } : {}),
        updatedAt: new Date().toISOString()
    }, null, 2), { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    fs.renameSync(temporary, target);
};

const runtimeScriptPath = (fileName: string) => app.isPackaged
    ? path.join(process.resourcesPath, 'runtime-scripts', fileName)
    : path.join(__dirname, '..', 'scripts', fileName);

const waitForLocalHost = async (attempts = 20, expectedVersion?: string): Promise<void> => {
    const selectedPort = Number(store.get('hostPort', apiPort) || apiPort);
    const transport = getLocalTransport(selectedPort);
    let lastError: unknown;
    for (let attempt = 0; attempt < attempts; attempt += 1) {
        try {
            const server = await testRuntimeServer(transport.baseUrl);
            if (expectedVersion && server.version !== expectedVersion) {
                throw new Error(`إصدار خدمة HOST (${server.version}) لا يطابق إصدار البرنامج (${expectedVersion}).`);
            }
            return;
        } catch (error) {
            lastError = error;
            await new Promise(resolve => setTimeout(resolve, 500));
        }
    }
    throw lastError instanceof Error ? lastError : new Error('تعذر تشغيل خدمة HOST.');
};

const ensureHostRuntime = async (): Promise<void> => {
    const selectedPort = Number(store.get('hostPort', apiPort) || apiPort);
    const transport = getLocalTransport(selectedPort);
    let requiresUpgradeRestart = false;
    try {
        const server = await testRuntimeServer(transport.baseUrl);
        if (server.version === app.getVersion()) return;
        requiresUpgradeRestart = true;
    } catch {
        // Continue with service recovery below.
    }
    if (!app.isPackaged) return;
    const task = await queryHostStartupTask();
    if (!task.installed || requiresUpgradeRestart) {
        // host-bootstrap reads the advertised version from this protected file.
        // Persist the installed version before starting the replacement process,
        // otherwise an upgraded API would still identify as the old build.
        writeHostRuntimeConfig(selectedPort);
        await installHostStartupTask(process.execPath);
    }
    try {
        await waitForLocalHost(12, app.getVersion());
        return;
    } catch {
        startDetachedHostRuntime(process.execPath);
        await waitForLocalHost(20, app.getVersion());
    }
};

const loadPrintHtml = async (html: string, deviceName: string) => {
    const printWindow = new BrowserWindow({
        show: false,
        webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true }
    });

    try {
        await printWindow.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
        await new Promise<void>((resolve, reject) => {
            printWindow.webContents.print({
                silent: true,
                deviceName,
                printBackground: true
            }, (success, failureReason) => {
                if (success) {
                    resolve();
                    return;
                }
                reject(new Error(failureReason || 'Windows print failed'));
            });
        });
    } finally {
        if (!printWindow.isDestroyed()) {
            printWindow.close();
        }
    }
};

const escapeHtml = (value: string) => value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');

const printText = async (text: string, deviceName: string, paperWidth = 80) => {
    const widthMm = paperWidth || 80;
    const html = `
        <!doctype html>
        <html lang="ar" dir="rtl">
        <head>
            <meta charset="utf-8" />
            <style>
                @page { size: ${widthMm}mm auto; margin: 0; }
                body { margin: 0; padding: 3mm; color: #000; font-family: Tahoma, Arial, sans-serif; font-size: ${widthMm === 58 ? 10 : 11}pt; }
                pre { margin: 0; white-space: pre-wrap; overflow-wrap: anywhere; direction: rtl; unicode-bidi: plaintext; text-align: right; line-height: 1.45; }
            </style>
        </head>
        <body><pre>${escapeHtml(text)}</pre></body>
        </html>
    `;
    await loadPrintHtml(html, deviceName);
};

const printJobOnWindowsPrinter = async (job: PendingPrintJob) => {
    const printerName = job.windows_printer_name || job.printer_name;
    if (!printerName) {
        throw new Error('Windows printer name is missing');
    }

    // Receipts, refunds, KOTs and reports are stored as HTML. printText escapes its input, which put
    // the tags themselves on the paper; the thermal engine renders markup and keeps plain text as text.
    const content = String(job.content || '');
    if (!content.trim()) {
        throw new Error('Print job has no content');
    }

    await printThermalDocument(
        {
            deviceName: printerName,
            content,
            contentType: resolveJobContentType(content, job.content_type),
            paperWidth: job.paper_width || 80,
            printableWidthMm: job.printable_width_mm,
            marginTopMm: job.margin_top_mm,
            marginBottomMm: job.margin_bottom_mm,
            cutMarginMm: job.cut_margin_mm,
            maxPageHeightMm: job.max_page_height_mm,
            source: 'queued-print-job'
        },
        { createWindow: options => new BrowserWindow(options) }
    );
};

const registerAndHeartbeat = async (options: Required<Pick<PrintPollingOptions, 'apiUrl'>> & PrintPollingOptions) => {
    const device = getDeviceInfo();
    const deviceName = options.deviceName || device.name;
    store.set('deviceName', deviceName);
    const agentCredential = runtimeConfig.installationMode === 'WORKSTATION'
        ? getAgentCredential() || undefined
        : undefined;
    if (runtimeConfig.installationMode === 'WORKSTATION' && !agentCredential) {
        throw new Error('اعتماد محطة العمل غير متوفر. أعد ربط المحطة بالخادم.');
    }
    if (agentCredential) {
        await apiFetch(options.apiUrl, '/lan/agent/heartbeat', {
            method: 'POST',
            agentCredential,
            body: { capabilities: { localPrinting: true, desktopVersion: app.getVersion() } }
        });
        return;
    }
    await apiFetch(options.apiUrl, '/printing/workstations/register', {
        method: 'POST',
        accessToken: options.accessToken,
        body: {
            deviceKey: device.deviceKey,
            name: deviceName,
            branchId: options.branchId ?? null
        }
    });
    await apiFetch(options.apiUrl, `/printing/workstations/${encodeURIComponent(device.deviceKey)}/heartbeat`, {
        method: 'POST',
        accessToken: options.accessToken
    });
};

const pollPrintJobs = async (options: Required<Pick<PrintPollingOptions, 'apiUrl'>> & PrintPollingOptions) => {
        if (printPollingBusy) return;
        printPollingBusy = true;
        const deviceKey = getDeviceKey();
        const agentCredential = runtimeConfig.installationMode === 'WORKSTATION'
            ? getAgentCredential() || undefined
            : undefined;

        try {
            await apiFetch(options.apiUrl, `/printing/workstations/${encodeURIComponent(deviceKey)}/heartbeat`, {
                method: 'POST',
                accessToken: options.accessToken,
                agentCredential
            });
            const response = await apiFetch<{ items: PendingPrintJob[] }>(
                options.apiUrl,
                `/printing/jobs/pending-local?deviceKey=${encodeURIComponent(deviceKey)}`,
                { accessToken: options.accessToken, agentCredential }
            );

            for (const job of response.items || []) {
                try {
                    const lockedJob = await apiFetch<PendingPrintJob>(options.apiUrl, `/printing/jobs/${job.id}/lock`, {
                        method: 'POST',
                        accessToken: options.accessToken,
                        agentCredential,
                        body: { deviceKey }
                    });
                    const mergedJob = { ...job, ...lockedJob };
                    await printJobOnWindowsPrinter(mergedJob);
                    await apiFetch(options.apiUrl, `/printing/jobs/${job.id}/complete`, {
                        method: 'POST',
                        accessToken: options.accessToken,
                        agentCredential,
                        body: { deviceKey }
                    });
                } catch (error: any) {
                    await apiFetch(options.apiUrl, `/printing/jobs/${job.id}/fail`, {
                        method: 'POST',
                        accessToken: options.accessToken,
                        agentCredential,
                        body: {
                            deviceKey,
                            errorMessage: String(error?.message || error)
                        }
                    }).catch(() => undefined);
                }
            }

            // Recover stale locks periodically
            try {
                await apiFetch(options.apiUrl, '/printing/jobs/recover-stale', {
                    method: 'POST',
                    accessToken: options.accessToken,
                    body: { staleMinutes: 90 }
                });
            } catch {
                // ignore recovery errors
            }
        } finally {
            printPollingBusy = false;
        }
    };

const isAllowedNavigationUrl = (rawUrl: string): boolean => {
    try {
        const parsed = new URL(rawUrl);
        if (parsed.protocol === 'file:') return true;
        if (isDev && (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1')) return true;
        return false;
    } catch {
        return false;
    }
};

const assertTrustedIpcSender = (event: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent): BrowserWindow => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win || win.isDestroyed() || event.senderFrame !== win.webContents.mainFrame) {
        throw new Error('Untrusted IPC sender');
    }
    const frameUrl = event.senderFrame?.url || '';
    if (!frameUrl || !isAllowedNavigationUrl(frameUrl)) {
        throw new Error('Untrusted IPC origin');
    }
    return win;
};

const applyKioskMode = (win: BrowserWindow, enabled: boolean) => {
    win.setKiosk(enabled);
    win.setFullScreen(enabled);
    win.setAutoHideMenuBar(enabled);
};

function createWindow() {
    const apiUrl = getApiUrl();
    const isKiosk = store.get('kioskMode', false) as boolean;
    const allowDevTools = isDev || isDebugEnabled;

    const win = new BrowserWindow({
        width: 1200,
        height: 800,
        fullscreen: isKiosk,
        kiosk: isKiosk,
        autoHideMenuBar: isKiosk,
        webPreferences: {
            nodeIntegration: false,
            contextIsolation: true,
            sandbox: true,
            webSecurity: isDev ? false : true,
            nodeIntegrationInSubFrames: false,
            webviewTag: false,
            devTools: allowDevTools,
            preload: path.join(__dirname, 'preload.js'),
        },
        icon: path.join(__dirname, '..', 'build', 'icon.png'),
    });

    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', (event, url) => {
        if (!isAllowedNavigationUrl(url)) {
            event.preventDefault();
        }
    });

    const renderer = resolveRendererPath();
    if (renderer.type === 'url') {
        win.loadURL(renderer.target);
        if (allowDevTools) {
            win.webContents.openDevTools();
        }
    } else {
        win.loadFile(renderer.target).catch(err => {
            console.error('Failed to load index.html:', err);
        });
    }

    // Add load failure logging
    win.webContents.on('did-fail-load', (event, errorCode, errorDescription, validatedURL) => {
        console.error(`Failed to load URL: ${validatedURL}, Error: ${errorDescription} (${errorCode})`);
    });

    // DevTools are available in production only when DMS_DEBUG=true.
    win.webContents.on('before-input-event', (event, input) => {
        if (allowDevTools && input.control && input.shift && input.key.toLowerCase() === 'i') {
            win.webContents.openDevTools();
        }
    });

    // Handle Kiosk toggle
    ipcMain.on('toggle-kiosk', (event) => {
        const senderWin = assertTrustedIpcSender(event);
        const current = senderWin.isKiosk();
        applyKioskMode(senderWin, !current);
        store.set('kioskMode', !current);
        senderWin.webContents.send('config-updated', {
            apiUrl: getApiUrl(),
            kioskMode: !current
        });
    });
}

// IPC Handlers for Config
ipcMain.handle('get-config', (event) => {
    assertTrustedIpcSender(event);
    return {
        apiUrl: getApiUrl(),
        kioskMode: store.get('kioskMode', false),
        language: store.get('language', 'ar'),
        deviceKey: getDeviceKey(),
        runtimeConfig,
        connectionState
    };
});

ipcMain.handle('save-config', (event, config) => {
    assertTrustedIpcSender(event);
    if (!config || typeof config !== 'object') {
        throw new Error('Invalid config payload');
    }
    const nextApiUrl = app.isPackaged ? getApiUrl() : config.apiUrl;
    if (app.isPackaged) {
        store.delete('apiUrl');
    } else {
        store.set('apiUrl', nextApiUrl);
    }
    store.set('kioskMode', config.kioskMode);
    if (config.language) {
        store.set('language', config.language);
    }
    const win = BrowserWindow.fromWebContents(event.sender);
    if (win) {
        applyKioskMode(win, Boolean(config.kioskMode));
    }
    event.sender.send('config-updated', {
        apiUrl: nextApiUrl,
        kioskMode: config.kioskMode,
        language: store.get('language', 'en'),
        runtimeConfig,
        connectionState
    });
    return { success: true };
});

ipcMain.handle('runtime:testServer', async (event, serverUrl: string) => {
    assertTrustedIpcSender(event);
    if (typeof serverUrl !== 'string' || !serverUrl.trim()) {
        throw new Error('عنوان الخادم مطلوب.');
    }
    const server = await testRuntimeServer(serverUrl);
    connectionState = { status: 'CONNECTED', checkedAt: new Date().toISOString() };
    return server;
});

ipcMain.handle('runtime:pairWorkstation', async (event, input: {
    serverUrl?: string;
    pairingCode?: string;
    stationName?: string;
    stationType?: StationType;
}) => {
    assertTrustedIpcSender(event);
    if (!input || typeof input !== 'object') {
        throw new Error('بيانات الربط غير صالحة.');
    }
    if (app.isPackaged && !safeStorage.isEncryptionAvailable()) {
        throw new Error('تعذر حماية اعتماد المحطة بواسطة Windows. أعد تسجيل الدخول إلى Windows ثم حاول مجددًا.');
    }
    const server = await testRuntimeServer(String(input?.serverUrl || ''));
    const stationName = String(input?.stationName || '').trim().slice(0, 120);
    const pairingCode = String(input?.pairingCode || '').replace(/\D/g, '');
    if (!stationName) throw new Error('اسم محطة العمل مطلوب.');
    if (!/^\d{6}$/.test(pairingCode)) throw new Error('رمز الربط يجب أن يتكون من 6 أرقام.');

    const pair = await apiFetch<PairWorkstationResult>(server.serverUrl, '/lan/pair', {
        method: 'POST',
        body: {
            code: pairingCode,
            clientInstallationId: getClientInstallationId(store),
            deviceKey: getDeviceKey(),
            displayName: stationName,
            capabilities: {
                desktopVersion: app.getVersion(),
                platform: process.platform,
                requestedStationType: input?.stationType || 'POS'
            }
        }
    });
    if (pair.serverInstallationId !== server.installationId) {
        throw new Error('تم رفض الربط لأن هوية الخادم تغيرت أثناء الاقتران.');
    }

    setAgentCredential(pair.credential);
    try {
        runtimeConfig = saveRuntimeConfig(store, {
            installationMode: 'WORKSTATION',
            serverUrl: server.serverUrl,
            serverInstallationId: pair.serverInstallationId,
            stationId: pair.workstation.id,
            stationName,
            stationType: pair.workstation.stationType,
            branchId: pair.workstation.branchId,
            networkSetupCompleted: true
        });
    } catch (error) {
        setAgentCredential(null);
        throw error;
    }
    connectionState = { status: 'CONNECTED', checkedAt: new Date().toISOString() };
    return { runtime: runtimeConfig, server };
});

ipcMain.handle('runtime:configureLocal', async (event, input: {
    installationMode?: 'SINGLE_PC' | 'HOST';
    stationName?: string;
    stationType?: StationType;
    confirmDataMigration?: boolean;
    configureFirewall?: boolean;
    hostPort?: number;
}) => {
    assertTrustedIpcSender(event);
    if (!input || typeof input !== 'object') {
        throw new Error('إعدادات التشغيل المحلي غير صالحة.');
    }
    const installationMode = input?.installationMode;
    if (installationMode !== 'SINGLE_PC' && installationMode !== 'HOST') {
        throw new Error('وضع التشغيل المحلي غير صالح.');
    }
    const selectedPort = Number(input?.hostPort || apiPort);
    if (!Number.isInteger(selectedPort) || selectedPort < 1024 || selectedPort > 65535) {
        throw new Error('منفذ HOST يجب أن يكون بين 1024 و65535.');
    }
    if (installationMode === 'HOST' && !input?.confirmDataMigration) {
        throw new Error('يجب تأكيد إنشاء النسخة الاحتياطية قبل تفعيل HOST.');
    }

    const nextRuntimeConfig: RuntimeConfig = {
        installationMode,
        serverUrl: null,
        serverInstallationId: null,
        stationId: null,
        stationName: String(input?.stationName || os.hostname()).trim().slice(0, 120) || os.hostname(),
        stationType: input?.stationType || 'MULTI',
        branchId: null,
        networkSetupCompleted: true
    };
    let backupPath: string | null = null;
    if (installationMode === 'HOST') {
        backupPath = createRuntimeSafetyBackup();
        if (app.isPackaged) {
            writeHostRuntimeConfig(selectedPort);
            const firewallScript = runtimeScriptPath('configure-lan-host.ps1');
            await configurePrivateLanFirewall(firewallScript, process.execPath, selectedPort, Boolean(input.configureFirewall));
        }
        store.set('hostPort', selectedPort);
    }

    setAgentCredential(null);
    runtimeConfig = saveRuntimeConfig(store, nextRuntimeConfig);
    if (installationMode === 'HOST' && app.isPackaged) {
        // The scheduled task starts immediately. Persist HOST first so no
        // second process can ever observe the device as SINGLE_PC.
        await installHostStartupTask(process.execPath);
    }
    connectionState = { status: 'STARTING', checkedAt: new Date().toISOString() };
    return { success: true, runtime: runtimeConfig, backupPath, requiresRestart: true };
});

ipcMain.handle('runtime:getStatus', async (event) => {
    assertTrustedIpcSender(event);
    return {
        runtime: runtimeConfig,
        connection: await updateConnectionState(),
        hostTask: runtimeConfig.installationMode === 'HOST' && app.isPackaged
            ? await queryHostStartupTask()
            : { installed: false, running: false, mechanism: app.isPackaged ? 'not-configured' : 'development' }
    };
});

ipcMain.handle('runtime:requestModeSelection', (event) => {
    assertTrustedIpcSender(event);
    runtimeConfig = requestRuntimeModeSelection(store);
    connectionState = { status: 'UNCONFIGURED' };
    return { success: true, runtime: runtimeConfig, requiresRestart: true };
});

ipcMain.handle('runtime:switchToSingle', async (event, input: { confirmed?: boolean }) => {
    assertTrustedIpcSender(event);
    if (!input || typeof input !== 'object' || !input.confirmed) {
        throw new Error('يجب تأكيد التحويل إلى وضع الجهاز الواحد.');
    }
    let backupPath: string | null = null;
    if (runtimeConfig.installationMode === 'HOST' && app.isPackaged) {
        const selectedPort = Number(store.get('hostPort', apiPort) || apiPort);
        await disableHostRuntime(process.execPath, runtimeScriptPath('configure-lan-host.ps1'), selectedPort);
        backupPath = createRuntimeSafetyBackup();
    }
    setAgentCredential(null);
    runtimeConfig = saveRuntimeConfig(store, {
        installationMode: 'SINGLE_PC',
        serverUrl: null,
        serverInstallationId: null,
        stationId: null,
        stationName: os.hostname(),
        stationType: 'MULTI',
        branchId: null,
        networkSetupCompleted: true
    });
    connectionState = { status: 'STARTING', checkedAt: new Date().toISOString() };
    return { success: true, runtime: runtimeConfig, backupPath, requiresRestart: true };
});

ipcMain.handle('device:getInfo', (event) => {
    assertTrustedIpcSender(event);
    return getDeviceInfo();
});

ipcMain.handle('device:setKey', (event, deviceKey: string) => {
    assertTrustedIpcSender(event);
    if (typeof deviceKey !== 'string' || !deviceKey.trim()) {
        throw new Error('Invalid deviceKey');
    }
    return { deviceKey: setDeviceKey(deviceKey) };
});

ipcMain.handle('app:restart', (event) => {
    assertTrustedIpcSender(event);
    setTimeout(() => {
        app.relaunch();
        app.exit(0);
    }, 250);
    return { success: true };
});

ipcMain.handle('external:openWhatsApp', async (event, rawUrl: string) => {
    assertTrustedIpcSender(event);
    const url = new URL(String(rawUrl || ''));
    if (url.protocol !== 'https:' || url.hostname.toLowerCase() !== 'wa.me') {
        throw new Error('External URL is not an approved WhatsApp link');
    }
    await shell.openExternal(url.toString(), { activate: true });
    return { success: true, deliveryState: 'NOT_SENT' };
});

ipcMain.handle('get-language', (event) => {
    assertTrustedIpcSender(event);
    return store.get('language', 'ar') as string;
});

ipcMain.handle('save-language', (event, language: string) => {
    assertTrustedIpcSender(event);
    if (language !== 'ar' && language !== 'en') {
        throw new Error('Invalid language');
    }
    store.set('language', language);
    return { success: true };
});



// Printer IPC Handlers
ipcMain.handle('printers:list', async (event) => {
    const win = assertTrustedIpcSender(event);
    // Use getPrintersAsync if available (newer Electron versions), otherwise getPrinters
    // @ts-ignore - types might not be fully up to date for all electron versions in this workspace
    if (win.webContents.getPrintersAsync) {
        // @ts-ignore
        return await win.webContents.getPrintersAsync();
    }
    // @ts-ignore
    return win.webContents.getPrinters();
});

ipcMain.handle('printers:printHtml', async (event, payload: { printerName?: unknown; html?: unknown } = {}) => {
    assertTrustedIpcSender(event);
    if (!payload || typeof payload !== 'object' || typeof payload.html !== 'string' || !payload.html.trim()) {
        return { success: false, error: 'Invalid print HTML payload' };
    }
    if (payload.printerName !== undefined && payload.printerName !== null && typeof payload.printerName !== 'string') {
        return { success: false, error: 'Invalid printer name' };
    }
    try {
        await loadPrintHtml(payload.html, String(payload.printerName || '').trim());
        return { success: true };
    } catch (error: any) {
        return { success: false, error: error.message };
    }
});

ipcMain.handle('printers:printText', async (event, payload: { printerName?: unknown; text?: unknown; paperWidth?: unknown } = {}) => {
    assertTrustedIpcSender(event);
    if (!payload || typeof payload !== 'object' || typeof payload.text !== 'string' || !payload.text.length) {
        return { success: false, error: 'Invalid print text payload' };
    }
    const width = Number(payload.paperWidth || 80);
    if (!Number.isFinite(width) || width <= 0) {
        return { success: false, error: 'Invalid paperWidth' };
    }
    try {
        await printText(payload.text, String(payload.printerName || '').trim(), width);
        return { success: true };
    } catch (error: any) {
        return { success: false, error: error.message };
    }
});

ipcMain.handle('printers:print', async (event, payload: { printerName?: unknown; data?: unknown; type?: unknown } = {}) => {
    assertTrustedIpcSender(event);
    if (!payload || typeof payload !== 'object' || typeof payload.data !== 'string' || !payload.data.length) {
        return { success: false, error: 'Invalid print payload' };
    }
    if (payload.type !== undefined && payload.type !== 'raw' && payload.type !== 'text' && payload.type !== 'html') {
        return { success: false, error: 'Invalid print job type' };
    }
    try {
        if (payload.type === 'raw' || payload.type === 'text') {
            await printText(payload.data, String(payload.printerName || '').trim(), 80);
        } else {
            await loadPrintHtml(payload.data, String(payload.printerName || '').trim());
        }
        return { success: true };
    } catch (error: any) {
        return { success: false, error: error.message };
    }
});

ipcMain.handle('printJobs:startPolling', async (event, options: PrintPollingOptions = {}) => {
    assertTrustedIpcSender(event);
    const apiUrl = options.apiUrl || getApiUrl();
    const intervalMs = Math.max(Number(options.intervalMs || 3000), 1000);

    if (!options.accessToken) {
        return { success: false, error: 'Access token is required to poll print jobs' };
    }

    if (printPollingTimer) {
        clearInterval(printPollingTimer);
        printPollingTimer = null;
    }

    try {
        await registerAndHeartbeat({ ...options, apiUrl });
        await pollPrintJobs({ ...options, apiUrl });
        printPollingTimer = setInterval(() => {
            pollPrintJobs({ ...options, apiUrl }).catch((error) => {
                console.error('Print job polling failed:', error);
            });
        }, intervalMs);
        return { success: true, deviceKey: getDeviceKey(), intervalMs };
    } catch (error: any) {
        return { success: false, error: error.message };
    }
});

ipcMain.handle('printJobs:stopPolling', (event) => {
    assertTrustedIpcSender(event);
    if (printPollingTimer) {
        clearInterval(printPollingTimer);
        printPollingTimer = null;
    }
    printPollingBusy = false;
    return { success: true };
});

ipcMain.handle('printJobs:getStatus', (event) => {
    assertTrustedIpcSender(event);
    return {
        isPolling: !!printPollingTimer,
        isBusy: printPollingBusy,
        deviceKey: getDeviceKey()
    };
});

ipcMain.handle('get-printer-config', (event) => {
    assertTrustedIpcSender(event);
    return {
        receiptPrinter: store.get('receiptPrinter', null),
        kitchenPrinter: store.get('kitchenPrinter', null),
    };
});


ipcMain.handle('save-printer-config', (event, config) => {
    assertTrustedIpcSender(event);
    if (!config || typeof config !== 'object') {
        throw new Error('Invalid printer config payload');
    }
    if (config.receiptPrinter !== undefined) store.set('receiptPrinter', config.receiptPrinter);
    if (config.kitchenPrinter !== undefined) store.set('kitchenPrinter', config.kitchenPrinter);
    return { success: true };
});

// ESC/POS Direct Print Engine Handlers (TYSSO USB & Xprinter LAN)
ipcMain.handle('printers:escpos:submit', async (event, params: any = {}) => {
    assertTrustedIpcSender(event);
    try {
        const { idempotencyKey, printerId, payload, options } = params;
        if (!idempotencyKey || !printerId || !payload) {
            return { success: false, error: 'Missing required parameters (idempotencyKey, printerId, payload)' };
        }
        const job = await posPrintEngine.print(idempotencyKey, printerId, payload, options);
        return { success: true, job };
    } catch (err: any) {
        return { success: false, error: err.message };
    }
});

ipcMain.handle('printers:escpos:reprint', async (event, params: any = {}) => {
    assertTrustedIpcSender(event);
    try {
        const { originalJobId, actorId, actorName, reason } = params;
        if (!originalJobId || !reason || !actorName) {
            return { success: false, error: 'Reprint requires originalJobId, actorName, and reason.' };
        }
        const job = await posPrintEngine.reprint(originalJobId, actorId, actorName, reason);
        return { success: true, job };
    } catch (err: any) {
        return { success: false, error: err.message };
    }
});

ipcMain.handle('printers:escpos:profiles', async (event) => {
    assertTrustedIpcSender(event);
    return profileRegistry.getAll();
});

ipcMain.handle('printers:escpos:updateProfile', async (event, params: any = {}) => {
    assertTrustedIpcSender(event);
    if (!params || typeof params !== 'object' || typeof params.id !== 'string' || !params.id.trim() || !params.updates || typeof params.updates !== 'object') {
        return { success: false, error: 'Invalid profile update payload' };
    }
    try {
        const updated = profileRegistry.update(params.id, params.updates);
        return { success: true, profile: updated };
    } catch (err: any) {
        return { success: false, error: err.message };
    }
});

app.whenReady().then(async () => {
    const trustedCaPem = resolveTrustedCaPem();
    if (trustedCaPem) {
        try {
            const trustedCa = new crypto.X509Certificate(trustedCaPem);
            session.defaultSession.setCertificateVerifyProc((request, callback) => {
                try {
                    const presented = new crypto.X509Certificate(request.certificate.data);
                    const nowMs = Date.now();
                    const validFrom = Date.parse(presented.validFrom);
                    const validTo = Date.parse(presented.validTo);
                    if (!Number.isFinite(validFrom) || !Number.isFinite(validTo) || nowMs < validFrom || nowMs > validTo) {
                        callback(-3);
                        return;
                    }
                    const matchesHost = Boolean(presented.checkHost(request.hostname) || presented.checkIP(request.hostname));
                    const trustedIssuer = presented.fingerprint256 === trustedCa.fingerprint256
                        || presented.verify(trustedCa.publicKey);
                    if (matchesHost && trustedIssuer) {
                        callback(0);
                        return;
                    }
                } catch {
                    // Fall through to Chromium's default verification result
                }
                callback(-3);
            });
        } catch {
            // Invalid custom CA PEM ignored; fall back to default OS certificate trust store
        }
    }
    const startupAction = decideRuntimeStartup(runtimeConfig, isHostServiceProcess);
    try {
        if (startupAction === 'START_SINGLE_PC_API') {
            await startApiProcess();
        } else if (startupAction === 'START_HOST_API') {
            await startApiProcess({ hostMode: true });
            connectionState = { status: 'CONNECTED', checkedAt: new Date().toISOString() };
            return;
        } else if (startupAction === 'ENSURE_HOST_SERVICE') {
            await ensureHostRuntime();
        } else if (startupAction === 'CONNECT_WORKSTATION') {
            await testRuntimeServer(getApiUrl(), runtimeConfig.serverInstallationId);
        }
        await updateConnectionState();
        createWindow();
    } catch (err) {
        console.error('Startup failed:', err);
        connectionState = {
            status: 'DISCONNECTED',
            message: err instanceof Error ? err.message : String(err),
            checkedAt: new Date().toISOString()
        };
        if (!isHostServiceProcess) createWindow();
    }

    app.on('activate', () => {
        if (BrowserWindow.getAllWindows().length === 0) {
            createWindow();
        }
    });
});

app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
        app.quit();
    }
});

app.on('before-quit', () => {
    try {
        ElectronReceiptRenderer.destroyWorker();
    } catch {}
    if (printPollingTimer) {
        clearInterval(printPollingTimer);
        printPollingTimer = null;
    }
    if (apiProcess) {
        apiProcess.kill();
        apiProcess = null;
    }
});
