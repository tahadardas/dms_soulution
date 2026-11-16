export interface WindowsPrinterPaperInfo {
    ok: boolean;
    paperName: string | null;
    widthMm: number | null;
    heightMm: number | null;
    rawKind: number | null;
    error: string | null;
}

export interface PrinterPaperAssessment {
    status: 'match' | 'mismatch' | 'unknown';
    expectedPaperWidthMm: 58 | 80;
    expectedPrintableWidthMm: number;
    actualWidthMm: number | null;
    actualHeightMm: number | null;
    paperName: string | null;
    matchesExpected: boolean;
}

const roundTenth = (value: number): number => Math.round(value * 10) / 10;

// The Windows driver may expose the physical roll width (58/80) or only its
// printable area (48/72). Both are correct for the corresponding paper.
const PAPER_TOLERANCE_MM = 2.5;

export const evaluatePrinterPaper = (
    info: WindowsPrinterPaperInfo,
    expectedPaperWidthMm: 58 | 80
): PrinterPaperAssessment => {
    const expectedPrintableWidthMm = expectedPaperWidthMm === 58 ? 48 : 72;
    const infoWidth = Number(info?.widthMm);
    const infoHeight = Number(info?.heightMm);
    const hasWidth = info?.ok === true && Number.isFinite(infoWidth) && infoWidth > 0;
    const hasHeight = Number.isFinite(infoHeight) && infoHeight > 0;
    const actualWidthMm = hasWidth
        ? roundTenth(hasHeight ? Math.min(infoWidth, infoHeight) : infoWidth)
        : null;
    const actualHeightMm = hasWidth
        ? roundTenth(hasHeight ? Math.max(infoWidth, infoHeight) : infoWidth)
        : null;
    const matchesExpected = actualWidthMm !== null && (
        Math.abs(actualWidthMm - expectedPaperWidthMm) <= PAPER_TOLERANCE_MM
        || Math.abs(actualWidthMm - expectedPrintableWidthMm) <= PAPER_TOLERANCE_MM
    );

    return {
        status: actualWidthMm === null ? 'unknown' : (matchesExpected ? 'match' : 'mismatch'),
        expectedPaperWidthMm,
        expectedPrintableWidthMm,
        actualWidthMm,
        actualHeightMm,
        paperName: info?.paperName ?? null,
        matchesExpected
    };
};

const emptyPaperInfo = (error: string): WindowsPrinterPaperInfo => ({
    ok: false,
    paperName: null,
    widthMm: null,
    heightMm: null,
    rawKind: null,
    error
});

export const parseWindowsPaperCheckOutput = (stdout: string): WindowsPrinterPaperInfo => {
    const lines = String(stdout || '')
        .replace(/^\uFEFF/, '')
        .split(/\r?\n/)
        .map(line => line.trim())
        .filter(Boolean);
    const payloadLine = [...lines].reverse().find(line => line.startsWith('{') && line.endsWith('}'));
    if (!payloadLine) return emptyPaperInfo('EMPTY_OUTPUT');

    let parsed: Record<string, unknown>;
    try {
        parsed = JSON.parse(payloadLine) as Record<string, unknown>;
    } catch {
        return emptyPaperInfo('INVALID_OUTPUT');
    }

    const positive = (value: unknown): number | null => {
        const numeric = Number(value);
        return Number.isFinite(numeric) && numeric > 0 ? numeric : null;
    };
    const rawKind = Number(parsed.rawKind);
    const ok = parsed.ok === true;

    return {
        ok,
        paperName: typeof parsed.paperName === 'string' && parsed.paperName.trim() ? parsed.paperName.trim() : null,
        widthMm: positive(parsed.widthMm),
        heightMm: positive(parsed.heightMm),
        rawKind: Number.isFinite(rawKind) ? rawKind : null,
        error: typeof parsed.error === 'string' && parsed.error.trim()
            ? parsed.error.trim()
            : (ok ? null : 'UNKNOWN_ERROR')
    };
};

// Reads the Windows driver default form. DMS prints with
// usePrinterDefaultPageSize, so this is exactly the paper the job will use.
export const WINDOWS_PRINTER_PAPER_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
try {
    Add-Type -AssemblyName System.Drawing
    $name = [string]$env:DMS_PRINTER_NAME
    if ([string]::IsNullOrWhiteSpace($name)) {
        [pscustomobject]@{ ok = $false; error = 'PRINTER_NAME_REQUIRED' } | ConvertTo-Json -Compress
        exit 0
    }
    $settings = New-Object System.Drawing.Printing.PrinterSettings
    $settings.PrinterName = $name
    if (-not $settings.IsValid) {
        [pscustomobject]@{ ok = $false; error = 'PRINTER_NOT_FOUND' } | ConvertTo-Json -Compress
        exit 0
    }
    $paper = $settings.DefaultPageSettings.PaperSize
    [pscustomobject]@{
        ok = $true
        paperName = [string]$paper.PaperName
        widthMm = [math]::Round(([double]$paper.Width / 100.0) * 25.4, 1)
        heightMm = [math]::Round(([double]$paper.Height / 100.0) * 25.4, 1)
        rawKind = [int]$paper.RawKind
        error = $null
    } | ConvertTo-Json -Compress
} catch {
    [pscustomobject]@{ ok = $false; error = [string]$_.Exception.Message } | ConvertTo-Json -Compress
}
`;