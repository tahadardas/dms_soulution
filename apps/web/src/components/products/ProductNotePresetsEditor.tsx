import React, { useState } from 'react';
import { Button, Input } from '@dms/ui';
import { Trash2, Plus } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import '../../styles/ProductFormPage.css';

export interface PresetDraft {
    id?: number | string;
    label: string;
}

export interface ProductNotePresetsEditorProps {
    presets: PresetDraft[];
    onChange: (presets: PresetDraft[]) => void;
    disabled?: boolean;
}

export const ProductNotePresetsEditor: React.FC<ProductNotePresetsEditorProps> = ({ presets, onChange, disabled }) => {
    const { t } = useTranslation();
    const [draft, setDraft] = useState('');

    const handleAdd = () => {
        const label = draft.trim();
        if (!label) return;
        if (label.length > 80) return;
        // prevent duplicates (case-insensitive)
        const exists = presets.some((p) => p.label.trim().toLowerCase() === label.toLowerCase());
        if (exists) return;
        if (presets.length >= 20) return;
        onChange([...presets, { label }]);
        setDraft('');
    };

    const handleRemove = (index: number) => {
        onChange(presets.filter((_, i) => i !== index));
    };

    const handleEdit = (index: number, value: string) => {
        const next = [...presets];
        next[index] = { ...next[index], label: value };
        onChange(next);
    };

    const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
        if (e.key === 'Enter') {
            e.preventDefault();
            handleAdd();
        }
    };

    return (
        <div className="product-note-presets-editor">
            <div className="product-note-presets-editor__add">
                <Input
                    value={draft}
                    onChange={(e) => setDraft(e.target.value)}
                    onKeyDown={handleKeyDown}
                    placeholder={t('products.form.notePresets.placeholder', 'مثال: بدون دبس، مع حد...')}
                    disabled={disabled || presets.length >= 20}
                    maxLength={80}
                />
                <Button type="button" variant="secondary" size="sm" onClick={handleAdd} disabled={disabled || !draft.trim() || presets.length >= 20}>
                    <Plus size={16} />
                    {t('common.add', 'إضافة')}
                </Button>
            </div>

            {presets.length > 0 ? (
                <div className="product-note-presets-editor__list">
                    {presets.map((preset, idx) => (
                        <div key={idx} className="product-note-presets-editor__item">
                            <Input
                                value={preset.label}
                                onChange={(e) => handleEdit(idx, e.target.value)}
                                disabled={disabled}
                                maxLength={80}
                                placeholder={t('products.form.notePresets.placeholder', 'نص الملاحظة')}
                            />
                            <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                onClick={() => handleRemove(idx)}
                                disabled={disabled}
                                aria-label={t('common.remove', 'حذف')}
                            >
                                <Trash2 size={16} />
                            </Button>
                        </div>
                    ))}
                </div>
            ) : (
                <p className="product-note-presets-editor__empty">
                    {t('products.form.notePresets.empty', 'لا توجد ملاحظات سريعة. أضف خيارات مثل: بدون دبس، بدون حد، مع دبس...')}
                </p>
            )}

            <p className="product-note-presets-editor__hint">
                {t('products.form.notePresets.hint', 'ستظهر هذه الخيارات كأزرار سريعة عند إضافة ملاحظة للمنتج في نقطة البيع. الحد الأقصى 20.')}{' '}
                {presets.length}/20
            </p>
        </div>
    );
};

export default ProductNotePresetsEditor;
