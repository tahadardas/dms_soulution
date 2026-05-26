import React from 'react';

export interface LoadingStateProps {
    message?: string;
    fullPage?: boolean;
}

export const LoadingState: React.FC<LoadingStateProps> = ({ message, fullPage }) => {
    return (
        <div className={`dms-loading-state ${fullPage ? 'dms-loading-state--full' : ''}`}>
            <div className="dms-loading-spinner" />
            {message && <p className="dms-loading-message">{message}</p>}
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
