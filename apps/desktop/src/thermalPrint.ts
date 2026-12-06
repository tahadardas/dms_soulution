import type { BrowserWindowConstructorOptions, PrintToPDFOptions, WebContentsPrintOptions } from 'electron';

export type ThermalPaperWidth = 58 | 80;
export type ThermalContentType = 'html' | 'text' | 'auto';

export interface ThermalLayoutInput {
    paperWidth?: number | null;
    printableWidthMm?: number | null;
    marginTopMm?: number | null;
    marginBottomMm?: number | null;
    cutMarginMm?: number | null;
    maxPageHeightMm?: number | null;
}

export interface ThermalPrintRequest extends ThermalLayoutInput {
    deviceName: string;
    content: string;
    contentType?: ThermalContentType;
    source?: string;
    paperWidthSource?: string;
}

export interface ThermalGeometry {
    paperWidthMm: ThermalPaperWidth;
    printableWidthMm: number;
    marginTopMm: number;
    marginBottomMm: number;
    cutMarginMm: number;
    maxPageHeightMm: number;
}

export interface MeasuredThermalPage extends ThermalGeometry {
    contentHeightPx: number;
    contentHeightMm: number;
    requestedPageHeightMm: number;
    pageHeightMm: number;
    pageCount: number;
}

export interface ThermalPrintResult {
    acceptedToSpooler: true;
    page: MeasuredThermalPage;
}

type PrinterSummary = { name: string };

interface ThermalWebContents {
    getPrintersAsync?: () => Promise<PrinterSummary[]>;
    executeJavaScript: (code: string) => Promise<unknown>;
    print: (options: WebContentsPrintOptions, callback: (success: boolean, failureReason: string) => void) => void;
    printToPDF: (options: PrintToPDFOptions) => Promise<Buffer>;
}

interface ThermalBrowserWindow {
    webContents: ThermalWebContents;
    loadURL: (url: string) => Promise<void>;
    isDestroyed: () => boolean;
    close: () => void;
}

export interface ThermalPrintDependencies {
    createWindow: (options: BrowserWindowConstructorOptions) => ThermalBrowserWindow;
    log?: (event: string, details: Record<string, unknown>) => void;
}

const CSS_PIXELS_PER_INCH = 96;
const MILLIMETRES_PER_INCH = 25.4;
const DEFAULT_PRINTABLE_WIDTH: Record<ThermalPaperWidth, number> = { 58: 48, 80: 72 };
const DEFAULT_MARGIN_TOP_MM = 1;
const DEFAULT_MARGIN_BOTTOM_MM = 1;
const DEFAULT_CUT_MARGIN_MM = 4;
const DEFAULT_MAX_PAGE_HEIGHT_MM = 2_000;
const MIN_PAGE_HEIGHT_MM = 25;

const finiteNumberOr = (value: number | null | undefined, fallback: number): number => {
    const numeric = Number(value);
    return Number.isFinite(numeric) ? numeric : fallback;
};

const clamp = (value: number, minimum: number, maximum: number): number => (
    Math.min(maximum, Math.max(minimum, value))
);

const roundUpTenth = (value: number): number => Math.ceil(value * 10) / 10;

export const normalizePaperWidth = (value?: number | null): ThermalPaperWidth => (
    Number(value) === 58 ? 58 : 80
);

export const millimetresToMicrons = (millimetres: number): number => Math.round(millimetres * 1_000);

export const millimetresToInches = (millimetres: number): number => millimetres / MILLIMETRES_PER_INCH;

export const cssPixelsToMillimetres = (pixels: number): number => (
    pixels * MILLIMETRES_PER_INCH / CSS_PIXELS_PER_INCH
);

export const millimetresToCssPixels = (millimetres: number): number => (
    millimetres * CSS_PIXELS_PER_INCH / MILLIMETRES_PER_INCH
);

