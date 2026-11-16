import React from 'react';
import { Input, Select, useTheme } from '@dms/ui';
import { useTranslation } from 'react-i18next';
import { SettingRow, SettingSection } from './SettingCommon';

interface ThemeSettingsProps {
    settings: any;
    setSettings: React.Dispatch<React.SetStateAction<any>>;
}

export const ThemeSettings: React.FC<ThemeSettingsProps> = ({ settings, setSettings }) => {
    const { t } = useTranslation();
    const { setTheme, setAccentColor, setBorderRadius } = useTheme();

    const updateTheme = (updates: Record<string, unknown>) => {
        setSettings((previous: any) => ({
            ...previous,
            theme: { ...previous.theme, ...updates }
        }));
    };

    const changeMode = (mode: 'light' | 'dark' | 'system') => {
        updateTheme({ mode });
        setTheme(mode);
    };

    const changeAccentColor = (accentColor: string) => {
        updateTheme({ accentColor });
        setAccentColor(accentColor);
    };

    const changeBorderRadius = (value: number) => {
        const borderRadius = Math.min(24, Math.max(0, value || 0));
        updateTheme({ borderRadius });
        setBorderRadius(borderRadius);
    };

    return (
        <SettingSection
            title={t('settings.sections.theme')}
            description={t('settings.descriptions.theme')}
        >
            <SettingRow label={t('settings.fields.themeMode')}>
                <Select
                    value={settings.theme.mode}
                    onChange={(event) => changeMode(event.target.value as 'light' | 'dark' | 'system')}
                >
                    <option value="light">{t('settings.options.light')}</option>
                    <option value="dark">{t('settings.options.dark')}</option>
                    <option value="system">{t('settings.options.system')}</option>
                </Select>
            </SettingRow>
            <SettingRow
                label={t('settings.fields.accentColor')}
                description={t('settings.descriptions.accentColor')}
            >
                <div className="settings-color">
                    <Input
                        type="color"
                        value={settings.theme.accentColor}
                        aria-label={t('settings.fields.accentColor')}
                        onChange={(event) => changeAccentColor(event.target.value)}
                    />
                    <Input
                        type="text"
                        value={settings.theme.accentColor}
                        maxLength={7}
                        dir="ltr"
                        onChange={(event) => changeAccentColor(event.target.value)}
                    />
                </div>
            </SettingRow>
            <SettingRow
                label={t('settings.fields.borderRadius')}
                description={t('settings.descriptions.borderRadius')}
            >
                <Input
                    type="number"
                    min="0"
                    max="24"
                    value={String(settings.theme.borderRadius)}
                    suffix="px"
                    onChange={(event) => changeBorderRadius(Number(event.target.value))}
                />
            </SettingRow>
        </SettingSection>
    );
};
