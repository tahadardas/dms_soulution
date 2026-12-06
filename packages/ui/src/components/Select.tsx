import React from 'react';
import './Select.css';

export interface SelectProps extends React.SelectHTMLAttributes<HTMLSelectElement> {
    label?: string;
    error?: string;
    hint?: string;
}

export const Select = React.forwardRef<HTMLSelectElement, SelectProps>(
    ({ className = '', label, error, hint, id, children, ...props }, ref) => {
        const generatedId = React.useId();
        const selectId = id || generatedId;
        const hintId = hint ? `${selectId}-hint` : undefined;
        const errorId = error ? `${selectId}-error` : undefined;
        const describedBy = [props['aria-describedby'], hintId, errorId].filter(Boolean).join(' ') || undefined;

        return (
            <div className="dms-select-wrapper">
                {label && <label htmlFor={selectId} className="dms-label">{label}</label>}
                <select
                    ref={ref}
                    id={selectId}
                    className={`dms-select ${error ? 'dms-select--error' : ''} ${className}`}
                    aria-invalid={Boolean(error) || props['aria-invalid'] || undefined}
                    aria-describedby={describedBy}
                    {...props}
                >
                    {children}
                </select>
                {hint && <span id={hintId} className="dms-hint-text">{hint}</span>}
                {error && <span id={errorId} className="dms-error-text" role="alert">{error}</span>}
            </div>
        );
    }
);

Select.displayName = 'Select';
