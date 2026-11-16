'use strict';

process.env.NODE_ENV = 'production';

const { performance } = require('node:perf_hooks');
const React = require('react');
const { renderToString } = require('react-dom/server');
const { DMSDataTable } = require('@dms/ui');

const columns = [
    { accessorKey: 'number', header: 'رقم الفاتورة' },
    { accessorKey: 'customer', header: 'الزبون' },
    { accessorKey: 'branch', header: 'الفرع' },
    { accessorKey: 'amount', header: 'الإجمالي' },
    { accessorKey: 'status', header: 'الحالة' }
];

const createRows = (count) => Array.from({ length: count }, (_, index) => ({
    id: `row-${index}`,
    number: `INV-2026-${String(index + 1).padStart(6, '0')}`,
    customer: `زبون اختبار الأداء ${index + 1}`,
    branch: index % 2 === 0 ? 'الفرع الرئيسي' : 'فرع المزة',
    amount: `${1_250_000 + index} SYP`,
    status: index % 3 === 0 ? 'مسدد' : 'مرحّل'
}));

const percentile = (values, ratio) => {
    const sorted = [...values].sort((a, b) => a - b);
    return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * ratio))];
};

const measure = (rowCount, iterations = 20) => {
    const rows = createRows(rowCount);
    const render = () => renderToString(React.createElement(DMSDataTable, {
        data: rows,
        columns,
        getRowId: (row) => row.id,
        manualPagination: true,
        pageCount: 1,
        totalCount: rowCount,
        pagination: { pageIndex: 0, pageSize: rowCount },
        columnSettingsLabel: 'الأعمدة'
    }));
    render();
    const durations = [];
    let htmlBytes = 0;
    for (let index = 0; index < iterations; index += 1) {
        const startedAt = performance.now();
        const html = render();
        durations.push(performance.now() - startedAt);
        htmlBytes = Buffer.byteLength(html, 'utf8');
    }
    return {
        rowCount,
        iterations,
        medianMs: Number(percentile(durations, 0.5).toFixed(2)),
        p95Ms: Number(percentile(durations, 0.95).toFixed(2)),
        htmlBytes
    };
};

const results = [measure(25), measure(200)];
const maximumPage = results.find((entry) => entry.rowCount === 200);
const decision = maximumPage.p95Ms <= 250
    ? 'PAGINATION_SUFFICIENT'
    : 'VIRTUALIZATION_REQUIRES_BROWSER_PROFILING';

console.log(JSON.stringify({
    benchmark: 'DMSDataTable production server-render',
    node: process.version,
    defaultServerPageSize: 25,
    maximumServerPageSize: 200,
    results,
    decision,
    note: 'This measures the production table renderer. It does not claim hardware-specific browser paint performance.'
}, null, 2));
