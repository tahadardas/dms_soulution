import React, { useEffect, useState } from 'react';
import { Button, LoadingState, Modal } from '@dms/ui';
import type { Product } from '../../types/products';
import { EntityLookup, type LookupOption } from '../lookups/EntityLookup';
import type { ParsedPasteRow } from './invoiceGridUtils';
import type { ProductResolution } from './productResolution';
import './ExcelPastePreviewModal.css';

export interface ExcelPastePreviewRow<T extends Product = Product> {
    parsed: ParsedPasteRow;
    resolution: ProductResolution<T>;
    manualProduct?: T | null;
    excluded: boolean;
}

export interface ExcelPastePreviewModalProps<T extends Product = Product> {
    isOpen: boolean;
    isResolving: boolean;
    rows: ExcelPastePreviewRow<T>[];
    truncatedReason?: string;
    hasExistingTargetData: boolean;
    confirmOverwrite: boolean;
    onConfirmOverwriteChange: (checked: boolean) => void;
    onSelectCandidate: (rowNumber: number, candidate: T | null) => void;
    onToggleExclude: (rowNumber: number) => void;
    onApply: () => void;
    onCancel: () => void;
    fetchProductsLookup?: (query: string, page: number, signal: AbortSignal) => Promise<{ options: LookupOption[]; hasMore: boolean }>;
}

export function getEffectiveResolvedProduct<T extends Product>(row: ExcelPastePreviewRow<T>): T | null {
    if (row.manualProduct) return row.manualProduct;
    if (row.resolution.status === 'MATCHED') return row.resolution.product;
    return null;
}

export function getPreviewRowBlockingReason<T extends Product>(row: ExcelPastePreviewRow<T>): string | null {
    if (row.excluded) return null;
    if (row.parsed.issues.length > 0) {
        return row.parsed.issues.map(issue => issue.reason).join(' | ');
    }
    const product = getEffectiveResolvedProduct(row);
    if (product) return null;
    if (row.resolution.status === 'AMBIGUOUS') return row.resolution.reason;
    if (row.resolution.status === 'ERROR') return row.resolution.message;
    return 'الصنف غير موجود؛ يرجى اختياره يدوياً أو استبعاد السطر.';
}

