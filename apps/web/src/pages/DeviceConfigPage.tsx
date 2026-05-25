import React, { useEffect, useState } from 'react';
import { Button, Card, CardContent, Input, PageHeader, Switch, useToast } from '@dms/ui';
import { useNavigate } from 'react-router-dom';
import { useAppConfig } from '../context/AppConfigContext';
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
    const { apiUrl, kioskMode, setApiUrl, setKioskMode, saveConfig, isLoading } = useAppConfig();
    const { t } = useTranslation();
    const [draftUrl, setDraftUrl] = useState(apiUrl);
    const [draftKiosk, setDraftKiosk] = useState(kioskMode);
    const [isSaving, setIsSaving] = useState(false);
    const [isTestingConnection, setIsTestingConnection] = useState(false);
    const [connectionTest, setConnectionTest] = useState<ConnectionTestState>({ status: 'idle' });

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
        </div>
    );
};

export default DeviceConfigPage;
