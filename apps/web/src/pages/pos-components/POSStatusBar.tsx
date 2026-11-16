import React, { useCallback, useEffect, useState } from 'react';
import { Banknote, MonitorCheck, RotateCcw, TriangleAlert, WalletCards } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useApi } from '../../hooks/useApi';
import { useCurrencyFormatter } from '../../hooks/useCurrencyFormatter';
import { useAuth } from '../../context/AuthContext';
import { PERMISSIONS } from '../../lib/permissions';

export interface POSSessionStats {
    totalSales: number;
    totalReturns: number;
    totalDiscounts: number;
    netAmount: number;
    expectedCash: number;
    cashIn: number;
    cashOut: number;
}

interface POSStatusBarProps {
    stats?: POSSessionStats;
}

export const POSStatusBar: React.FC<POSStatusBarProps> = ({ stats }) => {
    const { t } = useTranslation();
    const api = useApi();
    const { formatCurrency } = useCurrencyFormatter();
    const { hasPermission } = useAuth();
    const canInspectPrintJobs = hasPermission(PERMISSIONS.SET_MANAGE_PRINTERS);
    const [workstation, setWorkstation] = useState<{ deviceKey: string; isPolling: boolean } | null>(null);
    const [failedJobs, setFailedJobs] = useState(0);

    const checkOperationalStatus = useCallback(async () => {
        try {
            if ((window as any).electronAPI?.getPollingStatus) {
                const status = await (window as any).electronAPI.getPollingStatus();
                setWorkstation({
                    deviceKey: status.deviceKey,
                    isPolling: status.isPolling
                });
            }

            if (canInspectPrintJobs) {
                const jobs = await api<{ total: number }>('/printing/jobs?status=FAILED&pageSize=1');
                setFailedJobs(jobs.total || 0);
            } else {
                setFailedJobs(0);
            }
        } catch {
            setFailedJobs(0);
        }
    }, [api, canInspectPrintJobs]);

    useEffect(() => {
        void checkOperationalStatus();
        const interval = window.setInterval(checkOperationalStatus, 30000);
        return () => window.clearInterval(interval);
    }, [checkOperationalStatus]);

    return (
        <div className="pos-status">
            <div className="pos-status__metrics">
                {stats && (
                    <>
                        <div className="pos-status__metric">
                            <WalletCards aria-hidden="true" />
                            <span>{t('pos.status.sessionSales')}</span>
                            <strong>{formatCurrency(stats.totalSales)}</strong>
                        </div>
                        <div className="pos-status__metric">
                            <RotateCcw aria-hidden="true" />
                            <span>{t('pos.status.sessionReturns')}</span>
                            <strong>{formatCurrency(stats.totalReturns)}</strong>
                        </div>
                        <div className="pos-status__metric">
                            <Banknote aria-hidden="true" />
                            <span>{t('pos.status.expectedCash')}</span>
                            <strong>{formatCurrency(stats.expectedCash)}</strong>
                        </div>
                    </>
                )}
            </div>

            <div className="pos-status__operations">
                {failedJobs > 0 && (
                    <div className="pos-status__alert">
                        <TriangleAlert aria-hidden="true" />
                        <span>{t('pos.status.failedJobs', { count: failedJobs })}</span>
                    </div>
                )}
                {workstation && (
                    <div className="pos-status__workstation">
                        <MonitorCheck aria-hidden="true" />
                        <span>{t('pos.status.workstation', { id: workstation.deviceKey?.slice(0, 8) })}</span>
                        <span className={`pos-status__dot ${workstation.isPolling ? 'pos-status__dot--connected' : 'pos-status__dot--disconnected'}`} />
                    </div>
                )}
            </div>
        </div>
    );
};
