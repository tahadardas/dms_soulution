import React from 'react';
import { useTranslation } from 'react-i18next';

interface POSLayoutToolbarProps {
    templateName: string;
    isSaving: boolean;
    hasUnsavedChanges: boolean;
    onSave: () => void;
    onCancel: () => void;
    onReset: () => void;
    onToggleGrid: () => void;
    showGrid: boolean;
}

export const POSLayoutToolbar: React.FC<POSLayoutToolbarProps> = ({
    templateName,
    isSaving,
    hasUnsavedChanges,
    onSave,
    onCancel,
    onReset,
    onToggleGrid,
    showGrid
}) => {
    const { t } = useTranslation();

    return (
        <div className="pos-layout-editor__toolbar">
            <span className="pos-layout-editor__toolbar-title">
                {t('posLayout.editing', 'Editing: {{name}}', { name: templateName })}
            </span>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                <label style={{ fontSize: 12, cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 4 }}>
                    <input type="checkbox" checked={showGrid} onChange={onToggleGrid} />
                    {t('posLayout.showGrid', 'Grid')}
                </label>
                <button
                    className="pos-cart__submit"
                    onClick={onSave}
                    disabled={isSaving || !hasUnsavedChanges}
                    style={{ padding: '6px 16px', fontSize: 13 }}
                >
                    {isSaving ? t('common.loading', 'Saving...') : t('common.save')}
                </button>
                <button
                    className="pos-cart__notes-input"
                    onClick={onCancel}
                    style={{ padding: '6px 16px', fontSize: 13, cursor: 'pointer' }}
                >
                    {t('common.cancel')}
                </button>
                <button
                    onClick={onReset}
                    style={{ padding: '6px 16px', fontSize: 13, background: 'var(--pos-danger)', color: '#fff', border: 'none', borderRadius: 6, cursor: 'pointer' }}
                >
                    {t('posLayout.reset', 'Reset')}
                </button>
            </div>
        </div>
    );
};
