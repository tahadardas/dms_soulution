import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Modal, StatusBadge } from '@dms/ui';
import { useAuth } from '../../context/AuthContext';
import { useAppConfig } from '../../context/AppConfigContext';
import { usePOS } from '../../context/POSContext';
import { useConnectionStatus } from '../../services/connectionStatusService';
import { discardOutboxEntry, getOutboxEntries, retryOutboxEntry } from '../../services/outboxSyncService';
import type { OutboxEntry } from '../../services/outboxStore';
import {
    pendingFinancialOperationService,
    type PendingFinancialOperation
} from '../../services/pendingFinancialOperationService';

interface POSTopBarProps {
    session: { id: string } | null;
    onLogout: () => void;
    onExit: () => void;
    showExit: boolean;
    onCloseSession: () => void;
    canCloseSession?: boolean;
    onOpenDrawerReport?: () => void;
}

type OperationBucketKey = 'savedLocally' | 'syncing' | 'needsApproval' | 'uncertain' | 'needsReview';

const OPERATION_TYPE_LABELS: Record<string, string> = {
    POS_ORDER: 'طلب نقطة بيع',
    POS_ADD_ITEMS: 'إضافة أصناف لطلب',
    POS_CASH_IN: 'إيداع نقدي',
    POS_CASH_OUT: 'سحب نقدي',
    POS_RETURN: 'مرتجع مبيعات',
    POS_TABLE_SETTLEMENT: 'تحصيل فاتورة طاولة',
    POS_DELIVERY_COLLECTION: 'تحصيل طلب توصيل',
    POS_VOID: 'إلغاء طلب',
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
    const { user } = useAuth();
    const { apiUrl, runtimeConfig, isLoading: configLoading } = useAppConfig();
    const { pendingSyncCount, needsAttentionCount, retryFailedSync } = usePOS();
    const connectionSnapshot = useConnectionStatus(apiUrl, runtimeConfig.serverInstallationId, !configLoading && Boolean(apiUrl));
    const [time, setTime] = useState(new Date());
    const [showOutboxModal, setShowOutboxModal] = useState(false);
    const [outboxEntries, setOutboxEntries] = useState<OutboxEntry[]>([]);
    const [pendingOps, setPendingOps] = useState<PendingFinancialOperation[]>([]);

    const loadPendingCenter = useCallback(async () => {
        try {
            const [entries, unresolvedOps] = await Promise.all([
                getOutboxEntries(),
                pendingFinancialOperationService.listUnresolved()
            ]);
            setOutboxEntries(entries.filter(e => e.status !== 'synced'));
            setPendingOps(unresolvedOps);
        } catch {
            setOutboxEntries([]);
            setPendingOps([]);
        }
    }, []);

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
    const totalPendingCount = Math.max(pendingSyncCount + needsAttentionCount, outboxEntries.length) + pendingOps.length;
    const hasCriticalAttention = needsAttentionCount > 0
        || pendingOps.some(op => op.status === 'NEEDS_ATTENTION' || op.status === 'UNCERTAIN');

    const groupedOperations = useMemo(() => {
        const buckets: Record<OperationBucketKey, Array<
            | { kind: 'outbox'; entry: OutboxEntry }
            | { kind: 'financial'; op: PendingFinancialOperation }
        >> = {
            savedLocally: [],
            syncing: [],
            needsApproval: [],
            uncertain: [],
            needsReview: []
        };

        for (const entry of outboxEntries) {
            if (entry.status === 'needs-attention') {
                buckets.needsReview.push({ kind: 'outbox', entry });
            } else if (entry.status === 'syncing') {
                buckets.syncing.push({ kind: 'outbox', entry });
            } else {
                buckets.savedLocally.push({ kind: 'outbox', entry });
            }
        }

        for (const op of pendingOps) {
            if (op.status === 'NEEDS_ATTENTION') {
                buckets.needsReview.push({ kind: 'financial', op });
            } else if (op.requiresApproval || op.errorCode === 'MANAGER_APPROVAL_REQUIRED') {
                buckets.needsApproval.push({ kind: 'financial', op });
            } else if (op.status === 'UNCERTAIN') {
                buckets.uncertain.push({ kind: 'financial', op });
            } else if (op.status === 'SUBMITTING') {
                buckets.syncing.push({ kind: 'financial', op });
            } else {
                buckets.savedLocally.push({ kind: 'financial', op });
            }
        }

        return buckets;
    }, [outboxEntries, pendingOps]);

    const bucketDefinitions: Array<{
        key: OperationBucketKey;
        title: string;
        variant: 'info' | 'warning' | 'danger' | 'success';
    }> = [
        { key: 'savedLocally', title: t('pos.pendingCenter.savedLocally', 'محفوظة محليًا'), variant: 'info' },
        { key: 'syncing', title: t('pos.pendingCenter.syncing', 'قيد المزامنة'), variant: 'info' },
        { key: 'needsApproval', title: t('pos.pendingCenter.needsApproval', 'تحتاج موافقة'), variant: 'warning' },
        { key: 'uncertain', title: t('pos.pendingCenter.uncertain', 'غير محسومة'), variant: 'warning' },
        { key: 'needsReview', title: t('pos.pendingCenter.needsReview', 'تحتاج مراجعة'), variant: 'danger' }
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
                {totalPendingCount > 0 && (
                    <button
                        type="button"
                        className={`pos-topbar__sync-status ${hasCriticalAttention ? 'pos-topbar__sync-status--attention' : ''}`}
                        title={t('pos.pendingSync', { count: totalPendingCount })}
                        aria-label={t('pos.retryPendingSync', { count: totalPendingCount })}
                        onClick={() => setShowOutboxModal(true)}
                    >
                        <span className="pos-topbar__sync-icon">↻</span>
                        <span><bdi dir="ltr">{totalPendingCount}</bdi></span>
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
                    {totalPendingCount === 0 ? (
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
                                            if (item.kind === 'outbox') {
                                                const entry = item.entry;
                                                return (
                                                    <div key={`outbox-${entry.id}`} className="pos-pending-center__item">
                                                        <div className="pos-pending-center__item-main">
                                                            <strong>
                                                                <bdi dir="ltr">#{entry.clientOrderUuid.slice(0, 8)}</bdi> — {t('pos.pendingCenter.offlineOrder', 'طلب محلي')}
                                                            </strong>
                                                            <span className="pos-pending-center__meta">
                                                                <bdi dir="ltr">{new Date(entry.createdAt).toLocaleString()}</bdi>
                                                            </span>
                                                            {entry.error && <div className="pos-pending-center__error">{entry.error}</div>}
                                                        </div>
                                                        <div className="pos-pending-center__actions">
                                                            {(entry.status === 'pending' || entry.status === 'failed') && (
                                                                <Button
                                                                    type="button"
                                                                    size="sm"
                                                                    variant="secondary"
                                                                    onClick={async () => {
                                                                        await retryOutboxEntry(entry.id);
                                                                        await loadPendingCenter();
                                                                    }}
                                                                >
                                                                    {t('common.retry', 'إعادة')}
                                                                </Button>
                                                            )}
                                                            {(entry.status === 'needs-attention' || entry.status === 'failed') && (
                                                                <Button
                                                                    type="button"
                                                                    size="sm"
                                                                    variant="danger"
                                                                    onClick={async () => {
                                                                        await discardOutboxEntry(entry.id);
                                                                        await loadPendingCenter();
                                                                    }}
                                                                >
                                                                    {t('common.delete', 'تجاهل')}
                                                                </Button>
                                                            )}
                                                        </div>
                                                    </div>
                                                );
                                            }
                                            const op = item.op;
                                            const rawAmount = typeof op.payload?.amount === 'number'
                                                ? op.payload.amount
                                                : undefined;
                                            return (
                                                <div key={`fin-${op.operationId}`} className="pos-pending-center__item">
                                                    <div className="pos-pending-center__item-main">
                                                        <strong>
                                                            <bdi dir="ltr">#{op.operationId.slice(0, 8)}</bdi> — {OPERATION_TYPE_LABELS[op.operationType] || op.operationType}
                                                        </strong>
                                                        <span className="pos-pending-center__meta">
                                                            <bdi dir="ltr">{new Date(op.updatedAt || op.createdAt).toLocaleString()}</bdi>
                                                            {rawAmount !== undefined && (
                                                                <>
                                                                    {' · '}
                                                                    <bdi dir="ltr">{rawAmount}</bdi>
                                                                </>
                                                            )}
                                                        </span>
                                                        {op.errorCode && (
                                                            <div className="pos-pending-center__error">
                                                                {op.errorCode === 'DATABASE_EPOCH_MISMATCH'
                                                                    ? t('pos.pendingCenter.epochMismatchHint', 'تغيرت نسخة قاعدة البيانات — راجع العملية قبل أي إعادة تنفيذ')
                                                                    : op.errorCode}
                                                            </div>
                                                        )}
                                                    </div>
                                                    <div className="pos-pending-center__actions">
                                                        <StatusBadge variant={bucket.variant} size="sm">
                                                            {bucket.title}
                                                        </StatusBadge>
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
        </div>
    );
};
