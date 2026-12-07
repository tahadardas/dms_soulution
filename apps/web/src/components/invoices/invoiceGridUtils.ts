import React from 'react';

const ARABIC_INDIC_DIGITS = '٠١٢٣٤٥٦٧٨٩';
const EASTERN_ARABIC_DIGITS = '۰۱۲۳۴۵۶۷۸۹';

export type NumberLocaleHint = 'auto' | 'ar' | 'en' | 'de';

export type LocalizedNumberResult =
    | {
        status: 'VALID';
        normalized: string;
        value: number;
    }
    | {
        status: 'EMPTY';
    }
    | {
        status: 'AMBIGUOUS';
        reason: string;
    }
    | {
        status: 'INVALID';
        reason: string;
    };

export interface ParseLocalizedNumberOptions {
    locale?: NumberLocaleHint;
    allowNegative?: boolean;
}

/**
 * Converts Arabic-Indic (٠-٩) and Eastern-Arabic (۰-۹) digits to ASCII digits
 * without altering punctuation semantics or removing internal spaces.
 */
export function normalizeArabicDigitsText(raw: string): string {
    let out = '';
    for (const ch of raw) {
        const aIdx = ARABIC_INDIC_DIGITS.indexOf(ch);
        if (aIdx >= 0) {
            out += String(aIdx);
            continue;
        }
        const eIdx = EASTERN_ARABIC_DIGITS.indexOf(ch);
        if (eIdx >= 0) {
            out += String(eIdx);
            continue;
        }
        out += ch;
    }
    return out;
}

const VALID_ARABIC_PUNCTUATED = /^([+-])?(?:\d+|\d{1,3}(?:٬\d{3})+)(?:٫\d+)?$/;
const VALID_ASCII_INTEGER = /^([+-])?\d+$/;
const VALID_DOT_DECIMAL = /^([+-])?\d+\.\d+$/;
const VALID_DOT_THOUSANDS = /^([+-])?\d{1,3}(?:\.\d{3})+$/;
const VALID_MULTI_DOT_THOUSANDS = /^([+-])?\d{1,3}(?:\.\d{3}){2,}$/;
const VALID_SINGLE_COMMA_THOUSANDS = /^([+-])?\d{1,3},\d{3}$/;
const VALID_MULTI_COMMA_THOUSANDS = /^([+-])?\d{1,3}(?:,\d{3}){2,}$/;
const VALID_COMMA_DECIMAL = /^([+-])?\d+,\d+$/;
const VALID_EN_GROUPED_DECIMAL = /^([+-])?\d{1,3}(?:,\d{3})+\.\d+$/;
const VALID_DE_GROUPED_DECIMAL = /^([+-])?\d{1,3}(?:\.\d{3})+,\d+$/;

function finalizeNormalizedNumber(
    normalized: string,
    allowNegative: boolean
): LocalizedNumberResult {
    if (!allowNegative && normalized.startsWith('-')) {
        return { status: 'INVALID', reason: 'القيمة السالبة غير مسموحة لهذا الحقل.' };
    }
    const unsigned = normalized.startsWith('+') ? normalized.slice(1) : normalized;
    const numericValue = Number(unsigned);
    if (!Number.isFinite(numericValue)) {
        return { status: 'INVALID', reason: 'القيمة الرقمية خارج النطاق المسموح.' };
    }
    return {
        status: 'VALID',
        normalized: unsigned,
        value: numericValue
    };
}

/**
 * Strict financial number parser with explicit VALID | EMPTY | AMBIGUOUS | INVALID outcomes.
 * Never coerces invalid text into 0 or 1 and never strips internal whitespace.
 */
