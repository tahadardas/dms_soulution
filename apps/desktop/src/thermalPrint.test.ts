import { describe, expect, it } from 'vitest';
import {
    buildThermalDocument,
    createDiagnosticPdfOptions,
    createElectronPrintOptions,
    measureThermalPage,
    printThermalDocument,
    renderThermalDiagnosticPdf,
    resolveJobContentType,
    resolveThermalGeometry
} from './thermalPrint';

type HarnessOptions = {
    heightPx?: number;
    printerName?: string;
    printSuccess?: boolean;
    failureReason?: string;
};

const createHarness = (options: HarnessOptions = {}) => {
    const printCalls: any[] = [];
    const pdfCalls: any[] = [];
    const loadedUrls: string[] = [];
    const executedScripts: string[] = [];
    let closed = false;

    const window = {
        webContents: {
            getPrintersAsync: async () => [{ name: options.printerName ?? 'POS-80' }],
            executeJavaScript: async (script: string) => {
                executedScripts.push(script);
                return script.includes('document.fonts') ? (options.heightPx ?? 420) : undefined;
            },
            print: (printOptions: any, callback: (success: boolean, reason: string) => void) => {
                printCalls.push(printOptions);
                callback(options.printSuccess !== false, options.failureReason ?? '');
            },
            printToPDF: async (pdfOptions: any) => {
                pdfCalls.push(pdfOptions);
                return Buffer.from('thermal-pdf');
            }
        },
        loadURL: async (url: string) => { loadedUrls.push(url); },
        isDestroyed: () => closed,
        close: () => { closed = true; }
    };

    return {
        dependencies: { createWindow: () => window as any },
        printCalls,
        pdfCalls,
        loadedUrls,
        executedScripts,
        wasClosed: () => closed
    };
};

describe('thermal print document helpers', () => {
    it('uses each Windows printer configured roll form without a custom media height', () => {
        const page80 = measureThermalPage(500, resolveThermalGeometry({ paperWidth: 80 }));
        const page58 = measureThermalPage(500, resolveThermalGeometry({ paperWidth: 58 }));
        const options80 = createElectronPrintOptions('POS-80', page80);
        const options58 = createElectronPrintOptions('POS-58', page58);

        expect(page80.printableWidthMm).toBe(72);
        expect(page58.printableWidthMm).toBe(48);
        expect(options80.margins).toEqual({ marginType: 'none' });
        expect(options80.usePrinterDefaultPageSize).toBe(true);
        expect(options58.usePrinterDefaultPageSize).toBe(true);
        expect(options80).not.toHaveProperty('pageSize');
        expect(options58).not.toHaveProperty('pageSize');
        expect(JSON.stringify(options80)).not.toContain('A4');
        expect(JSON.stringify(options58)).not.toContain('A4');
    });

    it('wraps an Arabic HTML fragment once and constrains long names and tables', () => {
        const longName = 'وجبة شاورما عربية باسم طويل جداً مع جبنة إضافية وسعر 50,000 ل.س';
        const document = buildThermalDocument(
            `<table><tbody><tr><td>${longName}</td><td>2</td><td>100,000 ل.س</td></tr></tbody></table>`,
            'html',
            { paperWidth: 80 }
        );

        expect(document.match(/<html\b/gi)).toHaveLength(1);
        expect(document).toContain('lang="ar" dir="rtl"');
        expect(document).toContain('max-width: 72mm');
        expect(document).toContain('width: 100% !important');
        expect(document).toContain('margin: 0;');
        expect(document).not.toContain('margin: 0 4mm');
        expect(document).toContain('table-layout: fixed');
        expect(document).toContain('overflow-wrap: anywhere');
        expect(document).toContain(longName);
        expect(document).not.toContain('A4');
    });

    it('augments a complete HTML document without nesting a second document', () => {
        const document = buildThermalDocument(
            '<!doctype html><html><head><title>إيصال</title></head><body><p>طلب قصير</p></body></html>',
            'html',
            { paperWidth: 58 }
        );

        expect(document.match(/<html\b/gi)).toHaveLength(1);
        expect(document.match(/<body\b/gi)).toHaveLength(1);
        expect(document).toContain('lang="ar"');
        expect(document).toContain('dir="rtl"');
        expect(document).toContain('max-width: 48mm');
        expect(document).toContain('margin: 0;');
        expect(document).not.toContain('margin: 0 5mm');
    });

    it('escapes plain text and keeps mixed Arabic, numbers and SYP readable without centering everything', () => {
        const document = buildThermalDocument('شاورما <table> 2 × 25,000 SYP\nالمجموع 50,000 ل.س', 'text', { paperWidth: 58 });

        expect(document).toContain('شاورما &lt;table&gt;');
        expect(document).toContain('white-space: pre-wrap');
        expect(document).toContain('unicode-bidi: plaintext');
        expect(document).toContain('text-align: start');
        expect(document).not.toContain('<main id="dms-thermal-root"><table>');
    });

    it('uses inches only for the diagnostic PDF path', () => {
        const page = measureThermalPage(400, resolveThermalGeometry({ paperWidth: 80 }));
        const pdfOptions = createDiagnosticPdfOptions(page);
        const printOptions = createElectronPrintOptions('POS-80', page);

        expect((pdfOptions.pageSize as any).width).toBeCloseTo(80 / 25.4, 6);
        expect(printOptions.usePrinterDefaultPageSize).toBe(true);
        expect(printOptions).not.toHaveProperty('pageSize');
        expect(pdfOptions.displayHeaderFooter).toBe(false);
        expect(pdfOptions.preferCSSPageSize).toBe(true);
    });
});

