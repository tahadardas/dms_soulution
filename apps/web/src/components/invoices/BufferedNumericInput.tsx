import React, { useContext, useEffect, useId, useRef, useState } from 'react';
import { NumericEditSessionContext } from './numericEditSession';
import {
    normalizeArabicDigitsText,
    parseLocalizedNumberStrict,
    validateNumericDomain,
    type NumberLocaleHint,
    type NumericFieldKind
} from './invoiceGridUtils';

export interface BufferedNumericInputProps {
    value: number;
    /** Domain limits (maximum and decimal scale) applied on top of the precision check. */
    kind?: NumericFieldKind;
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
    kind,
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
    const [draft, setDraftState] = useState(() => formatCommittedValue(value, displayBlankWhenZero));
    const draftRef = useRef(draft);
    /** True from the first keystroke until the raw text has been accepted or reverted. */
    const dirtyRef = useRef(false);
    const composingRef = useRef(false);
    const commitRef = useRef<() => string | null>(() => null);
    const session = useContext(NumericEditSessionContext);
    const sessionId = useId();

    const setDraft = (next: string) => {
        draftRef.current = next;
        setDraftState(next);
    };
    const setDirty = (dirty: boolean) => {
        dirtyRef.current = dirty;
        session?.setPending(sessionId, dirty);
    };

    useEffect(() => {
        if (!session) return undefined;
        return session.register(sessionId, { commit: () => commitRef.current() });
    }, [session, sessionId]);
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

    /** Returns the validation error, or null once the raw text has been accepted. */
    const validateAndCommit = (rawText: string): string | null => {
        const reject = (message: string) => {
            publishError(message);
            return message;
        };
        const result = parseLocalizedNumberStrict(rawText, { locale, allowNegative });
        if (result.status === 'EMPTY') {
            publishError(null);
            if (value !== emptyValue) {
                onCommit(emptyValue);
            }
            setDraft(formatCommittedValue(emptyValue, displayBlankWhenZero));
            setDirty(false);
            return null;
        }
        if (result.status === 'AMBIGUOUS' || result.status === 'INVALID') {
            return reject(result.reason);
        }
        if (min !== undefined && result.value < min) {
            return reject(`القيمة يجب ألا تقل عن ${min}.`);
        }
        if (max !== undefined && result.value > max) {
            return reject(`القيمة يجب ألا تتجاوز ${max}.`);
        }
        const domainError = validateNumericDomain(result.normalized, kind);
        if (domainError) return reject(domainError);
        publishError(null);
        if (result.value !== value) {
            onCommit(result.value);
        }
        setDraft(normalizeArabicDigitsText(rawText).trim());
        setDirty(false);
        return null;
    };

    commitRef.current = () => {
        if (composingRef.current) return 'أكمل إدخال القيمة قبل الحفظ.';
        return dirtyRef.current ? validateAndCommit(draftRef.current) : null;
    };

    const handleChange = (event: React.ChangeEvent<HTMLInputElement>) => {
        const nextDraft = event.target.value;
        setDraft(nextDraft);
        setDirty(true);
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
        if (dirtyRef.current) validateAndCommit(draftRef.current);
    };

    const handleKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
        if (event.nativeEvent.isComposing) return;
        if (event.key === 'Escape') {
            event.preventDefault();
            publishError(null);
            setDraft(formatCommittedValue(value, displayBlankWhenZero));
            setDirty(false);
            return;
        }
        if (event.key === 'Enter') {
            if (dirtyRef.current && validateAndCommit(draftRef.current)) {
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
                onCompositionStart={() => {
                    composingRef.current = true;
                    setDirty(true);
                }}
                onCompositionEnd={() => {
                    composingRef.current = false;
                }}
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
