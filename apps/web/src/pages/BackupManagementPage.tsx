import React, { useState, useEffect, useCallback } from 'react';
import { parseServerDate } from '../lib/serverDate';
import { 
    Button, Card, CardContent, CardHeader, CardTitle, 
    Input, PageHeader, StatusBadge, Table, useToast, useConfirmDialog, Column
} from '@dms/ui';
import { useApi } from '../hooks/useApi';
import { useTranslation } from 'react-i18next';
import { BackButton } from '../components/BackButton';
import PermissionGate from '../components/PermissionGate';
import { PERMISSIONS } from '../lib/permissions';

interface BackupInfo {
    id: string;
    filename: string;
    size: number;
    createdAt: string;
    sha256?: string;
    verified?: boolean;
}

const BackupManagementPage: React.FC = () => {
    const { t } = useTranslation();
    const api = useApi();
    const toast = useToast();
    const { confirm, confirmationDialog } = useConfirmDialog();
    const [backups, setBackups] = useState<BackupInfo[]>([]);
    const [loading, setLoading] = useState(true);
    const [isCreating, setIsCreating] = useState(false);
    const [busyFilename, setBusyFilename] = useState<string | null>(null);
    const [backupConfig, setBackupConfig] = useState({ backupPath: '' });
    const [isConfigLoading, setIsConfigLoading] = useState(true);

    const loadBackups = useCallback(async () => {
        setLoading(true);
        try {
            const data = await api<{ items: BackupInfo[] }>('/admin/backups');
            const itemsWithId = (data.items || []).map(item => ({ ...item, id: item.filename }));
            setBackups(itemsWithId);
        } catch (err: any) {
            toast.error(err?.message || t('errors.backups.loadFailed', 'Failed to load backups'));
        } finally {
            setLoading(false);
        }
    }, [api, t, toast]);

    const loadConfig = useCallback(async () => {
        setIsConfigLoading(true);
        try {
            const data = await api<{ backupPath: string }>('/admin/backups/config');
            setBackupConfig(data);
        } catch (err: any) {
            console.error('Failed to load backup config', err);
        } finally {
            setIsConfigLoading(false);
        }
    }, [api]);

    useEffect(() => {
        loadBackups();
        loadConfig();
    }, [loadBackups, loadConfig]);

    const handleCreateBackup = async () => {
        if (isCreating || busyFilename) return;
        setIsCreating(true);
        try {
            await api('/admin/backups', { method: 'POST' });
            toast.success(t('toast.backups.created', 'Backup created successfully'));
            loadBackups();
        } catch (err: any) {
            toast.error(err.message || t('errors.backups.createFailed', 'Failed to create backup'));
        } finally {
            setIsCreating(false);
        }
    };

    const handleRestore = async (row: BackupInfo) => {
        if (busyFilename || isCreating) return;
        const confirmed = await confirm({
            title: t('common.restore', 'استعادة نسخة احتياطية'),
            message: t(
                'settings.backups.confirmRestoreDetailed',
                'تحذير حرج: ستستبدل الاستعادة قاعدة البيانات الحالية بالكامل، وستُنهي الجلسات المفتوحة وتستلزم إعادة تشغيل النظام وإعادة تسجيل الدخول.'
            ),
            confirmLabel: t('common.restore', 'تأكيد الاستعادة'),
            cancelLabel: t('common.cancel'),
            destructive: true,
            critical: true,
            details: [
                { label: t('settings.backups.filename', 'الملف'), value: row.filename },
                {
                    label: t('settings.backups.verification', 'التحقق'),
                    value: row.verified ? 'SHA-256 مؤكد' : 'غير مؤكد — راجع قبل المتابعة',
                    tone: row.verified ? 'success' : 'danger'
                }
            ]
        });
        if (!confirmed) return;

        setBusyFilename(row.filename);
        try {
            await api('/admin/backups/restore', {
                method: 'POST',
                body: JSON.stringify({ filename: row.filename })
            });
            if (window.electronAPI?.restartApp) {
                toast.success(t('toast.backups.restoredRestarting', 'Backup restored. The application is restarting now.'));
                await window.electronAPI.restartApp();
            } else {
                toast.success(t('toast.backups.restored', 'Backup restored. Please restart the application and sign in again.'));
            }
        } catch (err: any) {
            toast.error(err.message || t('errors.backups.restoreFailed', 'Failed to restore backup'));
        } finally {
            setBusyFilename(null);
        }
    };

    const handleDelete = async (filename: string) => {
        if (busyFilename || isCreating) return;
        if (!await confirm({
            title: t('common.delete', 'Delete'),
            message: t('common.confirmDelete', 'Are you sure you want to delete this backup?'),
            confirmLabel: t('common.delete', 'Delete'),
            cancelLabel: t('common.cancel'),
            destructive: true,
            critical: true
        })) {
            return;
        }

        setBusyFilename(filename);
        try {
            await api(`/admin/backups/${encodeURIComponent(filename)}`, { method: 'DELETE' });
            toast.success(t('toast.backups.deleted', 'Backup deleted'));
            loadBackups();
        } catch (err: any) {
            toast.error(err.message || t('errors.backups.deleteFailed', 'Failed to delete backup'));
        } finally {
            setBusyFilename(null);
        }
    };

    const handleSaveConfig = async () => {
        try {
            await api('/admin/backups/config', {
                method: 'PUT',
                body: JSON.stringify(backupConfig)
            });
            toast.success(t('toast.backups.configSaved', 'Backup path updated'));
            loadBackups();
        } catch (err: any) {
            toast.error(err.message || t('errors.backups.configSaveFailed', 'Failed to save configuration'));
        }
    };

    const formatSize = (bytes: number) => {
        if (bytes === 0) return '0 B';
        const k = 1024;
        const sizes = ['B', 'KB', 'MB', 'GB'];
        const i = Math.floor(Math.log(bytes) / Math.log(k));
        return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
    };

    const columns: Column<BackupInfo>[] = [
        {
            header: t('settings.backups.filename', 'Filename'),
            accessorKey: 'filename',
            cell: (row) => <bdi dir="ltr">{row.filename}</bdi>
        },
        {
            header: t('settings.backups.date', 'Date'),
            accessorKey: 'createdAt',
            cell: (row) => <bdi dir="ltr">{parseServerDate(row.createdAt).toLocaleString()}</bdi>
        },
        {
            header: t('settings.backups.size', 'Size'),
            accessorKey: 'size',
            cell: (row) => <bdi dir="ltr">{formatSize(row.size)}</bdi>
        },
        {
            header: t('settings.backups.verification', 'التحقق والـ SHA-256'),
            accessorKey: 'verified',
            cell: (row) => (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                    <StatusBadge variant={row.verified ? 'success' : 'warning'} size="sm">
                        {row.verified ? t('settings.backups.verified', 'متحقق منه') : t('settings.backups.unverified', 'غير متحقق')}
                    </StatusBadge>
                    {row.sha256 && (
                        <code style={{ fontSize: '11px', color: 'var(--text-secondary)' }}>
                            <bdi dir="ltr">{row.sha256.slice(0, 14)}…</bdi>
                        </code>
                    )}
                </div>
            )
        },
        {
            header: t('common.actions'),
            cell: (row) => (
                <div style={{ display: 'flex', gap: '8px', justifyContent: 'flex-end' }}>
                    <PermissionGate perm={PERMISSIONS.BACKUP_RESTORE}>
                        <Button
                            variant="secondary"
                            size="sm"
                            disabled={Boolean(busyFilename) || isCreating}
                            isLoading={busyFilename === row.filename}
                            onClick={() => handleRestore(row)}
                        >
                            🔄 {t('common.restore', 'Restore')}
                        </Button>
                    </PermissionGate>
                    <PermissionGate perm={PERMISSIONS.BACKUP_DELETE}>
                        <Button
                            variant="danger"
                            size="sm"
                            disabled={Boolean(busyFilename) || isCreating}
                            onClick={() => handleDelete(row.filename)}
                        >
                            🗑️ {t('common.delete', 'Delete')}
                        </Button>
                    </PermissionGate>
                </div>
            )
        }
    ];

    return (
        <div style={{ padding: '24px', maxWidth: '1200px', margin: '0 auto' }}>
            {confirmationDialog}
            <PageHeader
                title={t('settings.backups.title', 'Backup Management')}
                subtitle={t('settings.backups.subtitle', 'Create and manage database backups')}
                backButton={<BackButton />}
                actions={
                    <PermissionGate perm={PERMISSIONS.BACKUP_CREATE}>
                        <Button variant="primary" onClick={handleCreateBackup} isLoading={isCreating} disabled={Boolean(busyFilename)}>
                            💾 {t('settings.backups.create', 'Take Backup Now')}
                        </Button>
                    </PermissionGate>
                }
            />

            <div style={{ display: 'flex', flexDirection: 'column', gap: '24px', marginTop: '24px' }}>
                <PermissionGate perm={PERMISSIONS.BACKUP_CONFIGURE}>
                    <Card>
                        <CardHeader>
                            <CardTitle>{t('settings.backups.config', 'Configuration')}</CardTitle>
                        </CardHeader>
                        <CardContent>
                            <div style={{ display: 'flex', gap: '12px', alignItems: 'flex-end', flexWrap: 'wrap' }}>
                                <div style={{ flex: 1, minWidth: '240px' }}>
                                    <Input
                                        label={t('settings.backups.path', 'Backup Storage Path')}
                                        value={backupConfig.backupPath}
                                        onChange={(e) => setBackupConfig({ backupPath: e.target.value })}
                                        disabled={isConfigLoading}
                                        dir="ltr"
                                    />
                                </div>
                                <Button variant="secondary" onClick={handleSaveConfig} disabled={isConfigLoading}>
                                    {t('common.save', 'Save Path')}
                                </Button>
                            </div>
                            <p style={{ fontSize: '12px', color: 'var(--text-secondary)', marginTop: '8px' }}>
                                {t('settings.backups.pathHint', 'Backups will be stored in this directory. Make sure the application has write permissions.')}
                            </p>
                        </CardContent>
                    </Card>
                </PermissionGate>

                <Card>
                    <CardHeader>
                        <CardTitle>{t('settings.backups.history', 'Backup History')}</CardTitle>
                    </CardHeader>
                    <CardContent>
                        <Table<BackupInfo>
                            data={backups}
                            columns={columns as any}
                            isLoading={loading}
                            emptyMessage={t('settings.backups.empty', 'لا توجد نسخ احتياطية محفوظة بعد.')}
                        />
                    </CardContent>
                </Card>
            </div>
        </div>
    );
};

export default BackupManagementPage;
