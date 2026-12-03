import React, { useEffect, useState } from 'react';
import {
    normalizeArabicDigitsText,
    parseLocalizedNumberStrict,
    type NumberLocaleHint
} from './invoiceGridUtils';

export interface BufferedNumericInputProps {
    value: number;
    onCommit: (nextValue: number) => void;
    onValidityChange?: (fieldKey: string, errorMessage: string | null) => void;
    fieldKey?: string;
    locale?: NumberLocaleHint;
    allowNegative?: boolean;
    min?: number;
    max?: number;
    emptyValue?: number;
    displayBlankWhenZero?: boolean;
    placeholder?: string;
    disabled?: boolean;
    className?: string;
    ariaLabel?: string;
    onKeyDown?: (event: React.KeyboardEvent<HTMLInputElement>) => void;
    inputProps?: React.InputHTMLAttributes<HTMLInputElement> & Record<string, unknown>;
}

const formatCommittedValue = (value: number, blankWhenZero: boolean): string => {
    if (blankWhenZero && value === 0) return '';
    return String(value);
};

/**
 * Buffered numeric input for accounting cells and totals.
 * Keeps raw user text while editing, rejects invalid/ambiguous input on blur/Enter
 * without guessing or resetting previous values to zero, and exposes validation state.
 */
export const BufferedNumericInput: React.FC<BufferedNumericInputProps> = ({
    value,
    onCommit,
    onValidityChange,
    fieldKey = '',
    locale = 'auto',
    allowNegative = false,
    min,
    max,
    emptyValue = 0,
    displayBlankWhenZero = true,
    placeholder = '0.00',
    disabled = false,
    className = '',
    ariaLabel,
    onKeyDown,
    inputProps
}) => {
    const [focused, setFocused] = useState(false);
    const [draft, setDraft] = useState(() => formatCommittedValue(value, displayBlankWhenZero));
    const [error, setError] = useState<string | null>(null);

    useEffect(() => {
        if (!focused && !error) {
            setDraft(formatCommittedValue(value, displayBlankWhenZero));
        }
    }, [value, displayBlankWhenZero, focused, error]);

    useEffect(() => {
        return () => {
            if (fieldKey && onValidityChange) {
                onValidityChange(fieldKey, null);
            }
        };
    }, [fieldKey, onValidityChange]);

    const publishError = (nextError: string | null) => {
        setError(nextError);
        if (fieldKey && onValidityChange) {
            onValidityChange(fieldKey, nextError);
        }
    };

    const validateAndCommit = (rawText: string): boolean => {
        const result = parseLocalizedNumberStrict(rawText, { locale, allowNegative });
        if (result.status === 'EMPTY') {
            publishError(null);
            if (value !== emptyValue) {
                onCommit(emptyValue);
            }
            setDraft(formatCommittedValue(emptyValue, displayBlankWhenZero));
            return true;
        }
        if (result.status === 'AMBIGUOUS' || result.status === 'INVALID') {
            publishError(result.reason);
            return false;
        }
        if (min !== undefined && result.value < min) {
            publishError(`القيمة يجب ألا تقل عن ${min}.`);
            return false;
        }
        if (max !== undefined && result.value > max) {
            publishError(`القيمة يجب ألا تتجاوز ${max}.`);
            return false;
        }
        publishError(null);
        if (result.value !== value) {
            onCommit(result.value);
        }
        setDraft(normalizeArabicDigitsText(rawText).trim());
        return true;
    };

    const handleChange = (event: React.ChangeEvent<HTMLInputElement>) => {
        const nextDraft = event.target.value;
        setDraft(nextDraft);
        if (error) {
            // Clear stale error proactively only if current draft parses cleanly or is empty.
            const probe = parseLocalizedNumberStrict(nextDraft, { locale, allowNegative });
            if (probe.status === 'EMPTY' || probe.status === 'VALID') {
                publishError(null);
            }
        }
    };

    const handleFocus = () => {
        setFocused(true);
        if (!error && displayBlankWhenZero && value === 0 && draft === '') {
            setDraft('');
        }
    };

    const handleBlur = () => {
        setFocused(false);
        validateAndCommit(draft);
    };

    const handleKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
        if (event.nativeEvent.isComposing) return;
        if (event.key === 'Escape') {
            event.preventDefault();
            publishError(null);
            setDraft(formatCommittedValue(value, displayBlankWhenZero));
            return;
        }
        if (event.key === 'Enter') {
            const ok = validateAndCommit(draft);
            if (!ok) {
                event.preventDefault();
                return;
            }
        }
        onKeyDown?.(event);
    };

    return (
        <div className="dms-buffered-num-wrap">
            <input
                {...inputProps}
                type="text"
                inputMode="decimal"
                dir="ltr"
                className={`${className}${error ? ' dms-cell-invalid' : ''}`}
                aria-label={ariaLabel}
                aria-invalid={error ? 'true' : undefined}
                title={error || undefined}
                value={draft}
                placeholder={placeholder}
                disabled={disabled}
                onFocus={handleFocus}
                onBlur={handleBlur}
                onChange={handleChange}
                onKeyDown={handleKeyDown}
            />
            {error && (
                <div className="dms-buffered-num-error" role="alert">
                    {error}
                </div>
            )}
        </div>
    );
};
