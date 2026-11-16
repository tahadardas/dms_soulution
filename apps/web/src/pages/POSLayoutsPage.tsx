import React, { useEffect, useState, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { useApi } from '../hooks/useApi';
import { useConfirmDialog, useToast } from '@dms/ui';
import { PERMISSIONS } from '../lib/permissions';
import { useCan } from '../hooks/useCan';
import { createPOSLayoutService, LayoutTemplate } from '../services/posLayoutService';
import PermissionGate from '../components/PermissionGate';

const MODE_LABELS: Record<string, string> = {
    RESTAURANT: 'مطعم',
    FAST_FOOD: 'وجبات سريعة',
    CAFE: 'كافيه',
    DELIVERY: 'توصيل',
    CUSTOM: 'مخصص'
};

const SCREEN_LABELS: Record<string, string> = {
    DESKTOP: 'كمبيوتر',
    TOUCH_LARGE: 'شاشة لمس كبيرة',
    TABLET: 'تابلت',
    COMPACT: 'مدمج'
};

const POSLayoutsPage: React.FC = () => {
    const { t } = useTranslation();
    const api = useApi();
    const navigate = useNavigate();
    const toast = useToast();
    const { confirm, confirmationDialog } = useConfirmDialog();
    const service = createPOSLayoutService(api);
    const canManage = useCan(PERMISSIONS.POS_LAYOUT_MANAGE);

    const [templates, setTemplates] = useState<LayoutTemplate[]>([]);
    const [loading, setLoading] = useState(true);
    const [showCreate, setShowCreate] = useState(false);
    const [newName, setNewName] = useState('');

    const load = useCallback(async () => {
        setLoading(true);
        try {
            const data = await service.listTemplates(true);
            setTemplates(data);
        } catch (err: any) {
            toast.error(err?.message || 'فشل تحميل القوالب.');
        }
        setLoading(false);
    }, []);

    useEffect(() => { load(); }, [load]);

    const handleCreate = async () => {
        if (!newName.trim()) {
            toast.error('اسم القالب مطلوب.');
            return;
        }
        try {
            const defaultLayout = {
                version: 1 as const,
                grid: { columns: 12, rowHeight: 72, gap: 8, breakpoints: { desktop: 1200, tablet: 768 } },
                widgets: [
                    { id: 'top-bar', type: 'POS_TOP_BAR' as const, x: 0, y: 0, w: 12, h: 1, locked: true, required: true, visible: true, props: {} },
                    { id: 'product-grid', type: 'PRODUCT_GRID' as const, x: 0, y: 1, w: 8, h: 5, locked: false, required: true, visible: true, props: {} },
                    { id: 'cart-panel', type: 'CART_PANEL' as const, x: 8, y: 1, w: 4, h: 5, locked: false, required: true, visible: true, props: {} },
                    { id: 'payment-actions', type: 'PAYMENT_ACTIONS' as const, x: 8, y: 6, w: 4, h: 1, locked: true, required: true, visible: true, props: {} },
                    { id: 'pending-sync', type: 'PENDING_SYNC_STATUS' as const, x: 0, y: 6, w: 8, h: 1, locked: true, required: true, visible: true, props: {} }
                ]
            };
            await service.createTemplate({
                name: newName.trim(),
                description: '',
                layout_json: defaultLayout,
                screen_type: 'DESKTOP',
                mode: 'RESTAURANT',
                is_active: true
            });
            toast.success('تم إنشاء القالب.');
            setNewName('');
            setShowCreate(false);
            await load();
        } catch (err: any) {
            toast.error(err?.message || 'فشل إنشاء القالب.');
        }
    };

    const handleDelete = async (id: string) => {
        if (!await confirm({ title: t('posLayout.confirmDeleteTitle'), message: t('posLayout.confirmDeleteMessage'), destructive: true })) return;
        try {
            await service.deleteTemplate(id);
            toast.success('تم حذف القالب.');
            await load();
        } catch (err: any) {
            toast.error(err?.message || 'فشل حذف القالب.');
        }
    };

    const handleClone = async (id: string) => {
        try {
            await service.cloneTemplate(id);
            toast.success('تم نسخ القالب.');
            await load();
        } catch (err: any) {
            toast.error(err?.message || 'فشل نسخ القالب.');
        }
    };

    if (loading) {
        return <div className="pos-layout-pages"><p>جاري التحميل...</p></div>;
    }

    return (
        <div className="pos-layout-pages">
            {confirmationDialog}
            <div className="pos-layout-pages__header">
                <h1 className="pos-layout-pages__title">{t('posLayout.pageTitle', 'قوالب تخطيط نقاط البيع')}</h1>
                <PermissionGate perm={PERMISSIONS.POS_LAYOUT_MANAGE}>
                    <div className="pos-layout-pages__actions">
                        <button
                            className="pos-cart__submit"
                            onClick={() => setShowCreate(prev => !prev)}
                            style={{ padding: '8px 20px' }}
                        >
                            {t('posLayout.createTemplate', 'إنشاء قالب')}
                        </button>
                    </div>
                </PermissionGate>
            </div>

            {showCreate && (
                <div style={{ display: 'flex', gap: 8, marginBottom: 20, alignItems: 'center' }}>
                    <input
                        className="pos-cart__notes-input"
                        placeholder="اسم القالب"
                        value={newName}
                        onChange={e => setNewName(e.target.value)}
                        style={{ flex: 1 }}
                    />
                    <button className="pos-cart__submit" onClick={handleCreate} style={{ padding: '8px 16px' }}>
                        {t('common.save')}
                    </button>
                    <button onClick={() => setShowCreate(false)} style={{ padding: '8px 16px', cursor: 'pointer' }}>
                        {t('common.cancel')}
                    </button>
                </div>
            )}

            {templates.length === 0 && (
                <p style={{ color: 'var(--pos-text-secondary)', textAlign: 'center', marginTop: 40 }}>
                    {t('posLayout.noTemplates', 'لا توجد قوالب بعد. قم بإنشاء أول قالب.')}
                </p>
            )}

            <div className="pos-layout-grid">
                {templates.map(template => (
                    <div key={template.id} className="pos-layout-template-card">
                        <div className="pos-layout-template-card__header">
                            <span className="pos-layout-template-card__name">{template.name}</span>
                            {template.is_system ? (
                                <span className="pos-layout-template-card__badge">{t('posLayout.system', 'نظامي')}</span>
                            ) : null}
                        </div>
                        <div className="pos-layout-template-card__meta">
                            {MODE_LABELS[template.mode] || template.mode} - {SCREEN_LABELS[template.screen_type] || template.screen_type}
                        </div>
                        <div className="pos-layout-template-card__actions">
                            <button
                                className="pos-cart__submit"
                                onClick={() => navigate(`/settings/pos-layouts/${template.id}/edit`)}
                                style={{ padding: '4px 12px', fontSize: 12 }}
                            >
                                {t('posLayout.edit', 'تعديل')}
                            </button>
                            <button
                                onClick={() => handleClone(template.id)}
                                style={{ padding: '4px 12px', fontSize: 12, cursor: 'pointer', border: '1px solid #ddd', borderRadius: 4, background: '#fff' }}
                            >
                                {t('posLayout.clone', 'نسخ')}
                            </button>
                            {!template.is_system && canManage && (
                                <button
                                    onClick={() => handleDelete(template.id)}
                                    style={{ padding: '4px 12px', fontSize: 12, cursor: 'pointer', border: '1px solid var(--pos-danger)', borderRadius: 4, background: '#fff', color: 'var(--pos-danger)' }}
                                >
                                    {t('common.delete')}
                                </button>
                            )}
                        </div>
                    </div>
                ))}
            </div>
        </div>
    );
};

export default POSLayoutsPage;
