import React, { useState } from 'react';
import { Button, Card, CardContent, Input, LoadingState } from '@dms/ui';
import { Monitor, Server, Store, Wifi, WifiOff } from 'lucide-react';
import { useAppConfig } from '../context/AppConfigContext';
import type { InstallationMode, ServerInfo, StationType } from '../types/window';
import { useTranslation } from 'react-i18next';
import { formatLanSetupError } from './lanSetupError';
import './LanSetupGate.css';

export const LanSetupGate: React.FC<{ children: React.ReactElement }> = ({ children }) => {
    const { t, i18n } = useTranslation();
    const { runtimeConfig, isLoading } = useAppConfig();
    const electron = window.electronAPI;
    const [mode, setMode] = useState<InstallationMode>('SINGLE_PC');
    const [serverUrl, setServerUrl] = useState('http://192.168.1.10:4780');
    const [pairingCode, setPairingCode] = useState('');
    const [stationName, setStationName] = useState(() => t('lan.stationTypes.POS'));
    const [stationType, setStationType] = useState<StationType>('POS');
    const [serverInfo, setServerInfo] = useState<ServerInfo | null>(null);
    const [confirmHostBackup, setConfirmHostBackup] = useState(false);
    const [configureFirewall, setConfigureFirewall] = useState(false);
    const [hostPort, setHostPort] = useState('4780');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const modes: Array<{ id: InstallationMode; title: string; detail: string; icon: React.ReactNode }> = [
        { id: 'SINGLE_PC', title: t('lan.setup.single'), detail: t('lan.setup.singleHint'), icon: <Monitor /> },
        { id: 'HOST', title: t('lan.setup.host'), detail: t('lan.setup.hostHint'), icon: <Server /> },
        { id: 'WORKSTATION', title: t('lan.setup.client'), detail: t('lan.setup.clientHint'), icon: <Store /> }
    ];

    if (isLoading) return <LoadingState fullPage />;
    if (!electron || runtimeConfig.networkSetupCompleted) return children;

    const testServer = async () => {
        setBusy(true);
        setError('');
        try {
            setServerInfo(await electron.testServer(serverUrl));
        } catch (cause: any) {
            setServerInfo(null);
            setError(formatLanSetupError(cause, t('lan.setup.connectionFailed')));
        } finally {
            setBusy(false);
        }
    };

    const complete = async () => {
        setBusy(true);
        setError('');
        try {
            if (mode === 'WORKSTATION') {
                await electron.pairWorkstation({ serverUrl, pairingCode, stationName, stationType });
            } else {
                await electron.configureLocalRuntime({
                    installationMode: mode,
                    stationName,
                    stationType: 'MULTI',
                    confirmDataMigration: mode === 'HOST' && confirmHostBackup,
                    configureFirewall: mode === 'HOST' && configureFirewall,
                    hostPort: mode === 'HOST' ? Number(hostPort) : undefined
                });
            }
            await electron.restartApp();
        } catch (cause: any) {
            setError(formatLanSetupError(cause, t('lan.setup.windowsSetupFailed')));
            setBusy(false);
        }
    };

    return <main className="lan-setup" dir={i18n.dir()}>
        <section className="lan-setup__panel">
            <header><span className="lan-setup__brand">DMS LAN EDITION</span><h1>{t('lan.setup.question')}</h1><p>{t('lan.setup.intro')}</p></header>
            <div className="lan-setup__modes">
                {modes.map(item => <button key={item.id} type="button" className={mode === item.id ? 'is-selected' : ''} onClick={() => { setMode(item.id); setError(''); }}>
                    {item.icon}<strong>{item.title}</strong><small>{item.detail}</small>
                </button>)}
            </div>

            {mode === 'WORKSTATION' && <Card><CardContent><div className="lan-setup__form">
                <Input label={t('lan.setup.serverUrl')} value={serverUrl} onChange={event => { setServerUrl(event.target.value); setServerInfo(null); }} dir="ltr" />
                <Button variant="secondary" onClick={testServer} isLoading={busy}><Wifi size={18} /> {t('lan.setup.testServer')}</Button>
                {serverInfo && <div className="lan-setup__server"><Wifi size={18} /><div><strong>{serverInfo.serverName}</strong><span>{t('lan.setup.version')} {serverInfo.version} · {serverInfo.onboardingCompleted ? t('lan.setup.ready') : t('lan.setup.notReady')}</span><code>{serverInfo.installationId}</code></div></div>}
                <div className="lan-setup__grid">
                    <Input label={t('lan.setup.stationName')} value={stationName} onChange={event => setStationName(event.target.value)} />
                    <label><span>{t('lan.setup.stationType')}</span><select value={stationType} onChange={event => setStationType(event.target.value as StationType)}>{(['POS', 'KDS', 'ADMIN', 'MULTI'] as StationType[]).map(type => <option value={type} key={type}>{t(`lan.stationTypes.${type}`)}</option>)}</select></label>
                </div>
                <Input label={t('lan.setup.pairCode')} value={pairingCode} onChange={event => setPairingCode(event.target.value.replace(/\D/g, '').slice(0, 6))} inputMode="numeric" dir="ltr" />
            </div></CardContent></Card>}

            {mode === 'HOST' && <><Input label={t('lan.setup.hostPort')} value={hostPort} onChange={event => setHostPort(event.target.value.replace(/\D/g, '').slice(0, 5))} inputMode="numeric" dir="ltr" hint={t('lan.setup.hostPortHint')} /><label className="lan-setup__confirm"><input type="checkbox" checked={confirmHostBackup} onChange={event => setConfirmHostBackup(event.target.checked)} /><span>{t('lan.setup.backupConfirm')}</span></label><label className="lan-setup__confirm"><input type="checkbox" checked={configureFirewall} onChange={event => setConfigureFirewall(event.target.checked)} /><span>{t('lan.setup.firewallConsent')}</span></label></>}
            {error && <div className="lan-setup__error"><WifiOff size={18} />{error}</div>}
            <footer><Button onClick={complete} isLoading={busy} disabled={mode === 'WORKSTATION' ? !serverInfo || pairingCode.length !== 6 || !stationName.trim() : (mode === 'HOST' && !confirmHostBackup)}>{t('lan.setup.saveRestart')}</Button></footer>
        </section>
    </main>;
};
