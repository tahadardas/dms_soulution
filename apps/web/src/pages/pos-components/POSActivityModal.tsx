import React from 'react';
import { Button, Modal } from '@dms/ui';
import { AlertTriangle, Inbox, LoaderCircle } from 'lucide-react';
import { useTranslation } from 'react-i18next';

interface POSActivityModalProps {
    isOpen: boolean;
    onClose: () => void;
    title: string;
    subtitle?: string;
    loading?: boolean;
    error?: string;
    empty?: boolean;
    emptyTitle?: string;
    emptyDescription?: string;
    toolbar?: React.ReactNode;
    onRetry?: () => void;
    critical?: boolean;
    preventClose?: boolean;
    children: React.ReactNode;
}

export const POSActivityModal: React.FC<POSActivityModalProps> = ({
    isOpen,
    onClose,
    title,
    subtitle,
    loading = false,
    error = '',
    empty = false,
    emptyTitle,
    emptyDescription,
    toolbar,
    onRetry,
    critical = false,
    preventClose = false,
    children
}) => {
    const { t } = useTranslation();

    return (
        <Modal
            isOpen={isOpen}
            onClose={onClose}
            title={title}
            subtitle={subtitle}
            size="xl"
            closeLabel={t('common.close')}
            className="pos-activity-modal"
            bodyClassName="pos-activity-modal__body"
            critical={critical}
            preventClose={preventClose}
        >
            {toolbar && <div className="pos-activity__toolbar">{toolbar}</div>}

            {loading ? (
                <div className="pos-activity-state" role="status" aria-live="polite">
                    <LoaderCircle className="pos-activity-state__spinner" aria-hidden="true" />
                    <strong>{t('common.loading')}</strong>
                    <span>{t('pos.activity.loadingHint')}</span>
                </div>
            ) : error ? (
                <div className="pos-activity-state pos-activity-state--error" role="alert">
                    <AlertTriangle aria-hidden="true" />
                    <strong>{t('pos.activity.loadFailed')}</strong>
                    <span>{error}</span>
                    {onRetry && (
                        <Button type="button" variant="secondary" onClick={onRetry}>
                            {t('common.retry')}
                        </Button>
                    )}
                </div>
            ) : empty ? (
                <div className="pos-activity-state">
                    <Inbox aria-hidden="true" />
                    <strong>{emptyTitle}</strong>
                    {emptyDescription && <span>{emptyDescription}</span>}
                </div>
            ) : children}
        </Modal>
    );
};
