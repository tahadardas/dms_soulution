import React from 'react';
import { Input, Switch } from '@dms/ui';
import { useTranslation } from 'react-i18next';
import { SettingSection, SettingRow } from './SettingCommon';

interface POSSettingsProps {
    settings: any;
    setSettings: React.Dispatch<React.SetStateAction<any>>;
}

export const POSSettings: React.FC<POSSettingsProps> = ({ settings, setSettings }) => {
    const { t } = useTranslation();

    const updatePOS = (updates: any) => {
        setSettings((prev: any) => ({
            ...prev,
            pos: { ...prev.pos, ...updates }
        }));
    };

    return (
        <div className="space-y-6">
            <SettingSection
                title={t('settings.sections.posOps')}
                description={t('settings.descriptions.posOps')}
            >
                <SettingRow label={t('settings.fields.tablesEnabled')}>
                    <Switch
                        label={t('settings.fields.tablesEnabled')}
                        checked={settings.pos.tablesEnabled}
                        onCheckedChange={(checked) => updatePOS({ tablesEnabled: checked })}
                    />
                </SettingRow>
                <SettingRow label={t('settings.fields.tipsEnabled')}>
                    <Switch
                        label={t('settings.fields.tipsEnabled')}
                        checked={settings.pos.tipsEnabled}
                        onCheckedChange={(checked) => updatePOS({ tipsEnabled: checked })}
                    />
                </SettingRow>
            </SettingSection>

            <SettingSection
                title={t('settings.sections.whatsappManual')}
                description={t('settings.descriptions.whatsappManual')}
            >
                <SettingRow label={t('settings.fields.whatsappManualEnabled')}>
                    <Switch
                        label={t('settings.fields.whatsappManualEnabled')}
                        checked={settings.pos.whatsappManualEnabled === true}
                        onCheckedChange={(checked) => updatePOS({ whatsappManualEnabled: checked })}
                    />
                </SettingRow>
                <SettingRow label={t('settings.fields.whatsappCountryCode')}>
                    <Input
                        aria-label={t('settings.fields.whatsappCountryCode')}
                        inputMode="numeric"
                        value={String(settings.pos.whatsappDefaultCountryCode || '963')}
                        disabled={settings.pos.whatsappManualEnabled !== true}
                        onChange={(event) => updatePOS({ whatsappDefaultCountryCode: event.target.value.replace(/\D/g, '').slice(0, 4) })}
                    />
                </SettingRow>
                <SettingRow label={t('settings.fields.whatsappTemplate')}>
                    <Input
                        aria-label={t('settings.fields.whatsappTemplate')}
                        value={String(settings.pos.whatsappConfirmationTemplate || '')}
                        disabled={settings.pos.whatsappManualEnabled !== true}
                        onChange={(event) => updatePOS({ whatsappConfirmationTemplate: event.target.value })}
                    />
                </SettingRow>
                <p className="settings-field-hint">{t('settings.hints.whatsappNotSent')}</p>
            </SettingSection>

            <SettingSection
                title={t('settings.sections.returnsPolicy')}
                description={t('settings.descriptions.returnsPolicy')}
            >
                <SettingRow label={t('settings.fields.allowReturns')}>
                    <Switch
                        label={t('settings.fields.allowReturns')}
                        checked={settings.pos.allowReturns}
                        onCheckedChange={(checked) => updatePOS({ allowReturns: checked })}
                    />
                </SettingRow>
                <SettingRow label={t('settings.fields.returnWindow')}>
                    <Input
                        aria-label={t('settings.fields.returnWindow')}
                        type="number"
                        value={String(settings.pos.returnWindowMinutes)}
                        disabled={!settings.pos.allowReturns}
                        onChange={(e) => updatePOS({ returnWindowMinutes: Number(e.target.value) })}
                    />
                </SettingRow>
            </SettingSection>
        </div>
    );
};
