import { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { BackupService } from '../services/backupService';
import { authenticate } from '../middleware/auth';
import { requirePermission } from '../middleware/rbac';
import { auditAction } from '../middleware/audit';
import { PERMISSIONS } from '../config/permissions';
import { LanIdentityService } from '../services/lanIdentityService';
import { hasRestartHandler, isRestartRequired, triggerApiRestart } from '../runtime/runtimeLifecycle';

const importBackupSchema = z.object({
    filename: z.string().trim().min(1).max(255)
}).strict();

const backupConfigSchema = z.object({
    backupPath: z.string().trim().min(1).max(500)
}).strict();

export async function backupRoutes(fastify: FastifyInstance) {
    const db = (fastify as any).db;
    const backupService = new BackupService(db);

    fastify.get('/admin/backups', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.BACKUP_VIEW)]
    }, async () => {
        return { items: backupService.listBackups() };
    });

    fastify.post('/admin/backups', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.BACKUP_CREATE), auditAction('Admin.BackupCreate')]
    }, async (request) => {
        const filename = await backupService.createBackup(request.user?.userId ?? null);
        return { filename };
    });

    fastify.post('/admin/backups/import', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.BACKUP_CREATE), auditAction('Admin.BackupImport')]
    }, async (request) => {
        const body = importBackupSchema.parse(request.body);
        return backupService.importBackupArtifact(body.filename, request.user?.userId ?? null);
    });

    fastify.post('/admin/backups/restore', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.BACKUP_RESTORE), auditAction('Admin.BackupRestore')]
    }, async (request, reply) => {
        const { filename } = request.body as { filename: string };
        if (!filename) {
            return reply.status(400).send({ error: 'Filename is required' });
        }
        const lanService = new LanIdentityService(db);
        const initialRuntime = lanService.getRuntimeState();
        if (process.env.DMS_INSTALLATION_MODE === 'HOST' && !initialRuntime.maintenanceMode) {
            return reply.status(409).send({ error: 'يجب تفعيل وضع صيانة HOST قبل استعادة النسخة الاحتياطية.' });
        }

        const userId = request.user?.userId ?? 0;
        let enabledTemporaryMaintenance = false;
        if (!initialRuntime.maintenanceMode && userId > 0) {
            lanService.setMaintenanceMode(true, 'استعادة نسخة احتياطية لقاعدة البيانات', userId);
            enabledTemporaryMaintenance = true;
        }

        try {
            await backupService.restoreBackup(filename);
        } catch (error: any) {
            if (error?.code !== 'RESTORE_ROLLBACK_FAILED') {
                if (isRestartRequired() && hasRestartHandler()) {
                    // Rollback succeeded and DB connection was closed; restart API cleanly.
                    setTimeout(() => {
                        void triggerApiRestart();
                    }, 150).unref();
                } else if (enabledTemporaryMaintenance && db.open) {
                    try {
                        lanService.setMaintenanceMode(false, null, userId);
                    } catch {
                        // Best effort cleanup if DB is still open
                    }
                }
            }
            throw error;
        }

        if (hasRestartHandler()) {
            setTimeout(() => {
                void triggerApiRestart();
            }, 150).unref();
        }

        return {
            success: true,
            restartRequired: true,
            message: 'Database restored. API is restarting.'
        };
    });

    fastify.delete('/admin/backups/:filename', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.BACKUP_DELETE), auditAction('Admin.BackupDelete')]
    }, async (request) => {
        const { filename } = request.params as { filename: string };
        await backupService.deleteBackup(filename, request.user?.userId ?? null);
        return { success: true };
    });

    fastify.get('/admin/backups/config', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.BACKUP_VIEW)]
    }, async () => {
        return backupService.getBackupConfig();
    });

    fastify.put('/admin/backups/config', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.BACKUP_CONFIGURE), auditAction('Admin.BackupConfigUpdate')]
    }, async (request) => {
        const { backupPath } = backupConfigSchema.parse(request.body);
        backupService.updateBackupConfig(backupPath, request.user?.userId ?? null);
        return { success: true };
    });
}
