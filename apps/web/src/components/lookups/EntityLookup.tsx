import React, { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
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

const LOCAL_PAGE_SIZE = 40;

interface FloatingMenuStyle {
    top?: number;
    bottom?: number;
    left: number;
    width: number;
    maxHeight: number;
    dir: 'rtl' | 'ltr';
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
    const menuRef = useRef<HTMLDivElement>(null);
    const localInputRef = useRef<HTMLInputElement | null>(null);
    const optionRefs = useRef<Array<HTMLButtonElement | null>>([]);
    const fetchSeqRef = useRef(0);
    const settledSeqRef = useRef(0);

    const [open, setOpen] = useState(false);
    const [query, setQuery] = useState(displayLabel);
    const [isEditing, setIsEditing] = useState(false);
    const [options, setOptions] = useState<LookupOption[]>(() => initialOptions.slice(0, LOCAL_PAGE_SIZE));
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState('');
    const [page, setPage] = useState(1);
    const [hasMore, setHasMore] = useState(false);
    const [activeIndex, setActiveIndex] = useState(-1);
    const [menuStyle, setMenuStyle] = useState<FloatingMenuStyle | null>(null);

    const effectiveDir: 'rtl' | 'ltr' = useMemo(() => {
        const containerDir = rootRef.current?.closest('[dir]')?.getAttribute('dir')
            || (typeof document !== 'undefined' ? document.documentElement.dir : 'ltr');
        return containerDir === 'rtl' ? 'rtl' : 'ltr';
    }, [open]);

    useEffect(() => {
        if (!isEditing) {
            setQuery(displayLabel);
        }
    }, [displayLabel, isEditing]);

    // Local pagination (page * LOCAL_PAGE_SIZE) when no async fetchOptions is supplied.
    useEffect(() => {
        if (fetchOptions) return;
        const trimmed = isEditing ? query.trim().toLowerCase() : '';
        const filtered = trimmed
            ? initialOptions.filter(opt =>
                opt.label.toLowerCase().includes(trimmed)
                || (opt.sublabel && opt.sublabel.toLowerCase().includes(trimmed))
            )
            : initialOptions;
        const limit = page * LOCAL_PAGE_SIZE;
        setOptions(filtered.slice(0, limit));
        setHasMore(filtered.length > limit);
        setActiveIndex(filtered.length > 0 ? 0 : -1);
    }, [fetchOptions, initialOptions, isEditing, page, query]);

    // Async server search with AbortController & monotonic sequence guard.
    useEffect(() => {
        if (!open || !fetchOptions) return;
        const controller = new AbortController();
        const searchTerm = isEditing ? query.trim() : '';
        const seq = fetchSeqRef.current + 1;
        fetchSeqRef.current = seq;
        setLoading(true);
        setError('');

        const timer = window.setTimeout(async () => {
            try {
                const res = await fetchOptions(searchTerm, page, controller.signal);
                if (controller.signal.aborted || fetchSeqRef.current !== seq) return;
                settledSeqRef.current = seq;
                setOptions(prev => (page === 1 ? res.options : [...prev, ...res.options]));
                setHasMore(Boolean(res.hasMore));
                if (page === 1) {
                    setActiveIndex(res.options.length > 0 ? 0 : -1);
                }
            } catch (err: any) {
                if (!controller.signal.aborted && err?.name !== 'AbortError' && fetchSeqRef.current === seq) {
                    setError(err?.message || t('common.loadError', 'تعذر تحميل النتائج'));
                }
            } finally {
                if (!controller.signal.aborted && fetchSeqRef.current === seq) {
                    setLoading(false);
                }
            }
        }, searchTerm ? 180 : 0);

        return () => {
            controller.abort();
            window.clearTimeout(timer);
        };
    }, [fetchOptions, isEditing, open, page, query, t]);

    // Outside click listener attached ONLY while open (zero cost for closed lookups).
    useEffect(() => {
        if (!open) return;
        const handleOutside = (event: MouseEvent) => {
            const target = event.target as Node;
            if (rootRef.current?.contains(target) || menuRef.current?.contains(target)) {
                return;
            }
            setOpen(false);
            setIsEditing(false);
            setQuery(displayLabel);
        };
        document.addEventListener('mousedown', handleOutside);
        return () => document.removeEventListener('mousedown', handleOutside);
    }, [displayLabel, open]);

    const updateFloatingPosition = useCallback(() => {
        if (!rootRef.current) return;
        const rect = rootRef.current.getBoundingClientRect();
        const viewportW = window.innerWidth;
        const viewportH = window.innerHeight;
        const margin = 8;
        const desiredWidth = Math.min(Math.max(rect.width, 260), Math.min(420, viewportW - margin * 2));
        const spaceBelow = viewportH - rect.bottom - margin;
        const spaceAbove = rect.top - margin;
        const openAbove = spaceBelow < 180 && spaceAbove > spaceBelow;
        const maxHeight = Math.max(120, Math.min(260, openAbove ? spaceAbove : spaceBelow));

        let left = effectiveDir === 'rtl' ? rect.right - desiredWidth : rect.left;
        left = Math.max(margin, Math.min(left, viewportW - desiredWidth - margin));

        setMenuStyle({
            top: openAbove ? undefined : rect.bottom + 2,
            bottom: openAbove ? viewportH - rect.top + 2 : undefined,
            left,
            width: desiredWidth,
            maxHeight,
            dir: effectiveDir
        });
    }, [effectiveDir]);

    useLayoutEffect(() => {
        if (!open) {
            setMenuStyle(null);
            return;
        }
        updateFloatingPosition();
        const handleReposition = () => updateFloatingPosition();
        window.addEventListener('resize', handleReposition);
        window.addEventListener('scroll', handleReposition, true);
        return () => {
            window.removeEventListener('resize', handleReposition);
            window.removeEventListener('scroll', handleReposition, true);
        };
    }, [open, updateFloatingPosition, options.length]);

    useEffect(() => {
        if (!open || activeIndex < 0) return;
        optionRefs.current[activeIndex]?.scrollIntoView({ block: 'nearest' });
    }, [activeIndex, open]);

    const assignRef = useCallback((el: HTMLInputElement | null) => {
        localInputRef.current = el;
        if (typeof inputRef === 'function') inputRef(el);
        else if (inputRef && 'current' in inputRef) {
            (inputRef as React.MutableRefObject<HTMLInputElement | null>).current = el;
        }
    }, [inputRef]);

    const closeWithoutSelection = useCallback(() => {
        setOpen(false);
        setIsEditing(false);
        setQuery(displayLabel);
    }, [displayLabel]);

    const handleChoose = (opt: LookupOption) => {
        setIsEditing(false);
        setOpen(false);
        setQuery(opt.label);
        onSelect(opt);
    };

    const handleKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
        if (event.nativeEvent.isComposing) return;

        if (event.key === 'Tab') {
            if (open) {
                closeWithoutSelection();
            }
            return;
        }

        if (open) {
            if (event.key === 'ArrowDown') {
                event.preventDefault();
                setActiveIndex(prev => (options.length === 0 ? -1 : Math.min(prev + 1, options.length - 1)));
                return;
            }
            if (event.key === 'ArrowUp') {
                event.preventDefault();
                setActiveIndex(prev => Math.max(prev - 1, 0));
                return;
            }
            if (event.key === 'Enter') {
                const searchStillInFlight = Boolean(fetchOptions) && (loading || fetchSeqRef.current !== settledSeqRef.current);
                if (searchStillInFlight) {
                    event.preventDefault();
                    return;
                }
                if (activeIndex >= 0 && options[activeIndex]) {
                    event.preventDefault();
                    handleChoose(options[activeIndex]);
                    return;
                }
                closeWithoutSelection();
                onCellKeyDown?.(event);
                return;
            }
            if (event.key === 'Escape') {
                event.preventDefault();
                event.stopPropagation();
                closeWithoutSelection();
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

    const activeDescendantId = open && activeIndex >= 0 && options[activeIndex]
        ? `${listboxId}-opt-${activeIndex}`
        : undefined;

    const menuNode = open && !disabled && menuStyle && typeof document !== 'undefined'
        ? createPortal(
            <div
                ref={menuRef}
                id={listboxId}
                role="listbox"
                dir={menuStyle.dir}
                className="dms-lookup__menu dms-lookup__menu--floating"
                style={{
                    position: 'fixed',
                    top: menuStyle.top !== undefined ? `${menuStyle.top}px` : undefined,
                    bottom: menuStyle.bottom !== undefined ? `${menuStyle.bottom}px` : undefined,
                    left: `${menuStyle.left}px`,
                    width: `${menuStyle.width}px`,
                    maxHeight: `${menuStyle.maxHeight}px`
                }}
            >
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
                            ref={(el) => {
                                optionRefs.current[idx] = el;
                            }}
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
            </div>,
            document.body
        )
        : null;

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
                    aria-autocomplete="list"
                    aria-label={ariaLabel || placeholder}
                    aria-expanded={open}
                    aria-controls={open ? listboxId : undefined}
                    aria-activedescendant={activeDescendantId}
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
            {menuNode}
        </div>
    );
};
