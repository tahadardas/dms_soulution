import React from 'react';

const ARABIC_INDIC_DIGITS = '٠١٢٣٤٥٦٧٨٩';
const EASTERN_ARABIC_DIGITS = '۰۱۲۳۴۵۶۷۸۹';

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
        if (ch === '٫' || ch === ',') {
            out += '.';
            continue;
        }
        if (ch === '٬' || ch === ' ') {
            continue;
        }
        out += ch;
    }
    return out;
}

export function parseLocalizedNumber(raw: string, fallback = 0): number {
    const normalized = normalizeArabicDigitsText(String(raw ?? '')).trim();
    if (!normalized) return 0;
    const n = Number(normalized);
    return Number.isFinite(n) ? n : fallback;
}

export interface ParsedPasteRow {
    query: string;
    quantity?: number;
    unitPrice?: number;
    discountRate?: number;
    notes?: string;
}

export function parseExcelTsvPaste(clipboardText: string): ParsedPasteRow[] {
    const rawLines = clipboardText.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
    const parsed: ParsedPasteRow[] = [];
    for (const rawLine of rawLines) {
        if (!rawLine.trim()) continue;
        const cols = rawLine.split('\t').map(col => col.trim());
        const query = cols[0] || '';
        if (!query) continue;
        const quantity = cols[1] !== undefined && cols[1] !== '' ? parseLocalizedNumber(cols[1], 1) : undefined;
        const unitPrice = cols[2] !== undefined && cols[2] !== '' ? parseLocalizedNumber(cols[2], 0) : undefined;
        const discountRate = cols[3] !== undefined && cols[3] !== '' ? parseLocalizedNumber(cols[3], 0) : undefined;
        const notes = cols[4] !== undefined ? cols[4] : undefined;
        parsed.push({ query, quantity, unitPrice, discountRate, notes });
    }
    return parsed;
}

export type GridColKey = 'product' | 'qty' | 'price' | 'discount' | 'notes';
const GRID_COL_ORDER: GridColKey[] = ['product', 'qty', 'price', 'discount', 'notes'];

export function handleInvoiceGridKeyDown(
    event: React.KeyboardEvent<HTMLElement>,
    container: HTMLElement | null,
    rowIndex: number,
    colKey: GridColKey,
    rowCount: number,
    onRequestAddRows?: () => void
): void {
    if (!container) return;
    const isRtl = (container.closest('[dir]')?.getAttribute('dir') || document.documentElement.dir || 'ltr') === 'rtl';
    const colIdx = GRID_COL_ORDER.indexOf(colKey);
    if (colIdx < 0) return;

    const focusCell = (r: number, c: number) => {
        const key = GRID_COL_ORDER[c];
        if (!key) return;
        const el = container.querySelector<HTMLElement>(`[data-grid-row="${r}"][data-grid-col="${key}"]`);
        if (el) {
            event.preventDefault();
            el.focus();
            if (el instanceof HTMLInputElement && el.type === 'text') {
                el.select?.();
            }
        }
    };

    if (event.key === 'ArrowDown') {
        if (rowIndex + 1 < rowCount) {
            focusCell(rowIndex + 1, colIdx);
        } else if (onRequestAddRows) {
            event.preventDefault();
            onRequestAddRows();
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
            onRequestAddRows();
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
