import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Button, Card, CardContent, CardHeader, CardTitle, Modal, PageHeader, Select, StatusBadge, Table, useToast, useConfirmDialog, Column } from '@dms/ui';
import { BackButton } from '../components/BackButton';
import PermissionGate from '../components/PermissionGate';
import { useApi } from '../hooks/useApi';
import { PERMISSIONS } from '../lib/permissions';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router-dom';
import { PrintJob } from '../types/printing';
import '../styles/PrinterJobsPage.css';

const STATUS_OPTIONS = ['PENDING', 'LOCKED', 'PRINTING', 'SUCCESS', 'UNKNOWN_OUTCOME', 'FAILED', 'CANCELLED'];
const TYPE_OPTIONS = ['KOT', 'RECEIPT', 'REPORT'];

const PrinterJobsPage: React.FC = () => {
    const api = useApi();
    const toast = useToast();
    const { t, i18n } = useTranslation();
    const [searchParams, setSearchParams] = useSearchParams();
    const locale = i18n.language === 'ar' ? 'ar' : 'en-US';
    const [jobs, setJobs] = useState<PrintJob[]>([]);
    const [status, setStatus] = useState(() => {
        const requested = searchParams.get('status') || '';
        return STATUS_OPTIONS.includes(requested) ? requested : '';
    });
    const [type, setType] = useState(() => {
        const requested = searchParams.get('type') || '';
        return TYPE_OPTIONS.includes(requested) ? requested : '';
    });
    const [isLoading, setIsLoading] = useState(true);
    const [error, setError] = useState('');
    const { confirm, confirmationDialog } = useConfirmDialog();
    const [historyJob, setHistoryJob] = useState<PrintJob | null>(null);
    const [historyItems, setHistoryItems] = useState<Array<{ id: number; device_key?: string | null; outcome: string; error_message?: string | null; created_at?: string | null }>>([]);
    const [historyLoading, setHistoryLoading] = useState(false);

    const statusLabels = useMemo(() => ({
        PENDING: t('settings.printing.jobs.status.pending'),
        LOCKED: t('settings.printing.jobs.status.locked'),
        PRINTING: t('settings.printing.jobs.status.printing'),
        // SUCCESS only means the Windows spooler accepted the job, not that paper came out.
        SUCCESS: t('settings.printing.jobs.status.dispatched', 'أُرسلت بياناتها للطابعة'),
        DISPATCHED: t('settings.printing.jobs.status.dispatched', 'أُرسلت بياناتها للطابعة'),
        DISPATCHED_TO_SPOOLER: t('settings.printing.jobs.status.dispatchedSpooler', 'قُبلت في مخزن طباعة Windows'),
        CONFIRMED: t('settings.printing.jobs.status.confirmed', 'تم تأكيد التنفيذ'),
        UNKNOWN_OUTCOME: t('settings.printing.jobs.status.unknownOutcome', 'النتيجة غير محسومة'),
        FAILED: t('settings.printing.jobs.status.failed'),
        CANCELLED: t('settings.printing.jobs.status.cancelled')
    }), [t]);

    const typeLabels = useMemo(() => ({
        KOT: t('settings.printing.jobs.types.kot'),
        RECEIPT: t('settings.printing.jobs.types.receipt'),
        REPORT: t('settings.printing.jobs.types.report')
    }), [t]);

    const formatDateTime = useCallback((value?: string | null) => {
        if (!value) return t('common.placeholder');
        const date = new Date(value);
        if (Number.isNaN(date.getTime())) return value;
        return new Intl.DateTimeFormat(locale, {
            month: 'short',
            day: 'numeric',
            hour: 'numeric',
            minute: '2-digit'
        }).format(date);
    }, [locale, t]);
    const loadJobs = useCallback(async () => {
        setIsLoading(true);
        setError('');
        try {
            const params = new URLSearchParams();
            if (status) params.set('status', status);
            if (type) params.set('type', type);
            const data = await api<{ items: PrintJob[] }>(`/printing/jobs?${params.toString()}`);
            setJobs(data.items || []);
        } catch (err: any) {
            setError(err?.message || t('errors.printJobs.loadFailed'));
        } finally {
            setIsLoading(false);
        }
    }, [api, status, type, t]);

    useEffect(() => {
        loadJobs();
    }, [loadJobs]);

    useEffect(() => {
        const next = new URLSearchParams(searchParams);
        if (status) next.set('status', status); else next.delete('status');
        if (type) next.set('type', type); else next.delete('type');
        if (next.toString() !== searchParams.toString()) {
            setSearchParams(next, { replace: true });
        }
    }, [searchParams, setSearchParams, status, type]);

    const handleRetry = async (jobId: string, reason?: string) => {
        try {
            await api(`/printing/jobs/${jobId}/retry`, { method: 'POST', body: JSON.stringify(reason ? { reason } : {}) });
            toast.success(t('toast.printJobs.retryQueued'));
            loadJobs();
        } catch (err: any) {
            toast.error(err?.message || t('errors.printJobs.retryFailed'));
        }
    };

    // A job that reached the Windows spooler may already be on paper: confirm
    // with the cashier before any reprint instead of claiming impossibility.
    const handleRetryWithConfirm = async (job: PrintJob) => {
        const outcome = (job as any).outcome_status || job.status;
        const maybePrinted = job.status === 'PRINTING'
            || job.status === 'UNKNOWN_OUTCOME'
            || outcome === 'UNKNOWN_OUTCOME'
            || outcome === 'DISPATCHED'
            || outcome === 'DISPATCHED_TO_SPOOLER'
            || Boolean((job as any).spooler_accepted_at);
        if (maybePrinted) {
            const confirmed = await confirm({
                message: t(
                    'settings.printing.jobs.confirmReprint',
                    'قد تكون هذه الورقة خرجت فعلاً من الطابعة. تحقق من الورق أولاً — هل تريد إعادة الطباعة؟'
                ),
                confirmLabel: t('settings.printing.jobs.actions.reprint', 'إعادة الطباعة'),
                cancelLabel: t('common.cancel'),
                destructive: true,
                critical: true
            });
            if (!confirmed) return;
        }
        await handleRetry(job.id, maybePrinted ? 'Manual reprint after paper check confirmation' : undefined);
    };

    const openHistory = async (job: PrintJob) => {
        setHistoryJob(job);
        setHistoryItems([]);
        setHistoryLoading(true);
        try {
            const data = await api<{ items: Array<{ id: number; device_key?: string | null; outcome: string; error_message?: string | null; created_at?: string | null }> }>(`/printing/jobs/${job.id}/attempts`);
            setHistoryItems(data.items || []);
        } catch (err: any) {
            toast.error(err?.message || t('errors.printJobs.loadFailed'));
            setHistoryJob(null);
        } finally {
            setHistoryLoading(false);
        }
    };

    const handleProcessQueue = async () => {
        try {
            await api('/printing/process-queue', { method: 'POST' });
            toast.success(t('toast.printJobs.processingStarted'));
            loadJobs();
        } catch (err: any) {
            toast.error(err?.message || t('errors.printJobs.processFailed'));
        }
    };

    const summary = useMemo(() => {
        const queued = jobs.filter(job => job.status === 'PENDING' || job.status === 'LOCKED' || job.status === 'PRINTING').length;
        const failed = jobs.filter(job => job.status === 'FAILED').length;
        const completed = jobs.filter(job => job.status === 'SUCCESS').length;
        return { queued, failed, completed };
    }, [jobs]);

    const columns: Column<PrintJob>[] = useMemo(
        () => [
            {
                header: t('settings.printing.jobs.table.time'),
                accessorKey: 'created_at',
                cell: (row: PrintJob) => formatDateTime(row.created_at)
            },
            {
                header: t('settings.printing.jobs.table.type'),
                accessorKey: 'type',
                cell: (row: PrintJob) => typeLabels[row.type as keyof typeof typeLabels] || row.type
            },
            {
                header: t('settings.printing.jobs.table.printer'),
                accessorKey: 'printer_name',
                cell: (row: PrintJob) => row.printer_name || `#${row.printer_id}`
            },
            {
                header: t('settings.printing.jobs.table.status'),
                accessorKey: 'status',
                cell: (row: PrintJob) => (
                    <div>
                        <StatusBadge variant={row.status === 'FAILED' || row.status === 'CANCELLED' ? 'danger' : (row as any).outcome_status === 'CONFIRMED' || row.status === 'SUCCESS' ? 'success' : row.status === 'PENDING' || row.status === 'LOCKED' || row.status === 'PRINTING' ? 'info' : 'warning'} size="sm">
                            {statusLabels[((row as any).outcome_status && (row as any).outcome_status !== 'PENDING' ? (row as any).outcome_status : (row.status === 'SUCCESS' ? 'DISPATCHED' : row.status)) as keyof typeof statusLabels] || row.status}
                        </StatusBadge>
                        {(row.status === 'PRINTING' || row.status === 'UNKNOWN_OUTCOME' || (row as any).outcome_status === 'UNKNOWN_OUTCOME') && (
                            <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 2 }}>
                                {t('settings.printing.jobs.printingHint', 'قد تكون المهمة أُرسلت جزئياً أو وصلت إلى الطابعة — تحقق من الورق قبل إعادة الطباعة.')}
                            </div>
                        )}
                    </div>
                )
            },
            {
                header: t('settings.printing.jobs.table.attempts'),
                accessorKey: 'attempts',
                cell: (row: PrintJob) => row.attempts ?? row.retries ?? 0
            },
            {
                header: t('settings.printing.jobs.table.lastError'),
                accessorKey: 'error_message',
                cell: (row: PrintJob) => row.error_message || row.last_error || t('common.placeholder')
            },
            {
                header: t('common.actions'),
                accessorKey: 'id',
                cell: (row: PrintJob) => (
                    <div className="printer-jobs-page__actions">
                        {(row.status === 'FAILED' || row.status === 'PRINTING' || row.status === 'UNKNOWN_OUTCOME') && (
                            <PermissionGate
                                perm={PERMISSIONS.SET_MANAGE_PRINTERS}
                                tooltip={t('errors.printJobs.retryDenied')}
                            >
                                <Button variant="secondary" size="sm" onClick={() => handleRetryWithConfirm(row)}>
                                    {t('settings.printing.jobs.actions.retry')}
                                </Button>
                            </PermissionGate>
                        )}
                        <Button variant="ghost" size="sm" onClick={() => openHistory(row)}>
                            {t('settings.printing.jobs.actions.history', 'السجل')}
                        </Button>
                    </div>
                )
            }
        ],
        [formatDateTime, statusLabels, t, typeLabels]
    );

    return (
        <div className="printer-jobs-page">
            {confirmationDialog}
            <PageHeader
                title={t('settings.printing.jobs.title')}
                subtitle={t('settings.printing.jobs.subtitle')}
                backButton={<BackButton />}
                actions={(
                    <PermissionGate
                        perm={PERMISSIONS.SET_MANAGE_PRINTERS}
                        tooltip={t('errors.printJobs.processDenied')}
                    >
                        <Button variant="secondary" onClick={handleProcessQueue}>
                            {t('settings.printing.jobs.actions.processQueue')}
                        </Button>
                    </PermissionGate>
                )}
            />

            {error && <div className="printer-jobs-page__error">{error}</div>}
            {isLoading && <div className="printer-jobs-page__loading">{t('settings.printing.jobs.loading')}</div>}

            <div className="printer-jobs-page__filters">
                <Select label={t('settings.printing.jobs.filters.status')} value={status} onChange={(event) => setStatus(event.target.value)}>
                    <option value="">{t('settings.printing.jobs.filters.allStatuses')}</option>
                    {STATUS_OPTIONS.map((option) => (
                        <option key={option} value={option}>{statusLabels[option as keyof typeof statusLabels] || option}</option>
                    ))}
                </Select>
                <Select label={t('settings.printing.jobs.filters.type')} value={type} onChange={(event) => setType(event.target.value)}>
                    <option value="">{t('settings.printing.jobs.filters.allTypes')}</option>
                    {TYPE_OPTIONS.map((option) => (
                        <option key={option} value={option}>{typeLabels[option as keyof typeof typeLabels] || option}</option>
                    ))}
                </Select>
                <Button variant="ghost" onClick={loadJobs}>
                    {t('common.refresh')}
                </Button>
            </div>

            <div className="printer-jobs-page__summary">
                <Card>
                    <CardHeader>
                        <CardTitle>{t('settings.printing.jobs.summary.title')}</CardTitle>
                    </CardHeader>
                    <CardContent>
                        <div className="printer-jobs-page__summary-grid">
                            <div>
                                <div className="printer-jobs-page__summary-label">{t('settings.printing.jobs.summary.queued')}</div>
                                <div className="printer-jobs-page__summary-value">{summary.queued}</div>
                            </div>
                            <div>
                                <div className="printer-jobs-page__summary-label">{t('settings.printing.jobs.summary.failed')}</div>
                                <div className="printer-jobs-page__summary-value">{summary.failed}</div>
                            </div>
                            <div>
                                <div className="printer-jobs-page__summary-label">{t('settings.printing.jobs.summary.completed')}</div>
                                <div className="printer-jobs-page__summary-value">{summary.completed}</div>
                            </div>
                        </div>
                    </CardContent>
                </Card>
            </div>

            <Card>
                <CardHeader>
                    <CardTitle>{t('settings.printing.jobs.table.title')}</CardTitle>
                </CardHeader>
                <CardContent>
                    <Table
                        data={jobs}
                        columns={columns}
                        isLoading={isLoading}
                        loadingMessage={t('settings.printing.jobs.loading')}
                        emptyMessage={t('settings.printing.jobs.empty')}
                    />
                </CardContent>
            </Card>

            <Modal
                isOpen={Boolean(historyJob)}
                onClose={() => setHistoryJob(null)}
                title={t('settings.printing.jobs.history.title', 'سجل محاولات المهمة')}
                closeLabel={t('common.close')}
                footer={(
                    <div className="printer-jobs-page__modal-actions">
                        <Button variant="secondary" onClick={() => setHistoryJob(null)}>
                            {t('common.close')}
                        </Button>
                    </div>
                )}
            >
                {historyLoading ? (
                    <div>{t('settings.printing.jobs.loading')}</div>
                ) : historyItems.length === 0 ? (
                    <div>{t('settings.printing.jobs.history.empty', 'لا توجد محاولات مسجلة بعد.')}</div>
                ) : (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                        {historyItems.map(item => (
                            <div key={item.id} style={{ fontSize: 13, borderBottom: '1px solid var(--border-default)', paddingBottom: 6 }}>
                                <div><strong>{item.outcome}</strong> · {formatDateTime(item.created_at)}</div>
                                {item.device_key && <div style={{ fontSize: 12, color: 'var(--text-muted)' }} dir="ltr">{item.device_key}</div>}
                                {item.error_message && <div style={{ fontSize: 12 }}>{item.error_message}</div>}
                            </div>
                        ))}
                    </div>
                )}
            </Modal>
        </div>
    );
};

export default PrinterJobsPage;
