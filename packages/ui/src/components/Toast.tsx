import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import './Toast.css';

export type ToastType = 'success' | 'error' | 'warning' | 'info' | 'uncertain' | 'loading';

export interface ToastOptions {
    id?: string;
    duration?: number;
    actionLabel?: string;
    onAction?: () => void;
    dismissLabel?: string;
}

interface ToastRecord extends Required<Pick<ToastOptions, 'duration'>> {
    id: string;
    message: string;
    type: ToastType;
    actionLabel?: string;
    onAction?: () => void;
    dismissLabel?: string;
}

export interface ToastPromiseMessages<T> {
    loading: string;
    success: string | ((value: T) => string);
    error: string | ((reason: unknown) => string);
}

export interface ToastContextType {
    addToast: (message: string, type: ToastType, options?: ToastOptions) => string;
    success: (message: string, options?: ToastOptions) => string;
    error: (message: string, options?: ToastOptions) => string;
    warning: (message: string, options?: ToastOptions) => string;
    info: (message: string, options?: ToastOptions) => string;
    uncertain: (message: string, options?: ToastOptions) => string;
    loading: (message: string, options?: ToastOptions) => string;
    dismiss: (id: string) => void;
    promise: <T>(promise: Promise<T>, messages: ToastPromiseMessages<T>) => Promise<T>;
}

const ToastContext = createContext<ToastContextType | undefined>(undefined);
const DEFAULT_DURATION = 5000;
const DEDUPE_WINDOW_MS = 3000;
const makeId = () => `toast-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

const ToastIcon: React.FC<{ type: ToastType }> = ({ type }) => {
    if (type === 'loading') return <span className="dms-toast__spinner" aria-hidden="true" />;
    const paths: Record<Exclude<ToastType, 'loading'>, React.ReactNode> = {
        success: <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M5 13l4 4L19 7" />,
        error: <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M6 18L18 6M6 6l12 12" />,
        warning: <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />,
        uncertain: <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M12 8v4l3 2m6-2a9 9 0 11-18 0 9 9 0 0118 0z" />,
        info: <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
    };
    return <svg className="dms-toast__icon" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">{paths[type]}</svg>;
};

export const ToastProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
    const [toasts, setToasts] = useState<ToastRecord[]>([]);
    const lastToastsRef = useRef<Map<string, number>>(new Map());
    const timersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());

    const clearTimer = useCallback((id: string) => {
        const timer = timersRef.current.get(id);
        if (timer) clearTimeout(timer);
        timersRef.current.delete(id);
    }, []);
    const dismiss = useCallback((id: string) => {
        clearTimer(id);
        setToasts(previous => previous.filter(toast => toast.id !== id));
    }, [clearTimer]);
    const scheduleDismiss = useCallback((id: string, duration: number) => {
        clearTimer(id);
        if (duration <= 0) return;
        timersRef.current.set(id, setTimeout(() => dismiss(id), duration));
    }, [clearTimer, dismiss]);

    const addToast = useCallback((message: string, type: ToastType, options: ToastOptions = {}) => {
        const now = Date.now();
        const id = options.id || makeId();
        const key = `${type}:${message}`;
        const lastTime = lastToastsRef.current.get(key) || 0;
        if (!options.id && type !== 'loading' && now - lastTime < DEDUPE_WINDOW_MS) return id;
        lastToastsRef.current.set(key, now);
        const duration = options.duration ?? (type === 'loading' ? 0 : DEFAULT_DURATION);
        const record: ToastRecord = { id, message, type, duration, actionLabel: options.actionLabel, onAction: options.onAction, dismissLabel: options.dismissLabel };
        setToasts(previous => previous.some(toast => toast.id === id)
            ? previous.map(toast => toast.id === id ? record : toast)
            : [...previous, record]);
        scheduleDismiss(id, duration);
        return id;
    }, [scheduleDismiss]);

    useEffect(() => () => {
        timersRef.current.forEach(timer => clearTimeout(timer));
        timersRef.current.clear();
    }, []);

    const contextValue = useMemo<ToastContextType>(() => ({
        addToast,
        success: (message, options) => addToast(message, 'success', options),
        error: (message, options) => addToast(message, 'error', options),
        warning: (message, options) => addToast(message, 'warning', options),
        info: (message, options) => addToast(message, 'info', options),
        uncertain: (message, options) => addToast(message, 'uncertain', options),
        loading: (message, options) => addToast(message, 'loading', options),
        dismiss,
        promise: async <T,>(pendingPromise: Promise<T>, messages: ToastPromiseMessages<T>) => {
            const id = addToast(messages.loading, 'loading');
            try {
                const value = await pendingPromise;
                addToast(typeof messages.success === 'function' ? messages.success(value) : messages.success, 'success', { id });
                return value;
            } catch (reason) {
                addToast(typeof messages.error === 'function' ? messages.error(reason) : messages.error, 'error', { id });
                throw reason;
            }
        }
    }), [addToast, dismiss]);

    return <ToastContext.Provider value={contextValue}>
        {children}
        {createPortal(<div className="dms-toast-container" role="region" aria-label="Notifications">
            {toasts.map(toast => <div
                key={toast.id}
                className={`dms-toast dms-toast--${toast.type}`}
                role={toast.type === 'error' || toast.type === 'warning' ? 'alert' : 'status'}
                aria-live={toast.type === 'error' || toast.type === 'warning' ? 'assertive' : 'polite'}
                aria-atomic="true"
            >
                <ToastIcon type={toast.type} />
                <span className="dms-toast__content">{toast.message}</span>
                {toast.actionLabel && toast.onAction && <button type="button" className="dms-toast__action" onClick={() => { toast.onAction?.(); dismiss(toast.id); }}>{toast.actionLabel}</button>}
                <button type="button" className="dms-toast__dismiss" onClick={() => dismiss(toast.id)} aria-label={toast.dismissLabel || 'إغلاق الإشعار'}>×</button>
            </div>)}
        </div>, document.body)}
    </ToastContext.Provider>;
};

export function useToast(): ToastContextType {
    const context = useContext(ToastContext);
    if (!context) throw new Error('useToast must be used within ToastProvider');
    return context;
}
