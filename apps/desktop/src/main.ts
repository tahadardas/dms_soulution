import { app, BrowserWindow, ipcMain, shell } from 'electron';
import path from 'path';
import Store from 'electron-store';
import crypto from 'crypto';
import os from 'os';
import { spawn, ChildProcess } from 'child_process';
import fs from 'fs';
import { PrintEngine, profileRegistry, FilePrintJobStore, ElectronReceiptRenderer } from './pos-print-engine';

const store = new Store();
let printPollingTimer: NodeJS.Timeout | null = null;
let printPollingBusy = false;
let apiProcess: ChildProcess | null = null;
const posPrintEngine = new PrintEngine(new FilePrintJobStore());
posPrintEngine.recoverPendingJobs().catch(() => {});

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
};

const resolveRendererPath = () => {
    const isDev = !app.isPackaged;
    if (isDev) {
        return { type: 'url', target: 'http://localhost:5173' } as const;
    }
    const indexPath = path.join(process.resourcesPath, 'web-dist', 'index.html');
    return { type: 'file', target: indexPath } as const;
};

const getApiUrl = () => {
    const defaultProdUrl = `http://127.0.0.1:${apiPort}`;
    
    if (app.isPackaged) {
        return defaultProdUrl;
    }
    
    // In development (dev):
    const storedApiUrl = store.get('apiUrl') as string | undefined;
    if (storedApiUrl) {
        const storedStr = String(storedApiUrl);
        if (storedStr.includes('127.0.0.1:4780') || storedStr.includes('localhost:4780')) {
            store.set('apiUrl', 'http://localhost:3000');
        }
    }
    
    const devUrl = (process.env.DMS_API_URL || store.get('apiUrl', 'http://localhost:3000')) as string;
    return devUrl;
};

const isDev = !app.isPackaged;
const isDebugEnabled = process.env.DMS_DEBUG === 'true';
const apiPort = 4780;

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

