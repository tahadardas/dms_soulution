import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Modal } from '@dms/ui';
import { useAuth } from '../../context/AuthContext';
import { useApi } from '../../hooks/useApi';
import { usePOS } from '../../context/POSContext';
import { discardOutboxEntry, getOutboxEntries, retryOutboxEntry } from '../../services/outboxSyncService';
import type { OutboxEntry } from '../../services/outboxStore';

interface POSTopBarProps {
    session: { id: string } | null;
    onLogout: () => void;
    onExit: () => void;
    showExit: boolean;
    onCloseSession: () => void;
    canCloseSession?: boolean;
    onOpenDrawerReport?: () => void;
}

export const POSTopBar: React.FC<POSTopBarProps> = ({
    session,
    onLogout,
    onExit,
    showExit,
    onCloseSession,
    canCloseSession = false,
    onOpenDrawerReport,
}) => {
    const { t } = useTranslation();
    const { user } = useAuth();
    const api = useApi();
    const { pendingSyncCount, needsAttentionCount, retryFailedSync } = usePOS();
    const [apiOnline, setApiOnline] = useState<boolean | null>(null);
    const [time, setTime] = useState(new Date());
    const [showOutboxModal, setShowOutboxModal] = useState(false);
    const [outboxEntries, setOutboxEntries] = useState<OutboxEntry[]>([]);

    const loadOutboxEntries = async () => {
        try {
            const entries = await getOutboxEntries();
            setOutboxEntries(entries.filter(e => e.status !== 'synced'));
        } catch {
            setOutboxEntries([]);
        }
    };

    useEffect(() => {
        if (showOutboxModal) {
            void loadOutboxEntries();
        }
    }, [showOutboxModal, pendingSyncCount, needsAttentionCount]);

    useEffect(() => {
        const timer = setInterval(() => setTime(new Date()), 10000);
        return () => clearInterval(timer);
    }, []);

    useEffect(() => {
        const check = async () => {
            try {
                await api('/health');
                setApiOnline(true);
            } catch {
                setApiOnline(false);
            }
        };
        check();
        const interval = setInterval(check, 30000);
        return () => clearInterval(interval);
    }, [api]);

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
                            <span className="value">#{session.id.slice(0, 8)}</span>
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
                    className={`pos-topbar__server-status ${apiOnline === false ? 'pos-topbar__server-status--offline' : ''}`}
                    role="status"
                >
                    <span className={`pos-topbar__server-dot ${apiOnline === false ? 'pos-topbar__server-dot--offline' : ''}`} />
                    {apiOnline === null
                        ? t('pos.connectionChecking')
                        : apiOnline
                            ? t('nav.topbar.apiOnline', 'Online')
                            : t('nav.topbar.apiOffline', 'Offline')}
                </div>
                {(pendingSyncCount > 0 || needsAttentionCount > 0) && (
                    <button
                        type="button"
                        className="pos-topbar__sync-status"
                        title={t('pos.pendingSync', { count: pendingSyncCount + needsAttentionCount })}
                        aria-label={t('pos.retryPendingSync', { count: pendingSyncCount + needsAttentionCount })}
                        onClick={() => setShowOutboxModal(true)}
                        style={needsAttentionCount > 0 ? { background: '#fef2f2', color: '#b91c1c', borderColor: '#fca5a5' } : undefined}
                    >
                        <span className="pos-topbar__sync-icon">↻</span>
                        <span>{pendingSyncCount + needsAttentionCount}</span>
                    </button>
                )}
                <div className="pos-topbar__time">
                    {time.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}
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
                        className="pos-topbar__btn"
                        onClick={onOpenDrawerReport}
                        title="تقرير الصندوق والوردية الكامل"
                        style={{ background: '#0284c7', color: '#fff', fontWeight: 700 }}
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
                title={t('pos.outboxQueueTitle', 'الطلبات المحلية بانتظار المزامنة')}
                size="md"
                footer={(
                    <>
                        <Button type="button" variant="ghost" onClick={() => setShowOutboxModal(false)}>
                            {t('common.close', 'إغلاق')}
                        </Button>
                        <Button type="button" variant="primary" onClick={async () => { await retryFailedSync(); await loadOutboxEntries(); }}>
                            {t('pos.retrySyncNow', 'مزامنة الآن')}
                        </Button>
                    </>
                )}
            >
                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
                    {outboxEntries.length === 0 ? (
                        <p>{t('pos.outboxEmpty', 'لا توجد طلبات بانتظار المزامنة.')}</p>
                    ) : outboxEntries.map((entry) => (
                        <div key={entry.id} style={{ border: '1px solid var(--border-color, #e5e7eb)', borderRadius: '8px', padding: '0.75rem', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.75rem' }}>
                            <div>
                                <div style={{ fontWeight: 700 }}>
                                    #{entry.clientOrderUuid.slice(0, 8)} — {entry.status === 'needs-attention' ? t('pos.outboxNeedsAttention', 'يحتاج تدخلاً') : entry.status === 'syncing' ? t('pos.outboxSyncing', 'جاري الإرسال') : t('pos.outboxPending', 'قيد الانتظار')}
                                </div>
                                {entry.error && (
                                    <div style={{ color: '#b91c1c', fontSize: '0.85rem', marginTop: '0.25rem' }}>{entry.error}</div>
                                )}
                            </div>
                            <div style={{ display: 'flex', gap: '0.4rem' }}>
                                <Button type="button" size="sm" variant="secondary" onClick={async () => { await retryOutboxEntry(entry.id); await loadOutboxEntries(); }}>
                                    {t('common.retry', 'إعادة')}
                                </Button>
                                {(entry.status === 'needs-attention' || entry.status === 'failed') && (
                                    <Button type="button" size="sm" variant="danger" onClick={async () => { await discardOutboxEntry(entry.id); await loadOutboxEntries(); }}>
                                        {t('common.delete', 'تجاهل')}
                                    </Button>
                                )}
                            </div>
                        </div>
                    ))}
                </div>
            </Modal>
        </div>
    );
};
