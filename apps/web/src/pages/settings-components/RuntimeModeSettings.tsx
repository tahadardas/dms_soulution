import React, { useEffect, useState } from 'react';
import { Button, useConfirmDialog, useToast } from '@dms/ui';
import { useApi } from '../../hooks/useApi';
import { CheckCircle2, Monitor, Network, Server, ShieldCheck } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useAppConfig } from '../../context/AppConfigContext';
import { useAuth } from '../../context/AuthContext';
import { PERMISSIONS } from '../../lib/permissions';
import { formatLanSetupError } from '../../components/lanSetupError';

/**
 * One-time pairing code for connecting a client (workstation) to this server.
 * Lives in Settings → Runtime mode so it is findable; the code is stored hashed and
 * can only be shown right after it is generated.
 */
const PairingCodePanel: React.FC<{ isNetworkServer: boolean }> = ({ isNetworkServer }) => {
    const { t } = useTranslation();
    const api = useApi();
    const toast = useToast();
    const [branches, setBranches] = useState<Array<{ id: number; name: string }>>([]);
    const [branchId, setBranchId] = useState<number | null>(null);
    const [stationType, setStationType] = useState<'POS' | 'KDS' | 'ADMIN' | 'MULTI'>('POS');
    const [code, setCode] = useState<{ value: string; expiresAt: number } | null>(null);
    const [now, setNow] = useState(() => Date.now());
    const [busy, setBusy] = useState(false);

    useEffect(() => {
        api<{ items: Array<{ id: number; name: string }> }>('/branches')
            .then(result => {
                setBranches(result.items || []);
                if (result.items?.[0]) setBranchId(result.items[0].id);
            })
            .catch(() => undefined);
    }, [api]);

    useEffect(() => {
        if (!code) return undefined;
        const timer = window.setInterval(() => setNow(Date.now()), 1000);
        return () => window.clearInterval(timer);
    }, [code]);

    const generate = async () => {
        setBusy(true);
        try {
            const result = await api<{ code: string; expiresInSeconds: number }>('/lan/pairing-codes', {
                method: 'POST',
                body: JSON.stringify({ branchId, stationType, ttlMinutes: 10 })
            });
            setNow(Date.now());
            setCode({ value: result.code, expiresAt: Date.now() + result.expiresInSeconds * 1000 });
        } catch (error: any) {
            toast.error(error?.message || t('lan.management.codeFailed'));
        } finally {
            setBusy(false);
        }
    };

    const remaining = code ? Math.max(0, Math.round((code.expiresAt - now) / 1000)) : 0;
    const expired = Boolean(code) && remaining === 0;

    return (
        <section className="runtime-settings__pairing" style={{ marginTop: 16, padding: 16, border: '1px solid var(--border-color, #d0d5dd)', borderRadius: 12 }}>
            <h3 style={{ marginTop: 0 }}>{t('lan.management.pairNew')}</h3>
            {!isNetworkServer && (
                <p className="runtime-settings__notice">
                    {t('settings.runtime.pairingNeedsNetwork', 'هذا الجهاز بوضع «جهاز واحد». لربط كلاينتات أخرى حوّله أولًا إلى «شبكة محلية» (جهاز رئيسي) من الأعلى، ثم ارجع إلى هنا لإنشاء رمز الدخول.')}
                </p>
            )}
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                <select value={branchId ?? ''} onChange={event => setBranchId(event.target.value ? Number(event.target.value) : null)}>
                    <option value="">{t('lan.management.noBranch')}</option>
                    {branches.map(branch => <option value={branch.id} key={branch.id}>{branch.name}</option>)}
                </select>
                <select value={stationType} onChange={event => setStationType(event.target.value as typeof stationType)}>
                    {(['POS', 'KDS', 'ADMIN', 'MULTI'] as const).map(type => <option value={type} key={type}>{t(`lan.stationTypes.${type}`)}</option>)}
                </select>
                <Button type="button" variant="primary" isLoading={busy} onClick={generate}>{t('lan.management.createCode')}</Button>
            </div>
            {code && (
                <div style={{ marginTop: 14, textAlign: 'center' }}>
                    <strong dir="ltr" style={{ display: 'block', fontSize: '2.4rem', letterSpacing: '0.35em', opacity: expired ? 0.35 : 1 }}>{code.value}</strong>
                    <small>
                        {expired
                            ? t('settings.runtime.pairingExpired', 'انتهت صلاحية الرمز. أنشئ رمزًا جديدًا.')
                            : t('settings.runtime.pairingRemaining', 'يصلح لمرة واحدة، ينتهي بعد {{time}}', {
                                time: `${Math.floor(remaining / 60)}:${String(remaining % 60).padStart(2, '0')}`
                            })}
                    </small>
                </div>
            )}
            <p className="runtime-settings__notice">
                {t('settings.runtime.pairingHint', 'أدخل هذا الرمز في شاشة ربط الكلاينت. يظهر مرة واحدة فقط ولا يمكن استرجاعه لاحقًا، فإن ضاع أنشئ رمزًا جديدًا.')}
            </p>
        </section>
    );
};