const startApiProcess = (): Promise<void> => {
    return new Promise((resolve, reject) => {
        if (isDev) {
            resolve();
            return;
        }

        ensureDirectoryStructure();
        const paths = getProductionPaths();
        const secrets = loadOrCreateProductionSecrets();
        
        // In production, the API dist should be in resources/api
        const apiPath = path.join(process.resourcesPath, 'api', 'dist', 'index.js');
        const logFile = path.join(paths.logs, 'api.log');
        const logStream = fs.createWriteStream(logFile, { flags: 'a' });

        console.log(`Starting API from: ${apiPath}`);
        
        apiProcess = spawn(process.execPath, [apiPath], {
            env: {
                ...process.env,
                DMS_PORT: String(apiPort),
                DMS_HOST: '127.0.0.1',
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
                DMS_CORS_ORIGINS: 'http://127.0.0.1:4780',
                DMS_DESKTOP: 'true'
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
                const res = await fetch(`http://127.0.0.1:${apiPort}/api/health`);
                if (res.ok) {
                    resolved = true;
                    console.log('API Health Check: Success');
                    resolve();
                } else {
                    console.log(`API Health Check: Status ${res.status}, retrying...`);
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
    hostname: os.hostname()
});

const buildHeaders = (accessToken?: string, contentType = 'application/json'): Record<string, string> => {
    const headers: Record<string, string> = { 'Content-Type': contentType };
    if (accessToken) headers.Authorization = `Bearer ${accessToken}`;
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

const apiFetch = async <T>(
    apiUrl: string,
    pathName: string,
    options: { method?: string; accessToken?: string; body?: unknown } = {}
): Promise<T> => {
    const method = options.method || 'GET';
    const isPostOrPut = ['POST', 'PUT', 'PATCH'].includes(method);
    
    // Ensure body is an object if it's a POST/PUT to avoid Fastify "empty body" error
    const body = options.body !== undefined ? options.body : (isPostOrPut ? {} : undefined);

    const response = await fetch(buildApiUrl(apiUrl, pathName), {
        method,
        headers: buildHeaders(options.accessToken),
        body: body !== undefined ? JSON.stringify(body) : undefined
    });
    const text = await response.text();
    const data = text ? JSON.parse(text) : {};
    if (!response.ok) {
        throw new Error(data?.error || data?.message || `Request failed: ${response.status}`);
    }
    return data as T;
};

const loadPrintHtml = async (html: string, deviceName: string) => {
    const printWindow = new BrowserWindow({
        show: false,
        webPreferences: { nodeIntegration: false, contextIsolation: true }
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

    await printText(job.content || '', printerName, job.paper_width || 80);
};

const registerAndHeartbeat = async (options: Required<Pick<PrintPollingOptions, 'apiUrl'>> & PrintPollingOptions) => {
    const device = getDeviceInfo();
    const deviceName = options.deviceName || device.name;
    store.set('deviceName', deviceName);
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

        try {
            await apiFetch(options.apiUrl, `/printing/workstations/${encodeURIComponent(deviceKey)}/heartbeat`, {
                method: 'POST',
                accessToken: options.accessToken
            });
            const response = await apiFetch<{ items: PendingPrintJob[] }>(
                options.apiUrl,
                `/printing/jobs/pending-local?deviceKey=${encodeURIComponent(deviceKey)}`,
                { accessToken: options.accessToken }
            );

            for (const job of response.items || []) {
                try {
                    const lockedJob = await apiFetch<PendingPrintJob>(options.apiUrl, `/printing/jobs/${job.id}/lock`, {
                        method: 'POST',
                        accessToken: options.accessToken,
                        body: { deviceKey }
                    });
                    const mergedJob = { ...job, ...lockedJob };
                    await printJobOnWindowsPrinter(mergedJob);
                    await apiFetch(options.apiUrl, `/printing/jobs/${job.id}/complete`, {
                        method: 'POST',
                        accessToken: options.accessToken,
                        body: { deviceKey }
                    });
                } catch (error: any) {
                    await apiFetch(options.apiUrl, `/printing/jobs/${job.id}/fail`, {
                        method: 'POST',
                        accessToken: options.accessToken,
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
            sandbox: false,
            webSecurity: isDev ? false : true,
            nodeIntegrationInSubFrames: false,
            webviewTag: false,
            devTools: allowDevTools,
            preload: path.join(__dirname, 'preload.js'),
        },
        icon: path.join(__dirname, '..', 'build', 'icon.png'),
    });

    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));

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
    ipcMain.on('toggle-kiosk', () => {
        const current = win.isKiosk();
        applyKioskMode(win, !current);
        store.set('kioskMode', !current);
        win.webContents.send('config-updated', {
            apiUrl: getApiUrl(),
            kioskMode: !current
        });
    });
}

// IPC Handlers for Config
ipcMain.handle('get-config', () => {
    return {
        apiUrl: getApiUrl(),
        kioskMode: store.get('kioskMode', false),
        language: store.get('language', 'ar'),
        deviceKey: getDeviceKey(),
    };
});

ipcMain.handle('save-config', (event, config) => {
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
        language: store.get('language', 'en')
    });
    return { success: true };
});

ipcMain.handle('device:getInfo', () => getDeviceInfo());

ipcMain.handle('device:setKey', (_event, deviceKey: string) => {
    return { deviceKey: setDeviceKey(deviceKey) };
});

ipcMain.handle('app:restart', () => {
    setTimeout(() => {
        app.relaunch();
        app.exit(0);
    }, 250);
    return { success: true };
});

ipcMain.handle('external:openWhatsApp', async (_event, rawUrl: string) => {
    const url = new URL(String(rawUrl || ''));
    if (url.protocol !== 'https:' || url.hostname.toLowerCase() !== 'wa.me') {
        throw new Error('External URL is not an approved WhatsApp link');
    }
    await shell.openExternal(url.toString(), { activate: true });
    return { success: true, deliveryState: 'NOT_SENT' };
});

ipcMain.handle('get-language', () => {
    return store.get('language', 'ar') as string;
});

ipcMain.handle('save-language', (_event, language: string) => {
    store.set('language', language);
    return { success: true };
});



// Printer IPC Handlers
ipcMain.handle('printers:list', async (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win) return [];
    // Use getPrintersAsync if available (newer Electron versions), otherwise getPrinters
    // @ts-ignore - types might not be fully up to date for all electron versions in this workspace
    if (win.webContents.getPrintersAsync) {
        // @ts-ignore
        return await win.webContents.getPrintersAsync();
    }
    // @ts-ignore
    return win.webContents.getPrinters();
});

ipcMain.handle('printers:printHtml', async (_event, { printerName, html }) => {
    try {
        await loadPrintHtml(String(html || ''), String(printerName || ''));
        return { success: true };
    } catch (error: any) {
        return { success: false, error: error.message };
    }
});

ipcMain.handle('printers:printText', async (_event, { printerName, text, paperWidth }) => {
    try {
        await printText(String(text || ''), String(printerName || ''), Number(paperWidth || 80));
        return { success: true };
    } catch (error: any) {
        return { success: false, error: error.message };
    }
});

ipcMain.handle('printers:print', async (_event, { printerName, data, type }) => {
    try {
        if (type === 'raw' || type === 'text') {
            await printText(String(data || ''), String(printerName || ''), 80);
        } else {
            await loadPrintHtml(String(data || ''), String(printerName || ''));
        }
        return { success: true };
    } catch (error: any) {
        return { success: false, error: error.message };
    }
});

ipcMain.handle('printJobs:startPolling', async (_event, options: PrintPollingOptions = {}) => {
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

ipcMain.handle('printJobs:stopPolling', () => {
    if (printPollingTimer) {
        clearInterval(printPollingTimer);
        printPollingTimer = null;
    }
    printPollingBusy = false;
    return { success: true };
});

ipcMain.handle('printJobs:getStatus', () => {
    return {
        isPolling: !!printPollingTimer,
        isBusy: printPollingBusy,
        deviceKey: getDeviceKey()
    };
});

ipcMain.handle('get-printer-config', () => {
    return {
        receiptPrinter: store.get('receiptPrinter', null),
        kitchenPrinter: store.get('kitchenPrinter', null),
    };
});


ipcMain.handle('save-printer-config', (_event, config) => {
    if (config.receiptPrinter !== undefined) store.set('receiptPrinter', config.receiptPrinter);
    if (config.kitchenPrinter !== undefined) store.set('kitchenPrinter', config.kitchenPrinter);
    return { success: true };
});

// ESC/POS Direct Print Engine Handlers (TYSSO USB & Xprinter LAN)
ipcMain.handle('printers:escpos:submit', async (_event, params: any = {}) => {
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

ipcMain.handle('printers:escpos:reprint', async (_event, params: any = {}) => {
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

ipcMain.handle('printers:escpos:profiles', async () => {
    return profileRegistry.getAll();
});

ipcMain.handle('printers:escpos:updateProfile', async (_event, params: any = {}) => {
    try {
        const updated = profileRegistry.update(params.id, params.updates);
        return { success: true, profile: updated };
    } catch (err: any) {
        return { success: false, error: err.message };
    }
});

app.whenReady().then(async () => {
    try {
        await startApiProcess();
        createWindow();
    } catch (err) {
        console.error('Startup failed:', err);
        // show error dialog or specialized window
        createWindow(); // still create window but it might show connection error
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