export function parseLocalizedNumberStrict(
    raw: unknown,
    options: ParseLocalizedNumberOptions = {}
): LocalizedNumberResult {
    const locale: NumberLocaleHint = options.locale ?? 'auto';
    const allowNegative = options.allowNegative === true;
    const text = normalizeArabicDigitsText(String(raw ?? '').trim());

    if (!text) {
        return { status: 'EMPTY' };
    }

    if (/\s/.test(text)) {
        return { status: 'INVALID', reason: 'المسافات الداخلية غير مسموحة داخل القيمة الرقمية.' };
    }

    if (/^(?:[+-])?(?:infinity|nan)$/i.test(text) || /[eE]/.test(text)) {
        return { status: 'INVALID', reason: 'الصيغة العلمية أو القيم غير المحدودة غير مسموحة.' };
    }

    if (!/^[+-]?[\d.,٫٬]+$/.test(text)) {
        return { status: 'INVALID', reason: 'يحتوي الإدخال على أحرف غير رقمية.' };
    }

    const hasArabicDecimal = text.includes('٫');
    const hasArabicThousands = text.includes('٬');

    if (hasArabicDecimal || hasArabicThousands) {
        if (text.includes('.') || text.includes(',')) {
            return { status: 'AMBIGUOUS', reason: 'تم خلط فواصل عربية مع فواصل أجنبية.' };
        }
        if (!VALID_ARABIC_PUNCTUATED.test(text)) {
            return { status: 'INVALID', reason: 'تنسيق الفواصل العربية غير صالح.' };
        }
        const normalized = text.replace(/٬/g, '').replace('٫', '.');
        return finalizeNormalizedNumber(normalized, allowNegative);
    }

    if (VALID_ASCII_INTEGER.test(text)) {
        return finalizeNormalizedNumber(text, allowNegative);
    }

    const hasDot = text.includes('.');
    const hasComma = text.includes(',');

    if (hasDot && !hasComma) {
        const dotCount = (text.match(/\./g) || []).length;
        if (dotCount === 1) {
            if (locale === 'de' && VALID_DOT_THOUSANDS.test(text)) {
                return finalizeNormalizedNumber(text.replace(/\./g, ''), allowNegative);
            }
            if (!VALID_DOT_DECIMAL.test(text)) {
                return { status: 'INVALID', reason: 'صيغة العلامة العشرية غير مكتملة.' };
            }
            return finalizeNormalizedNumber(text, allowNegative);
        }
        if (locale === 'de' && VALID_MULTI_DOT_THOUSANDS.test(text)) {
            return finalizeNormalizedNumber(text.replace(/\./g, ''), allowNegative);
        }
        return { status: 'INVALID', reason: 'تعدد النقاط العشرية غير صالح.' };
    }

    if (hasComma && !hasDot) {
        const commaCount = (text.match(/,/g) || []).length;
        if (commaCount === 1) {
            if (locale === 'auto') {
                return {
                    status: 'AMBIGUOUS',
                    reason: 'الفاصلة المفردة ملتبسة بين فاصل الآلاف والعلامة العشرية.'
                };
            }
            if (locale === 'de') {
                if (!VALID_COMMA_DECIMAL.test(text)) {
                    return { status: 'INVALID', reason: 'صيغة الفاصلة العشرية غير مكتملة.' };
                }
                return finalizeNormalizedNumber(text.replace(',', '.'), allowNegative);
            }
            if (VALID_SINGLE_COMMA_THOUSANDS.test(text)) {
                return finalizeNormalizedNumber(text.replace(',', ''), allowNegative);
            }
            return { status: 'INVALID', reason: 'موضع فاصل الآلاف غير صالح.' };
        }
        if (locale !== 'de' && VALID_MULTI_COMMA_THOUSANDS.test(text)) {
            return finalizeNormalizedNumber(text.replace(/,/g, ''), allowNegative);
        }
        return { status: 'INVALID', reason: 'توزيع فواصل الآلاف غير صالح.' };
    }

    // Contains both '.' and ','
    if (locale === 'de') {
        if (VALID_DE_GROUPED_DECIMAL.test(text)) {
            return finalizeNormalizedNumber(text.replace(/\./g, '').replace(',', '.'), allowNegative);
        }
        return { status: 'INVALID', reason: 'صيغة الرقم الأوروبي غير صالحة.' };
    }

    if (locale === 'en' || locale === 'ar') {
        if (VALID_EN_GROUPED_DECIMAL.test(text)) {
            return finalizeNormalizedNumber(text.replace(/,/g, ''), allowNegative);
        }
        if (VALID_DE_GROUPED_DECIMAL.test(text)) {
            return { status: 'AMBIGUOUS', reason: 'تنسيق الرقم يتطلب تحديد اللغة الأوروبية.' };
        }
        return { status: 'INVALID', reason: 'توزيع الفواصل والنقطة العشرية غير صالح.' };
    }

    // auto locale with both '.' and ','
    if (VALID_DE_GROUPED_DECIMAL.test(text)) {
        return { status: 'AMBIGUOUS', reason: 'الصيغة (1.500,25) تتطلب لغة أو تنسيقًا محددًا.' };
    }
    if (VALID_EN_GROUPED_DECIMAL.test(text)) {
        return { status: 'AMBIGUOUS', reason: 'اختلاط الفاصلة والنقطة يتطلب تحديد اللغة.' };
    }
    return { status: 'INVALID', reason: 'تنسيق الرقم المختلط غير صالح.' };
}