export const RuntimeModeSettings: React.FC = () => {
    const { t } = useTranslation();
    const toast = useToast();
    const { confirm, confirmationDialog } = useConfirmDialog();
    const { runtimeConfig } = useAppConfig();
    const { hasPermission } = useAuth();
    const [busyMode, setBusyMode] = useState<'SINGLE_PC' | 'NETWORK' | null>(null);

    const electron = window.electronAPI;
    const isSingle = runtimeConfig.installationMode === 'SINGLE_PC';
    const canChangeMode = Boolean(electron && hasPermission(PERMISSIONS.LAN_MANAGE_DEVICES));

    const switchToNetwork = async () => {
        if (!electron || !isSingle || !canChangeMode) return;
        const accepted = await confirm({
            title: t('settings.runtime.networkConfirmTitle'),
            message: t('settings.runtime.networkConfirmMessage'),
            confirmLabel: t('settings.runtime.continueRestart'),
            cancelLabel: t('common.cancel')
        });
        if (!accepted) return;

        setBusyMode('NETWORK');
        try {
            await electron.requestRuntimeModeSelection();
            await electron.restartApp();
        } catch (error: any) {
            toast.error(formatLanSetupError(error, t('settings.runtime.changeFailed')));
            setBusyMode(null);
        }
    };

    const switchToSingle = async () => {
        if (!electron || isSingle || !canChangeMode) return;
        const isHost = runtimeConfig.installationMode === 'HOST';
        const accepted = await confirm({
            title: t('settings.runtime.singleConfirmTitle'),
            message: t(isHost
                ? 'settings.runtime.hostToSingleWarning'
                : 'settings.runtime.clientToSingleWarning'),
            confirmLabel: t('settings.runtime.switchAndRestart'),
            cancelLabel: t('common.cancel'),
            destructive: true
        });
        if (!accepted) return;

        setBusyMode('SINGLE_PC');
        try {
            await electron.switchToSingleRuntime({ confirmed: true });
            await electron.restartApp();
        } catch (error: any) {
            toast.error(formatLanSetupError(error, t('settings.runtime.changeFailed')));
            setBusyMode(null);
        }
    };

    const currentModeLabel = runtimeConfig.installationMode === 'HOST'
        ? t('settings.runtime.hostMode')
        : runtimeConfig.installationMode === 'WORKSTATION'
            ? t('settings.runtime.clientMode')
            : t('settings.runtime.singleMode');

    return (
        <>
            <section className="runtime-settings">
                <header className="runtime-settings__hero">
                    <div className="runtime-settings__hero-icon"><Network aria-hidden="true" /></div>
                    <div>
                        <span>{t('settings.runtime.eyebrow')}</span>
                        <h2>{t('settings.runtime.title')}</h2>
                        <p>{t('settings.runtime.description')}</p>
                    </div>
                    <div className="runtime-settings__current">
                        <CheckCircle2 aria-hidden="true" />
                        <span>{t('settings.runtime.current')}</span>
                        <strong>{currentModeLabel}</strong>
                    </div>
                </header>

                <div className="runtime-settings__choices">
                    <article className={isSingle ? 'is-selected' : ''}>
                        <div className="runtime-settings__choice-icon"><Monitor aria-hidden="true" /></div>
                        <div>
                            <h3>{t('settings.runtime.singleMode')}</h3>
                            <p>{t('settings.runtime.singleDescription')}</p>
                        </div>
                        {isSingle ? (
                            <span className="runtime-settings__selected"><CheckCircle2 aria-hidden="true" />{t('settings.runtime.active')}</span>
                        ) : (
                            <Button
                                type="button"
                                variant="secondary"
                                disabled={!canChangeMode || busyMode !== null}
                                isLoading={busyMode === 'SINGLE_PC'}
                                onClick={switchToSingle}
                            >
                                {t('settings.runtime.useSingle')}
                            </Button>
                        )}
                    </article>

                    <article className={!isSingle ? 'is-selected' : ''}>
                        <div className="runtime-settings__choice-icon"><Server aria-hidden="true" /></div>
                        <div>
                            <h3>{t('settings.runtime.networkMode')}</h3>
                            <p>{t('settings.runtime.networkDescription')}</p>
                        </div>
                        {!isSingle ? (
                            <span className="runtime-settings__selected"><CheckCircle2 aria-hidden="true" />{t('settings.runtime.active')}</span>
                        ) : (
                            <Button
                                type="button"
                                variant="primary"
                                disabled={!canChangeMode || busyMode !== null}
                                isLoading={busyMode === 'NETWORK'}
                                onClick={switchToNetwork}
                            >
                                {t('settings.runtime.setupNetwork')}
                            </Button>
                        )}
                    </article>
                </div>

                <div className="runtime-settings__safety">
                    <ShieldCheck aria-hidden="true" />
                    <div>
                        <strong>{t('settings.runtime.safetyTitle')}</strong>
                        <p>{t('settings.runtime.safetyDescription')}</p>
                    </div>
                </div>

                {runtimeConfig.installationMode !== 'WORKSTATION' && hasPermission(PERMISSIONS.LAN_MANAGE_DEVICES) && (
                    <PairingCodePanel isNetworkServer={!isSingle} />
                )}

                {!electron && <p className="runtime-settings__notice">{t('settings.runtime.desktopOnly')}</p>}
                {electron && !canChangeMode && <p className="runtime-settings__notice">{t('settings.runtime.permissionRequired')}</p>}
            </section>
            {confirmationDialog}
        </>
    );
};
