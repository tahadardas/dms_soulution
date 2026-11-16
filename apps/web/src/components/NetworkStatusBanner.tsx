import React, { useEffect, useState } from 'react';
import { apiFetch } from '../lib/api';
import { useAppConfig } from '../context/AppConfigContext';
import { useTranslation } from 'react-i18next';

type State = 'CONNECTED' | 'RECONNECTING' | 'DISCONNECTED' | 'IDENTITY_MISMATCH' | 'MAINTENANCE';

export const NetworkStatusBanner: React.FC = () => {
    const { t } = useTranslation();
    const { apiUrl, runtimeConfig, isLoading } = useAppConfig();
    const [state, setState] = useState<State>('RECONNECTING');

    useEffect(() => {
        if (isLoading || !runtimeConfig.networkSetupCompleted) return;
        let disposed = false;
        let timer: number | undefined;
        const verify = async () => {
            try {
                const info = await apiFetch<{ installationId: string; maintenanceMode: boolean }>(apiUrl, '/server-info', { timeoutMs: 4000, skipAuthRefresh: true });
                if (disposed) return;
                if (runtimeConfig.serverInstallationId && info.installationId !== runtimeConfig.serverInstallationId) setState('IDENTITY_MISMATCH');
                else setState(info.maintenanceMode ? 'MAINTENANCE' : 'CONNECTED');
            } catch {
                if (!disposed) setState(previous => previous === 'CONNECTED' ? 'RECONNECTING' : 'DISCONNECTED');
            } finally {
                if (!disposed) timer = window.setTimeout(verify, 8000);
            }
        };
        void verify();
        return () => { disposed = true; if (timer) window.clearTimeout(timer); };
    }, [apiUrl, isLoading, runtimeConfig.networkSetupCompleted, runtimeConfig.serverInstallationId]);

    if (isLoading || !runtimeConfig.networkSetupCompleted || state === 'CONNECTED') return null;
    const labels: Record<Exclude<State, 'CONNECTED'>, string> = {
        RECONNECTING: t('lan.status.reconnecting'),
        DISCONNECTED: t('lan.status.disconnected'),
        IDENTITY_MISMATCH: t('lan.status.identityMismatch'),
        MAINTENANCE: t('lan.status.maintenance')
    };
    return <div className={`network-status network-status--${state.toLowerCase()}`} role="status">{labels[state]}</div>;
};
