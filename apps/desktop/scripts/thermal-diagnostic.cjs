const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const path = require('path');
const { renderThermalDiagnosticPdf } = require('../dist/thermalPrint.js');

const outputDirectory = path.resolve(process.argv[2] || path.join(__dirname, '..', '..', '..', 'output', 'thermal-diagnostics'));

const buildRows = (count) => Array.from({ length: count }, (_, index) => `
    <tr>
        <td style="border:1px solid #000;padding:2px">وجبة عربية باسم طويل رقم ${index + 1}</td>
        <td style="border:1px solid #000;padding:2px">${index + 1}</td>
        <td style="border:1px solid #000;padding:2px">${(index + 1) * 25000} ل.س</td>
    </tr>
`).join('');

const buildReceipt = (count) => `
    <section>
        <h1 style="margin:0 0 3mm;text-align:center">مطعم الاختبار العربي</h1>
        <table style="border-collapse:collapse">
            <thead><tr><th style="border:1px solid #000">الصنف</th><th style="border:1px solid #000">الكمية</th><th style="border:1px solid #000">السعر</th></tr></thead>
            <tbody>${buildRows(count)}</tbody>
        </table>
        <p>الإجمالي: 500,000 SYP — خمسمائة ألف ليرة سورية</p>
    </section>
`;

app.whenReady().then(async () => {
    fs.mkdirSync(outputDirectory, { recursive: true });
    try {
        for (const paperWidth of [58, 80]) {
            for (const itemCount of [1, 20]) {
                const result = await renderThermalDiagnosticPdf({
                    content: buildReceipt(itemCount),
                    contentType: 'html',
                    paperWidth,
                    source: `diagnostic-cli:${itemCount}-items`
                }, {
                    createWindow: (options) => new BrowserWindow(options)
                });
                const outputPath = path.join(outputDirectory, `thermal-${paperWidth}mm-${itemCount}-items.pdf`);
                fs.writeFileSync(outputPath, result.data);
                process.stdout.write(`${outputPath} | ${result.page.paperWidthMm}x${result.page.pageHeightMm}mm\n`);
            }
        }
        app.exit(0);
    } catch (error) {
        process.stderr.write(`${error && error.stack ? error.stack : error}\n`);
        app.exit(1);
    }
});
