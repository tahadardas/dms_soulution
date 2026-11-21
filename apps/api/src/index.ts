import Fastify, { FastifyInstance } from 'fastify';
import cors from '@fastify/cors';
import multipart from '@fastify/multipart';
import fastifyStatic from '@fastify/static';
import fs from 'fs';
import path from 'path';
import { getDB } from './database';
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

const fastify = Fastify({
    logger: true
});
registerErrorHandling(fastify);

const serverLock = acquireServerLock(resolveDbPath());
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

// /api is the official API prefix. Root route registration is controlled by
// DMS_ENABLE_LEGACY_ROOT_ROUTES for backward compatibility.
// Default: false in production, true in development.
const isDev = process.env.NODE_ENV === 'development' || process.env.NODE_ENV === undefined;
const enableLegacyRootRoutes = process.env.DMS_ENABLE_LEGACY_ROOT_ROUTES === 'true' || (isDev && process.env.DMS_ENABLE_LEGACY_ROOT_ROUTES !== 'false');
if (enableLegacyRootRoutes) {
    fastify.register(registerRoutes);
}
fastify.register(registerRoutes, { prefix: '/api' });

const healthResponse = () => {
    return {
        status: 'ok',
        timestamp: new Date().toISOString()
    };
};

fastify.get('/health', async () => healthResponse());
if (enableLegacyRootRoutes) {
    fastify.get('/api/health', async () => healthResponse());
} else {
    fastify.get('/api/health', async () => healthResponse());
}

fastify.get('/api/meta', async () => {
    return {
        appName: 'DMS Soulution',
        version: process.env.DMS_APP_VERSION || process.env.npm_package_version || '0.0.1',
        apiVersion: 'v1',
        environment: process.env.NODE_ENV || 'development',
        timestamp: new Date().toISOString()
    };
});

const lanIdentityService = new LanIdentityService(db);
const isHostRuntime = process.env.DMS_INSTALLATION_MODE === 'HOST';
if (isHostRuntime) lanIdentityService.setHostLifecycle('STARTING', process.pid);
fastify.addHook('onRequest', async (request, reply) => {
    if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(request.method)) return;
    const routePath = request.url.split('?')[0];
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

const webDist = process.env.DMS_WEB_DIST
    ? path.resolve(process.env.DMS_WEB_DIST)
    : path.resolve(__dirname, '../../web/dist');
registerPackagedWebHosting(fastify, webDist, process.env.DMS_SERVE_WEB === 'true');

const printingService = new PrintingService(db);
const printingTimer = setInterval(() => {
    printingService.processQueue(10).catch((err) => {
        fastify.log.error({ err }, 'Background printing error');
    });
}, 5000);
printingTimer.unref();

const start = async () => {
    try {
        const port = Number(process.env.DMS_PORT || 3000);
        const host = process.env.DMS_HOST || '0.0.0.0';
        await fastify.listen({ port, host });
        if (isHostRuntime) lanIdentityService.setHostLifecycle('READY', process.pid);
        fastify.log.info(`API listening on http://${host}:${port}`);
    } catch (err) {
        if (isHostRuntime) lanIdentityService.setHostLifecycle('DEGRADED', process.pid, String(err));
        fastify.log.error(err);
        process.exit(1);
    }
};

const hostHeartbeatTimer = isHostRuntime
    ? setInterval(() => {
        try { lanIdentityService.heartbeatHost(process.pid); } catch (error) { fastify.log.error({ error }, 'Host heartbeat failed'); }
    }, 15_000)
    : null;
hostHeartbeatTimer?.unref();

let runtimeReleased = false;
const releaseRuntime = () => {
    if (runtimeReleased) return;
    runtimeReleased = true;
    if (hostHeartbeatTimer) clearInterval(hostHeartbeatTimer);
    clearInterval(printingTimer);
    if (isHostRuntime) {
        try { lanIdentityService.setHostLifecycle('STOPPED', null); } catch { /* process teardown */ }
    }
    serverLock?.release();
};

let shuttingDown = false;
const shutdown = async (signal: 'SIGINT' | 'SIGTERM') => {
    if (shuttingDown) return;
    shuttingDown = true;
    fastify.log.info({ signal }, 'Shutting down DMS API');
    try {
        await fastify.close();
    } catch (error) {
        fastify.log.error({ error }, 'Error while closing DMS API');
    } finally {
        releaseRuntime();
        process.exit(0);
    }
};
process.once('SIGINT', () => { void shutdown('SIGINT'); });
process.once('SIGTERM', () => { void shutdown('SIGTERM'); });
process.once('exit', releaseRuntime);

start();
