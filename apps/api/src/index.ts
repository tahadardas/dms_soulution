import Fastify, { FastifyInstance } from 'fastify';
import cors from '@fastify/cors';
import multipart from '@fastify/multipart';
import fastifyStatic from '@fastify/static';
import fs from 'fs';
import path from 'path';
import { getDB, resetDB } from './database';
import { POSService } from './services/pos.service';
import { PrintingService } from './services/printingService';
import { authRoutes } from './routes/auth';
import { adminRoutes } from './routes/admin';
import { posRoutes } from './routes/pos.routes';
import { insightRoutes } from './routes/insights';
import userRoutes from './routes/user.routes';
import { backupRoutes } from './routes/backup.routes';
import { invoiceRoutes } from './routes/invoice.routes';
import { deliveryCourierRoutes } from './routes/deliveryCourier.routes';
import { printingRoutes } from './routes/printing.routes';
import { accountingRoutes } from './routes/accounting.routes';
import { inventoryRoutes } from './routes/inventory.routes';
import { reportsRoutes } from './routes/reports.routes';
import { branchesRoutes } from './routes/branches.routes';
import { userSettingsRoutes } from './routes/userSettings.routes';
import { settingsRoutes } from './routes/settings.routes';
import { documentRoutes } from './routes/documents.routes';
import { tableRoutes } from './routes/table.routes';
import { kdsRoutes } from './routes/kds.routes';
import { realtimeRoutes } from './routes/realtime.routes';
import { wasteRoutes } from './routes/waste.routes';
import { discountRoutes } from './routes/discount.routes';
import { posLayoutRoutes } from './routes/posLayout.routes';
import { onboardingRoutes } from './routes/onboarding.routes';
import { posAddonRoutes } from './routes/posAddon.routes';
import { lanRoutes } from './routes/lan.routes';
import { notificationRoutes } from './routes/notification.routes';
import { CORS_METHODS, getCorsOrigins } from './config/security';
import { resolveDbPath } from './db/connection';
import { resolveUploadsDirectory } from './config/storagePaths';
import { LanIdentityService } from './services/lanIdentityService';
import { acquireServerLock } from './runtime/serverLock';
import { registerPackagedWebHosting } from './runtime/webHosting';
import { registerErrorHandling } from './errors/errorContract';
import {
    beginActiveDbOperation,
    beginMutatingOperation,
    clearRestartRequired,
    isPrintingPaused,
    isRecoveryRequired,
    isRestartRequired,
    isRestoreInProgress,
    registerRestartHandler,
    setPrintingTickBusy
} from './runtime/runtimeLifecycle';

const serverLock = acquireServerLock(resolveDbPath());
const isHostRuntime = process.env.DMS_INSTALLATION_MODE === 'HOST';

let activeServer: {
    fastify: FastifyInstance;
    printingTimer: NodeJS.Timeout;
    zReportTimer: NodeJS.Timeout;
    hostHeartbeatTimer: NodeJS.Timeout | null;
    lanIdentityService: LanIdentityService;
    posService: POSService;
} | null = null;

const registerRoutes = async (instance: FastifyInstance) => {
    instance.register(authRoutes);
    instance.register(adminRoutes);
    instance.register(posRoutes);
    instance.register(insightRoutes);
    instance.register(userRoutes);
    instance.register(userSettingsRoutes);
    instance.register(backupRoutes);
    instance.register(invoiceRoutes);
    instance.register(deliveryCourierRoutes);
    instance.register(accountingRoutes);
    instance.register(inventoryRoutes);
    instance.register(reportsRoutes);
    instance.register(branchesRoutes);
    instance.register(settingsRoutes);
    instance.register(documentRoutes);
    instance.register(tableRoutes);
    instance.register(kdsRoutes);
    instance.register(wasteRoutes);
    instance.register(discountRoutes);
    instance.register(realtimeRoutes);
    instance.register(posLayoutRoutes);
    instance.register(onboardingRoutes);
    instance.register(posAddonRoutes);
    instance.register(lanRoutes);
    instance.register(notificationRoutes);
    instance.register(printingRoutes, { prefix: '/printing' });
};

