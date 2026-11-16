import React, { useCallback, useEffect, useId, useRef } from 'react';
import { createPortal } from 'react-dom';
import './Modal.css';

export interface ModalProps {
    isOpen: boolean;
    onClose: () => void;
    title?: string;
    subtitle?: string;
    children: React.ReactNode;
    footer?: React.ReactNode;
    closeOnOverlayClick?: boolean;
    closeOnEscape?: boolean;
    size?: 'sm' | 'md' | 'lg' | 'xl';
    className?: string;
    bodyClassName?: string;
    closeLabel?: string;
    /** Blocks every dismiss path while a critical transaction is running. */
    preventClose?: boolean;
    /** Marks a financial or inventory workflow so global UI stays out of its way. */
    critical?: boolean;
    role?: 'dialog' | 'alertdialog';
    ariaLabel?: string;
}

let openModalCount = 0;
let previousBodyOverflow = '';
const modalStack: symbol[] = [];
const criticalModalIds = new Set<symbol>();

const syncModalDocumentState = () => {
    if (typeof document === 'undefined') return;
    if (modalStack.length > 0) document.documentElement.dataset.dmsModalOpen = 'true';
    else delete document.documentElement.dataset.dmsModalOpen;
    if (criticalModalIds.size > 0) document.documentElement.dataset.dmsCriticalModalOpen = 'true';
    else delete document.documentElement.dataset.dmsCriticalModalOpen;
};

export const Modal: React.FC<ModalProps> = ({
    isOpen, onClose, title, subtitle, children, footer,
    closeOnOverlayClick = true,
    closeOnEscape = true,
    size = 'md',
    className = '',
    bodyClassName = '',
    closeLabel = 'إغلاق',
    preventClose = false,
    critical = false,
    role = 'dialog',
    ariaLabel
}) => {
    const overlayRef = useRef<HTMLDivElement>(null);
    const dialogRef = useRef<HTMLDivElement>(null);
    const onCloseRef = useRef(onClose);
    const titleId = useId();
    const subtitleId = useId();
    const instanceIdRef = useRef(Symbol('dms-modal'));

    const isTopMost = useCallback(() => modalStack.at(-1) === instanceIdRef.current, []);
    const requestClose = useCallback(() => {
        if (preventClose || !isTopMost()) return;
        onCloseRef.current();
    }, [isTopMost, preventClose]);

    useEffect(() => {
        onCloseRef.current = onClose;
    }, [onClose]);

    useEffect(() => {
        const previouslyFocused = document.activeElement instanceof HTMLElement
            ? document.activeElement
            : null;
        const handleEscape = (e: KeyboardEvent) => {
            if (e.key !== 'Escape' || !closeOnEscape || preventClose || !isTopMost()) return;
            e.preventDefault();
            e.stopPropagation();
            onCloseRef.current();
        };

        if (isOpen) {
            document.addEventListener('keydown', handleEscape);
            if (openModalCount === 0) {
                previousBodyOverflow = document.body.style.overflow;
            }
            openModalCount += 1;
            modalStack.push(instanceIdRef.current);
            if (critical) criticalModalIds.add(instanceIdRef.current);
            syncModalDocumentState();
            document.body.style.overflow = 'hidden';

            window.requestAnimationFrame(() => {
                const focusable = dialogRef.current?.querySelector<HTMLElement>(
                    'button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])'
                );
                (focusable || dialogRef.current)?.focus();
            });
        }

        return () => {
            document.removeEventListener('keydown', handleEscape);
            if (isOpen) {
                openModalCount = Math.max(0, openModalCount - 1);
                const stackIndex = modalStack.lastIndexOf(instanceIdRef.current);
                if (stackIndex >= 0) modalStack.splice(stackIndex, 1);
                criticalModalIds.delete(instanceIdRef.current);
                syncModalDocumentState();
                if (openModalCount === 0) {
                    document.body.style.overflow = previousBodyOverflow;
                }
                previouslyFocused?.focus();
            }
        };
    }, [critical, isOpen, closeOnEscape, isTopMost, preventClose]);

    const handleDialogKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
        if (event.key !== 'Tab' || !dialogRef.current) return;

        const focusable = Array.from(dialogRef.current.querySelectorAll<HTMLElement>(
            'button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])'
        ));
        if (focusable.length === 0) {
            event.preventDefault();
            dialogRef.current.focus();
            return;
        }

        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        if (event.shiftKey && document.activeElement === first) {
            event.preventDefault();
            last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
            event.preventDefault();
            first.focus();
        }
    };

    if (!isOpen) return null;

    return createPortal(
        <div
            className="dms-modal-overlay"
            ref={overlayRef}
            onMouseDown={(event) => {
                if (closeOnOverlayClick && event.target === overlayRef.current) requestClose();
            }}
            data-dms-modal-overlay="true"
        >
            <div
                ref={dialogRef}
                className={`dms-modal dms-modal--${size} ${className}`.trim()}
                role={role}
                aria-modal="true"
                aria-labelledby={title ? titleId : undefined}
                aria-label={!title ? ariaLabel || closeLabel : undefined}
                aria-describedby={subtitle ? subtitleId : undefined}
                aria-busy={preventClose || undefined}
                tabIndex={-1}
                onKeyDown={handleDialogKeyDown}
                data-dms-critical-modal={critical ? 'true' : undefined}
            >
                <div className="dms-modal-header">
                    <div className="dms-modal-heading">
                        {title && <h3 id={titleId} className="dms-modal-title">{title}</h3>}
                        {subtitle && <p id={subtitleId} className="dms-modal-subtitle">{subtitle}</p>}
                    </div>
                    <button
                        type="button"
                        className="dms-close-btn"
                        onClick={requestClose}
                        aria-label={closeLabel}
                        disabled={preventClose}
                    >
                        <svg viewBox="0 0 24 24" aria-hidden="true">
                            <path d="M18 6 6 18M6 6l12 12" />
                        </svg>
                    </button>
                </div>
                <div className={`dms-modal-body ${bodyClassName}`.trim()}>
                    {children}
                </div>
                {footer && <div className="dms-modal-footer">{footer}</div>}
            </div>
        </div>,
        document.body
    );
};
