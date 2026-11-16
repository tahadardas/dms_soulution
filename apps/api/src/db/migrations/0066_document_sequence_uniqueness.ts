import type { Database } from 'better-sqlite3';
import type { Migration } from '../migrate';

export const migration: Migration = {
    version: '0066',
    name: 'document_sequence_uniqueness',
    up(db: Database): void {
        // SQLite treats NULL values as distinct in ordinary UNIQUE constraints. Older
        // installations can therefore contain multiple global rows for one document
        // type/year. Consolidate only these sequence cursors, preserving the furthest
        // allocated number, before enforcing the intended uniqueness semantics.
        db.exec(`
            UPDATE document_sequences
            SET next_number = (
                    SELECT MAX(duplicate.next_number)
                    FROM document_sequences duplicate
                    WHERE duplicate.document_type_code = document_sequences.document_type_code
                      AND duplicate.fiscal_year = document_sequences.fiscal_year
                      AND duplicate.branch_id IS NULL
                ),
                updated_at = datetime('now')
            WHERE branch_id IS NULL
              AND id = (
                    SELECT MIN(canonical.id)
                    FROM document_sequences canonical
                    WHERE canonical.document_type_code = document_sequences.document_type_code
                      AND canonical.fiscal_year = document_sequences.fiscal_year
                      AND canonical.branch_id IS NULL
                );

            DELETE FROM document_sequences
            WHERE branch_id IS NULL
              AND id NOT IN (
                    SELECT MIN(id)
                    FROM document_sequences
                    WHERE branch_id IS NULL
                    GROUP BY document_type_code, fiscal_year
                );

            CREATE UNIQUE INDEX IF NOT EXISTS uq_document_sequences_global
                ON document_sequences(document_type_code, fiscal_year)
                WHERE branch_id IS NULL;

            CREATE UNIQUE INDEX IF NOT EXISTS uq_document_sequences_branch
                ON document_sequences(document_type_code, branch_id, fiscal_year)
                WHERE branch_id IS NOT NULL;
        `);
    }
};

export default migration;