export const resolveThermalGeometry = (input: ThermalLayoutInput = {}): ThermalGeometry => {
    const paperWidthMm = normalizePaperWidth(input.paperWidth);
    const defaultPrintableWidth = DEFAULT_PRINTABLE_WIDTH[paperWidthMm];
    const printableWidthMm = clamp(
        finiteNumberOr(input.printableWidthMm, defaultPrintableWidth),
        30,
        paperWidthMm
    );

    return {
        paperWidthMm,
        printableWidthMm: roundUpTenth(printableWidthMm),
        marginTopMm: roundUpTenth(clamp(finiteNumberOr(input.marginTopMm, DEFAULT_MARGIN_TOP_MM), 0, 10)),
        marginBottomMm: roundUpTenth(clamp(finiteNumberOr(input.marginBottomMm, DEFAULT_MARGIN_BOTTOM_MM), 0, 10)),
        cutMarginMm: roundUpTenth(clamp(finiteNumberOr(input.cutMarginMm, DEFAULT_CUT_MARGIN_MM), 0, 20)),
        maxPageHeightMm: roundUpTenth(clamp(
            finiteNumberOr(input.maxPageHeightMm, DEFAULT_MAX_PAGE_HEIGHT_MM),
            100,
            3_000
        ))
    };
};

export const measureThermalPage = (
    contentHeightPx: number,
    geometry: ThermalGeometry
): MeasuredThermalPage => {
    const normalizedHeightPx = Math.max(0, finiteNumberOr(contentHeightPx, 0));
    const contentHeightMm = roundUpTenth(cssPixelsToMillimetres(normalizedHeightPx));
    const requestedPageHeightMm = roundUpTenth(Math.max(
        MIN_PAGE_HEIGHT_MM,
        contentHeightMm + geometry.cutMarginMm
    ));
    const pageHeightMm = Math.min(requestedPageHeightMm, geometry.maxPageHeightMm);

    return {
        ...geometry,
        contentHeightPx: normalizedHeightPx,
        contentHeightMm,
        requestedPageHeightMm,
        pageHeightMm,
        pageCount: Math.max(1, Math.ceil(requestedPageHeightMm / pageHeightMm))
    };
};

const escapeHtml = (value: string): string => value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');

export const detectThermalContentType = (content: string): Exclude<ThermalContentType, 'auto'> => (
    /<\/?(?:html|head|body|main|section|article|table|thead|tbody|tr|td|th|div|p|h[1-6]|br|ul|ol|li)\b[^>]*>/i.test(content)
        ? 'html'
        : 'text'
);

/**
 * Decides how a queued print job's content must be rendered. A job carries no explicit type today,
 * so markup is detected; if a type is declared and contradicts the payload the job is refused rather
 * than guessed, because plain-text rendering of markup (or the reverse) is exactly what prints tags.
 */
export const resolveJobContentType = (content: string, declared?: unknown): Exclude<ThermalContentType, 'auto'> => {
    const detected = detectThermalContentType(content);
    const explicit = typeof declared === 'string' ? declared.trim().toLowerCase() : '';
    if (explicit === 'text' && detected === 'html') {
        throw new Error('مهمة الطباعة معلنة كنص صرف لكنها تحتوي وسوم HTML. رُفضت بدل طباعة الوسوم على الورق.');
    }
    return detected;
};

// Scripts, frames, plugins and network calls are never needed to print a receipt. Images and inline
// styles stay allowed so saved customer templates (logo, layout) print exactly as before.
const THERMAL_CONTENT_SECURITY_POLICY = [
    "default-src 'none'",
    "script-src 'none'",
    "style-src 'unsafe-inline'",
    'img-src data: blob: http: https:',
    'font-src data:',
    "object-src 'none'",
    "frame-src 'none'",
    "connect-src 'none'",
    "form-action 'none'",
    "base-uri 'none'"
].join('; ');

