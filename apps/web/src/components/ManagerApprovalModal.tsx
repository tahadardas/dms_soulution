import React, { useEffect, useState } from 'react';
import { Modal, Button, Input } from '@dms/ui';
import { useTranslation } from 'react-i18next';
import { ShieldCheck } from 'lucide-react';
import './ManagerApprovalModal.css';

interface ManagerApprovalModalProps {
    isOpen: boolean;
    onClose: () => void;
    onApprove: (credentials: { managerUsername: string; managerPassword: string; reason?: string }) => void;
    title?: string;
    description?: string;
    requireReason?: boolean;
    reasonLabel?: string;
    reasonPlaceholder?: string;
    loading?: boolean;
    error?: string;
}

export const ManagerApprovalModal: React.FC<ManagerApprovalModalProps> = ({
    isOpen,
    onClose,
    onApprove,
    title,
    description,
    requireReason = false,
    reasonLabel,
    reasonPlaceholder,
    loading = false,
    error
}) => {
    const { t } = useTranslation();
    const [managerUsername, setManagerUsername] = useState('');
    const [managerPassword, setManagerPassword] = useState('');
    const [reason, setReason] = useState('');

    useEffect(() => {
        if (!isOpen) {
            setManagerUsername('');
            setManagerPassword('');
            setReason('');
        }
    }, [isOpen]);

    const handleSubmit = () => {
        if (!managerUsername.trim() || !managerPassword.trim()) return;
        if (requireReason && !reason.trim()) return;
        onApprove({
            managerUsername: managerUsername.trim(),
            managerPassword: managerPassword.trim(),
            reason: reason.trim() || undefined
        });
    };

    const handleClose = () => {
        setManagerUsername('');
        setManagerPassword('');
        setReason('');
        onClose();
    };

    return (
        <Modal
            isOpen={isOpen}
            onClose={handleClose}
            title={title || t('pos.managerApproval', 'Manager Approval')}
            subtitle={description}
            size="sm"
            critical
            preventClose={loading}
            closeLabel={t('common.close')}
            closeOnOverlayClick={false}
            closeOnEscape={!loading}
            footer={(
                <>
                    <Button type="button" variant="ghost" onClick={handleClose} disabled={loading}>
                        {t('common.cancel')}
                    </Button>
                    <Button
                        type="submit"
                        form="manager-approval-form"
                        variant="primary"
                        disabled={!managerUsername.trim() || !managerPassword.trim() || (requireReason && !reason.trim()) || loading}
                        isLoading={loading}
                    >
                        {t('common.approve', 'Approve')}
                    </Button>
                </>
            )}
        >
            <form
                id="manager-approval-form"
                className="manager-approval-form"
                onSubmit={(event) => {
                    event.preventDefault();
                    handleSubmit();
                }}
            >
                <div className="manager-approval-note">
                    <ShieldCheck size={20} />
                    <span>{t('pos.managerApprovalHint')}</span>
                </div>
                {requireReason && (
                    <Input
                        label={reasonLabel || t('pos.cashDifferenceReason', 'Reason')}
                        placeholder={reasonPlaceholder || t('pos.cashDifferenceReasonPlaceholder', 'Enter reason')}
                        value={reason}
                        onChange={(event) => setReason(event.target.value)}
                        multiline
                    />
                )}
                <Input
                    label={t('pos.managerUsername', 'Manager Username')}
                    placeholder={t('pos.managerUsernamePlaceholder', 'Enter manager username')}
                    value={managerUsername}
                    onChange={(event) => setManagerUsername(event.target.value)}
                    autoComplete="username"
                />
                <Input
                    label={t('pos.managerPassword', 'Manager Password')}
                    placeholder={t('pos.managerPasswordPlaceholder', 'Enter manager password')}
                    type="password"
                    value={managerPassword}
                    onChange={(event) => setManagerPassword(event.target.value)}
                    autoComplete="current-password"
                />
                {error && <div className="manager-approval-error" role="alert">{error}</div>}
            </form>
        </Modal>
    );
};