const createServerInstance = () => {
    const fastify = Fastify({ logger: true });
    registerErrorHandling(fastify);

    const db = getDB();
    (fastify as any).db = db;

    fastify.register(cors, {
        origin: getCorsOrigins(),
        methods: CORS_METHODS
    });

    const MAX_FILE_SIZE = Number(process.env.MAX_UPLOAD_SIZE_MB || 2) * 1024 * 1024;
    fastify.register(multipart, {
        limits: {
            fileSize: MAX_FILE_SIZE,
            files: 1
        }
    });

    const dataUploadsDir = resolveUploadsDirectory();
    if (!fs.existsSync(dataUploadsDir)) {
        fs.mkdirSync(dataUploadsDir, { recursive: true });
    }
    fastify.register(fastifyStatic, {
        root: dataUploadsDir,
        prefix: '/uploads/',
        decorateReply: false
    });

    const isDev = process.env.NODE_ENV === 'development' || process.env.NODE_ENV === undefined;
    const enableLegacyRootRoutes = process.env.DMS_ENABLE_LEGACY_ROOT_ROUTES === 'true' || (isDev && process.env.DMS_ENABLE_LEGACY_ROOT_ROUTES !== 'false');
    if (enableLegacyRootRoutes) {
        fastify.register(registerRoutes);
    }
    fastify.register(registerRoutes, { prefix: '/api' });

    const healthResponse = () => {
        if (isRecoveryRequired()) {
            return {
                statusCode: 503,
                body: { status: 'RECOVERY_REQUIRED', timestamp: new Date().toISOString() }
            };
        }
        if (isRestoreInProgress()) {
            return {
                statusCode: 503,
                body: { status: 'RESTORING', timestamp: new Date().toISOString() }
            };
        }
        if (isRestartRequired() || !db.open) {
            return {
                statusCode: 503,
                body: { status: 'RESTART_REQUIRED', timestamp: new Date().toISOString() }
            };
        }
        return {
            statusCode: 200,
            body: { status: 'READY', timestamp: new Date().toISOString() }
        };
    };

    fastify.get('/health', async (_request, reply) => {
        const res = healthResponse();
        return reply.code(res.statusCode).send(res.body);
    });
    fastify.get('/api/health', async (_request, reply) => {
        const res = healthResponse();
        return reply.code(res.statusCode).send(res.body);
    });

    fastify.get('/api/meta', async () => ({
        appName: 'DMS Soulution',
        version: process.env.DMS_APP_VERSION || process.env.npm_package_version || '0.0.1',
        apiVersion: 'v1',
        environment: process.env.NODE_ENV || 'development',
        timestamp: new Date().toISOString()
    }));

    const lanIdentityService = new LanIdentityService(db);
    const posService = new POSService(db);
    if (isHostRuntime) lanIdentityService.setHostLifecycle('STARTING', process.pid);

    fastify.addHook('onRequest', async (request, reply) => {
        const routePath = request.url.split('?')[0];
        if (routePath === '/health' || routePath === '/api/health') {
            return;
        }

        if (isRecoveryRequired()) {
            return reply.code(503).send({
                code: 'RESTORE_RECOVERY_REQUIRED',
                error: 'تعذر إكمال استعادة قاعدة البيانات تلقائياً ويلزم تدخل إداري.'
            });
        }

        if (isRestartRequired() || !db.open) {
            return reply.code(503).send({
                code: 'RESTORE_RESTART_REQUIRED',
                error: 'تمت استعادة قاعدة البيانات. يتم إعادة تشغيل الخادم الآن.'
            });
        }

        const isRestoreRoute = routePath === '/api/admin/backups/restore' || routePath === '/admin/backups/restore';
        if (isRestoreInProgress()) {
            return reply.code(503).send({
                code: 'MAINTENANCE_MODE',
                error: 'الخادم في وضع استعادة النسخة الاحتياطية.'
            });
        }

        if (!isRestoreRoute) {
            if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(request.method)) {
                (request as any).__releaseDbOp = beginMutatingOperation();
            } else {
                (request as any).__releaseDbOp = beginActiveDbOperation();
            }
        }

        if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(request.method)) return;

        const allowedDuringMaintenance = [
            '/api/auth/login', '/api/auth/refresh', '/api/lan/maintenance',
            '/api/lan/agent/heartbeat', '/api/admin/backups/restore', '/api/onboarding/'
        ];
        if (allowedDuringMaintenance.some(prefix => routePath.startsWith(prefix))) return;
        const runtime = lanIdentityService.getRuntimeState();
        if (runtime.maintenanceMode) {
            return reply.code(503).send({
                code: 'MAINTENANCE_MODE',
                error: runtime.maintenanceReason || 'خادم المطعم في وضع الصيانة.'
            });
        }
    });

    fastify.addHook('onResponse', async (request) => {
        const release = (request as any).__releaseDbOp as (() => void) | undefined;
        if (release) release();
    });

    fastify.addHook('onError', async (request) => {
        const release = (request as any).__releaseDbOp as (() => void) | undefined;
        if (release) release();
    });

    const webDist = process.env.DMS_WEB_DIST
        ? path.resolve(process.env.DMS_WEB_DIST)
        : path.resolve(__dirname, '../../web/dist');
    registerPackagedWebHosting(fastify, webDist, process.env.DMS_SERVE_WEB === 'true');

    const printingService = new PrintingService(db);
    let printQueueTickRunning = false;
    const printingTimer = setInterval(() => {
        if (printQueueTickRunning || isPrintingPaused() || isRestoreInProgress() || isRestartRequired() || isRecoveryRequired() || !db.open) {
            return;
        }
        printQueueTickRunning = true;
        setPrintingTickBusy(true);
        printingService.processQueue(10)
            .catch((err) => {
                fastify.log.error({ err }, 'Background printing error');
            })
            .finally(() => {
                printQueueTickRunning = false;
                setPrintingTickBusy(false);
            });
    }, 5000);
    printingTimer.unref();

    let zReportTickRunning = false;
    const zReportTimer = setInterval(() => {
        if (zReportTickRunning || isPrintingPaused() || isRestoreInProgress() || isRestartRequired() || isRecoveryRequired() || !db.open) {
            return;
        }
        zReportTickRunning = true;
        try {
            posService.processPendingZReportRequests();
        } catch (err) {
            fastify.log.error({ err }, 'Background Z-report recovery error');
        } finally {
            zReportTickRunning = false;
        }
    }, 15_000);
    zReportTimer.unref();

    const hostHeartbeatTimer = isHostRuntime
        ? setInterval(() => {
            if (!db.open || isRestartRequired()) return;
            try {
                lanIdentityService.heartbeatHost(process.pid);
            } catch (error) {
                fastify.log.error({ error }, 'Host heartbeat failed');
            }
        }, 15_000)
        : null;
    hostHeartbeatTimer?.unref();

    return { fastify, printingTimer, zReportTimer, hostHeartbeatTimer, lanIdentityService, posService };
};

