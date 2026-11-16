import React, { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { DateRange as CalendarDateRange, DayPickerProps } from 'react-day-picker';
import 'react-day-picker/style.css';
import { Input } from './Input';
import {
    formatDateOnly,
    getDatePresetRange,
    parseDateOnly,
    type DateOnlyRange,
    type DatePresetId
} from './dateOnly';
import './DateRangePicker.css';

export type DateRange = DateOnlyRange;

export interface DateRangePickerProps {
    value: DateRange;
    onChange: (range: DateRange) => void;
    label?: string;
    startLabel: string;
    endLabel: string;
    separatorLabel: string;
    locale?: 'ar' | 'en';
    timeZone?: string;
    minDate?: string;
    maxDate?: string;
    disabledDates?: Date[];
    showPresets?: boolean;
}

const PRESETS: DatePresetId[] = ['today', 'yesterday', 'last7', 'last30', 'thisMonth', 'lastMonth'];

const LazyDayPicker = React.lazy(async () => {
    const [{ DayPicker }, { arSA }, { enUS }] = await Promise.all([
        import('react-day-picker'),
        import('react-day-picker/locale/ar-SA'),
        import('react-day-picker/locale/en-US')
    ]);
    const Calendar: React.FC<DayPickerProps & { language: 'ar' | 'en' }> = ({ language, ...props }) => (
        <DayPicker {...props} locale={language === 'ar' ? arSA : enUS} />
    );
    return { default: Calendar };
});

const presetLabels: Record<'ar' | 'en', Record<DatePresetId, string>> = {
    ar: { today: 'اليوم', yesterday: 'أمس', last7: 'آخر 7 أيام', last30: 'آخر 30 يومًا', thisMonth: 'هذا الشهر', lastMonth: 'الشهر الماضي' },
    en: { today: 'Today', yesterday: 'Yesterday', last7: 'Last 7 days', last30: 'Last 30 days', thisMonth: 'This month', lastMonth: 'Last month' }
};

const resolveLocale = (value?: 'ar' | 'en'): 'ar' | 'en' => {
    if (value) return value;
    return typeof document !== 'undefined' && (document.documentElement.lang || '').toLowerCase().startsWith('ar') ? 'ar' : 'en';
};

export const DateRangePicker: React.FC<DateRangePickerProps> = ({
    value,
    onChange,
    label,
    startLabel,
    endLabel,
    separatorLabel,
    locale,
    timeZone = 'UTC',
    minDate,
    maxDate,
    disabledDates = [],
    showPresets = true
}) => {
    const language = resolveLocale(locale);
    const [open, setOpen] = useState(false);
    const [position, setPosition] = useState<React.CSSProperties>({});
    const triggerRef = useRef<HTMLButtonElement>(null);
    const popoverRef = useRef<HTMLDivElement>(null);
    const popoverId = useId();
    const selected = useMemo<CalendarDateRange | undefined>(() => {
        const from = parseDateOnly(value.startDate);
        const to = parseDateOnly(value.endDate);
        return from ? { from, to: to || from } : undefined;
    }, [value.endDate, value.startDate]);

    const updatePosition = () => {
        const trigger = triggerRef.current;
        if (!trigger) return;
        const rect = trigger.getBoundingClientRect();
        const width = Math.min(620, Math.max(310, window.innerWidth - 24));
        const left = Math.min(Math.max(12, rect.left), Math.max(12, window.innerWidth - width - 12));
        const estimatedHeight = 470;
        const top = rect.bottom + estimatedHeight <= window.innerHeight - 12
            ? rect.bottom + 8
            : Math.max(12, rect.top - estimatedHeight - 8);
        setPosition({ position: 'fixed', top, left, width, zIndex: 10020 });
    };

    useLayoutEffect(() => {
        if (!open) return;
        updatePosition();
        const handleViewportChange = () => updatePosition();
        window.addEventListener('resize', handleViewportChange);
        window.addEventListener('scroll', handleViewportChange, true);
        return () => {
            window.removeEventListener('resize', handleViewportChange);
            window.removeEventListener('scroll', handleViewportChange, true);
        };
    }, [open]);

    useEffect(() => {
        if (!open) return;
        const handlePointerDown = (event: PointerEvent) => {
            const target = event.target as Node;
            if (!popoverRef.current?.contains(target) && !triggerRef.current?.contains(target)) setOpen(false);
        };
        const handleKeyDown = (event: KeyboardEvent) => {
            if (event.key !== 'Escape') return;
            event.preventDefault();
            setOpen(false);
            triggerRef.current?.focus();
        };
        document.addEventListener('pointerdown', handlePointerDown);
        document.addEventListener('keydown', handleKeyDown);
        return () => {
            document.removeEventListener('pointerdown', handlePointerDown);
            document.removeEventListener('keydown', handleKeyDown);
        };
    }, [open]);

    const handleInputChange = (field: keyof DateRange, nextValue: string) => {
        onChange({ ...value, [field]: nextValue });
    };

    const handleCalendarSelect = (range: CalendarDateRange | undefined) => {
        if (!range?.from) return;
        onChange({
            startDate: formatDateOnly(range.from),
            endDate: formatDateOnly(range.to || range.from)
        });
    };

    const disabled = [
        ...(minDate && parseDateOnly(minDate) ? [{ before: parseDateOnly(minDate)! }] : []),
        ...(maxDate && parseDateOnly(maxDate) ? [{ after: parseDateOnly(maxDate)! }] : []),
        ...disabledDates
    ];

    return <div className="dms-date-range-picker">
        {label && <span className="dms-label">{label}</span>}
        <div className="dms-date-inputs">
            <Input type="date" value={value.startDate} min={minDate} max={maxDate} onChange={event => handleInputChange('startDate', event.target.value)} aria-label={startLabel} />
            <span className="dms-date-separator">{separatorLabel}</span>
            <Input type="date" value={value.endDate} min={value.startDate || minDate} max={maxDate} onChange={event => handleInputChange('endDate', event.target.value)} aria-label={endLabel} />
            <button
                ref={triggerRef}
                type="button"
                className="dms-date-calendar-trigger"
                aria-expanded={open}
                aria-controls={popoverId}
                aria-label={language === 'ar' ? 'فتح التقويم' : 'Open calendar'}
                onClick={() => setOpen(previous => !previous)}
            >📅</button>
        </div>
        {open && createPortal(<div
            ref={popoverRef}
            id={popoverId}
            className="dms-date-popover"
            style={position}
            role="dialog"
            aria-label={label || (language === 'ar' ? 'اختيار الفترة' : 'Choose date range')}
            dir={language === 'ar' ? 'rtl' : 'ltr'}
        >
            {showPresets && <div className="dms-date-presets" aria-label={language === 'ar' ? 'فترات جاهزة' : 'Preset ranges'}>
                {PRESETS.map(preset => <button key={preset} type="button" onClick={() => { onChange(getDatePresetRange(preset, new Date(), timeZone)); setOpen(false); triggerRef.current?.focus(); }}>
                    {presetLabels[language][preset]}
                </button>)}
            </div>}
            <React.Suspense fallback={<div className="dms-date-popover__loading" role="status">{language === 'ar' ? 'جارٍ تحميل التقويم…' : 'Loading calendar…'}</div>}>
                <LazyDayPicker
                    language={language}
                    mode="range"
                    selected={selected}
                    onSelect={handleCalendarSelect}
                    defaultMonth={selected?.from}
                    dir={language === 'ar' ? 'rtl' : 'ltr'}
                    disabled={disabled}
                    startMonth={parseDateOnly(minDate || '')}
                    endMonth={parseDateOnly(maxDate || '')}
                    navLayout="after"
                    showOutsideDays
                    fixedWeeks
                />
            </React.Suspense>
            <div className="dms-date-popover__footer">
                <span>{value.startDate || '—'} → {value.endDate || '—'}</span>
                <button type="button" onClick={() => { setOpen(false); triggerRef.current?.focus(); }}>{language === 'ar' ? 'تم' : 'Done'}</button>
            </div>
        </div>, document.body)}
    </div>;
};

export { getDatePresetRange, parseDateOnly, formatDateOnly } from './dateOnly';
