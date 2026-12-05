import React from 'react';
import { Button, Modal } from '@dms/ui';
import { Banknote, LogIn, ShieldCheck } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import PermissionGate from '../../components/PermissionGate';
import { PERMISSIONS } from '../../lib/permissions';

interface POSSessionStartProps {
    openingCash: string;
    onOpeningCashChange: (value: string) => void;
    onOpen: () => void;
    isOpening: boolean;
    stationConflict?: { userName?: string; startedAt?: string; manageable: boolean } | null;
    error?: string;
    sessionContext?: { branchName?: string; cashierName?: string; stationName?: string };
}

export const POSSessionStart: React.FC<POSSessionStartProps> = ({
    openingCash,
    onOpeningCashChange,
    onOpen,
    isOpening,
    stationConflict,
    error,
    sessionContext
}) => {
    const { t } = useTranslation();

    return (
        <main className="pos-session-start">
            <section className="pos-session-start__card">
                <div className="pos-session-start__icon" aria-hidden="true">
                    <LogIn />
                </div>
                <div className="pos-session-start__heading">
                    <h1>{t('pos.startSession')}</h1>
                    <p>{t('pos.sessionStartHint')}</p>
                </div>
                {stationConflict && (
                    <div role="alert" className="pos-session-start__conflict">
                        <strong>{t('pos.stationOccupiedTitle')}</strong>
                        <span>
                            {stationConflict.userName
                                ? t('pos.stationOccupiedBy', { name: stationConflict.userName })
                                : t('pos.stationOccupiedHidden')}
                        </span>
                        <small>
                            {stationConflict.manageable
                                ? t('pos.stationOccupiedManagerHint')
                                : t('pos.stationOccupiedCashierHint')}
                        </small>
                    </div>
                )}
                {error && (
                    <div role="alert" aria-live="polite" className="pos-session-start__conflict">
                        <strong>{t('errors.pos.openFailed')}</strong>
                        <span>{error}</span>
                    </div>
                )}
                {sessionContext && (sessionContext.branchName || sessionContext.cashierName || sessionContext.stationName) && (
                    <div className="pos-session-start__meta">
                        {sessionContext.branchName && <span>{sessionContext.branchName}</span>}
                        {sessionContext.stationName && <span>{sessionContext.stationName}</span>}
                        {sessionContext.cashierName && <span>{sessionContext.cashierName}</span>}
                    </div>
                )}
                <form onSubmit={(event) => { event.preventDefault(); if (isOpening || stationConflict) return; onOpen(); }}>
                <div className="pos-operation-field">
                    <label htmlFor="pos-opening-cash">{t('pos.openingCash')}</label>
                    <div className="pos-session-start__input">
                        <Banknote aria-hidden="true" />
                        <input
                            id="pos-opening-cash"
                            className="pos-operation-input"
                            type="number"
                            min="0"
                            step="0.01"
                            inputMode="decimal"
                            value={openingCash}
                            onChange={(event) => onOpeningCashChange(event.target.value)}
                        />
                    </div>
                    <small>{t('pos.openingCashHint')}</small>
                </div>
                <PermissionGate perm={PERMISSIONS.POS_SALE} tooltip={t('errors.pos.noOpenPermission')}>
                    <Button
                        type="submit"
                        size="lg"


                        className="pos-session-start__submit"

                        isLoading={isOpening}
                        disabled={Boolean(stationConflict) || isOpening}
                    >
                        {t('pos.startSession')}
                    </Button>
                </PermissionGate>
                </form>
                <div className="pos-session-start__safety">
                    <ShieldCheck aria-hidden="true" />
                    <span>{t('pos.sessionStartSafety')}</span>
                </div>
            </section>
        </main>
    );
};

interface POSCashMovementDialogProps {
    type: 'CASH_IN' | 'CASH_OUT' | null;
    amount: string;
    reason: string;
    isSaving: boolean;
    onAmountChange: (value: string) => void;
    onReasonChange: (value: string) => void;
    onClose: () => void;
    onSave: () => void;
}

export const POSCashMovementDialog: React.FC<POSCashMovementDialogProps> = ({
    type,
    amount,
    reason,
    isSaving,
    onAmountChange,
    onReasonChange,
    onClose,
    onSave
}) => {
    const { t } = useTranslation();
    const isCashOut = type === 'CASH_OUT';

    return (
        <Modal
            isOpen={type !== null}
            onClose={onClose}
            title={isCashOut ? t('pos.cashOutTitle') : t('pos.cashInTitle')}
            subtitle={isCashOut ? t('pos.cashOutHint') : t('pos.cashInHint')}
            size="sm"
            closeLabel={t('common.close')}
            closeOnOverlayClick={false}
            closeOnEscape={false}
            critical
            preventClose={isSaving}
            footer={(
                <>
                    <Button type="button" variant="ghost" onClick={onClose} disabled={isSaving}>
                        {t('common.cancel')}
                    </Button>
                    <Button
                        type="button"
                        variant={isCashOut ? 'danger' : 'success'}
                        onClick={onSave}
                        isLoading={isSaving}
                    >
                        {t('common.save')}
                    </Button>
                </>
            )}
        >
            <form
                className="pos-operation-form"
                onSubmit={(event) => {
                    event.preventDefault();
                    onSave();
                }}
            >
                <div className="pos-operation-field">
                    <label htmlFor="pos-cash-movement-amount">{t('pos.cashMovementAmount')}</label>
                    <input
                        id="pos-cash-movement-amount"
                        className="pos-operation-input"
                        type="number"
                        min="0.01"
                        step="0.01"
                        inputMode="decimal"
                        value={amount}
                        onChange={(event) => onAmountChange(event.target.value)}
                    />
                </div>
                <div className="pos-operation-field">
                    <label htmlFor="pos-cash-movement-reason">{t('pos.cashMovementReason')}</label>
                    <textarea
                        id="pos-cash-movement-reason"
                        className="pos-operation-input"
                        rows={3}
                        placeholder={t('pos.cashMovementReasonPlaceholder')}
                        value={reason}
                        onChange={(event) => onReasonChange(event.target.value)}
                    />
                </div>
            </form>
        </Modal>
    );
};

