import React from 'react';
import './LoadingState.css';

export interface LoadingStateProps {
    message?: string;
    fullPage?: boolean;
}

export const LoadingState: React.FC<LoadingStateProps> = ({ message, fullPage }) => {
    return (
        <div
            className={`dms-loading-state ${fullPage ? 'dms-loading-state--full' : ''}`}
            role="status"
            aria-live="polite"
        >
            <div className="dms-loading-spinner" aria-hidden="true" />
            {message && <p className="dms-loading-message">{message}</p>}
        </div>
    );
};

export type EmptyStateKind =
    | 'no-records'
    | 'no-search-results'
    | 'loading'
    | 'permission-denied'
    | 'connection-failure'
    | 'server-error';

export interface EmptyStateProps {
    kind?: EmptyStateKind;
    title: string;
    description?: string;
    action?: React.ReactNode;
    icon?: React.ReactNode;
    className?: string;
}

export const EmptyState: React.FC<EmptyStateProps> = ({
    kind = 'no-records',
    title,
    description,
    action,
    icon,
    className = ''
}) => {
    if (kind === 'loading') {
        return <LoadingState message={description || title} />;
    }
    const isError = kind === 'connection-failure' || kind === 'server-error' || kind === 'permission-denied';
    return (
        <div
            className={`dms-empty-state dms-empty-state--${kind} ${className}`.trim()}
            role={isError ? 'alert' : 'status'}
            aria-live={isError ? 'assertive' : 'polite'}
        >
            {icon && <div className="dms-empty-state__icon" aria-hidden="true">{icon}</div>}
            <h3 className="dms-empty-state__title">{title}</h3>
            {description && <p className="dms-empty-state__description">{description}</p>}
            {action && <div className="dms-empty-state__action">{action}</div>}
        </div>
    );
};

export interface SkeletonProps {
    className?: string;
    variant?: 'text' | 'rect' | 'circle';
    width?: string | number;
    height?: string | number;
    style?: React.CSSProperties;
}

export const Skeleton: React.FC<SkeletonProps> = ({ className = '', variant = 'rect', width, height, style }) => {
    const customStyle: React.CSSProperties = {
        width,
        height,
        ...style,
    };
    
    const variantClass = variant === 'circle' 
        ? 'dms-skeleton-avatar' 
        : variant === 'text' 
        ? 'dms-skeleton-line' 
        : '';
        
    return (
        <div 
            className={`dms-shimmer ${variantClass} ${className}`} 
            style={customStyle}
        />
    );
};