export const ExcelPastePreviewModal: React.FC<ExcelPastePreviewModalProps> = ({
    isOpen,
    isResolving,
    rows,
    truncatedReason,
    hasExistingTargetData,
    confirmOverwrite,
    onConfirmOverwriteChange,
    onSelectCandidate,
    onToggleExclude,
    onApply,
    onCancel,
    fetchProductsLookup
}) => {
    const includedRows = rows.filter(r => !r.excluded);
    const blockingCount = includedRows.filter(r => getPreviewRowBlockingReason(r) !== null).length;
    // Applying a paste that was cut at the size limit needs its own explicit consent.
    const [acceptTruncated, setAcceptTruncated] = useState(false);
    useEffect(() => {
        setAcceptTruncated(false);
    }, [isOpen, truncatedReason]);

    const canApply = !isResolving
        && includedRows.length > 0
        && blockingCount === 0
        && (!hasExistingTargetData || confirmOverwrite)
        && (!truncatedReason || acceptTruncated);

    return (
        <Modal
            isOpen={isOpen}
            onClose={onCancel}
            title="معاينة لصق بيانات Excel"
            size="lg"
            closeOnOverlayClick={false}
            footer={(
                <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', width: '100%' }}>
                    <Button type="button" variant="ghost" onClick={onCancel}>
                        إلغاء
                    </Button>
                    <Button type="button" variant="primary" disabled={!canApply} onClick={onApply}>
                        اعتماد وتطبيق ({includedRows.length})
                    </Button>
                </div>
            )}
        >
            {truncatedReason && (
                <div className="excel-paste-modal__warning" role="alert">
                    {truncatedReason}
                </div>
            )}
            {truncatedReason && (
                <label style={{ display: 'flex', gap: 8, alignItems: 'center', marginBlock: 8 }}>
                    <input
                        type="checkbox"
                        checked={acceptTruncated}
                        onChange={(event) => setAcceptTruncated(event.target.checked)}
                    />
                    <span>أوافق على لصق الأسطر ضمن الحد فقط، ولن تُضاف الأسطر المتبقية.</span>
                </label>
            )}

            <div className="excel-paste-modal__meta">
                <span>إجمالي السطور: <strong>{rows.length}</strong></span>
                <span>المعتمدة: <strong>{includedRows.length}</strong></span>
                <span>تتطلب مراجعة: <strong>{blockingCount}</strong></span>
            </div>

            {isResolving ? (
                <LoadingState message="جاري مطابقة الأصناف والتحقق من البيانات..." />
            ) : (
                <div className="excel-paste-modal__table-wrap">
                    <table className="excel-paste-modal__table">
                        <thead>
                            <tr>
                                <th>السطر</th>
                                <th>النص الأصلي</th>
                                <th>الصنف المطابق</th>
                                <th>الكمية</th>
                                <th>السعر</th>
                                <th>حسم %</th>
                                <th>الملاحظات</th>
                                <th>الحالة</th>
                                <th>سبب الرفض / المراجعة</th>
                                <th>تضمين</th>
                            </tr>
                        </thead>
                        <tbody>
                            {rows.map((row) => {
                                const effective = getEffectiveResolvedProduct(row);
                                const reason = getPreviewRowBlockingReason(row);
                                const badgeClass = row.excluded
                                    ? 'excel-paste-badge--excluded'
                                    : reason
                                        ? (row.resolution.status === 'AMBIGUOUS' && row.parsed.issues.length === 0
                                            ? 'excel-paste-badge--ambiguous'
                                            : 'excel-paste-badge--error')
                                        : 'excel-paste-badge--matched';
                                const statusLabel = row.excluded
                                    ? 'مستبعد'
                                    : reason
                                        ? (row.resolution.status === 'AMBIGUOUS' && row.parsed.issues.length === 0 ? 'ملتبس' : 'مرفوض')
                                        : 'مطابق';

                                return (
                                    <tr key={row.parsed.rowNumber}>
                                        <td><bdi dir="ltr">{row.parsed.rowNumber}</bdi></td>
                                        <td>{row.parsed.query || '—'}</td>
                                        <td>
                                            {effective && row.resolution.status !== 'AMBIGUOUS' ? (
                                                <span>{effective.sku ? `[${effective.sku}] ` : ''}{effective.name}</span>
                                            ) : row.resolution.status === 'AMBIGUOUS' ? (
                                                <select
                                                    className="alameen-select"
                                                    aria-label={`اختيار الصنف للسطر ${row.parsed.rowNumber}`}
                                                    value={row.manualProduct ? String(row.manualProduct.id) : ''}
                                                    onChange={(e) => {
                                                        const chosen = row.resolution.status === 'AMBIGUOUS'
                                                            ? row.resolution.candidates.find(c => String(c.id) === e.target.value) || null
                                                            : null;
                                                        onSelectCandidate(row.parsed.rowNumber, chosen);
                                                    }}
                                                >
                                                    <option value="">-- اختر الصنف الصحيح --</option>
                                                    {row.resolution.candidates.map(candidate => (
                                                        <option key={candidate.id} value={String(candidate.id)}>
                                                            {candidate.sku ? `[${candidate.sku}] ` : ''}{candidate.name}
                                                        </option>
                                                    ))}
                                                </select>
                                            ) : row.resolution.status === 'NOT_FOUND' && fetchProductsLookup ? (
                                                <EntityLookup
                                                    variant="cell"
                                                    value={row.manualProduct ? String(row.manualProduct.id) : ''}
                                                    displayLabel={row.manualProduct ? `${row.manualProduct.sku ? `[${row.manualProduct.sku}] ` : ''}${row.manualProduct.name}` : ''}
                                                    placeholder="اختر الصنف يدوياً..."
                                                    ariaLabel={`اختيار يدوي للسطر ${row.parsed.rowNumber}`}
                                                    fetchOptions={fetchProductsLookup}
                                                    onSelect={(opt) => onSelectCandidate(row.parsed.rowNumber, (opt?.data as Product) || null)}
                                                />
                                            ) : (
                                                <span>{effective ? `${effective.sku ? `[${effective.sku}] ` : ''}${effective.name}` : '—'}</span>
                                            )}
                                        </td>
                                        <td>
                                            <bdi dir="ltr">
                                                {row.parsed.quantity !== undefined ? row.parsed.quantity : (row.parsed.rawQuantity || '—')}
                                            </bdi>
                                        </td>
                                        <td>
                                            <bdi dir="ltr">
                                                {row.parsed.unitPrice !== undefined ? row.parsed.unitPrice : (row.parsed.rawUnitPrice || '—')}
                                            </bdi>
                                        </td>
                                        <td>
                                            <bdi dir="ltr">
                                                {row.parsed.discountRate !== undefined ? row.parsed.discountRate : (row.parsed.rawDiscountRate || '—')}
                                            </bdi>
                                        </td>
                                        <td>{row.parsed.notes || '—'}</td>
                                        <td>
                                            <span className={`excel-paste-badge ${badgeClass}`}>{statusLabel}</span>
                                        </td>
                                        <td>{reason || '—'}</td>
                                        <td>
                                            <input
                                                type="checkbox"
                                                aria-label={`تضمين السطر ${row.parsed.rowNumber}`}
                                                checked={!row.excluded}
                                                onChange={() => onToggleExclude(row.parsed.rowNumber)}
                                            />
                                        </td>
                                    </tr>
                                );
                            })}
                        </tbody>
                    </table>
                </div>
            )}

            {hasExistingTargetData && !isResolving && (
                <label className="excel-paste-confirm-overwrite">
                    <input
                        type="checkbox"
                        checked={confirmOverwrite}
                        onChange={(e) => onConfirmOverwriteChange(e.target.checked)}
                    />
                    <span>توجد بيانات غير فارغة في الأسطر المستهدفة؛ أؤكد استبدالها بالأسطر الملصقة.</span>
                </label>
            )}
        </Modal>
    );
};