describe('unified desktop thermal engine', () => {
    it('routes Receipt, KOT, direct tests, pipeline tests, F9 and F10 through explicit thermal options', async () => {
        const sources = ['POS Receipt', 'KOT', 'Direct System Test', 'DMS Pipeline Test', 'F9', 'F10'];

        for (const source of sources) {
            const harness = createHarness();
            const result = await printThermalDocument({
                deviceName: 'POS-80',
                content: source === 'KOT' ? '<table><tr><td>شاورما بلا بصل</td></tr></table>' : `طلب ${source}`,
                contentType: source === 'KOT' ? 'html' : 'text',
                paperWidth: source === 'F10' ? 58 : 80,
                source
            }, harness.dependencies);

            expect(result.acceptedToSpooler).toBe(true);
            expect(harness.printCalls).toHaveLength(1);
            expect(harness.printCalls[0].silent).toBe(true);
            expect(harness.printCalls[0].deviceName).toBe('POS-80');
            expect(harness.printCalls[0].usePrinterDefaultPageSize).toBe(true);
            expect(harness.printCalls[0]).not.toHaveProperty('pageSize');
            expect(harness.executedScripts.at(-1)).toContain('@page { size: auto;');
            expect(harness.wasClosed()).toBe(true);
        }
    });

    it('measures one-item and twenty-item receipts instead of fixing an A4 height', async () => {
        const oneItemHarness = createHarness({ heightPx: 180 });
        const twentyItemsHarness = createHarness({ heightPx: 1_480 });
        const row = (index: number) => `<tr><td>صنف رقم ${index} باسم طويل</td><td>1</td><td>${index},000</td></tr>`;

        const oneItem = await printThermalDocument({
            deviceName: 'POS-80',
            content: `<table>${row(1)}</table>`,
            contentType: 'html',
            paperWidth: 80,
            source: 'one-item-receipt'
        }, oneItemHarness.dependencies);
        const twentyItems = await printThermalDocument({
            deviceName: 'POS-80',
            content: `<table>${Array.from({ length: 20 }, (_, index) => row(index + 1)).join('')}</table>`,
            contentType: 'html',
            paperWidth: 80,
            source: 'twenty-item-receipt'
        }, twentyItemsHarness.dependencies);

        expect(twentyItems.page.pageHeightMm).toBeGreaterThan(oneItem.page.pageHeightMm);
        expect(twentyItemsHarness.printCalls[0].usePrinterDefaultPageSize).toBe(true);
        expect(twentyItemsHarness.printCalls[0]).not.toHaveProperty('pageSize');
        expect(twentyItemsHarness.executedScripts.at(-1)).toContain('@page { size: auto;');
        expect(twentyItemsHarness.executedScripts.at(-1)).not.toContain(`${twentyItems.page.pageHeightMm}mm`);
    });

    it('rejects an empty system printer name before opening a silent-print window', async () => {
        let created = false;
        await expect(printThermalDocument({
            deviceName: '   ',
            content: 'اختبار',
            contentType: 'text'
        }, {
            createWindow: () => {
                created = true;
                throw new Error('must not open');
            }
        })).rejects.toThrow(/اختيار طابعة ويندوز/);
        expect(created).toBe(false);
    });

    it('does not fall back to A4 when the Windows driver rejects the custom roll', async () => {
        const harness = createHarness({ printSuccess: false, failureReason: 'Invalid printer settings' });
        await expect(printThermalDocument({
            deviceName: 'POS-80',
            content: 'اختبار تعريف الطابعة',
            contentType: 'text',
            paperWidth: 80
        }, harness.dependencies)).rejects.toThrow(/لم يتم الرجوع إلى A4/);
        expect(harness.printCalls).toHaveLength(1);
        expect(harness.printCalls[0].usePrinterDefaultPageSize).toBe(true);
        expect(harness.printCalls[0]).not.toHaveProperty('pageSize');
    });

    it('renders a diagnostic PDF from the same measured document with PDF units', async () => {
        const harness = createHarness({ heightPx: 600 });
        const result = await renderThermalDiagnosticPdf({
            content: '<table><tr><td>معاينة إيصال</td><td>10,000 ل.س</td></tr></table>',
            contentType: 'html',
            paperWidth: 58,
            source: 'diagnostic-test'
        }, harness.dependencies);

        expect(result.data.toString()).toBe('thermal-pdf');
        expect(harness.pdfCalls).toHaveLength(1);
        expect(harness.pdfCalls[0].pageSize.width).toBeCloseTo(58 / 25.4, 6);
        expect(harness.pdfCalls[0].displayHeaderFooter).toBe(false);
    });
});

