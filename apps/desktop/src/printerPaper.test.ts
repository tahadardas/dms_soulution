import { describe, expect, it } from 'vitest';
import {
    evaluatePrinterPaper,
    parseWindowsPaperCheckOutput,
    type WindowsPrinterPaperInfo,
    WINDOWS_PRINTER_PAPER_SCRIPT
} from './printerPaper';

const info = (overrides: Partial<WindowsPrinterPaperInfo> = {}): WindowsPrinterPaperInfo => ({
    ok: true,
    paperName: 'Roll Paper',
    widthMm: 80,
    heightMm: 297,
    rawKind: 256,
    error: null,
    ...overrides
});

describe('Windows printer paper check output', () => {
    it('parses UTF-8 JSON with a BOM and harmlessly ignores extra PowerShell lines', () => {
        const parsed = parseWindowsPaperCheckOutput(
            '\uFEFFWARNING: driver probe\r\n{"ok":true,"paperName":"رول 80 مم","widthMm":80,"heightMm":297,"rawKind":256,"error":null}\r\n'
        );

        expect(parsed.ok).toBe(true);
        expect(parsed.paperName).toBe('رول 80 مم');
        expect(parsed.widthMm).toBe(80);
        expect(parsed.heightMm).toBe(297);
        expect(parsed.rawKind).toBe(256);
        expect(parsed.error).toBeNull();
    });

    it('keeps driver failures observable instead of treating them as a zero-width paper', () => {
        const parsed = parseWindowsPaperCheckOutput('{"ok":false,"error":"PRINTER_NOT_FOUND"}');

        expect(parsed.ok).toBe(false);
        expect(parsed.widthMm).toBeNull();
        expect(parsed.error).toBe('PRINTER_NOT_FOUND');
    });

    it('reports unreadable output explicitly', () => {
        expect(parseWindowsPaperCheckOutput('').error).toBe('EMPTY_OUTPUT');
        expect(parseWindowsPaperCheckOutput('not json').error).toBe('EMPTY_OUTPUT');
        expect(parseWindowsPaperCheckOutput('{"ok":').error).toBe('EMPTY_OUTPUT');
    });

    it('passes the printer name through the environment, never through the command text', () => {
        expect(WINDOWS_PRINTER_PAPER_SCRIPT).toContain('$env:DMS_PRINTER_NAME');
        expect(WINDOWS_PRINTER_PAPER_SCRIPT).not.toContain('{printerName}');
        expect(WINDOWS_PRINTER_PAPER_SCRIPT).toContain('DefaultPageSettings.PaperSize');
    });
});

describe('Windows driver paper assessment', () => {
    it('accepts the physical 58mm roll width or its 48mm printable form', () => {
        expect(evaluatePrinterPaper(info({ widthMm: 58, heightMm: 297 }), 58).status).toBe('match');
        expect(evaluatePrinterPaper(info({ widthMm: 48, heightMm: 297 }), 58).status).toBe('match');
    });

    it('accepts the physical 80mm roll width or its 72mm printable form', () => {
        expect(evaluatePrinterPaper(info({ widthMm: 80, heightMm: 297 }), 80).status).toBe('match');
        expect(evaluatePrinterPaper(info({ widthMm: 72, heightMm: 297 }), 80).status).toBe('match');
    });

    it('uses the short side of a landscape roll form', () => {
        const assessment = evaluatePrinterPaper(info({ widthMm: 297, heightMm: 58 }), 58);

        expect(assessment.status).toBe('match');
        expect(assessment.actualWidthMm).toBe(58);
        expect(assessment.actualHeightMm).toBe(297);
    });

    it('rejects A4/A5/Letter defaults and the wrong roll width', () => {
        expect(evaluatePrinterPaper(info({ paperName: 'A4', widthMm: 210, heightMm: 297 }), 80).status).toBe('mismatch');
        expect(evaluatePrinterPaper(info({ paperName: 'A5', widthMm: 148, heightMm: 210 }), 58).status).toBe('mismatch');
        expect(evaluatePrinterPaper(info({ paperName: 'Letter', widthMm: 215.9, heightMm: 279.4 }), 80).status).toBe('mismatch');
        expect(evaluatePrinterPaper(info({ widthMm: 58, heightMm: 297 }), 80).status).toBe('mismatch');
    });

    it('never claims a match when the driver width is unreadable', () => {
        const assessment = evaluatePrinterPaper(info({ ok: false, widthMm: null, heightMm: null, error: 'PRINTER_NOT_FOUND' }), 58);

        expect(assessment.status).toBe('unknown');
        expect(assessment.matchesExpected).toBe(false);
        expect(assessment.actualWidthMm).toBeNull();
    });
});