export const MAX_EXCEL_PASTE_ROWS = 500;
export const MAX_EXCEL_PASTE_BYTES = 256 * 1024;

export interface ParsedPasteCellIssue {
    rowNumber: number;
    column: 'query' | 'quantity' | 'unitPrice' | 'discountRate';
    rawValue: string;
    status: 'INVALID' | 'AMBIGUOUS';
    reason: string;
}

export interface ParsedPasteRow {
    rowNumber: number;
    query: string;
    rawQuantity: string;
    rawUnitPrice: string;
    rawDiscountRate: string;
    quantity?: number;
    unitPrice?: number;
    discountRate?: number;
    notes?: string;
    issues: ParsedPasteCellIssue[];
}

export interface ParsedExcelTsvResult {
    rows: ParsedPasteRow[];
    errors: ParsedPasteCellIssue[];
    truncated: boolean;
    exceedsLimitReason?: string;
}

function parseOptionalNumericColumn(
    rawValue: string,
    rowNumber: number,
    column: 'quantity' | 'unitPrice' | 'discountRate',
    locale: NumberLocaleHint,
    opts?: { min?: number; max?: number }
): { value?: number; issue?: ParsedPasteCellIssue } {
    if (!rawValue.trim()) {
        return { value: undefined };
    }
    const parsed = parseLocalizedNumberStrict(rawValue, { locale, allowNegative: false });
    if (parsed.status === 'EMPTY') {
        return { value: undefined };
    }
    if (parsed.status === 'AMBIGUOUS' || parsed.status === 'INVALID') {
        return {
            issue: {
                rowNumber,
                column,
                rawValue,
                status: parsed.status,
                reason: parsed.reason
            }
        };
    }
    if (opts?.min !== undefined && parsed.value < opts.min) {
        return {
            issue: {
                rowNumber,
                column,
                rawValue,
                status: 'INVALID',
                reason: `القيمة أقل من الحد المسموح (${opts.min}).`
            }
        };
    }
    if (opts?.max !== undefined && parsed.value > opts.max) {
        return {
            issue: {
                rowNumber,
                column,
                rawValue,
                status: 'INVALID',
                reason: `القيمة تتجاوز الحد المسموح (${opts.max}).`
            }
        };
    }
    return { value: parsed.value };
}

