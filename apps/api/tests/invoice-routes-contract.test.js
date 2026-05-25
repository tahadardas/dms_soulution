const test = require('node:test');
const assert = require('node:assert/strict');

process.env.DMS_DB_PATH = ':memory:';

const { InvoiceService } = require('../src/services/invoiceService');

test('invoice route service contract exposes posted sales invoice methods', () => {
    for (const method of [
        'postSalesInvoice',
        'reversePostedSalesInvoice',
        'recordSalesInvoicePayment'
    ]) {
        assert.equal(
            typeof InvoiceService.prototype[method],
            'function',
            `InvoiceService.${method} must exist because invoice.routes.ts calls it`
        );
    }
});
