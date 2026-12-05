import React from 'react';
import './Input.css';

const normalizeArabicNumericDigits = (value: string): string =>
    value
        .replace(/[٠-٩]/g, (digit) => String(digit.charCodeAt(0) - 0x0660))
        .replace(/[۰-۹]/g, (digit) => String(digit.charCodeAt(0) - 0x06F0))
        .replace(/٫/g, '.');

export interface InputProps extends React.InputHTMLAttributes<HTMLInputElement | HTMLTextAreaElement> {
    label?: string;
    error?: string;
    hint?: string;
    suffix?: string;
    prefix?: string;
    multiline?: boolean;
    rows?: number;
    normalizeArabicDigits?: boolean;
}

export const Input = React.forwardRef<HTMLInputElement | HTMLTextAreaElement, InputProps>(
    ({ className = '', label, error, hint, suffix, prefix, id, multiline, normalizeArabicDigits, onChange, ...props }, ref) => {
        const generatedId = React.useId();
        const inputId = id || generatedId;
        const hintId = hint ? `${inputId}-hint` : undefined;
        const errorId = error ? `${inputId}-error` : undefined;
        const describedBy = [props['aria-describedby'], hintId, errorId].filter(Boolean).join(' ') || undefined;

        const handleInputChange = (event: React.ChangeEvent<HTMLInputElement>) => {
            if (normalizeArabicDigits && event.target.value) {
                const normalized = normalizeArabicNumericDigits(event.target.value);
                if (normalized !== event.target.value) {
                    event.target.value = normalized;
                }
            }
            (onChange as React.ChangeEventHandler<HTMLInputElement> | undefined)?.(event);
        };

        return (
            <div className="dms-input-wrapper">
                {label && <label htmlFor={inputId} className="dms-label">{label}</label>}
                <div className={`dms-input-container ${error ? 'dms-input-container--error' : ''} ${multiline ? 'dms-input-container--multiline' : ''}`}>
                    {prefix && <span className="dms-input-prefix">{prefix}</span>}
                    {multiline ? (
                        <textarea
                            ref={ref as React.Ref<HTMLTextAreaElement>}
                            id={inputId}
                            className={`dms-input dms-textarea ${className}`}
                            aria-invalid={Boolean(error) || props['aria-invalid'] || undefined}
                            aria-describedby={describedBy}
                            onChange={onChange as React.ChangeEventHandler<HTMLTextAreaElement> | undefined}
                            {...(props as React.TextareaHTMLAttributes<HTMLTextAreaElement>)}
                        />
                    ) : (
                        <input
                            ref={ref as React.Ref<HTMLInputElement>}
                            id={inputId}
                            className={`dms-input ${className}`}
                            aria-invalid={Boolean(error) || props['aria-invalid'] || undefined}
                            aria-describedby={describedBy}
                            onChange={handleInputChange}
                            {...(props as React.InputHTMLAttributes<HTMLInputElement>)}
                        />
                    )}
                    {suffix && <span className="dms-input-suffix">{suffix}</span>}
                </div>
                {hint && <span id={hintId} className="dms-hint-text">{hint}</span>}
                {error && <span id={errorId} className="dms-error-text" role="alert">{error}</span>}
            </div>
        );
    }
);
Input.displayName = 'Input';
