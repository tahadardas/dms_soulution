const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { openDatabase } = require('../src/db/connection');
const { migrateDatabase } = require('../src/db/migrate');
const { seedDatabase } = require('../src/db/seed');
const { DocumentService } = require('../src/services/documentService');

const withDatabase = (run) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dms-document-sequences-'));
    const dbPath = path.join(dir, 'dms.db');
    const db = openDatabase(dbPath);
    try {
        migrateDatabase(db, { dbPath });
        seedDatabase(db);
        run(db);
    } finally {
        db.close();
        fs.rmSync(dir, { recursive: true, force: true });
    }
};

test('document sequence preview is non-consuming and allocation is isolated by branch and year', () => {
    withDatabase((db) => {
        const service = new DocumentService(db);
        const in2026 = new Date(2026, 5, 1, 12, 0, 0);
        const in2027 = new Date(2027, 0, 1, 12, 0, 0);
        const branchTwoId = Number(db.prepare('INSERT INTO branches (name, settings) VALUES (?, ?)')
            .run('الفرع الثاني', '{}').lastInsertRowid);

        const preview = service.peekDocumentNumber('SALES_INVOICE', 1, in2026);
        assert.equal(service.peekDocumentNumber('SALES_INVOICE', 1, in2026), preview);
        assert.equal(service.allocateDocumentNumber('SALES_INVOICE', 1, in2026), preview);

        const branchTwoFirst = service.allocateDocumentNumber('SALES_INVOICE', branchTwoId, in2026);
        assert.match(branchTwoFirst, new RegExp(`^SI-B${branchTwoId}-2026-000001$`));
        assert.match(service.allocateDocumentNumber('SALES_INVOICE', 1, in2026), /^SI-B1-2026-000002$/);
        assert.match(service.allocateDocumentNumber('SALES_INVOICE', 1, in2027), /^SI-B1-2027-000001$/);

        assert.equal(
            db.prepare(`SELECT COUNT(*) AS count FROM document_sequences
                        WHERE document_type_code = 'SALES_INVOICE' AND branch_id = 1 AND fiscal_year = 2026`).get().count,
            1
        );
    });
});

test('rolled back document creation does not consume a number and global NULL scope stays unique', () => {
    withDatabase((db) => {
        const service = new DocumentService(db);
        const date = new Date(2026, 8, 26, 12, 0, 0);
        const expected = service.peekDocumentNumber('CUSTOMER_RECEIPT', null, date);

        const allocateThenFail = db.transaction(() => {
            service.allocateDocumentNumber('CUSTOMER_RECEIPT', null, date);
            throw new Error('simulated document failure');
        });
        assert.throws(() => allocateThenFail(), /simulated document failure/);
        assert.equal(service.allocateDocumentNumber('CUSTOMER_RECEIPT', null, date), expected);

        assert.throws(() => db.prepare(`
            INSERT INTO document_sequences (document_type_code, branch_id, fiscal_year, prefix, next_number)
            VALUES ('CUSTOMER_RECEIPT', NULL, 2026, 'CR', 99)
        `).run(), /UNIQUE constraint failed/);
    });
});
