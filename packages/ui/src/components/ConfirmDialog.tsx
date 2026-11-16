import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Button } from './Button';
import { Modal } from './Modal';

export interface ConfirmDialogOptions {
    title?: string;
    message: string;
    confirmLabel?: string;
    cancelLabel?: string;
    destructive?: boolean;
    description?: string;
    details?: Array<{
        label: string;
        value: React.ReactNode;
        tone?: 'default' | 'danger' | 'success';
    }>;
    critical?: boolean;
}

type PendingConfirmation = ConfirmDialogOptions & { resolve: (value: boolean) => void };

export const useConfirmDialog = () => {
    const [pending, setPending] = useState<PendingConfirmation | null>(null);
    const pendingRef = useRef<PendingConfirmation | null>(null);
    const settlingRef = useRef(false);

    useEffect(() => {
        pendingRef.current = pending;
    }, [pending]);

    useEffect(() => () => pendingRef.current?.resolve(false), []);

    const confirm = useCallback((options: ConfirmDialogOptions | string) => new Promise<boolean>((resolve) => {
        if (pendingRef.current) pendingRef.current.resolve(false);
        settlingRef.current = false;
        setPending({
            title: 'تأكيد الإجراء',
            confirmLabel: 'تأكيد',
            cancelLabel: 'إلغاء',
            destructive: false,
            ...(typeof options === 'string' ? { message: options } : options),
            resolve
        });
    }), []);

    const settle = useCallback((answer: boolean) => {
        if (settlingRef.current) return;
        settlingRef.current = true;
        setPending(current => {
            current?.resolve(answer);
            return null;
        });
    }, []);

    const confirmationDialog = (
        <Modal
            isOpen={Boolean(pending)}
            onClose={() => settle(false)}
            title={pending?.title}
            size="sm"
            closeLabel={pending?.cancelLabel}
            closeOnOverlayClick={false}
            role="alertdialog"
            critical={pending?.critical ?? pending?.destructive}
            footer={(
                <>
                    <Button variant="secondary" onClick={() => settle(false)}>{pending?.cancelLabel}</Button>
                    <Button variant={pending?.destructive ? 'danger' : 'primary'} onClick={() => settle(true)}>{pending?.confirmLabel}</Button>
                </>
            )}
        >
            <div className="dms-confirm-dialog">
                <p className="dms-confirm-dialog__message">{pending?.message}</p>
                {pending?.description && <p className="dms-confirm-dialog__description">{pending.description}</p>}
                {pending?.details && pending.details.length > 0 && (
                    <dl className="dms-confirm-dialog__details">
                        {pending.details.map((detail, index) => (
                            <div className={`dms-confirm-dialog__detail dms-confirm-dialog__detail--${detail.tone || 'default'}`} key={`${detail.label}-${index}`}>
                                <dt>{detail.label}</dt>
                                <dd>{detail.value}</dd>
                            </div>
                        ))}
                    </dl>
                )}
            </div>
        </Modal>
    );

    return { confirm, confirmationDialog };
};