// Layout is fluid: the receipt is at most `printableWidthMm` wide and never wider than the
// page the Windows driver actually provides (width:100%). The old fixed width plus extra
// @page side margins double-counted the driver's own margins, so the right-aligned (RTL)
// content overflowed and was clipped on the left.
const buildThermalCss = (geometry: ThermalGeometry): string => {
    return `
@page {
    size: ${geometry.paperWidthMm}mm auto;
    margin: 0;
}
html {
    width: 100% !important;
    max-width: ${geometry.printableWidthMm}mm !important;
    min-height: 0 !important;
    height: auto !important;
    margin: 0 auto !important;
    padding: 0 !important;
    background: #fff;
    color: #000;
    direction: rtl;
    -webkit-print-color-adjust: exact;
    print-color-adjust: exact;
}
body {
    box-sizing: border-box;
    width: 100% !important;
    max-width: 100% !important;
    min-height: 0 !important;
    height: auto !important;
    margin: 0 !important;
    padding: ${geometry.marginTopMm}mm 0 ${geometry.marginBottomMm}mm !important;
    overflow: visible;
    background: #fff;
    color: #000;
    direction: rtl;
    font-family: Tahoma, Arial, "Segoe UI", sans-serif;
    font-size: ${geometry.paperWidthMm === 58 ? 9.5 : 10.5}pt;
    line-height: 1.35;
}
*, *::before, *::after {
    box-sizing: border-box;
}
#dms-thermal-root {
    width: 100%;
    max-width: 100%;
    min-width: 0;
    margin: 0;
    padding: 0;
}
.dms-thermal-text {
    width: 100%;
    max-width: 100%;
    margin: 0;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    word-break: break-word;
    direction: rtl;
    unicode-bidi: plaintext;
    text-align: start;
    font: inherit;
}
table {
    width: 100% !important;
    max-width: 100% !important;
    min-width: 0 !important;
    margin: 0 !important;
    border-collapse: collapse;
    table-layout: fixed;
}
thead { display: table-header-group; }
tfoot { display: table-footer-group; }
tr, img, svg { break-inside: avoid; page-break-inside: avoid; }
th, td {
    max-width: 0;
    overflow-wrap: anywhere;
    word-break: break-word;
    white-space: normal !important;
    vertical-align: top;
}
img, svg, canvas {
    max-width: 100% !important;
    height: auto !important;
}
pre {
    max-width: 100%;
    margin: 0;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    word-break: break-word;
    direction: rtl;
    unicode-bidi: plaintext;
    text-align: start;
}
@media print {
    html, body { overflow: visible !important; }
    .dms-no-print { display: none !important; }
    tr, td, th, p, li { break-inside: avoid; page-break-inside: avoid; }
}
`;
};

const ensureHtmlAttributes = (html: string): string => html.replace(
    /<html\b([^>]*)>/i,
    (_match, rawAttributes: string) => {
        let attributes = rawAttributes || '';
        if (!/\blang\s*=/.test(attributes)) attributes += ' lang="ar"';
        if (!/\bdir\s*=/.test(attributes)) attributes += ' dir="rtl"';
        return `<html${attributes}>`;
    }
);

