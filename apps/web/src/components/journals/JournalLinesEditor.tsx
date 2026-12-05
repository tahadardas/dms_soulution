import React, { useCallback, useMemo, useRef } from 'react';
import { Button, Input } from '@dms/ui';
import { Account } from '../../types/accounting';
import { JournalLine } from '../../types/journal';
import { useTranslation } from 'react-i18next';
import { EntityLookup, type LookupOption } from '../lookups/EntityLookup';
import { BufferedNumericInput } from '../invoices/BufferedNumericInput';
import '../../styles/JournalLinesEditor.css';

export interface JournalLinesEditorProps {
    accounts: Account[];
    lines: JournalLine[];
    onChange: (lines: JournalLine[]) => void;
    disabled?: boolean;
    onNumericErrorChange?: (hasError: boolean) => void;
}

const lineKeyRegistry = new WeakMap<JournalLine, string>();
let nextLineKeySeq = 1;

function getStableJournalLineKey(line: JournalLine): string {
    if (line.id) return `id-${line.id}`;
    const existing = lineKeyRegistry.get(line);
    if (existing) return existing;
    const assigned = `new-line-${nextLineKeySeq++}`;
    lineKeyRegistry.set(line, assigned);
    return assigned;
}

const createLine = (): JournalLine => ({
    account_id: 0,
    debit: 0,
    credit: 0,
    description: ''
});

export const JournalLinesEditor: React.FC<JournalLinesEditorProps> = ({
    accounts,
    lines,
    onChange,
    disabled,
    onNumericErrorChange
}) => {
    const { t } = useTranslation();
    const invalidFieldsRef = useRef<Map<string, string>>(new Map());

    // Several raw cells can be committed within one tick, before the parent re-renders.
    const linesRef = useRef(lines);
    linesRef.current = lines;

    const handleNumericValidityChange = useCallback((fieldKey: string, errorMessage: string | null) => {
        if (!fieldKey) return;
        if (errorMessage) invalidFieldsRef.current.set(fieldKey, errorMessage);
        else invalidFieldsRef.current.delete(fieldKey);
        onNumericErrorChange?.(invalidFieldsRef.current.size > 0);
    }, [onNumericErrorChange]);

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
        const next = [...linesRef.current];
        const updatedLine: JournalLine = { ...next[index], ...updates };
        if (!updatedLine.id) {
            const stableKey = getStableJournalLineKey(next[index]);
            lineKeyRegistry.set(updatedLine, stableKey);
        }
        next[index] = updatedLine;
        linesRef.current = next;
        onChange(next);
    };

    const handleDebitCommit = (index: number, debit: number) => {
        const safeDebit = Math.max(0, debit);
        updateLine(index, { debit: safeDebit, credit: safeDebit > 0 ? 0 : linesRef.current[index].credit });
    };

    const handleCreditCommit = (index: number, credit: number) => {
        const safeCredit = Math.max(0, credit);
        updateLine(index, { credit: safeCredit, debit: safeCredit > 0 ? 0 : linesRef.current[index].debit });
    };

    return (
        <div className="journal-lines">
            {lines.map((line, index) => {
                const rowKey = getStableJournalLineKey(line);
                return (
                    <div key={rowKey} className="journal-line-row">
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
                        <div className="dms-field">
                            <label className="dms-label">{t('journals.editor.debit')}</label>
                            <BufferedNumericInput
                                kind="amount"
                                className="dms-input"
                                fieldKey={`${rowKey}-debit`}
                                ariaLabel={t('journals.editor.debit')}
                                value={Number(line.debit || 0)}
                                min={0}
                                displayBlankWhenZero={false}
                                onCommit={(val) => handleDebitCommit(index, val)}
                                onValidityChange={handleNumericValidityChange}
                                disabled={disabled}
                            />
                        </div>
                        <div className="dms-field">
                            <label className="dms-label">{t('journals.editor.credit')}</label>
                            <BufferedNumericInput
                                kind="amount"
                                className="dms-input"
                                fieldKey={`${rowKey}-credit`}
                                ariaLabel={t('journals.editor.credit')}
                                value={Number(line.credit || 0)}
                                min={0}
                                displayBlankWhenZero={false}
                                onCommit={(val) => handleCreditCommit(index, val)}
                                onValidityChange={handleNumericValidityChange}
                                disabled={disabled}
                            />
                        </div>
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
                );
            })}
            <div className="journal-lines__footer">
                <Button type="button" variant="secondary" size="sm" onClick={() => onChange([...lines, createLine()])} disabled={disabled}>
                    {t('journals.editor.addLine')}
                </Button>
            </div>
        </div>
    );
};

export default JournalLinesEditor;
