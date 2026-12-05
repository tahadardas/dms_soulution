import React from 'react';
import './Button.css';

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
    variant?: 'primary' | 'secondary' | 'danger' | 'ghost' | 'success' | 'icon';
    size?: 'sm' | 'md' | 'lg';
    isLoading?: boolean;
    touchTarget?: boolean;
}

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
    ({ className = '', variant = 'primary', size = 'md', isLoading = false, touchTarget = false, children, disabled, type = 'button', ...props }, ref) => {
        return (
            <button
                ref={ref}
                type={type}
                className={`dms-btn dms-btn--${variant} dms-btn--${size} ${isLoading ? 'dms-btn--loading' : ''} ${touchTarget ? 'dms-btn--touch' : ''} ${className}`.trim()}
                disabled={isLoading || disabled}
                aria-busy={isLoading || undefined}
                {...props}
            >
                <span className="dms-btn__content">{children}</span>
                {isLoading && <span className="dms-btn__spinner" aria-hidden="true" />}
            </button>
        );
    }
);
Button.displayName = 'Button';
