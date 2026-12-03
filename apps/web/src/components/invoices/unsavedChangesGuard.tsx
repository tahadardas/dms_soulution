import React, { useCallback, useContext, useEffect, useRef, useState } from 'react';
import { UNSAFE_NavigationContext as NavigationContext, useLocation } from 'react-router-dom';
import { Button, Modal } from '@dms/ui';

export interface UseUnsavedChangesGuardOptions {
    isDirty: boolean;
    disabled?: boolean;
    onSaveDraft?: () => Promise<boolean>;
    onDiscard?: () => void;
}

export interface UnsavedChangesGuardResult {
    requestNavigation: (action: () => void) => void;
    unsavedChangesModal: React.ReactNode;
}

/**
 * Intercepts internal React Router navigation (push/replace/Link clicks), browser popstate/back,
 * explicit imperative callbacks, and window unload when an accounting document has unsaved edits.
 */
export function useUnsavedChangesGuard({
    isDirty,
    disabled = false,
    onSaveDraft,
    onDiscard
}: UseUnsavedChangesGuardOptions): UnsavedChangesGuardResult {
    const navigationCtx = useContext(NavigationContext);
    const location = useLocation();
    const shouldBlock = isDirty && !disabled;

    const [promptOpen, setPromptOpen] = useState(false);
    const [savingDraft, setSavingDraft] = useState(false);
    const pendingActionRef = useRef<(() => void) | null>(null);
    const bypassRef = useRef(false);

    useEffect(() => {
        if (!shouldBlock) return;
        const onBeforeUnload = (event: BeforeUnloadEvent) => {
            if (bypassRef.current) return;
            event.preventDefault();
            event.returnValue = '';
        };
        window.addEventListener('beforeunload', onBeforeUnload);
        return () => window.removeEventListener('beforeunload', onBeforeUnload);
    }, [shouldBlock]);

    useEffect(() => {
        if (!shouldBlock || !navigationCtx?.navigator) return;
        const nav = navigationCtx.navigator as unknown as {
            push: (...args: any[]) => void;
            replace: (...args: any[]) => void;
            go: (delta: number) => void;
        };
        const origPush = nav.push.bind(nav);
        const origReplace = nav.replace.bind(nav);

        const wrapNav = (fn: (...args: any[]) => void) => (...args: any[]) => {
            if (bypassRef.current) {
                fn(...args);
                return;
            }
            pendingActionRef.current = () => {
                bypassRef.current = true;
                try {
                    fn(...args);
                } finally {
                    queueMicrotask(() => {
                        bypassRef.current = false;
                    });
                }
            };
            setPromptOpen(true);
        };

        nav.push = wrapNav(origPush);
        nav.replace = wrapNav(origReplace);

        const onPopState = () => {
            if (bypassRef.current) return;
            // Re-push current URL to keep document mounted until user decides.
            bypassRef.current = true;
            try {
                origPush(location.pathname + location.search);
            } finally {
                queueMicrotask(() => {
                    bypassRef.current = false;
                });
            }
            pendingActionRef.current = () => {
                bypassRef.current = true;
                try {
                    nav.go(-2);
                } finally {
                    window.setTimeout(() => {
                        bypassRef.current = false;
                    }, 50);
                }
            };
            setPromptOpen(true);
        };

        window.addEventListener('popstate', onPopState);
        return () => {
            nav.push = origPush;
            nav.replace = origReplace;
            window.removeEventListener('popstate', onPopState);
        };
    }, [location.pathname, location.search, navigationCtx, shouldBlock]);

    const requestNavigation = useCallback((action: () => void) => {
        if (!shouldBlock) {
            action();
            return;
        }
        pendingActionRef.current = action;
        setPromptOpen(true);
    }, [shouldBlock]);

    const handleStay = () => {
        if (savingDraft) return;
        pendingActionRef.current = null;
        setPromptOpen(false);
    };

    const handleDiscardAndContinue = () => {
        if (savingDraft) return;
        const nextAction = pendingActionRef.current;
        pendingActionRef.current = null;
        bypassRef.current = true;
        onDiscard?.();
        setPromptOpen(false);
        try {
            nextAction?.();
        } finally {
            queueMicrotask(() => {
                bypassRef.current = false;
            });
        }
    };

    const handleSaveDraftAndContinue = async () => {
        if (savingDraft) return;
        const nextAction = pendingActionRef.current;
        if (!onSaveDraft) {
            handleStay();
            return;
        }
        setSavingDraft(true);
        try {
            const savedOk = await onSaveDraft();
            if (!savedOk) {
                return;
            }
            pendingActionRef.current = null;
            bypassRef.current = true;
            setPromptOpen(false);
            nextAction?.();
        } finally {
            setSavingDraft(false);
            queueMicrotask(() => {
                bypassRef.current = false;
            });
        }
    };

    const unsavedChangesModal = (
        <Modal
            isOpen={promptOpen}
            onClose={handleStay}
            title="تعديلات غير محفوظة"
            size="sm"
            closeOnOverlayClick={false}
            closeOnEscape={!savingDraft}
            preventClose={savingDraft}
            footer={(
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, justifyContent: 'flex-end', width: '100%' }}>
                    <Button type="button" variant="ghost" onClick={handleStay} disabled={savingDraft}>
                        البقاء في الفاتورة
                    </Button>
                    <Button type="button" variant="danger" onClick={handleDiscardAndContinue} disabled={savingDraft}>
                        تجاهل التعديلات
                    </Button>
                    {onSaveDraft && (
                        <Button
                            type="button"
                            variant="primary"
                            isLoading={savingDraft}
                            onClick={() => void handleSaveDraftAndContinue()}
                        >
                            حفظ مسودة والمتابعة
                        </Button>
                    )}
                </div>
            )}
        >
            <p style={{ margin: 0, lineHeight: 1.6 }}>
                توجد تعديلات غير محفوظة في الفاتورة الحالية. اختر حفظها كمسودة قبل المغادرة أو تجاهل التعديلات أو البقاء لمتابعة التحرير.
            </p>
        </Modal>
    );

    return {
        requestNavigation,
        unsavedChangesModal
    };
}
