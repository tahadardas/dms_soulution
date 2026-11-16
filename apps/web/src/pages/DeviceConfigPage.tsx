import React, { useEffect, useState } from 'react';
import { Button, Card, CardContent, Input, PageHeader, Switch, useToast } from '@dms/ui';
import { useNavigate } from 'react-router-dom';
import { useAppConfig } from '../context/AppConfigContext';
import { useAuth } from '../context/AuthContext';
import { useTranslation } from 'react-i18next';
import { NetworkError, buildApiUrl, apiFetch } from '../lib/api';
import '../styles/DeviceConfigPage.css';

type ConnectionTestState = {
    status: 'idle' | 'success' | 'error';
    message?: string;
    url?: string;
};

export const DeviceConfigPage: React.FC = () => {
    const toast = useToast();
    const navigate = useNavigate();
    const { apiUrl, kioskMode, runtimeConfig, connectionState, setApiUrl, setKioskMode, saveConfig, isLoading } = useAppConfig();
    const { accessToken, hasPermission } = useAuth();
    const { t } = useTranslation();
    const [draftUrl, setDraftUrl] = useState(apiUrl);
    const [draftKiosk, setDraftKiosk] = useState(kioskMode);
    const [isSaving, setIsSaving] = useState(false);
    const [isTestingConnection, setIsTestingConnection] = useState(false);
    const [connectionTest, setConnectionTest] = useState<ConnectionTestState>({ status: 'idle' });
    const [lanDashboard, setLanDashboard] = useState<any>(null);
    const [workstations, setWorkstations] = useState<any[]>([]);
    const [branches, setBranches] = useState<Array<{ id: number; name: string }>>([]);
    const [pairBranchId, setPairBranchId] = useState<number | null>(runtimeConfig.branchId);
    const [pairStationType, setPairStationType] = useState<'POS' | 'KDS' | 'ADMIN' | 'MULTI'>('POS');
    const [pairingCode, setPairingCode] = useState<{ code: string; expiresInSeconds: number } | null>(null);
    const canManageLan = Boolean(accessToken && hasPermission('LAN.ManageDevices'));

    const loadLan = async () => {
        if (!accessToken || !canManageLan) return;
        const [dashboard, devices, branchData] = await Promise.all([
            apiFetch<any>(apiUrl, '/lan/dashboard', {}, accessToken),
            apiFetch<{ items: any[] }>(apiUrl, '/lan/workstations', {}, accessToken),
            apiFetch<{ items: Array<{ id: number; name: string }> }>(apiUrl, '/branches', {}, accessToken)
        ]);
        setLanDashboard(dashboard);
        setWorkstations(devices.items || []);
        setBranches(branchData.items || []);
        if (!pairBranchId && branchData.items?.[0]) setPairBranchId(branchData.items[0].id);
    };

    useEffect(() => { void loadLan().catch(() => undefined); }, [accessToken, apiUrl, canManageLan]);

    useEffect(() => {
        setDraftUrl(apiUrl);
        setDraftKiosk(kioskMode);
    }, [apiUrl, kioskMode]);

    useEffect(() => {
        setConnectionTest({ status: 'idle' });
    }, [draftUrl]);

    const handleSave = async () => {
        setIsSaving(true);
        try {
            setApiUrl(draftUrl);
            setKioskMode(draftKiosk);
            await saveConfig({ apiUrl: draftUrl, kioskMode: draftKiosk });
            toast.success(t('toast.deviceConfig.saved'));
        } catch (err: any) {
            toast.error(err?.message || t('errors.deviceConfig.saveFailed'));
        } finally {
            setIsSaving(false);
        }
    };

    const createPairingCode = async () => {
        if (!accessToken) return;
        try {
            const code = await apiFetch<{ code: string; expiresInSeconds: number }>(apiUrl, '/lan/pairing-codes', {
                method: 'POST', body: JSON.stringify({ branchId: pairBranchId, stationType: pairStationType, ttlMinutes: 10 })
            }, accessToken);
            setPairingCode(code);
        } catch (error: any) { toast.error(error?.message || t('lan.management.codeFailed')); }
    };

    const revokeWorkstation = async (id: string) => {
        if (!accessToken) return;
        try {
            await apiFetch(apiUrl, `/lan/workstations/${id}/revoke`, { method: 'POST' }, accessToken);
            await loadLan();
            toast.success(t('lan.management.revoked'));
        } catch (error: any) { toast.error(error?.message || t('lan.management.revokeFailed')); }
    };

    const reopenRuntimeSelection = async () => {
        if (!window.electronAPI) return;
        setIsSaving(true);
        try {
            await window.electronAPI.requestRuntimeModeSelection();
            await window.electronAPI.restartApp();
        } catch (error: any) {
            toast.error(error?.message || t('lan.management.changeModeFailed'));
            setIsSaving(false);
        }
    };

    const handleTestConnection = async () => {
        const url = buildApiUrl(draftUrl, '/health');
        setIsTestingConnection(true);
        setConnectionTest({ status: 'idle', url });
        try {
            const result = await apiFetch<{ status?: string }>(
                draftUrl,
                '/health',
                { timeoutMs: 5000, skipAuthRefresh: true }
            );
            const isHealthy = result?.status === 'ok';
            setConnectionTest({
                status: isHealthy ? 'success' : 'error',
                message: isHealthy
                    ? t('settings.deviceConfig.connectionSuccess', 'تم الاتصال بنجاح.')
                    : t('settings.deviceConfig.connectionUnexpected', 'استجاب الخادم لكن حالة الصحة غير متوقعة.'),
                url
            });
        } catch (err: any) {
            setConnectionTest({
                status: 'error',
                message: err instanceof NetworkError
                    ? (err.isTimeout
                        ? t('errors.api.timeout', 'انتهت مهلة طلب API. يرجى المحاولة مجدداً.')
                        : t('errors.api.network', 'تعذر الاتصال بخادم API. تحقق من الشبكة أو عنوان API.'))
                    : err?.message || t('settings.deviceConfig.connectionFailed', 'فشل الاتصال.'),
                url
            });
        } finally {
            setIsTestingConnection(false);
        }
    };

    return (
        <div className="device-config">
            <PageHeader
                title={t('settings.deviceConfig.title')}
                subtitle={t('settings.deviceConfig.subtitle')}
            />

            <Card>
                <CardContent>
                    {isLoading && <div className="device-config__loading">{t('settings.deviceConfig.loading')}</div>}
                    {!isLoading && (
                        <div className="device-config__form">
                            <Input
                                label={t('settings.deviceConfig.apiBaseUrl')}
                                value={draftUrl}
                                onChange={(event) => setDraftUrl(event.target.value)}
                                placeholder={t('settings.deviceConfig.apiPlaceholder')}
                                disabled={runtimeConfig.installationMode !== 'SINGLE_PC'}
                            />
                            <div className="device-config__test">
                                <Button
                                    variant="secondary"
                                    onClick={handleTestConnection}
                                    isLoading={isTestingConnection}
                                >
                                    {t('settings.deviceConfig.testConnection', 'اختبار الاتصال')}
                                </Button>
                                <div className="device-config__url">
                                    {t('settings.deviceConfig.effectiveUrl', 'العنوان المستخدم فعلياً')}: <code>{buildApiUrl(draftUrl, '/health')}</code>
                                </div>
                            </div>
                            {connectionTest.status !== 'idle' && (
                                <div className={`device-config__result device-config__result--${connectionTest.status}`}>
                                    <div>{connectionTest.message}</div>
                                    {connectionTest.url && (
                                        <code>{connectionTest.url}</code>
                                    )}
                                </div>
                            )}
                            <div className="device-config__row">
                                <div>
                                    <div className="device-config__label">{t('settings.deviceConfig.kioskMode')}</div>
                                    <div className="device-config__hint">{t('settings.deviceConfig.kioskHint')}</div>
                                </div>
                                <Switch
                                    checked={draftKiosk}
                                    onCheckedChange={(checked) => setDraftKiosk(checked)}
                                />
                            </div>
                            <div className="device-config__actions">
                                <Button variant="secondary" onClick={() => navigate('/pos')}>
                                    {t('settings.deviceConfig.goToPos')}
                                </Button>
                                <Button variant="primary" onClick={handleSave} isLoading={isSaving}>
                                    {t('settings.deviceConfig.save')}
                                </Button>
                            </div>
                            <div className="device-config__note">
                                {t('settings.deviceConfig.tip')} <code>http://192.168.1.10:3000</code>.
                            </div>
                        </div>
                    )}
                </CardContent>
            </Card>

            <Card><CardContent><section className="device-config__lan">
                <div className="device-config__lan-head"><div><h2>{t('lan.management.title')}</h2><p>{t('lan.management.currentMode')}: <strong dir="ltr">{runtimeConfig.installationMode}</strong></p></div><span className={`device-config__badge device-config__badge--${connectionState.status.toLowerCase()}`}>{connectionState.status}</span></div>
                <dl className="device-config__facts"><div><dt>{t('lan.management.stationName')}</dt><dd>{runtimeConfig.stationName || '—'}</dd></div><div><dt>{t('lan.management.stationBranch')}</dt><dd>{runtimeConfig.branchId || '—'}</dd></div><div><dt>{t('lan.management.hostIdentity')}</dt><dd dir="ltr">{runtimeConfig.serverInstallationId || lanDashboard?.server?.installationId || '—'}</dd></div><div><dt>{t('lan.management.databaseHealth')}</dt><dd>{lanDashboard ? (lanDashboard.database?.healthy ? t('lan.management.healthy') : t('lan.management.needsCheck')) : '—'}</dd></div></dl>

                {window.electronAPI && runtimeConfig.installationMode === 'SINGLE_PC' && <div className="device-config__mode-review"><div><strong>{t('lan.management.changeMode')}</strong><p>{t('lan.management.changeModeHint')}</p></div><Button variant="secondary" onClick={reopenRuntimeSelection} isLoading={isSaving}>{t('lan.management.openModeSelection')}</Button></div>}

                {canManageLan && <>
                    <div className="device-config__pairing"><h3>{t('lan.management.pairNew')}</h3><select value={pairBranchId ?? ''} onChange={event => setPairBranchId(event.target.value ? Number(event.target.value) : null)}><option value="">{t('lan.management.noBranch')}</option>{branches.map(branch => <option value={branch.id} key={branch.id}>{branch.name}</option>)}</select><select value={pairStationType} onChange={event => setPairStationType(event.target.value as any)}>{(['POS', 'KDS', 'ADMIN', 'MULTI'] as const).map(type => <option value={type} key={type}>{t(`lan.stationTypes.${type}`)}</option>)}</select><Button variant="secondary" onClick={createPairingCode}>{t('lan.management.createCode')}</Button>{pairingCode && <strong className="device-config__code" dir="ltr">{pairingCode.code}</strong>}</div>
                    <div className="device-config__stations"><h3>{t('lan.management.registered')}</h3>{workstations.length === 0 ? <p>{t('lan.management.none')}</p> : workstations.map(item => <article key={item.id}><div><strong>{item.name}</strong><span>{t(`lan.stationTypes.${item.station_type}`, item.station_type)} · {t('lan.management.branch')} {item.branch_id || '—'} · {Number(item.is_online) ? t('lan.management.online') : t('lan.management.offline')}</span><small dir="ltr">{item.device_key}</small></div>{item.state === 'ACTIVE' && <Button size="sm" variant="danger" onClick={() => void revokeWorkstation(item.id)}>{t('lan.management.revoke')}</Button>}</article>)}</div>
                </>}
            </section></CardContent></Card>
        </div>
    );
};

export default DeviceConfigPage;
