import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../../context/AuthContext';
import { useApi } from '../../hooks/useApi';
import { usePOS } from '../../context/POSContext';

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
    const { pendingSyncCount, retryFailedSync } = usePOS();
    const [apiOnline, setApiOnline] = useState<boolean | null>(null);
    const [time, setTime] = useState(new Date());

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
                {pendingSyncCount > 0 && (
                    <button
                        type="button"
                        className="pos-topbar__sync-status"
                        title={t('pos.pendingSync', { count: pendingSyncCount })}
                        aria-label={t('pos.retryPendingSync', { count: pendingSyncCount })}
                        onClick={retryFailedSync}
                    >
                        <span className="pos-topbar__sync-icon">↻</span>
                        <span>{pendingSyncCount}</span>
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
        </div>
    );
};
