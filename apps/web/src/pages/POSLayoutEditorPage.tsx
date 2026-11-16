import React, { useEffect, useState, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { useParams, useNavigate } from 'react-router-dom';
import { useApi } from '../hooks/useApi';
import { useConfirmDialog, useToast } from '@dms/ui';
import type { POSLayout } from '@dms/shared';
import { createPOSLayoutService } from '../services/posLayoutService';
import type { LayoutTemplate } from '../services/posLayoutService';
import { POSLayoutEditor } from '../components/pos-layout/POSLayoutEditor';
import '../components/pos-layout/POSLayoutBuilder.css';

const POSLayoutEditorPage: React.FC = () => {
    const { t } = useTranslation();
    const { id } = useParams<{ id: string }>();
    const api = useApi();
    const navigate = useNavigate();
    const toast = useToast();
    const { confirm, confirmationDialog } = useConfirmDialog();
    const service = createPOSLayoutService(api);

    const [template, setTemplate] = useState<LayoutTemplate | null>(null);
    const [layout, setLayout] = useState<POSLayout | null>(null);
    const [loading, setLoading] = useState(true);
    const [isSaving, setIsSaving] = useState(false);

    useEffect(() => {
        if (!id) return;
        setLoading(true);
        service.getTemplate(id)
            .then(data => {
                setTemplate(data);
                setLayout(JSON.parse(data.layout_json) as POSLayout);
            })
            .catch((err: any) => {
                toast.error(err?.message || 'فشل تحميل القالب.');
                navigate('/settings/pos-layouts');
            })
            .finally(() => setLoading(false));
    }, [id]);

    const handleSave = useCallback(async (newLayout: POSLayout) => {
        if (!id) return;
        setIsSaving(true);
        try {
            await service.updateTemplate(id, { layout_json: newLayout });
            toast.success(t('posLayout.saved', 'تم حفظ التخطيط.'));
        } catch (err: any) {
            toast.error(err?.message || 'فشل حفظ التخطيط.');
        }
        setIsSaving(false);
    }, [id, service, toast, t]);

    const handleReset = useCallback(async () => {
        if (!id) return;
        if (!await confirm({ title: t('posLayout.confirmResetTitle'), message: t('posLayout.confirmResetMessage'), destructive: true })) return;
        try {
            const refreshed = await service.getTemplate(id);
            setLayout(JSON.parse(refreshed.layout_json) as POSLayout);
            toast.success(t('posLayout.resetDone', 'تمت إعادة التعيين.'));
        } catch (err: any) {
            toast.error(err?.message || 'فشل إعادة التعيين.');
        }
    }, [id, service, toast, t]);

    if (loading) {
        return <div className="pos-layout-pages"><p>جاري التحميل...</p></div>;
    }

    if (!template || !layout) {
        return <div className="pos-layout-pages"><p>القالب غير موجود.</p></div>;
    }

    return (
        <div style={{ height: 'calc(100vh - 60px)', display: 'flex', flexDirection: 'column' }}>
            <POSLayoutEditor
                initialLayout={layout}
                templateName={template.name}
                isSaving={isSaving}
                onSave={handleSave}
                onCancel={() => navigate('/settings/pos-layouts')}
                onReset={handleReset}
            />
            {confirmationDialog}
        </div>
    );
};

export default POSLayoutEditorPage;
