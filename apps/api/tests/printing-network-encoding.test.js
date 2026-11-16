const test = require('node:test');
const assert = require('node:assert/strict');
const net = require('node:net');

process.env.DMS_DB_PATH = ':memory:';

const { initDB } = require('../src/database');
const { PrintingService } = require('../src/services/printingService');
const { encodeEscPosText } = require('../src/services/escposEncoding');

const startCaptureServer = async () => {
    const chunks = [];
    const server = net.createServer((socket) => {
        socket.on('data', (chunk) => chunks.push(chunk));
        socket.on('end', () => socket.end());
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    return {
        server,
        chunks,
        port: server.address().port,
        close: () => new Promise((resolve) => server.close(resolve))
    };
};

test('CP1256 encoder keeps ASCII byte-identical and maps Arabic correctly', () => {
    const ascii = encodeEscPosText('Receipt 123');
    assert.equal(ascii.needsArabicCodePage, false);
    assert.equal(ascii.buffer.toString('latin1'), 'Receipt 123');

    const arabic = encodeEscPosText('مرحبا');
    assert.equal(arabic.needsArabicCodePage, true);
    assert.deepEqual([...arabic.buffer], [0xE3, 0xD1, 0xCD, 0xC8, 0xC7]);

    // Arabic-Indic digits become ASCII so totals stay readable on any printer.
    assert.equal(encodeEscPosText('١٢٣').buffer.toString('latin1'), '123');

    // Presentation forms pasted from Word normalize to base letters.
    assert.deepEqual([...encodeEscPosText('ﻣ').buffer], [0xE3]);

    // Unsupported glyphs degrade to '?' instead of corrupting the stream.
    assert.equal(encodeEscPosText('🙂').buffer.toString('latin1'), '?');
});

test('network jobs switch to the Arabic code page before Arabic content', async () => {
    const db = initDB();
    const service = new PrintingService(db);
    const capture = await startCaptureServer();
    try {
        const printer = service.createPrinter({
            name: 'Arabic Network', type: 'NETWORK', target: 'CASHIER',
            ip_address: '127.0.0.1', port: capture.port, branch_id: 1,
            is_active: true, paper_width: 80
        });
        service.enqueueDirectJob({
            printerId: printer.id,
            type: 'RECEIPT',
            payload: {},
            content: 'مرحبا'
        });

        await service.processQueue(10);
        const received = Buffer.concat(capture.chunks);

        // ESC @ (reset), then ESC t 23 (Windows-1256), then Arabic bytes.
        assert.deepEqual([...received.subarray(0, 5)], [0x1B, 0x40, 0x1B, 0x74, 0x17]);
        assert.ok(received.includes(Buffer.from([0xE3, 0xD1, 0xCD, 0xC8, 0xC7])));
        assert.deepEqual([...received.subarray(received.length - 4)], [0x1D, 0x56, 0x41, 0x00]);
    } finally {
        await capture.close();
        db.close();
    }
});

test('network jobs with plain ASCII keep their previous byte stream', async () => {
    const db = initDB();
    const service = new PrintingService(db);
    const capture = await startCaptureServer();
    try {
        const printer = service.createPrinter({
            name: 'English Network', type: 'NETWORK', target: 'CASHIER',
            ip_address: '127.0.0.1', port: capture.port, branch_id: 1,
            is_active: true, paper_width: 80
        });
        service.enqueueDirectJob({
            printerId: printer.id,
            type: 'RECEIPT',
            payload: {},
            content: 'Receipt 123'
        });

        await service.processQueue(10);
        const received = Buffer.concat(capture.chunks);

        assert.ok(received.includes(Buffer.from('Receipt 123', 'latin1')));
        assert.equal(received.includes(Buffer.from([0x1B, 0x74, 0x17])), false);
    } finally {
        await capture.close();
        db.close();
    }
});