describe('queued print job content', () => {
    const receiptHtml = '<html><head></head><body><table><tr><td>شاورما</td><td>45,000</td></tr></table></body></html>';

    it('renders receipt markup instead of printing the tags', () => {
        const document = buildThermalDocument(receiptHtml, resolveJobContentType(receiptHtml), { paperWidth: 80 });
        expect(document).toContain('<td>شاورما</td>');
        expect(document).not.toContain('&lt;td&gt;');
    });

    it('keeps plain text as text and escapes anything inside it', () => {
        expect(resolveJobContentType('اختبار الطابعة\nالمجموع: 5 < 7')).toBe('text');
        const document = buildThermalDocument('الصنف <b>', 'text', { paperWidth: 58 });
        expect(document).toContain('&lt;b&gt;');
    });

    it('refuses a job declared as text that carries markup instead of printing the tags', () => {
        expect(() => resolveJobContentType(receiptHtml, 'text')).toThrow(/HTML/);
        expect(resolveJobContentType(receiptHtml, 'html')).toBe('html');
        expect(resolveJobContentType(receiptHtml, undefined)).toBe('html');
    });

    it('forbids scripts, frames and network calls in every printed document but keeps images and styles', () => {
        for (const content of [receiptHtml, 'نص عادي', '<div>بدون html</div>']) {
            const document = buildThermalDocument(content, 'auto', { paperWidth: 80 });
            expect(document).toMatch(/http-equiv="Content-Security-Policy"/);
            expect(document).toContain("script-src 'none'");
            expect(document).toContain("connect-src 'none'");
            expect(document).toContain("frame-src 'none'");
            expect(document).toContain('img-src data: blob: http: https:');
            expect(document).toContain("style-src 'unsafe-inline'");
        }
    });

    it('prints the same way for 58 mm and 80 mm rolls', async () => {
        for (const paperWidth of [58, 80]) {
            const harness = createHarness();
            const result = await printThermalDocument({
                deviceName: 'POS-80',
                content: receiptHtml,
                contentType: resolveJobContentType(receiptHtml),
                paperWidth,
                source: 'queued-print-job'
            }, harness.dependencies);
            expect(result.page.paperWidthMm).toBe(paperWidth);
            expect(harness.printCalls).toHaveLength(1);
        }
    });
});
