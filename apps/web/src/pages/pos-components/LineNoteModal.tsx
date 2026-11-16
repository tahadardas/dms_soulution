import { useEffect, useState } from 'react';
import { Button, Modal } from '@dms/ui';
import { useTranslation } from 'react-i18next';
import { CartItem } from '../../context/POSContext';
import { useApi } from '../../hooks/useApi';

const FALLBACK_QUICK_NOTES = [
    { key: 'no-spicy', en: 'No Spicy', ar: 'بدون شطة' },
    { key: 'extra-cheese', en: 'Extra Cheese', ar: 'جبنة زيادة' },
    { key: 'well-done', en: 'Well Done', ar: 'مطبوخ جيداً' },
    { key: 'no-onions', en: 'No Onions', ar: 'بدون بصل' }
];

type Preset = { id: number; label: string };

export const LineNoteModal = ({
    isOpen,
    onClose,
    item,
    onSave
}: {
    isOpen: boolean;
    onClose: () => void;
    item: CartItem | null;
    onSave: (note: string) => void;
}) => {
    const { t, i18n } = useTranslation();
    const isRTL = i18n.dir() === 'rtl';
    const api = useApi();
    const [noteText, setNoteText] = useState('');
    const [presets, setPresets] = useState<Preset[]>([]);
    const [presetsLoading, setPresetsLoading] = useState(false);

    useEffect(() => {
        if (item) setNoteText(item.note || '');
    }, [item, isOpen]);

    useEffect(() => {
        if (!isOpen || !item) {
            setPresets([]);
            return;
        }
        let cancelled = false;
        setPresetsLoading(true);
        api<Preset[]>(`/inventory/products/${item.id}/note-presets`)
            .then((data) => {
                if (cancelled) return;
                const arr = Array.isArray(data) ? data : (data as any)?.items || [];
                setPresets(arr.filter((p: any) => p?.label));
            })
            .catch(() => {
                if (!cancelled) setPresets([]);
            })
            .finally(() => {
                if (!cancelled) setPresetsLoading(false);
            });
        return () => {
            cancelled = true;
        };
    }, [api, isOpen, item?.id]);

    const handleChipClick = (chipText: string) => {
        setNoteText((prev) => {
            if (prev) return `${prev}, ${chipText}`;
            return chipText;
        });
    };

    const handleSave = () => {
        onSave(noteText);
        onClose();
    };

    if (!item) return null;

    return (
        <Modal isOpen={isOpen} onClose={onClose} title={t('pos.lineNote', 'ملاحظة خاصة بالصنف')}>
            <div className="pos-line-note-modal">
                <p className="pos-line-note-modal__product">{item.name}</p>
                <p className="pos-line-note-modal__hint">
                    {t('pos.lineNoteHelp', 'ستظهر هذه الملاحظة تحت هذا الصنف فقط في طلب المطبخ، مثل: بدون ثوم أو محمّر زيادة.')}
                </p>
                <textarea
                    className="pos-line-note-modal__textarea"
                    placeholder={t('pos.lineNotePlaceholder', 'Add a note...')}
                    value={noteText}
                    onChange={(e) => setNoteText(e.target.value)}
                    rows={3}
                    dir={isRTL ? 'rtl' : 'ltr'}
                />
                <div className="pos-line-note-modal__chips">
                    {(presets.length > 0
                        ? presets.map((p) => ({ key: String(p.id), ar: p.label, en: p.label }))
                        : FALLBACK_QUICK_NOTES
                    ).map((chip) => (
                        <button
                            key={chip.key}
                            type="button"
                            className="pos-chip"
                            onClick={() => handleChipClick(isRTL ? (chip as any).ar : (chip as any).en)}
                        >
                            {isRTL ? (chip as any).ar : (chip as any).en}
                        </button>
                    ))}
                    {presetsLoading && (
                        <span className="pos-line-note-modal__loading">{t('common.loading', '...')}</span>
                    )}
                </div>
                <div className="pos-line-note-modal__actions">
                    <Button variant="secondary" onClick={onClose}>
                        {t('common.cancel')}
                    </Button>
                    <Button variant="primary" onClick={handleSave}>
                        {t('common.save')}
                    </Button>
                </div>
            </div>
        </Modal>
    );
};