export function parseExcelTsvPaste(
    clipboardText: string,
    options: { locale?: NumberLocaleHint } = {}
): ParsedExcelTsvResult {
    const locale = options.locale ?? 'auto';
    if (clipboardText.length > MAX_EXCEL_PASTE_BYTES) {
        return {
            rows: [],
            errors: [],
            truncated: true,
            exceedsLimitReason: `حجم البيانات الملصقة يتجاوز الحد الأقصى (${MAX_EXCEL_PASTE_BYTES / 1024} كيلوبايت).`
        };
    }

    const rawLines = clipboardText.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
    const nonEmptyLines = rawLines.filter(line => line.trim().length > 0);
    const truncated = nonEmptyLines.length > MAX_EXCEL_PASTE_ROWS;
    const boundedLines = truncated ? nonEmptyLines.slice(0, MAX_EXCEL_PASTE_ROWS) : nonEmptyLines;

    const rows: ParsedPasteRow[] = [];
    const errors: ParsedPasteCellIssue[] = [];

    boundedLines.forEach((rawLine, idx) => {
        const rowNumber = idx + 1;
        const cols = rawLine.split('\t').map(col => col.trim());
        const query = cols[0] || '';
        const rawQuantity = cols[1] ?? '';
        const rawUnitPrice = cols[2] ?? '';
        const rawDiscountRate = cols[3] ?? '';
        const notes = cols[4] !== undefined && cols[4] !== '' ? cols[4] : undefined;

        const rowIssues: ParsedPasteCellIssue[] = [];
        if (!query) {
            rowIssues.push({
                rowNumber,
                column: 'query',
                rawValue: '',
                status: 'INVALID',
                reason: 'معرّف أو اسم الصنف مفقود.'
            });
        }

        const qtyRes = parseOptionalNumericColumn(rawQuantity, rowNumber, 'quantity', locale, { min: 0 });
        if (qtyRes.issue) rowIssues.push(qtyRes.issue);
        else if (qtyRes.value !== undefined && qtyRes.value <= 0) {
            rowIssues.push({
                rowNumber,
                column: 'quantity',
                rawValue: rawQuantity,
                status: 'INVALID',
                reason: 'الكمية يجب أن تكون أكبر من الصفر.'
            });
        }

        const priceRes = parseOptionalNumericColumn(rawUnitPrice, rowNumber, 'unitPrice', locale, { min: 0 });
        if (priceRes.issue) rowIssues.push(priceRes.issue);

        const discRes = parseOptionalNumericColumn(rawDiscountRate, rowNumber, 'discountRate', locale, { min: 0, max: 100 });
        if (discRes.issue) rowIssues.push(discRes.issue);

        errors.push(...rowIssues);
        rows.push({
            rowNumber,
            query,
            rawQuantity,
            rawUnitPrice,
            rawDiscountRate,
            quantity: rowIssues.some(i => i.column === 'quantity') ? undefined : qtyRes.value,
            unitPrice: priceRes.issue ? undefined : priceRes.value,
            discountRate: discRes.issue ? undefined : discRes.value,
            notes,
            issues: rowIssues
        });
    });

    return {
        rows,
        errors,
        truncated,
        exceedsLimitReason: truncated
            ? `تم تقليص اللصق إلى ${MAX_EXCEL_PASTE_ROWS} سطرًا كحد أقصى في العملية الواحدة.`
            : undefined
    };
}

export type GridColKey = 'product' | 'qty' | 'price' | 'discount' | 'notes';
const GRID_COL_ORDER: GridColKey[] = ['product', 'qty', 'price', 'discount', 'notes'];

export function focusInvoiceGridCell(
    container: HTMLElement | null,
    rowIndex: number,
    colKey: GridColKey
): boolean {
    if (!container) return false;
    const el = container.querySelector<HTMLElement>(`[data-grid-row="${rowIndex}"][data-grid-col="${colKey}"]`);
    if (!el) return false;
    el.focus();
    if (el instanceof HTMLInputElement && el.type === 'text') {
        el.select?.();
    }
    return true;
}

