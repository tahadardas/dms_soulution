import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useApi } from '../../hooks/useApi';

export const POSStatusBar: React.FC = () => {
    const { t } = useTranslation();
    const api = useApi();
    const [apiOnline, setApiOnline] = useState<boolean | null>(null);
    const [workstation, setWorkstation] = useState<{ deviceKey: string; isPolling: boolean } | null>(null);
    const [failedJobs, setFailedJobs] = useState(0);
    const [time, setTime] = useState(new Date());

    const checkStatus = async () => {
        try {
            await api('/health');
            setApiOnline(true);

            if ((window as any).electronAPI?.getPollingStatus) {
                const status = await (window as any).electronAPI.getPollingStatus();
                setWorkstation({
                    deviceKey: status.deviceKey,
                    isPolling: status.isPolling
                });
            }

            const jobs = await api<{ total: number }>('/printing/jobs?status=FAILED&pageSize=1');
            setFailedJobs(jobs.total || 0);
        } catch {
            setApiOnline(false);
        }
    };

    useEffect(() => {
        checkStatus();
        const interval = setInterval(checkStatus, 10000);
        return () => clearInterval(interval);
    }, []);

    useEffect(() => {
        const timer = setInterval(() => setTime(new Date()), 60000);
        return () => clearInterval(timer);
    }, []);

    return (
        <div className="pos-status">
            <div className="pos-status__left">
                <div className="pos-status__item">
                    <span className={`pos-status__dot ${apiOnline ? 'pos-status__dot--connected' : 'pos-status__dot--disconnected'}`} />
                    <span className="value">{apiOnline ? t('nav.topbar.apiOnline', 'API Online') : t('nav.topbar.apiOffline', 'API Offline')}</span>
                </div>
                {workstation && (
                    <div className="pos-status__item">
                        <span className={`pos-status__dot ${workstation.isPolling ? 'pos-status__dot--connected' : 'pos-status__dot--disconnected'}`} />
                        <span className="label">{t('pos.status.workstation', 'WS')}:</span>
                        <span className="value">{workstation.deviceKey?.slice(0, 8)}</span>
                    </div>
                )}
                {failedJobs > 0 && (
                    <div className="pos-status__item">
                        <span className="value" style={{ color: 'var(--pos-danger)' }}>⚠ {t('pos.status.failedJobs', 'Failed')}: {failedJobs}</span>
                    </div>
                )}
            </div>
            <div className="pos-status__right">
                <div className="pos-status__item">
                    <span className="value">{time.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}</span>
                </div>
            </div>
        </div>
    );
};
