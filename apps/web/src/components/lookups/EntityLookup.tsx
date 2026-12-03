import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import './EntityLookup.css';

export interface LookupOption {
    id: string;
    label: string;
    sublabel?: string;
    data?: any;
}

interface EntityLookupProps {
    value: string;
    displayLabel?: string;
    placeholder?: string;
    ariaLabel?: string;
    disabled?: boolean;
    variant?: 'field' | 'cell';
    initialOptions?: LookupOption[];
    fetchOptions?: (query: string, page: number, signal: AbortSignal) => Promise<{ options: LookupOption[]; hasMore?: boolean }>;
    onSelect: (option: LookupOption | null) => void;
    onCellKeyDown?: (event: React.KeyboardEvent<HTMLInputElement>) => void;
    inputRef?: React.Ref<HTMLInputElement>;
    inputProps?: Record<string, string | number | undefined>;
    className?: string;
}

export const EntityLookup: React.FC<EntityLookupProps> = ({
    value,
    displayLabel = '',
    placeholder,
    ariaLabel,
    disabled = false,
    variant = 'field',
    initialOptions = [],
    fetchOptions,
    onSelect,
    onCellKeyDown,
    inputRef,
    inputProps,
    className = ''
}) => {
    const { t } = useTranslation();
    const listboxId = useId();
    const rootRef = useRef<HTMLDivElement>(null);
    const localInputRef = useRef<HTMLInputElement | null>(null);
    const [open, setOpen] = useState(false);
    const [query, setQuery] = useState(displayLabel);
    const [isEditing, setIsEditing] = useState(false);
    const [options, setOptions] = useState<LookupOption[]>(() => initialOptions.slice(0, 40));
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState('');
    const [page, setPage] = useState(1);
    const [hasMore, setHasMore] = useState(false);
    const [activeIndex, setActiveIndex] = useState(-1);

    useEffect(() => {
        if (!isEditing) {
            setQuery(displayLabel);
        }
    }, [displayLabel, isEditing]);

    useEffect(() => {
        if (!fetchOptions) {
            const trimmed = isEditing ? query.trim().toLowerCase() : '';
            const filtered = trimmed
                ? initialOptions.filter(opt =>
                    opt.label.toLowerCase().includes(trimmed)
                    || (opt.sublabel && opt.sublabel.toLowerCase().includes(trimmed))
                )
                : initialOptions;
            setOptions(filtered.slice(0, 40));
            setHasMore(filtered.length > 40);
        }
    }, [fetchOptions, initialOptions, isEditing, query]);

    useEffect(() => {
        if (!open || !fetchOptions) return;
        const controller = new AbortController();
        const searchTerm = isEditing ? query.trim() : '';
        const timer = window.setTimeout(async () => {
            setLoading(true);
            setError('');
            try {
                const res = await fetchOptions(searchTerm, page, controller.signal);
                if (controller.signal.aborted) return;
                setOptions(prev => (page === 1 ? res.options : [...prev, ...res.options]));
                setHasMore(Boolean(res.hasMore));
                setActiveIndex(res.options.length > 0 && page === 1 ? 0 : -1);
            } catch (err: any) {
                if (!controller.signal.aborted && err?.name !== 'AbortError') {
                    setError(err?.message || t('common.loadError', 'تعذر تحميل النتائج'));
                }
            } finally {
                if (!controller.signal.aborted) setLoading(false);
            }
        }, searchTerm ? 180 : 0);
        return () => {
            controller.abort();
            window.clearTimeout(timer);
        };
    }, [fetchOptions, isEditing, open, page, query, t]);

    useEffect(() => {
        const handleOutside = (event: MouseEvent) => {
            if (rootRef.current && !rootRef.current.contains(event.target as Node)) {
                setOpen(false);
                setIsEditing(false);
                setQuery(displayLabel);
            }
        };
        document.addEventListener('mousedown', handleOutside);
        return () => document.removeEventListener('mousedown', handleOutside);
    }, [displayLabel]);

    const assignRef = useCallback((el: HTMLInputElement | null) => {
        localInputRef.current = el;
        if (typeof inputRef === 'function') inputRef(el);
        else if (inputRef && 'current' in inputRef) (inputRef as React.MutableRefObject<HTMLInputElement | null>).current = el;
    }, [inputRef]);

    const handleChoose = (opt: LookupOption) => {
        setIsEditing(false);
        setOpen(false);
        setQuery(opt.label);
        onSelect(opt);
    };

    const handleKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
        if (open) {
            if (event.key === 'ArrowDown') {
                event.preventDefault();
                setActiveIndex(prev => Math.min(prev + 1, options.length - 1));
                return;
            }
            if (event.key === 'ArrowUp') {
                event.preventDefault();
                setActiveIndex(prev => Math.max(prev - 1, 0));
                return;
            }
            if (event.key === 'Enter' && activeIndex >= 0 && options[activeIndex]) {
                event.preventDefault();
                handleChoose(options[activeIndex]);
                return;
            }
            if (event.key === 'Escape') {
                event.preventDefault();
                setOpen(false);
                setIsEditing(false);
                setQuery(displayLabel);
                return;
            }
        } else if (event.key === 'ArrowDown' && event.altKey) {
            event.preventDefault();
            setPage(1);
            setOpen(true);
            return;
        }
        onCellKeyDown?.(event);
    };

    return (
        <div
            ref={rootRef}
            className={`dms-lookup dms-lookup--${variant} ${className}`}
        >
            <div className="dms-lookup__control">
                <input
                    ref={assignRef}
                    type="text"
                    role="combobox"
                    aria-label={ariaLabel || placeholder}
                    aria-expanded={open}
                    aria-controls={open ? listboxId : undefined}
                    aria-activedescendant={open && activeIndex >= 0 ? `${listboxId}-opt-${activeIndex}` : undefined}
                    autoComplete="off"
                    className="dms-lookup__input"
                    value={isEditing ? query : (displayLabel || '')}
                    placeholder={placeholder}
                    disabled={disabled}
                    {...inputProps}
                    onFocus={() => {
                        if (disabled) return;
                        setPage(1);
                        setOpen(true);
                    }}
                    onChange={(event) => {
                        setIsEditing(true);
                        setQuery(event.target.value);
                        setPage(1);
                        setOpen(true);
                    }}
                    onKeyDown={handleKeyDown}
                />
                {value && !disabled && (
                    <button
                        type="button"
                        className="dms-lookup__clear"
                        aria-label={t('common.clear', 'مسح')}
                        onMouseDown={(event) => event.preventDefault()}
                        onClick={() => {
                            setIsEditing(false);
                            setQuery('');
                            onSelect(null);
                            localInputRef.current?.focus();
                        }}
                    >
                        ×
                    </button>
                )}
            </div>
            {open && !disabled && (
                <div id={listboxId} role="listbox" className="dms-lookup__menu">
                    {loading && options.length === 0 && (
                        <div className="dms-lookup__status" role="status">{t('common.loading', 'جاري البحث...')}</div>
                    )}
                    {error && (
                        <div className="dms-lookup__status dms-lookup__status--error" role="alert">{error}</div>
                    )}
                    {!loading && !error && options.length === 0 && (
                        <div className="dms-lookup__status" role="status">{t('common.noResults', 'لا توجد نتائج مطابقة')}</div>
                    )}
                    {options.map((opt, idx) => {
                        const isSelected = String(opt.id) === String(value);
                        const isActive = idx === activeIndex;
                        return (
                            <button
                                key={opt.id}
                                id={`${listboxId}-opt-${idx}`}
                                type="button"
                                role="option"
                                aria-selected={isSelected}
                                className={`dms-lookup__option ${isActive ? 'is-active' : ''} ${isSelected ? 'is-selected' : ''}`}
                                onMouseDown={(event) => event.preventDefault()}
                                onClick={() => handleChoose(opt)}
                            >
                                <span className="dms-lookup__option-label">{opt.label}</span>
                                {opt.sublabel && <span className="dms-lookup__option-sub">{opt.sublabel}</span>}
                            </button>
                        );
                    })}
                    {hasMore && !loading && (
                        <button
                            type="button"
                            className="dms-lookup__more"
                            onMouseDown={(event) => event.preventDefault()}
                            onClick={() => setPage(prev => prev + 1)}
                        >
                            {t('common.loadMore', 'تحميل المزيد')}
                        </button>
                    )}
                </div>
            )}
        </div>
    );
};
