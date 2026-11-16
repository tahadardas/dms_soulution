import React, { useEffect, useState, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { useApi } from '../hooks/useApi';
import { useConfirmDialog, useToast } from '@dms/ui';
import { PERMISSIONS } from '../lib/permissions';
import { createPOSLayoutService, LayoutTemplate, StationLayout } from '../services/posLayoutService';
import PermissionGate from '../components/PermissionGate';

const STATION_ID_KEY = 'pos_station_id';

function getStoredStationId(): string {
    try {
        return localStorage.getItem(STATION_ID_KEY) || '';
    } catch {
        return '';
    }
}

const POSStationLayoutPage: React.FC = () => {
    const { t } = useTranslation();
    const api = useApi();
    const toast = useToast();
    const { confirm, confirmationDialog } = useConfirmDialog();
    const service = createPOSLayoutService(api);
    const [stationId, setStationId] = useState(getStoredStationId());
    const [templates, setTemplates] = useState<LayoutTemplate[]>([]);
    const [stationLayout, setStationLayout] = useState<StationLayout | null>(null);
    const [selectedTemplateId, setSelectedTemplateId] = useState<string>('');
    const [loading, setLoading] = useState(true);
    const [saving, setSaving] = useState(false);

    const load = useCallback(async () => {
        setLoading(true);
        try {
            const [tmpls, sl] = await Promise.all([
                service.listTemplates(),
                stationId ? service.getStationLayout(stationId).catch(() => null) : Promise.resolve(null)
            ]);
            setTemplates(tmpls);
            setStationLayout(sl);
            if (sl?.layout_template_id) {
                setSelectedTemplateId(sl.layout_template_id);
            }
        } catch {
            // ignore
        }
        setLoading(false);
    }, [stationId]);

    useEffect(() => { load(); }, [load]);

    const handleAssign = async () => {
        if (!stationId.trim()) {
            toast.error('معرف المحطة مطلوب.');
            return;
        }
        setSaving(true);
        try {
            const result = await service.assignLayoutToStation(stationId.trim(), {
                layout_template_id: selectedTemplateId || null,
                layout_json: null
            });
            setStationLayout(result);
            localStorage.setItem(STATION_ID_KEY, stationId.trim());
            toast.success('تم تعيين التخطيط للمحطة.');
        } catch (err: any) {
            toast.error(err?.message || 'فشل تعيين التخطيط.');
        }
        setSaving(false);
    };

    const handleReset = async () => {
        if (!stationId.trim()) return;
        if (!await confirm({ title: t('posLayout.confirmStationResetTitle'), message: t('posLayout.confirmStationResetMessage'), destructive: true })) return;
        setSaving(true);
        try {
            await service.resetStationLayout(stationId.trim());
            setStationLayout(null);
            setSelectedTemplateId('');
            toast.success('تم إعادة تعيين تخطيط المحطة.');
        } catch (err: any) {
            toast.error(err?.message || 'فشل إعادة التعيين.');
        }
        setSaving(false);
    };

    return (
        <div className="pos-layout-pages" style={{ maxWidth: 600 }}>
            {confirmationDialog}
            <div className="pos-layout-pages__header">
                <h1 className="pos-layout-pages__title">{t('posLayout.stationTitle', 'إعدادات تخطيط المحطة')}</h1>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    <label style={{ fontSize: 13, fontWeight: 600 }}>{t('posLayout.stationId', 'معرف المحطة')}</label>
                    <input
                        className="pos-cart__notes-input"
                        value={stationId}
                        onChange={e => setStationId(e.target.value)}
                        placeholder="station-id"
                        dir="ltr"
                    />
                </div>

                {loading ? (
                    <p>جاري التحميل...</p>
                ) : (
                    <>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                            <label style={{ fontSize: 13, fontWeight: 600 }}>{t('posLayout.selectTemplate', 'اختيار قالب')}</label>
                            <select
                                className="pos-cart__notes-input"
                                value={selectedTemplateId}
                                onChange={e => setSelectedTemplateId(e.target.value)}
                                style={{ padding: '8px 12px' }}
                            >
                                <option value="">{t('posLayout.noTemplate', 'بدون قالب')}</option>
                                {templates.map(t => (
                                    <option key={t.id} value={t.id}>{t.name}</option>
                                ))}
                            </select>
                        </div>

                        {stationLayout && (
                            <div style={{ fontSize: 12, color: 'var(--pos-text-secondary)', padding: '8px 12px', background: 'var(--pos-bg)', borderRadius: 6 }}>
                                {t('posLayout.currentAssignment', 'التعيين الحالي:')} {stationLayout.layout_template_id || t('posLayout.customLayout', 'تخطيط مخصص')}
                            </div>
                        )}

                        <PermissionGate perm={PERMISSIONS.POS_LAYOUT_ASSIGN}>
                            <div style={{ display: 'flex', gap: 8 }}>
                                <button
                                    className="pos-cart__submit"
                                    onClick={handleAssign}
                                    disabled={saving || !stationId.trim()}
                                    style={{ flex: 1 }}
                                >
                                    {saving ? t('common.loading', 'Saving...') : t('posLayout.assign', 'تعيين')}
                                </button>
                                <button
                                    onClick={handleReset}
                                    disabled={saving || !stationId.trim() || !stationLayout}
                                    style={{ padding: '8px 16px', border: '1px solid var(--pos-danger)', borderRadius: 6, background: '#fff', color: 'var(--pos-danger)', cursor: 'pointer' }}
                                >
                                    {t('posLayout.resetStation', 'إعادة تعيين')}
                                </button>
                            </div>
                        </PermissionGate>
                    </>
                )}
            </div>
        </div>
    );
};

export default POSStationLayoutPage;
