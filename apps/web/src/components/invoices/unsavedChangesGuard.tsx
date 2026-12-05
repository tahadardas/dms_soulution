import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useBlocker, useLocation, type BlockerFunction } from 'react-router-dom';
import { Button, Modal } from '@dms/ui';

export interface UseUnsavedChangesGuardOptions {
    isDirty: boolean;
    disabled?: boolean;
    onSaveDraft?: () => Promise<boolean>;
    onDiscard?: () => void;
}

export interface UnsavedChangesGuardResult {
    requestNavigation: (action: () => void) => void;
    /** Runs a navigation the editor itself initiates after a confirmed save. */
    allowNavigation: (action: () => void) => void;
    unsavedChangesModal: React.ReactNode;
}

/**
 * Blocks React Router navigation (links, programmatic navigation, back and forward) through the
 * router's own blocker, plus window unload, while an accounting document has unsaved edits.
 */
export function useUnsavedChangesGuard({
    isDirty,
    disabled = false,
    onSaveDraft,
    onDiscard
}: UseUnsavedChangesGuardOptions): UnsavedChangesGuardResult {
    const location = useLocation();
    const shouldBlock = isDirty && !disabled;
    const shouldBlockRef = useRef(shouldBlock);
    shouldBlockRef.current = shouldBlock;

    const [promptOpen, setPromptOpen] = useState(false);
    const [savingDraft, setSavingDraft] = useState(false);
    const pendingActionRef = useRef<(() => void) | null>(null);
    const bypassRef = useRef(false);

    const blocker = useBlocker(useCallback<BlockerFunction>(({ currentLocation, nextLocation }) => (
        shouldBlockRef.current
        && !bypassRef.current
        // A forced sign-out must never be held back by a dirty document.
        && nextLocation.pathname !== '/login'
        && (currentLocation.pathname !== nextLocation.pathname || currentLocation.search !== nextLocation.search)
    ), []));

    useEffect(() => {
        bypassRef.current = false;
    }, [location.key]);

    useEffect(() => {
        if (blocker.state === 'blocked') setPromptOpen(true);
    }, [blocker.state]);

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

    const allowNavigation = useCallback((action: () => void) => {
        bypassRef.current = true;
        action();
    }, []);

    const requestNavigation = useCallback((action: () => void) => {
        if (!shouldBlockRef.current) {
            action();
            return;
        }
        pendingActionRef.current = action;
        setPromptOpen(true);
    }, []);

    /** Performs the originally blocked navigation exactly once. */
    const continueNavigation = () => {
        const nextAction = pendingActionRef.current;
        pendingActionRef.current = null;
        setPromptOpen(false);
        if (blocker.state === 'blocked') blocker.proceed();
        else if (nextAction) allowNavigation(nextAction);
    };

    const handleStay = () => {
        if (savingDraft) return;
        pendingActionRef.current = null;
        setPromptOpen(false);
        if (blocker.state === 'blocked') blocker.reset();
    };

    const handleDiscardAndContinue = () => {
        if (savingDraft) return;
        onDiscard?.();
        continueNavigation();
    };

    const handleSaveDraftAndContinue = async () => {
        if (savingDraft) return;
        if (!onSaveDraft) {
            handleStay();
            return;
        }
        setSavingDraft(true);
        try {
            if (await onSaveDraft()) continueNavigation();
        } finally {
            setSavingDraft(false);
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
        allowNavigation,
        unsavedChangesModal
    };
}