export type CloseSessionPhase = 'input' | 'reason' | 'summary';

export interface CloseSessionResult {
    totalSales: number;
    expectedCash: number;
    actualCash: number;
    cashDifference: number;
}

interface POSCloseSessionDialogProps {
    isOpen: boolean;
    phase: CloseSessionPhase;
    result: CloseSessionResult | null;
    closingCash: string;
    notes: string;
    reason: string;
    error: string;
    isClosing: boolean;
    totalSales: number;
    formatCurrency: (amount: number) => string;
    onClosingCashChange: (value: string) => void;
    onNotesChange: (value: string) => void;
    onReasonChange: (value: string) => void;
    onClose: () => void;
    onSubmit: () => void;
}

export const POSCloseSessionDialog: React.FC<POSCloseSessionDialogProps> = ({
    isOpen,
    phase,
    result,
    closingCash,
    notes,
    reason,
    error,

    isClosing,
    totalSales,
    formatCurrency,
    onClosingCashChange,
    onNotesChange,
    onReasonChange,
    onClose,
    onSubmit
}) => {
    const { t } = useTranslation();

    return (
        <Modal
            isOpen={isOpen}
            onClose={onClose}
            title={phase === 'summary' ? t('pos.sessionCloseSummary') : t('pos.closeSessionTitle')}
            subtitle={phase === 'summary' ? t('pos.sessionCloseSummaryHint') : t('pos.sessionCloseHint')}
            size="sm"
            closeLabel={t('common.close')}
            closeOnOverlayClick={false}
            closeOnEscape={phase === 'summary'}
            critical={phase !== 'summary'}
            preventClose={isClosing}
            footer={phase === 'summary' ? (
                <Button type="button" variant="primary" onClick={onClose}>
                    {t('common.close')}
                </Button>
            ) : (
                <>
                    <Button type="button" variant="ghost" onClick={onClose} disabled={isClosing}>
                        {t('common.cancel')}
                    </Button>
                    <Button type="button" variant="danger" onClick={onSubmit} isLoading={isClosing}>
                        {t('pos.closeSession')}
                    </Button>
                </>
            )}
        >
            {phase === 'summary' && result ? (
                <div className="pos-operation-summary">
                    <div className="pos-operation-summary__row">
                        <span>{t('pos.sessionSales', 'مبيعات الوردية')}</span>
                        <strong>{formatCurrency(result.totalSales)}</strong>
                    </div>
                    <div className="pos-operation-summary__row">
                        <span>{t('pos.expectedTotal')}</span>
                        <strong>{formatCurrency(result.expectedCash)}</strong>
                    </div>
                    <div className="pos-operation-summary__row">
                        <span>{t('pos.closingCash')}</span>
                        <strong>{formatCurrency(result.actualCash)}</strong>
                    </div>
                    <div className={`pos-operation-summary__row ${Math.abs(result.cashDifference) > 0.001
                        ? 'pos-operation-summary__row--danger'
                        : 'pos-operation-summary__row--success'}`}>
                        <span>{t('pos.cashDifference')}</span>
                        <strong>{formatCurrency(result.cashDifference)}</strong>
                    </div>
                </div>
            ) : (
                <form
                    className="pos-operation-form"
                    onSubmit={(event) => {
                        event.preventDefault();
                        if (!isClosing) onSubmit();
                    }}
                >
                    <div className="pos-operation-summary">
                        <div className="pos-operation-summary__row">
                            <span>{t('pos.sessionSales', 'مبيعات الوردية')}</span>
                            <strong>{formatCurrency(totalSales)}</strong>
                        </div>
                    </div>
                    <div className="pos-operation-field">
                        <label htmlFor="pos-closing-cash">{t('pos.closingCash')}</label>
                        <input
                            id="pos-closing-cash"
                            className="pos-operation-input"
                            type="number"
                            min="0"
                            step="0.01"
                            inputMode="decimal"
                            value={closingCash}
                            onChange={(event) => onClosingCashChange(event.target.value)}
                        />
                    </div>
                    <div className="pos-operation-field">
                        <label htmlFor="pos-closing-notes">{t('pos.closingNotes')}</label>
                        <input
                            id="pos-closing-notes"
                            className="pos-operation-input"
                            value={notes}
                            onChange={(event) => onNotesChange(event.target.value)}
                        />
                    </div>
                    {phase === 'reason' && (
                        <div className="pos-operation-field">
                            <label htmlFor="pos-closing-reason">{t('pos.cashDifferenceReason')}</label>
                            <textarea
                                id="pos-closing-reason"
                                className="pos-operation-input"
                                rows={3}
                                placeholder={t('pos.cashDifferenceReasonPlaceholder')}
                                value={reason}
                                onChange={(event) => onReasonChange(event.target.value)}
                            />
                        </div>
                    )}
                    {error && <div className="pos-operation-error" role="alert">{error}</div>}
                </form>
            )}
        </Modal>
    );
};