const stopActiveServer = async () => {
    if (!activeServer) return;
    const current = activeServer;
    activeServer = null;
    clearInterval(current.printingTimer);
    clearInterval(current.zReportTimer);
    if (current.hostHeartbeatTimer) clearInterval(current.hostHeartbeatTimer);
    await current.fastify.close();
};

const start = async () => {
    clearRestartRequired();
    const server = createServerInstance();
    activeServer = server;
    try {
        const port = Number(process.env.DMS_PORT || 3000);
        const host = process.env.DMS_HOST || '0.0.0.0';
        await server.fastify.listen({ port, host });
        try {
            server.posService.processPendingZReportRequests();
        } catch (err) {
            server.fastify.log.error({ err }, 'Pending Z-report recovery error');
        }
        if (isHostRuntime) server.lanIdentityService.setHostLifecycle('READY', process.pid);
        server.fastify.log.info(`API listening on http://${host}:${port}`);
    } catch (err) {
        if (isHostRuntime) {
            try { server.lanIdentityService.setHostLifecycle('DEGRADED', process.pid, String(err)); } catch { /* ignore */ }
        }
        server.fastify.log.error(err);
        process.exit(1);
    }
};

let restarting = false;
registerRestartHandler(async () => {
    if (restarting) return;
    restarting = true;
    try {
        await stopActiveServer();
        resetDB();
        await start();
    } finally {
        restarting = false;
    }
});

let runtimeReleased = false;
const releaseRuntime = () => {
    if (runtimeReleased) return;
    runtimeReleased = true;
    if (activeServer) {
        if (activeServer.hostHeartbeatTimer) clearInterval(activeServer.hostHeartbeatTimer);
        clearInterval(activeServer.printingTimer);
        if (isHostRuntime) {
            try { activeServer.lanIdentityService.setHostLifecycle('STOPPED', null); } catch { /* process teardown */ }
        }
    }
    serverLock?.release();
};

let shuttingDown = false;
const shutdown = async (signal: 'SIGINT' | 'SIGTERM') => {
    if (shuttingDown) return;
    shuttingDown = true;
    activeServer?.fastify.log.info({ signal }, 'Shutting down DMS API');
    try {
        await stopActiveServer();
        resetDB();
    } catch (error) {
        activeServer?.fastify.log.error({ error }, 'Error while closing DMS API');
    } finally {
        releaseRuntime();
        process.exit(0);
    }
};
process.once('SIGINT', () => { void shutdown('SIGINT'); });
process.once('SIGTERM', () => { void shutdown('SIGTERM'); });
process.once('exit', releaseRuntime);

void start();
