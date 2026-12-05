import React from 'react';
import { useAppConfig } from '../context/AppConfigContext';
import { useTranslation } from 'react-i18next';
import { useConnectionStatus, type ConnectionState } from '../services/connectionStatusService';

export const NetworkStatusBanner: React.FC = () => {
    const { t } = useTranslation();
    const { apiUrl, runtimeConfig, isLoading } = useAppConfig();
    const enabled = !isLoading && Boolean(runtimeConfig.networkSetupCompleted);
    const { state } = useConnectionStatus(apiUrl, runtimeConfig.serverInstallationId, enabled);

    if (!enabled || state === 'CONNECTED') return null;
    const labels: Record<Exclude<ConnectionState, 'CONNECTED'>, string> = {
        RECONNECTING: t('lan.status.reconnecting'),
        OFFLINE: t('lan.status.disconnected'),
        IDENTITY_MISMATCH: t('lan.status.identityMismatch'),
        MAINTENANCE: t('lan.status.maintenance')
    };
    return <div className={`network-status network-status--${state.toLowerCase()}`} role="status" aria-live="polite">{labels[state]}</div>;
};
