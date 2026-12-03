import React, { useMemo } from 'react';
import { Button, Input } from '@dms/ui';
import { Account } from '../../types/accounting';
import { JournalLine } from '../../types/journal';
import { useTranslation } from 'react-i18next';
import { EntityLookup, type LookupOption } from '../lookups/EntityLookup';
import { parseLocalizedNumber } from '../invoices/invoiceGridUtils';
import '../../styles/JournalLinesEditor.css';

export interface JournalLinesEditorProps {
    accounts: Account[];
    lines: JournalLine[];
    onChange: (lines: JournalLine[]) => void;
    disabled?: boolean;
}

const createLine = (): JournalLine => ({
    account_id: 0,
    debit: 0,
    credit: 0,
    description: ''
});

export const JournalLinesEditor: React.FC<JournalLinesEditorProps> = ({ accounts, lines, onChange, disabled }) => {
    const { t } = useTranslation();

    const accountOptions = useMemo<LookupOption[]>(
        () => accounts.map((account) => ({
            id: String(account.id),
            label: `${account.code} - ${account.name}`,
            data: account
        })),
        [accounts]
    );

    const accountLabelMap = useMemo(
        () => new Map(accountOptions.map((opt) => [opt.id, opt.label])),
        [accountOptions]
    );

    const updateLine = (index: number, updates: Partial<JournalLine>) => {
        const next = [...lines];
        next[index] = { ...next[index], ...updates };
        onChange(next);
    };

    const handleDebitChange = (index: number, value: string) => {
        const debit = Math.max(0, parseLocalizedNumber(value, 0));
        updateLine(index, { debit, credit: debit > 0 ? 0 : lines[index].credit });
    };

    const handleCreditChange = (index: number, value: string) => {
        const credit = Math.max(0, parseLocalizedNumber(value, 0));
        updateLine(index, { credit, debit: credit > 0 ? 0 : lines[index].debit });
    };

    return (
        <div className="journal-lines">
            {lines.map((line, index) => (
                <div key={line.id ?? index} className="journal-line-row">
                    <div className="dms-field">
                        <label className="dms-label">{t('journals.editor.account')}</label>
                        <EntityLookup
                            value={line.account_id ? String(line.account_id) : ''}
                            displayLabel={line.account_id ? (accountLabelMap.get(String(line.account_id)) || '') : ''}
                            placeholder={t('journals.editor.selectAccount')}
                            ariaLabel={t('journals.editor.account')}
                            initialOptions={accountOptions}
                            onSelect={(option) => updateLine(index, { account_id: option ? Number(option.id) : 0 })}
                            disabled={disabled}
                        />
                    </div>
                    <Input
                        label={t('journals.editor.debit')}
                        type="text"
                        inputMode="decimal"
                        normalizeArabicDigits
                        dir="ltr"
                        value={String(line.debit || '')}
                        onChange={(event) => handleDebitChange(index, event.target.value)}
                        disabled={disabled}
                    />
                    <Input
                        label={t('journals.editor.credit')}
                        type="text"
                        inputMode="decimal"
                        normalizeArabicDigits
                        dir="ltr"
                        value={String(line.credit || '')}
                        onChange={(event) => handleCreditChange(index, event.target.value)}
                        disabled={disabled}
                    />
                    <Input
                        label={t('journals.editor.memo')}
                        value={line.description || ''}
                        onChange={(event) => updateLine(index, { description: event.target.value })}
                        disabled={disabled}
                    />
                    <div className="journal-line-row__actions">
                        <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            onClick={() => onChange(lines.filter((_, idx) => idx !== index))}
                            disabled={disabled}
                        >
                            {t('common.remove')}
                        </Button>
                    </div>
                </div>
            ))}
            <div className="journal-lines__footer">
                <Button type="button" variant="secondary" size="sm" onClick={() => onChange([...lines, createLine()])} disabled={disabled}>
                    {t('journals.editor.addLine')}
                </Button>
            </div>
        </div>
    );
};

export default JournalLinesEditor;