export function handleInvoiceGridKeyDown(
    event: React.KeyboardEvent<HTMLElement>,
    container: HTMLElement | null,
    rowIndex: number,
    colKey: GridColKey,
    rowCount: number,
    onRequestAddRows?: (targetRow: number, targetCol: GridColKey) => void
): void {
    // Never intercept IME composition or modifier shortcuts inside grid navigation.
    if (event.nativeEvent.isComposing || event.ctrlKey || event.metaKey || event.altKey) {
        return;
    }
    if (!container) return;
    const isRtl = (container.closest('[dir]')?.getAttribute('dir') || document.documentElement.dir || 'ltr') === 'rtl';
    const colIdx = GRID_COL_ORDER.indexOf(colKey);
    if (colIdx < 0) return;

    const focusCell = (r: number, c: number) => {
        const key = GRID_COL_ORDER[c];
        if (!key) return;
        if (focusInvoiceGridCell(container, r, key)) {
            event.preventDefault();
        }
    };

    if (event.key === 'ArrowDown') {
        if (rowIndex + 1 < rowCount) {
            focusCell(rowIndex + 1, colIdx);
        } else if (onRequestAddRows) {
            event.preventDefault();
            onRequestAddRows(rowIndex + 1, colKey);
        }
        return;
    }

    if (event.key === 'ArrowUp') {
        if (rowIndex > 0) {
            focusCell(rowIndex - 1, colIdx);
        }
        return;
    }

    if (event.key === 'Enter') {
        if (colIdx + 1 < GRID_COL_ORDER.length) {
            focusCell(rowIndex, colIdx + 1);
        } else if (rowIndex + 1 < rowCount) {
            focusCell(rowIndex + 1, 0);
        } else if (onRequestAddRows) {
            event.preventDefault();
            onRequestAddRows(rowIndex + 1, 'product');
        }
        return;
    }

    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
        const input = event.currentTarget as HTMLInputElement;
        const isAtEdge = input.selectionStart === null
            || (event.key === 'ArrowLeft' && input.selectionStart === 0)
            || (event.key === 'ArrowRight' && input.selectionStart === input.value.length);
        if (!isAtEdge && input.type !== 'number') return;

        const moveForward = isRtl ? event.key === 'ArrowLeft' : event.key === 'ArrowRight';
        const nextCol = moveForward ? colIdx + 1 : colIdx - 1;
        if (nextCol >= 0 && nextCol < GRID_COL_ORDER.length) {
            focusCell(rowIndex, nextCol);
        }
    }
}

export type NumericFieldKind = 'quantity' | 'price' | 'amount' | 'percent';

export interface NumericDomainPolicy {
    maximum: number;
    scale: number;
}

export const NUMERIC_DOMAIN_POLICIES: Record<NumericFieldKind, NumericDomainPolicy> = {
    quantity: { maximum: 1_000_000_000, scale: 4 },
    price: { maximum: 1_000_000_000_000, scale: 4 },
    amount: { maximum: 1_000_000_000_000, scale: 3 },
    percent: { maximum: 100, scale: 2 }
};

const MAX_SIGNIFICANT_DIGITS = 15;

/**
 * Rejects values the document cannot hold exactly. `normalized` is the parser's plain decimal
 * text, so precision is judged on what the user typed rather than on the rounded Number.
 */
export function validateNumericDomain(normalized: string, kind?: NumericFieldKind): string | null {
    const [integerPart = '', fractionPart = ''] = normalized.replace(/^[+-]/, '').split('.');
    const fraction = fractionPart.replace(/0+$/, '');
    const significant = `${integerPart}${fraction}`.replace(/^0+/, '');
    const value = Math.abs(Number(normalized));
    if (significant.length > MAX_SIGNIFICANT_DIGITS || value > Number.MAX_SAFE_INTEGER) {
        return 'القيمة أكبر من الدقة الرقمية الآمنة.';
    }
    if (!kind) return null;
    const policy = NUMERIC_DOMAIN_POLICIES[kind];
    if (value > policy.maximum) return `القيمة يجب ألا تتجاوز ${policy.maximum}.`;
    if (fraction.length > policy.scale) return `عدد المنازل العشرية يجب ألا يتجاوز ${policy.scale}.`;
    return null;
}
