import React, { useEffect, useMemo, useState } from 'react';
import { Button, Modal, StatusBadge, useConfirmDialog, useToast } from '@dms/ui';
import { Download, FileDown, RefreshCw, ShieldCheck } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { DesktopUpdateState } from '../../types/window';

const fallbackState: DesktopUpdateState = {
    status: 'DISABLED',
    enabled: false,
    reasonCode: 'SERVICE_NOT_READY',
    currentVersion: '--',
    availableVersion: null,
    channel: 'stable',
    progressPercent: null,
    messageCode: 'SERVICE_NOT_READY',
    checkedAt: null,
    backupPath: null
};

export const UpdateSettings: React.FC = () => {
    const { t } = useTranslation();
    const toast = useToast();
    const { confirm, confirmationDialog } = useConfirmDialog();
    const [state, setState] = useState<DesktopUpdateState>(fallbackState);
    const [busy, setBusy] = useState(false);
    const [privacyOpen, setPrivacyOpen] = useState(false);
    const electron = window.electronAPI;

    useEffect(() => {
        if (!electron) return;
        let active = true;
        void electron.getUpdateStatus().then((next) => {
            if (active && next) setState(next);
        }).catch(() => undefined);
        const unsubscribe = electron.onUpdateStatus((next) => {
            if (active) setState(next);
        });
        return () => {
            active = false;
            unsubscribe();
        };
    }, [electron]);

    const statusVariant = state.status === 'UP_TO_DATE' || state.status === 'DOWNLOADED'
        ? 'success'
        : state.status === 'ERROR' || state.status === 'BLOCKED'
            ? 'danger'
            : 'warning';
    const message = useMemo(() => t(
        `settings.updates.messages.${state.messageCode || state.reasonCode}`,
        { defaultValue: t('settings.updates.messages.UNKNOWN') }
    ), [state.messageCode, state.reasonCode, t]);

    const run = async (operation: () => Promise<DesktopUpdateState>) => {
        setBusy(true);
        try {
            const next = await operation();
            if (next) setState(next);
        } catch {
            toast.error(t('settings.updates.actionFailed'));
        } finally {
            setBusy(false);
        }
    };

    const install = async () => {
        if (!electron) return;
        const accepted = await confirm({
            title: t('settings.updates.installTitle'),
            message: t('settings.updates.installConfirm'),
            confirmLabel: t('settings.updates.installAndRestart'),
            cancelLabel: t('common.cancel')
        });
        if (accepted) await run(() => electron.installUpdate());
    };

    const exportDiagnostics = async () => {
        if (!electron) return;
        setBusy(true);
        try {
            const result = await electron.exportLocalDiagnostics();
            if (result.success) toast.success(t('settings.updates.diagnostics.exported', { fileName: result.fileName || '' }));
        } catch {
            toast.error(t('settings.updates.diagnostics.failed'));
        } finally {
            setBusy(false);
        }
    };

    return (
        <>
            <section className="update-settings">
                <header className="update-settings__header">
                    <div className="update-settings__icon"><ShieldCheck aria-hidden="true" /></div>
                    <div>
                        <span>{t('settings.updates.eyebrow')}</span>
                        <h2>{t('settings.updates.title')}</h2>
                        <p>{t('settings.updates.description')}</p>
                    </div>
                    <StatusBadge variant={statusVariant}>
                        {t(`settings.updates.status.${state.status}`)}
                    </StatusBadge>
                </header>

                <div className="update-settings__grid">
                    <article>
                        <span>{t('settings.updates.currentVersion')}</span>
                        <strong dir="ltr">{state.currentVersion}</strong>
                    </article>
                    <article>
                        <span>{t('settings.updates.channel')}</span>
                        <strong>{t(`settings.updates.channels.${state.channel}`)}</strong>
                    </article>
                    <article>
                        <span>{t('settings.updates.availableVersion')}</span>
                        <strong dir="ltr">{state.availableVersion || '--'}</strong>
                    </article>
                </div>

                <div className={`update-settings__message update-settings__message--${statusVariant}`}>
                    <strong>{message}</strong>
                    <p>{t('settings.updates.securityHint')}</p>
                    {state.backupPath && <code dir="ltr">{state.backupPath}</code>}
                </div>

                {state.progressPercent !== null && state.status === 'DOWNLOADING' && (
                    <div className="update-settings__progress" aria-label={t('settings.updates.downloadProgress')}>
                        <span style={{ width: `${state.progressPercent}%` }} />
                        <strong>{Math.round(state.progressPercent)}%</strong>
                    </div>
                )}

                <div className="update-settings__actions">
                    <Button
                        type="button"
                        variant="secondary"
                        disabled={!electron || !state.enabled || busy || state.status === 'DOWNLOADING'}
                        isLoading={busy && state.status !== 'AVAILABLE' && state.status !== 'DOWNLOADED'}
                        onClick={() => electron && run(() => electron.checkForUpdates())}
                    >
                        <RefreshCw size={18} aria-hidden="true" />
                        {t('settings.updates.check')}
                    </Button>
                    {state.status === 'AVAILABLE' && (
                        <Button type="button" disabled={busy} isLoading={busy} onClick={() => electron && run(() => electron.downloadUpdate())}>
                            <Download size={18} aria-hidden="true" />
                            {t('settings.updates.download')}
                        </Button>
                    )}
                    {state.status === 'DOWNLOADED' && (
                        <Button type="button" disabled={busy} isLoading={busy} onClick={install}>
                            {t('settings.updates.installAndRestart')}
                        </Button>
                    )}
                </div>

                <section className="update-settings__diagnostics">
                    <div>
                        <strong>{t('settings.updates.diagnostics.title')}</strong>
                        <p>{t('settings.updates.diagnostics.description')}</p>
                        <small>{t('settings.updates.diagnostics.cloudDisabled')}</small>
                        <button type="button" className="update-settings__privacy-link" onClick={() => setPrivacyOpen(true)}>
                            {t('settings.updates.diagnostics.privacyLink')}
                        </button>
                    </div>
                    <Button type="button" variant="secondary" disabled={!electron || busy} onClick={exportDiagnostics}>
                        <FileDown size={18} aria-hidden="true" />
                        {t('settings.updates.diagnostics.export')}
                    </Button>
                </section>
            </section>
            <Modal
                isOpen={privacyOpen}
                onClose={() => setPrivacyOpen(false)}
                title={t('settings.updates.diagnostics.privacyTitle')}
                closeLabel={t('common.close')}
            >
                <div className="update-settings__privacy">
                    <p>{t('settings.updates.diagnostics.privacyCollected')}</p>
                    <p>{t('settings.updates.diagnostics.privacyExcluded')}</p>
                    <p>{t('settings.updates.diagnostics.privacyCloud')}</p>
                </div>
            </Modal>
            {confirmationDialog}
        </>
    );
};