const injectThermalHead = (html: string, css: string): string => {
    const charset = /<meta\b[^>]*charset\s*=/i.test(html) ? '' : '<meta charset="utf-8">';
    const viewport = /<meta\b[^>]*name\s*=\s*["']viewport["']/i.test(html)
        ? ''
        : '<meta name="viewport" content="width=device-width, initial-scale=1">';
    const csp = `<meta http-equiv="Content-Security-Policy" content="${THERMAL_CONTENT_SECURITY_POLICY}">`;
    const headContent = `${csp}${charset}${viewport}<style id="dms-thermal-base">${css}</style>`;

    if (/<head\b[^>]*>/i.test(html)) {
        return html.replace(/<head\b[^>]*>/i, match => `${match}${headContent}`);
    }
    return html.replace(/<html\b[^>]*>/i, match => `${match}<head>${headContent}</head>`);
};

export const buildThermalDocument = (
    content: string,
    contentType: ThermalContentType = 'auto',
    input: ThermalLayoutInput = {}
): string => {
    const geometry = resolveThermalGeometry(input);
    const resolvedContentType = contentType === 'auto' ? detectThermalContentType(content) : contentType;
    const css = buildThermalCss(geometry);

    if (resolvedContentType === 'html' && /<html\b[^>]*>/i.test(content)) {
        return injectThermalHead(ensureHtmlAttributes(content), css);
    }

    const body = resolvedContentType === 'html'
        ? `<main id="dms-thermal-root">${content}</main>`
        : `<main id="dms-thermal-root"><div class="dms-thermal-text">${escapeHtml(content)}</div></main>`;

    return `<!doctype html>
<html lang="ar" dir="rtl">
<head>
<meta http-equiv="Content-Security-Policy" content="${THERMAL_CONTENT_SECURITY_POLICY}">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<style id="dms-thermal-base">${css}</style>
</head>
<body>${body}</body>
</html>`;
};

export const createElectronPrintOptions = (
    deviceName: string,
    _page: MeasuredThermalPage
): WebContentsPrintOptions => ({
    silent: true,
    deviceName,
    printBackground: true,
    color: false,
    margins: { marginType: 'none' },
    landscape: false,
    header: '',
    footer: '',
    // Thermal Windows drivers own the continuous-roll form and its physical
    // imageable area. Supplying a dynamically measured custom media height
    // makes some drivers vertically offset the page and cut the job at that
    // artificial boundary. Keep the DMS 58/80mm CSS geometry, but let the
    // selected printer use its configured roll form for the physical job.
    usePrinterDefaultPageSize: true
});

export const createDiagnosticPdfOptions = (page: MeasuredThermalPage): PrintToPDFOptions => ({
    landscape: false,
    displayHeaderFooter: false,
    printBackground: true,
    // The runtime injects the measured @page size in mm. PDF otherwise scales the
    // CSS page to the object size and Chromium can keep an 80mm layout for a 58mm PDF.
    preferCSSPageSize: true,
    margins: { marginType: 'none' },
    pageSize: {
        width: millimetresToInches(page.paperWidthMm),
        height: millimetresToInches(page.pageHeightMm)
    }
});

const measurementScript = `(() => {
    const waitForFonts = document.fonts && document.fonts.ready
        ? document.fonts.ready.catch(() => undefined)
        : Promise.resolve();
    return waitForFonts.then(() => new Promise((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => {
            const body = document.body;
            const root = document.getElementById('dms-thermal-root') || body;
            const endMarker = document.createElement('div');
            endMarker.setAttribute('data-dms-thermal-end', '');
            endMarker.style.cssText = 'display:block;clear:both;width:0;height:0;margin:0;padding:0;border:0;';
            body.appendChild(endMarker);
            const range = document.createRange();
            range.selectNodeContents(body);
            const rangeRect = range.getBoundingClientRect();
            const bodyRect = body.getBoundingClientRect();
            const rootRect = root.getBoundingClientRect();
            const endRect = endMarker.getBoundingClientRect();
            const bodyStyle = getComputedStyle(body);
            const paddingTop = parseFloat(bodyStyle.paddingTop) || 0;
            const paddingBottom = parseFloat(bodyStyle.paddingBottom) || 0;
            const rangeHeight = Math.max(0, rangeRect.bottom - bodyRect.top) + paddingBottom;
            const rootHeight = Math.max(0, rootRect.bottom - bodyRect.top) + paddingBottom;
            const markerHeight = Math.max(0, endRect.top - bodyRect.top) + paddingBottom;
            endMarker.remove();
            resolve(Math.ceil(Math.max(
                rangeHeight,
                rootHeight,
                markerHeight,
                root.scrollHeight + paddingTop + paddingBottom,
                paddingTop + paddingBottom
            )));
        }));
    }));
})()`;

const createPageSizeStyleScript = (page: MeasuredThermalPage): string => {
    const css = `@page { size: ${page.paperWidthMm}mm ${page.pageHeightMm}mm; margin: 0; }`;
    return `(() => {
        let style = document.getElementById('dms-thermal-page-size');
        if (!style) {
            style = document.createElement('style');
            style.id = 'dms-thermal-page-size';
            document.head.appendChild(style);
        }
        style.textContent = ${JSON.stringify(css)};
    })()`;
};

const createDriverPageStyleScript = (_page: MeasuredThermalPage): string => {
    const css = `@page { size: auto; margin: 0; }`;
    return `(() => {
        let style = document.getElementById('dms-thermal-page-size');
        if (!style) {
            style = document.createElement('style');
            style.id = 'dms-thermal-page-size';
            document.head.appendChild(style);
        }
        style.textContent = ${JSON.stringify(css)};
    })()`;
};

const createHiddenWindowOptions = (paperWidthMm: number): BrowserWindowConstructorOptions => ({
    show: false,
    frame: false,
    useContentSize: true,
    width: Math.max(220, Math.ceil(millimetresToCssPixels(paperWidthMm))),
    height: 800,
    webPreferences: {
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true
    }
});

const loadAndMeasure = async (
    request: ThermalPrintRequest,
    dependencies: ThermalPrintDependencies,
    pageSizing: 'driver-default' | 'measured'
): Promise<{ window: ThermalBrowserWindow; page: MeasuredThermalPage; contentType: Exclude<ThermalContentType, 'auto'> }> => {
    const geometry = resolveThermalGeometry(request);
    const contentType = request.contentType === 'auto' || !request.contentType
        ? detectThermalContentType(request.content)
        : request.contentType;
    const html = buildThermalDocument(request.content, contentType, geometry);
    const printWindow = dependencies.createWindow(createHiddenWindowOptions(geometry.paperWidthMm));

    try {
        await printWindow.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
        const contentHeightPx = Number(await printWindow.webContents.executeJavaScript(measurementScript));
        const page = measureThermalPage(contentHeightPx, geometry);
        await printWindow.webContents.executeJavaScript(
            pageSizing === 'measured'
                ? createPageSizeStyleScript(page)
                : createDriverPageStyleScript(page)
        );
        return { window: printWindow, page, contentType };
    } catch (error) {
        if (!printWindow.isDestroyed()) printWindow.close();
        throw error;
    }
};

const closePrintWindow = (printWindow: ThermalBrowserWindow): void => {
    if (!printWindow.isDestroyed()) printWindow.close();
};

const printerSetupError = (deviceName: string, paperWidthMm: number, reason: string): Error => new Error(
    `تعذر على تعريف الطابعة "${deviceName}" قبول مقاس رول ${paperWidthMm} مم (${reason}). `
    + 'افتح Windows Printer Preferences واضبط مقاس الورق الحراري الصحيح والهوامش صفر، ثم أعد المحاولة. لم يتم الرجوع إلى A4.'
);

const validatePrinter = async (webContents: ThermalWebContents, deviceName: string): Promise<void> => {
    if (!webContents.getPrintersAsync) {
        throw new Error('تعذر التحقق من طابعات ويندوز في هذا الإصدار. حدّث تطبيق سطح المكتب ثم أعد المحاولة.');
    }
    const printers = await webContents.getPrintersAsync();
    if (!printers.some(printer => printer.name === deviceName)) {
        throw new Error(`لم يتم العثور على طابعة ويندوز بالاسم النظامي "${deviceName}". أعد اختيار الطابعة من إعدادات الطباعة.`);
    }
};

export const printThermalDocument = async (
    request: ThermalPrintRequest,
    dependencies: ThermalPrintDependencies
): Promise<ThermalPrintResult> => {
    const deviceName = String(request.deviceName || '').trim();
    if (!deviceName) {
        throw new Error('يجب اختيار طابعة ويندوز قبل الطباعة. تم منع الإرسال إلى الطابعة الافتراضية لتجنب الطباعة على A4.');
    }

    const prepared = await loadAndMeasure({ ...request, deviceName }, dependencies, 'driver-default');
    const { window: printWindow, page, contentType } = prepared;
    const log = dependencies.log ?? (() => undefined);

    try {
        await validatePrinter(printWindow.webContents, deviceName);
        const options = createElectronPrintOptions(deviceName, page);
        log('thermal-print-submit', {
            printerName: deviceName,
            paperWidthMm: page.paperWidthMm,
            pageHeightMm: page.pageHeightMm,
            requestedPageHeightMm: page.requestedPageHeightMm,
            printableWidthMm: page.printableWidthMm,
            pageCount: page.pageCount,
            mediaSizeMode: 'driver-default',
            contentType,
            source: request.source || 'unknown',
            paperWidthSource: request.paperWidthSource || 'default-or-request'
        });

        await new Promise<void>((resolve, reject) => {
            printWindow.webContents.print(options, (success, failureReason) => {
                if (success) {
                    resolve();
                    return;
                }
                reject(printerSetupError(
                    deviceName,
                    page.paperWidthMm,
                    failureReason || 'Windows print failed'
                ));
            });
        });

        // Electron success means Windows accepted/spooled the job; it cannot confirm physical paper output.
        log('thermal-print-accepted', {
            printerName: deviceName,
            paperWidthMm: page.paperWidthMm,
            pageHeightMm: page.pageHeightMm,
            source: request.source || 'unknown'
        });
        return { acceptedToSpooler: true, page };
    } catch (error: any) {
        log('thermal-print-failed', {
            printerName: deviceName,
            paperWidthMm: page.paperWidthMm,
            pageHeightMm: page.pageHeightMm,
            printableWidthMm: page.printableWidthMm,
            source: request.source || 'unknown',
            electronFailure: String(error?.message || error)
        });
        throw error;
    } finally {
        closePrintWindow(printWindow);
    }
};

export const renderThermalDiagnosticPdf = async (
    request: Omit<ThermalPrintRequest, 'deviceName'> & { deviceName?: string },
    dependencies: ThermalPrintDependencies
): Promise<{ data: Buffer; page: MeasuredThermalPage }> => {
    const prepared = await loadAndMeasure(
        { ...request, deviceName: request.deviceName || 'diagnostic' },
        dependencies,
        'measured'
    );
    try {
        const data = await prepared.window.webContents.printToPDF(createDiagnosticPdfOptions(prepared.page));
        return { data, page: prepared.page };
    } finally {
        closePrintWindow(prepared.window);
    }
};
