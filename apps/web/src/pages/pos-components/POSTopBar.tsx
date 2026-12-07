import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Modal, StatusBadge, useConfirmDialog, useToast } from '@dms/ui';
import { useAuth } from '../../context/AuthContext';
import { useApi } from '../../hooks/useApi';
import { checkOrderEditResult } from '../../services/orderEditRecovery';
import { useAppConfig } from '../../context/AppConfigContext';
import { usePOS } from '../../context/POSContext';
import { PERMISSIONS } from '../../lib/permissions';
import { useConnectionStatus } from '../../services/connectionStatusService';
import {
    discardOutboxEntry,
    getUnifiedPendingCenterItems,
    resolveCurrentRuntimeScope,
    retryOutboxEntry,
    type UnifiedPendingBucket,
    type UnifiedPendingCenterItem
} from '../../services/outboxSyncService';
import type { PendingCenterScope } from '../../services/pendingFinancialOperationService';

interface POSTopBarProps {
    session: { id: string; branchId?: number; stationId?: string | null } | null;
    onLogout: () => void;
    onExit: () => void;
    showExit: boolean;
    onCloseSession: () => void;
    canCloseSession?: boolean;
    onOpenDrawerReport?: () => void;
}

type OperationBucketKey = UnifiedPendingBucket;

const OPERATION_TYPE_LABELS: Record<string, string> = {
    POS_ORDER: 'طلب نقطة بيع',
    POS_ADD_ITEMS: 'إضافة أصناف لطلب',
    POS_CASH_IN: 'إيداع نقدي',
    POS_CASH_OUT: 'سحب نقدي',
    POS_RETURN: 'مرتجع مبيعات',
    POS_TABLE_SETTLEMENT: 'تحصيل فاتورة طاولة',
    POS_DELIVERY_COLLECTION: 'تحصيل طلب توصيل',
    POS_DELIVERY_BULK_COLLECTION: 'تحصيل جماعي للطلبات المعلقة',
    POS_VOID: 'إلغاء طلب',
    POS_ORDER_EDIT: 'تعديل طلب',
    INVENTORY_ADJUST: 'تسوية مخزون',
    INVENTORY_TRANSFER: 'تحويل مخزون'
};

