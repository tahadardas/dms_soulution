import Fastify, { FastifyInstance } from 'fastify';
import cors from '@fastify/cors';
import multipart from '@fastify/multipart';
import fastifyStatic from '@fastify/static';
import path from 'path';
import fs from 'fs';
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
import { getCorsOrigins } from './config/security';
import { resolveDbPath } from './db/connection';

const fastify = Fastify({
    logger: true
});

const db = getDB();
(fastify as any).db = db;

fastify.register(cors, {
    origin: getCorsOrigins()
});

const MAX_FILE_SIZE = Number(process.env.MAX_UPLOAD_SIZE_MB || 2) * 1024 * 1024;
fastify.register(multipart, {
    limits: {
        fileSize: MAX_FILE_SIZE,
        files: 1
    }
});

const dataUploadsDir = path.resolve(__dirname, '..', '..', '..', 'data', 'uploads');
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

fastify.get('/', async () => {
    return { hello: 'world' };
});

const healthResponse = () => {
    return {
        status: 'ok',
        timestamp: new Date().toISOString()
    };
};

const maskPath = (value: string) => {
    if (!value || value === ':memory:') return value;
    const parts = value.split(/[\\/]+/).filter(Boolean);
    const fileName = parts[parts.length - 1] || 'database';
    return `***${fileName ? `/${fileName}` : ''}`;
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
        dbPath: maskPath(resolveDbPath()),
        timestamp: new Date().toISOString()
    };
});

const printingService = new PrintingService(db);
setInterval(() => {
    printingService.processQueue(10).catch((err) => {
        fastify.log.error({ err }, 'Background printing error');
    });
}, 5000);

const start = async () => {
    try {
        const port = Number(process.env.DMS_PORT || 3000);
        const host = process.env.DMS_HOST || '0.0.0.0';
        await fastify.listen({ port, host });
        fastify.log.info(`API listening on http://${host}:${port}`);
    } catch (err) {
        fastify.log.error(err);
        process.exit(1);
    }
};

start();