export const POSTopBar: React.FC<POSTopBarProps> = ({
    session,
    onLogout,
    onExit,
    showExit,
    onCloseSession,
    canCloseSession = false,
    onOpenDrawerReport
}) => {
    const { t } = useTranslation();
    const toast = useToast();
    const { confirm, confirmationDialog } = useConfirmDialog();
    const api = useApi();
    const { user, hasPermission } = useAuth();
    const { apiUrl, runtimeConfig, isLoading: configLoading } = useAppConfig();
    const { pendingSyncCount, needsAttentionCount, retryFailedSync } = usePOS();
    const connectionSnapshot = useConnectionStatus(apiUrl, runtimeConfig.serverInstallationId, !configLoading && Boolean(apiUrl));
    const [time, setTime] = useState(new Date());
    const [showOutboxModal, setShowOutboxModal] = useState(false);
    const [pendingItems, setPendingItems] = useState<UnifiedPendingCenterItem[]>([]);
    const [storageError, setStorageError] = useState<string | null>(null);
    const [busyItemId, setBusyItemId] = useState<string | null>(null);
    const loadGenerationRef = useRef(0);

    const isAdmin = user?.role === 'ADMIN';
    // Viewing other users' records follows the view permission; acting on them stays administrative.
    const canViewBranchOps = hasPermission(PERMISSIONS.POS_SESSION_VIEW_ALL) || isAdmin;
    const scopeKey = `${apiUrl}|${runtimeConfig.serverInstallationId || ''}|${user?.id ?? ''}|${session?.branchId ?? user?.branch_id ?? ''}|${session?.id ?? ''}|${canViewBranchOps ? '1' : '0'}`;

    const loadPendingCenter = useCallback(async () => {
        const generation = loadGenerationRef.current + 1;
        loadGenerationRef.current = generation;

        if (!user?.id || !apiUrl) {
            setPendingItems([]);
            setStorageError(null);
            return;
        }

        try {
            const runtimeScope = await resolveCurrentRuntimeScope(apiUrl, false);
            if (loadGenerationRef.current !== generation) return;

            const branchId = Number(runtimeScope?.branchId ?? session?.branchId ?? user.branch_id ?? 0);
            const installationId = runtimeScope?.installationId || runtimeConfig.serverInstallationId || '';
            const databaseEpoch = runtimeScope?.databaseEpoch || '';

            if (!installationId || !databaseEpoch || databaseEpoch === 'unknown' || branchId <= 0) {
                // An unverified scope is not the same as having nothing pending.
                setPendingItems([]);
                setStorageError('تعذر التحقق من العمليات المحلية.');
                return;
            }

            const scope: PendingCenterScope = {
                installationId,
                databaseEpoch,
                userId: Number(user.id),
                branchId,
                stationId: runtimeScope?.stationId || session?.stationId || undefined,
                sessionId: runtimeScope?.sessionId ?? session?.id ?? null
            };

            const unified = await getUnifiedPendingCenterItems(scope, {
                includeBranchOperations: canViewBranchOps
            });
            if (loadGenerationRef.current !== generation) return;
            setPendingItems(unified);
            setStorageError(null);
        } catch (err: any) {
            if (loadGenerationRef.current !== generation) return;
            setPendingItems([]);
            setStorageError(err?.message || 'تعذر قراءة سجل العمليات المحلية من المتصفح.');
        }
    }, [apiUrl, canViewBranchOps, runtimeConfig.serverInstallationId, session?.branchId, session?.id, session?.stationId, user?.branch_id, user?.id]);

    useEffect(() => {
        loadGenerationRef.current += 1;
        setPendingItems([]);
        setStorageError(null);
        void loadPendingCenter();
    }, [scopeKey, loadPendingCenter]);

    useEffect(() => {
        void loadPendingCenter();
    }, [loadPendingCenter, pendingSyncCount, needsAttentionCount]);

    useEffect(() => {
        if (showOutboxModal) {
            void loadPendingCenter();
        }
    }, [showOutboxModal, loadPendingCenter]);

    useEffect(() => {
        const timer = setInterval(() => setTime(new Date()), 10000);
        return () => clearInterval(timer);
    }, []);

    const isOnline = connectionSnapshot.state === 'CONNECTED';
    const totalPendingCount = pendingItems.length;
    const hasCriticalAttention = Boolean(storageError)
        || pendingItems.some(item => item.bucket === 'needsReview' || item.bucket === 'uncertain' || item.bucket === 'restoreBlocked');

    const groupedOperations = useMemo(() => {
        const buckets: Record<OperationBucketKey, UnifiedPendingCenterItem[]> = {
            savedLocally: [],
            syncing: [],
            needsApproval: [],
            uncertain: [],
            needsReview: [],
            restoreBlocked: []
        };

        for (const item of pendingItems) {
            buckets[item.bucket].push(item);
        }

        return buckets;
    }, [pendingItems]);

    const bucketDefinitions: Array<{
        key: OperationBucketKey;
        title: string;
        variant: 'info' | 'warning' | 'danger' | 'success';
    }> = [
        { key: 'savedLocally', title: t('pos.pendingCenter.savedLocally', 'محفوظة محليًا'), variant: 'info' },
        { key: 'syncing', title: t('pos.pendingCenter.syncing', 'قيد المزامنة'), variant: 'info' },
        { key: 'needsApproval', title: t('pos.pendingCenter.needsApproval', 'تحتاج موافقة'), variant: 'warning' },
        { key: 'uncertain', title: t('pos.pendingCenter.uncertain', 'غير محسومة'), variant: 'warning' },
        { key: 'needsReview', title: t('pos.pendingCenter.needsReview', 'تحتاج مراجعة'), variant: 'danger' },
        { key: 'restoreBlocked', title: t('pos.pendingCenter.restoreBlocked', 'محجوبة بسبب استعادة البيانات'), variant: 'danger' }
    ];

    const connectionLabel = connectionSnapshot.state === 'CONNECTED'
        ? t('nav.topbar.apiOnline', 'Online')
        : connectionSnapshot.state === 'RECONNECTING'
            ? t('pos.connectionChecking')
            : connectionSnapshot.state === 'MAINTENANCE'
                ? t('network.maintenanceMode', 'صيانة')
                : t('nav.topbar.apiOffline', 'Offline');

    return (
        <div className="pos-topbar">
            <div className="pos-topbar__left">
                <div className="pos-topbar__brand">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                        <path d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
                        <polyline points="9 22 9 12 15 12 15 22" />
                    </svg>
                    {t('pos.title')}
                </div>
                {session && (
                    <>
                        <div className="pos-topbar__divider" />
                        <div className="pos-topbar__session-info">
                            <span className="label">{t('pos.sessionShort', 'Session')}</span>
                            <span className="value"><bdi dir="ltr">#{session.id.slice(0, 8)}</bdi></span>
                        </div>
                    </>
                )}
                <div className="pos-topbar__divider" />
                <div className="pos-topbar__session-info">
                    <span className="label">{user?.username}</span>
                    <span className="pos-topbar__divider" />
                    <span className="value">
                        {user?.branch_id
                            ? t('pos.branchNumber', { id: user.branch_id })
                            : t('pos.allBranches')}
                    </span>
                </div>
            </div>

            <div className="pos-topbar__right">
                <div
                    className={`pos-topbar__server-status ${!isOnline ? 'pos-topbar__server-status--offline' : ''}`}
                    role="status"
                >
                    <span className={`pos-topbar__server-dot ${!isOnline ? 'pos-topbar__server-dot--offline' : ''}`} />
                    {connectionLabel}
                </div>
                {(totalPendingCount > 0 || storageError) && (
                    <button
                        type="button"
                        className={`pos-topbar__sync-status ${hasCriticalAttention ? 'pos-topbar__sync-status--attention' : ''}`}
                        title={t('pos.pendingSync', { count: totalPendingCount })}
                        aria-label={t('pos.retryPendingSync', { count: totalPendingCount })}
                        onClick={() => setShowOutboxModal(true)}
                    >
                        <span className="pos-topbar__sync-icon">↻</span>
                        <span><bdi dir="ltr">{storageError ? '؟' : totalPendingCount}</bdi></span>
                    </button>
                )}
                <div className="pos-topbar__time">
                    <bdi dir="ltr">{time.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}</bdi>
                </div>
                {showExit && (
                    <button type="button" className="pos-topbar__btn" onClick={onExit}>
                        {t('pos.exitPos', 'Exit')}
                    </button>
                )}
                <button type="button" className="pos-topbar__btn" onClick={onLogout}>
                    {t('nav.topbar.signOut', 'Sign Out')}
                </button>
                {session && onOpenDrawerReport && (
                    <button
                        type="button"
                        className="pos-topbar__btn pos-topbar__btn--info"
                        onClick={onOpenDrawerReport}
                        title="تقرير الصندوق والوردية الكامل"
                    >
                        📊 تقرير الصندوق
                    </button>
                )}
                {session && canCloseSession && (
                    <button type="button" className="pos-topbar__btn pos-topbar__btn--danger" onClick={onCloseSession}>
                        {t('pos.closeSession', 'Close')}
                    </button>
                )}
            </div>
            <Modal
                isOpen={showOutboxModal}
                onClose={() => setShowOutboxModal(false)}
                title={t('pos.outboxQueueTitle', 'مركز العمليات المعلقة والمزامنة')}
                size="lg"
                footer={(
                    <>
                        <Button type="button" variant="ghost" onClick={() => setShowOutboxModal(false)}>
                            {t('common.close', 'إغلاق')}
                        </Button>
                        <Button
                            type="button"
                            variant="primary"
                            onClick={async () => {
                                await retryFailedSync();
                                await loadPendingCenter();
                            }}
                        >
                            {t('pos.retrySyncNow', 'مزامنة الآن')}
                        </Button>
                    </>
                )}
            >
                <div className="pos-pending-center">
                    {storageError ? (
                        <div className="pos-pending-center__error" role="alert">
                            <strong>تعذر التحقق من العمليات المعلقة:</strong> {storageError}
                        </div>
                    ) : totalPendingCount === 0 ? (
                        <p>{t('pos.outboxEmpty', 'لا توجد طلبات بانتظار المزامنة.')}</p>
                    ) : (
                        bucketDefinitions.map((bucket) => {
                            const items = groupedOperations[bucket.key];
                            if (items.length === 0) return null;
                            return (
                                <section key={bucket.key} className="pos-pending-center__group">
                                    <header className="pos-pending-center__group-header">
                                        <h4>{bucket.title}</h4>
                                        <StatusBadge variant={bucket.variant} size="sm">
                                            {items.length}
                                        </StatusBadge>
                                    </header>
                                    <div className="pos-pending-center__list">
                                        {items.map((item) => {
                                            const entry = item.outboxEntry;
                                            const op = item.financialOp;
                                            const operationType = op?.operationType || item.blockedSummary?.operationType;
                                            const titleLabel = operationType
                                                ? (OPERATION_TYPE_LABELS[operationType] || operationType)
                                                : t('pos.pendingCenter.offlineOrder', 'طلب محلي');
                                            const timestamp = op?.updatedAt || op?.createdAt || entry?.createdAt || item.blockedSummary?.createdAt || new Date().toISOString();
                                            const rawAmount = typeof op?.payload?.amount === 'number'
                                                ? op.payload.amount
                                                : undefined;
                                            const errorText = entry?.error || (
                                                op?.errorCode === 'DATABASE_EPOCH_MISMATCH'
                                                    ? t('pos.pendingCenter.epochMismatchHint', 'تغيرت نسخة قاعدة البيانات — راجع العملية قبل أي إعادة تنفيذ')
                                                    : (op?.errorCode || entry?.errorCode)
                                            );
                                            const isBusy = busyItemId === item.compositeKey;

                                            return (
                                                <div key={item.compositeKey} className="pos-pending-center__item">
                                                    <div className="pos-pending-center__item-main">
                                                        <strong>
                                                            <bdi dir="ltr">#{item.operationId.slice(0, 8)}</bdi> — {titleLabel}
                                                        </strong>
                                                        <span className="pos-pending-center__meta">
                                                            <bdi dir="ltr">{new Date(timestamp).toLocaleString()}</bdi>
                                                            {rawAmount !== undefined && (
                                                                <>
                                                                    {' · '}
                                                                    <bdi dir="ltr">{rawAmount}</bdi>
                                                                </>
                                                            )}
                                                        </span>
                                                        {errorText && <div className="pos-pending-center__error">{errorText}</div>}
                                                        {!item.retryAllowed && item.retryBlockedReason && (
                                                            <div className="pos-pending-center__meta">{item.retryBlockedReason}</div>
                                                        )}
                                                    </div>
                                                    <div className="pos-pending-center__actions">
                                                        {entry && item.retryAllowed && (
                                                            <Button
                                                                type="button"
                                                                size="sm"
                                                                variant="secondary"
                                                                isLoading={isBusy}
                                                                disabled={Boolean(busyItemId)}
                                                                onClick={async () => {
                                                                    setBusyItemId(item.compositeKey);
                                                                    try {
                                                                        await retryOutboxEntry(entry.id, { isAdmin });
                                                                        await loadPendingCenter();
                                                                    } catch (err: any) {
                                                                        toast.error(err?.message || 'تعذر إعادة إرسال العملية.');
                                                                    } finally {
                                                                        setBusyItemId(null);
                                                                    }
                                                                }}
                                                            >
                                                                {t('common.retry', 'إعادة')}
                                                            </Button>
                                                        )}
                                                        {entry && item.discardAllowed && (
                                                            <Button
                                                                type="button"
                                                                size="sm"
                                                                variant="danger"
                                                                isLoading={isBusy}
                                                                disabled={Boolean(busyItemId)}
                                                                onClick={async () => {
                                                                    const approved = await confirm({
                                                                        title: 'تأكيد إغلاق العملية',
                                                                        message: item.discardReason || 'سيتم إغلاق هذا السجل من قائمة الانتظار مع تسجيل أثر التدقيق.',
                                                                        confirmLabel: 'تأكيد الإغلاق',
                                                                        cancelLabel: 'إلغاء'
                                                                    });
                                                                    if (!approved) return;
                                                                    setBusyItemId(item.compositeKey);
                                                                    try {
                                                                        await discardOutboxEntry(entry.id, undefined, { isAdmin });
                                                                        await loadPendingCenter();
                                                                    } catch (err: any) {
                                                                        toast.error(err?.message || 'تعذر إغلاق العملية.');
                                                                    } finally {
                                                                        setBusyItemId(null);
                                                                    }
                                                                }}
                                                            >
                                                                {t('common.delete', 'إغلاق')}
                                                            </Button>
                                                        )}
                                                        {!entry && op?.operationType === 'POS_ORDER_EDIT' && op.status === 'UNCERTAIN' && (
                                                            <Button
                                                                type="button"
                                                                size="sm"
                                                                variant="secondary"
                                                                isLoading={isBusy}
                                                                disabled={Boolean(busyItemId)}
                                                                onClick={async () => {
                                                                    setBusyItemId(item.compositeKey);
                                                                    try {
                                                                        const outcome = await checkOrderEditResult(api, op.operationId);
                                                                        if (outcome.outcome === 'COMMITTED') {
                                                                            toast.success(`تم تعديل الطلب. الطلب الجديد: ${outcome.result?.replacementOrderNumber || outcome.result?.orderNumber || ''}`);
                                                                        } else if (outcome.outcome === 'REJECTED') {
                                                                            toast.error('رفض الخادم التعديل؛ لم يتغير الطلب.');
                                                                        } else {
                                                                            toast.info('لم يؤكد الخادم النتيجة بعد. تبقى العملية محفوظة.');
                                                                        }
                                                                        await loadPendingCenter();
                                                                    } finally {
                                                                        setBusyItemId(null);
                                                                    }
                                                                }}
                                                            >
                                                                التحقق من نتيجة التعديل
                                                            </Button>
                                                        )}
                                                        {!entry && !(op?.operationType === 'POS_ORDER_EDIT' && op.status === 'UNCERTAIN') && (
                                                            <StatusBadge variant={bucket.variant} size="sm">
                                                                {bucket.title}
                                                            </StatusBadge>
                                                        )}
                                                    </div>
                                                </div>
                                            );
                                        })}
                                    </div>
                                </section>
                            );
                        })
                    )}
                </div>
            </Modal>
            {confirmationDialog}
        </div>
    );
};
