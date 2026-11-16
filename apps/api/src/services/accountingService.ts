import Database, { Database as DatabaseType } from 'better-sqlite3';
import { z } from 'zod';
import { JournalEntry, JournalLine, JournalEntrySchema } from '@dms/shared';
import crypto from 'crypto';
import { InsightService } from './insightService';
import { CurrencyService } from './currencyService';

export class AccountingService {
    private db: DatabaseType;
    private insightService: InsightService;
    private currencyService: CurrencyService;

    constructor(db: DatabaseType) {
        this.db = db;
        this.insightService = new InsightService(db);
        this.currencyService = new CurrencyService(db);
    }

    // --- Account Management ---

    private isAccountDescendant(accountId: number, candidateParentId: number): boolean {
        let currentId: number | null = candidateParentId;
        const visited = new Set<number>();
        while (currentId !== null && currentId !== undefined) {
            if (currentId === accountId) return true;
            if (visited.has(currentId)) break;
            visited.add(currentId);
            const row = this.db.prepare('SELECT parent_id FROM accounts WHERE id = ?').get(currentId) as { parent_id?: number | null } | undefined;
            currentId = row?.parent_id ?? null;
        }
        return false;
    }

    createAccount(account: { code: string; name: string; type: string; parent_id?: number | null; is_system?: boolean; is_active?: number | boolean; branch_id?: number | null }) {
        if (account.parent_id) {
            const parent = this.db.prepare('SELECT id, type FROM accounts WHERE id = ?').get(account.parent_id) as { id: number; type: string } | undefined;
            if (!parent) {
                throw new Error('الحساب الأب المحدد غير موجود.');
            }
            // Sub-account automatically inherits the parent account type
            account.type = parent.type;
        }

        const duplicate = this.db.prepare('SELECT id FROM accounts WHERE code = ?').get(account.code);
        if (duplicate) {
            throw new Error(`كود الحساب ${account.code} مستخدم مسبقاً.`);
        }

        const stmt = this.db.prepare(
            'INSERT INTO accounts (code, name, type, parent_id, is_system, is_active, branch_id) VALUES (@code, @name, @type, @parent_id, @is_system, @is_active, @branch_id)'
        );
        const info = stmt.run({
            ...account,
            parent_id: account.parent_id ?? null,
            is_system: account.is_system ? 1 : 0,
            is_active: typeof account.is_active === 'boolean' ? (account.is_active ? 1 : 0) : (account.is_active ?? 1),
            branch_id: account.branch_id ?? null
        });

        const accountId = info.lastInsertRowid as number;

        // Trigger Classification Suggestion
        this.insightService.suggestAccountClassification(account.name, accountId);

        return { ...account, id: accountId };
    }

    listAccounts(search?: string, branchId?: number | null) {
        const clauses: string[] = [];
        const params: any[] = [];
        const query = (search || '').trim();
        if (query.length >= 2) {
            clauses.push('(a.code LIKE ? OR a.name LIKE ?)');
            params.push(`%${query}%`, `%${query}%`);
        }
        if (branchId !== undefined) {
            clauses.push('a.branch_id IS ?');
            params.push(branchId === null ? null : branchId);
        }
        const whereClause = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
        return this.db.prepare(`
            SELECT 
                a.*,
                (SELECT COUNT(*) FROM accounts c WHERE c.parent_id = a.id) AS children_count,
                (
                    SELECT COALESCE(SUM(jl.debit - jl.credit), 0)
                    FROM journal_lines jl
                    JOIN journal_entries je ON jl.entry_id = je.id
                    WHERE jl.account_id = a.id AND je.posted = 1
                ) AS current_balance
            FROM accounts a
            ${whereClause}
            ORDER BY a.code
        `).all(...params);
    }

    updateAccount(id: number, updates: { code?: string; name?: string; type?: string; parent_id?: number | null; is_active?: number | boolean }) {
        const current = this.db.prepare('SELECT * FROM accounts WHERE id = ?').get(id) as any;
        if (!current) throw new Error('Account not found');
        const next = {
            ...current,
            ...updates
        };

        if (updates.parent_id !== undefined && updates.parent_id !== null) {
            if (updates.parent_id === id) {
                throw new Error('لا يمكن تعيين الحساب كأب لنفسه.');
            }
            if (this.isAccountDescendant(id, updates.parent_id)) {
                throw new Error('لا يمكن تعيين حساب فرعي كأب لحساب رئيسي (تكرار دائري).');
            }
            const parent = this.db.prepare('SELECT id, type FROM accounts WHERE id = ?').get(updates.parent_id) as { id: number; type: string } | undefined;
            if (!parent) {
                throw new Error('الحساب الأب المحدد غير موجود.');
            }
            next.type = parent.type;
        }

        if (updates.code && updates.code !== current.code) {
            const duplicate = this.db.prepare('SELECT id FROM accounts WHERE code = ? AND id != ?').get(updates.code, id);
            if (duplicate) {
                throw new Error(`كود الحساب ${updates.code} مستخدم مسبقاً.`);
            }
        }

        this.db.prepare(`
            UPDATE accounts
            SET code = @code,
                name = @name,
                type = @type,
                parent_id = @parent_id,
                is_active = @is_active
            WHERE id = @id
        `).run({
            id,
            code: next.code,
            name: next.name,
            type: next.type,
            parent_id: next.parent_id ?? null,
            is_active: typeof next.is_active === 'boolean' ? (next.is_active ? 1 : 0) : (next.is_active ?? 1)
        });
        return this.db.prepare(`
            SELECT 
                a.*,
                (SELECT COUNT(*) FROM accounts c WHERE c.parent_id = a.id) AS children_count
            FROM accounts a
            WHERE a.id = ?
        `).get(id);
    }

    deleteAccount(id: number) {
        const account = this.db.prepare('SELECT id, party_type, party_id FROM accounts WHERE id = ?').get(id) as any;
        if (!account) {
            throw new Error('Account not found');
        }
        const child = this.db.prepare('SELECT 1 FROM accounts WHERE parent_id = ? LIMIT 1').get(id);
        if (child) {
            throw new Error('Account has child accounts and cannot be deleted.');
        }
        const referenced = this.db.prepare('SELECT 1 FROM journal_lines WHERE account_id = ? LIMIT 1').get(id);
        if (referenced) {
            throw new Error('Account is referenced by journal entries.');
        }
        const linkedParty = this.db.prepare(`
            SELECT 1
            FROM accounts
            WHERE id = ?
              AND party_type IS NOT NULL
              AND party_id IS NOT NULL
            LIMIT 1
        `).get(id);
        if (linkedParty) {
            throw new Error('Account is linked to a customer or supplier and cannot be deleted.');
        }
        const linkedCustomer = this.db.prepare(`
            SELECT 1 FROM customers
            WHERE receivable_account_id = ? OR advance_account_id = ?
            LIMIT 1
        `).get(id, id);
        if (linkedCustomer) {
            throw new Error('Account is linked to a customer and cannot be deleted.');
        }
        const linkedSupplier = this.db.prepare(`
            SELECT 1 FROM suppliers
            WHERE payable_account_id = ? OR advance_account_id = ?
            LIMIT 1
        `).get(id, id);
        if (linkedSupplier) {
            throw new Error('Account is linked to a supplier and cannot be deleted.');
        }
        const info = this.db.prepare('DELETE FROM accounts WHERE id = ?').run(id);
        return { success: true };
    }

    createOpeningBalanceEntry(input: {
        date: string;
        description?: string;
        branchId?: number | null;
        createdBy?: number | null;
        sourceId?: string;
        lines: Array<{ account_id: number; debit: number; credit: number; description?: string }>;
    }) {
        const sourceId = input.sourceId || crypto.randomUUID();
        const seenAccounts = new Set<number>();
        const lines = input.lines
            .map(line => ({
                account_id: Number(line.account_id),
                debit: Number(line.debit || 0),
                credit: Number(line.credit || 0),
                description: String(line.description || '').trim()
            }))
            .filter(line => line.debit > 0 || line.credit > 0);

        if (!lines.length) throw new Error('يجب إدخال رصيد افتتاحي واحد على الأقل.');

        for (const line of lines) {
            if (!Number.isInteger(line.account_id) || line.account_id <= 0) {
                throw new Error('حساب الرصيد الافتتاحي غير صحيح.');
            }
            if (!Number.isFinite(line.debit) || !Number.isFinite(line.credit) || line.debit < 0 || line.credit < 0) {
                throw new Error('قيم المدين والدائن يجب أن تكون أرقاماً موجبة.');
            }
            if ((line.debit > 0 && line.credit > 0) || (line.debit === 0 && line.credit === 0)) {
                throw new Error('أدخل قيمة في المدين أو الدائن فقط لكل حساب.');
            }
            if (seenAccounts.has(line.account_id)) {
                throw new Error('لا يمكن تكرار الحساب نفسه داخل قيد الأرصدة الافتتاحية.');
            }
            seenAccounts.add(line.account_id);

            const account = this.db.prepare(`
                SELECT a.id, a.code, a.is_active,
                       EXISTS(SELECT 1 FROM accounts child WHERE child.parent_id = a.id) AS has_children
                FROM accounts a
                WHERE a.id = ?
            `).get(line.account_id) as { id: number; code: string; is_active: number; has_children: number } | undefined;
            if (!account || Number(account.is_active) !== 1) throw new Error('أحد الحسابات غير موجود أو غير فعال.');
            if (Number(account.has_children) === 1) throw new Error(`الحساب ${account.code} تجميعي؛ اختر حساباً فرعياً.`);
            if (account.code === '3300') throw new Error('يُضاف حساب موازنة الأرصدة الافتتاحية تلقائياً.');
        }

        const openingEquity = this.db.prepare(`
            SELECT id FROM accounts
            WHERE system_role = 'OPENING_BALANCE_EQUITY' OR code = '3300'
            ORDER BY CASE WHEN system_role = 'OPENING_BALANCE_EQUITY' THEN 0 ELSE 1 END
            LIMIT 1
        `).get() as { id: number } | undefined;
        if (!openingEquity) throw new Error('حساب فروقات الأرصدة الافتتاحية غير موجود.');

        const totalDebit = lines.reduce((sum, line) => sum + line.debit, 0);
        const totalCredit = lines.reduce((sum, line) => sum + line.credit, 0);
        const difference = totalDebit - totalCredit;
        if (Math.abs(difference) > 0.001) {
            lines.push({
                account_id: openingEquity.id,
                debit: difference < 0 ? Math.abs(difference) : 0,
                credit: difference > 0 ? difference : 0,
                description: 'موازنة تلقائية للأرصدة الافتتاحية'
            });
        }

        return this.db.transaction(() => {
            const entry = this.createJournalEntry({
                date: input.date,
                description: input.description?.trim() || 'قيد الأرصدة الافتتاحية',
                source_type: 'OPENING_BALANCE',
                source_id: sourceId,
                branch_id: input.branchId ?? null,
                lines
            }, { createdBy: input.createdBy ?? null });
            this.postEntry(entry.id!, input.createdBy ?? undefined);
            return this.getJournalEntry(entry.id!);
        })();
    }

    listOpeningBalanceEntries(branchId?: number) {
        return this.listJournalEntries({
            status: 'posted',
            branchId
        }).filter((entry: any) => entry.source_type === 'OPENING_BALANCE');
    }

    // --- Journal Entry Management ---

    createJournalEntry(
        entry: Omit<JournalEntry, 'id' | 'posted'> & { branch_id?: number | null; reversed_of?: string | null },
        options: { allowUnbalanced?: boolean; unbalancedReason?: string | null; createdBy?: number | null } = {}
    ): JournalEntry {
        const totalDebit = entry.lines.reduce((sum, line) => sum + line.debit, 0);
        const totalCredit = entry.lines.reduce((sum, line) => sum + line.credit, 0);
        const isBalanced = Math.abs(totalDebit - totalCredit) <= 0.001;

        for (const line of entry.lines) {
            if ((line.debit || 0) < 0 || (line.credit || 0) < 0) {
                throw new Error('Journal lines cannot contain negative amounts');
            }
            if ((line.debit || 0) > 0 && (line.credit || 0) > 0) {
                throw new Error('A journal line cannot contain both debit and credit amounts');
            }
        }

        if (!options.allowUnbalanced && !isBalanced) {
            throw new Error(`Unbalanced Entry: Debit ${totalDebit} != Credit ${totalCredit}`);
        }
        if (options.allowUnbalanced && !isBalanced && !String(options.unbalancedReason || '').trim()) {
            throw new Error('A reason is required for an unbalanced draft journal entry');
        }

        this.assertSourceCanBeUsed(entry.source_type, entry.source_id ?? null);

        const id = crypto.randomUUID();
        const currency = this.currencyService.resolve((entry as any).currency_code, (entry as any).exchange_rate);
        const baseDebit = totalDebit * currency.exchangeRate;
        const baseCredit = totalCredit * currency.exchangeRate;
        // Unbalanced drafts are permitted only through the audited workflow
        // above. Base-currency balance is enforced before posting.
        if (!options.allowUnbalanced && Math.abs(baseDebit - baseCredit) > 0.001) {
            throw new Error(`Unbalanced base amounts: Debit ${baseDebit} != Credit ${baseCredit}`);
        }

        const insertEntry = this.db.prepare(`
            INSERT INTO journal_entries (
                id, date, description, posted, source_type, source_id,
                reversed_of, branch_id, unbalanced_reason, created_by,
                currency_code, base_currency_code, exchange_rate
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);
        const insertLine = this.db.prepare(`
            INSERT INTO journal_lines (
                entry_id, account_id, debit, credit, description,
                currency_code, exchange_rate, foreign_debit, foreign_credit, base_debit, base_credit
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);

        const transaction = this.db.transaction(() => {
            insertEntry.run(
                id,
                entry.date,
                entry.description,
                0,
                entry.source_type,
                entry.source_id,
                (entry as any).reversed_of || null,
                entry.branch_id ?? null,
                isBalanced ? null : options.unbalancedReason ?? null,
                options.createdBy ?? null,
                currency.currencyCode,
                currency.baseCurrencyCode,
                currency.exchangeRate
            );
            for (const line of entry.lines) {
                insertLine.run(
                    id, line.account_id, line.debit, line.credit, line.description || '',
                    currency.currencyCode, currency.exchangeRate,
                    line.debit, line.credit,
                    line.debit * currency.exchangeRate,
                    line.credit * currency.exchangeRate
                );
            }
        });

        transaction();

        return { ...entry, id, posted: false, currency_code: currency.currencyCode, base_currency_code: currency.baseCurrencyCode, exchange_rate: currency.exchangeRate } as JournalEntry;
    }

    postEntry(id: string, userId?: number): void {
        const entry = this.db.prepare(`
            SELECT id, posted, source_type, source_id
            FROM journal_entries
            WHERE id = ?
        `).get(id) as { id: string; posted: number; source_type: string; source_id: string | null } | undefined;
        if (!entry) {
            throw new Error('Entry not found');
        }
        if (entry.posted) {
            throw new Error('Entry is already posted');
        }

        const totals = this.db.prepare(`
            SELECT SUM(debit) as total_debit, SUM(credit) as total_credit,
                   SUM(base_debit) as total_base_debit, SUM(base_credit) as total_base_credit
            FROM journal_lines WHERE entry_id = ?
        `).get(id) as { total_debit: number; total_credit: number; total_base_debit: number; total_base_credit: number };
        if (Math.abs((totals.total_debit || 0) - (totals.total_credit || 0)) > 0.001) {
            throw new Error('Entry is not balanced');
        }
        if (Math.abs((totals.total_base_debit || 0) - (totals.total_base_credit || 0)) > 0.001) {
            throw new Error('Entry base amounts are not balanced');
        }
        if ((totals.total_debit || 0) > 0 && (totals.total_base_debit || 0) <= 0) {
            throw new Error('Entry base amounts must be populated before posting');
        }
        this.assertSourceCanBeUsed(entry.source_type, entry.source_id, id);

        const stmt = this.db.prepare(`
            UPDATE journal_entries
            SET posted = 1, posted_at = datetime('now'), posted_by = ?
            WHERE id = ? AND posted = 0
        `);
        const info = stmt.run(userId ?? null, id);
    }

    private assertSourceCanBeUsed(sourceType: string, sourceId?: string | null, currentEntryId?: string): void {
        if (!sourceId || sourceType === 'MANUAL' || sourceType === 'REVERSAL') {
            return;
        }
        const duplicate = this.db.prepare(`
            SELECT id
            FROM journal_entries
            WHERE source_type = ?
              AND source_id = ?
              AND posted = 1
              AND id != COALESCE(?, '')
            LIMIT 1
        `).get(sourceType, sourceId, currentEntryId ?? null) as { id: string } | undefined;
        if (duplicate) {
            throw new Error(`Source document ${sourceType}/${sourceId} has already been posted`);
        }
    }

    listJournalEntries(filters: { status?: 'draft' | 'posted'; startDate?: string; endDate?: string; search?: string; branchId?: number } = {}) {
        const clauses: string[] = [];
        const params: any[] = [];

        if (filters.status === 'posted') {
            clauses.push('je.posted = 1');
        }
        if (filters.status === 'draft') {
            clauses.push('je.posted = 0');
        }
        if (filters.startDate) {
            clauses.push('je.date >= ?');
            params.push(filters.startDate);
        }
        if (filters.endDate) {
            clauses.push('je.date <= ?');
            params.push(filters.endDate);
        }
        if (filters.search && filters.search.trim().length >= 2) {
            clauses.push('(je.id LIKE ? OR je.description LIKE ? OR je.source_type LIKE ? OR je.source_id LIKE ?)');
            const q = `%${filters.search.trim()}%`;
            params.push(q, q, q, q);
        }
        if (filters.branchId !== undefined) {
            clauses.push('je.branch_id = ?');
            params.push(filters.branchId);
        }

        const whereClause = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
        return this.db.prepare(`
            SELECT je.*, SUM(jl.debit) as total_debit, SUM(jl.credit) as total_credit
            FROM journal_entries je
            LEFT JOIN journal_lines jl ON je.id = jl.entry_id
            ${whereClause}
            GROUP BY je.id
            ORDER BY je.date DESC, je.created_at DESC
        `).all(...params);
    }

    getJournalEntry(id: string) {
        const entry = this.db.prepare('SELECT * FROM journal_entries WHERE id = ?').get(id) as any;
        if (!entry) return null;
        const lines = this.db.prepare(`
            SELECT jl.*, a.code AS account_code, a.name AS account_name
            FROM journal_lines jl
            JOIN accounts a ON a.id = jl.account_id
            WHERE jl.entry_id = ?
            ORDER BY jl.id
        `).all(id);
        const totals = this.db.prepare(`
            SELECT SUM(debit) as total_debit, SUM(credit) as total_credit
            FROM journal_lines WHERE entry_id = ?
        `).get(id) as { total_debit: number; total_credit: number };
        return {
            ...entry,
            lines,
            total_debit: totals.total_debit || 0,
            total_credit: totals.total_credit || 0,
            source_document: this.getJournalSourceDocument(entry.source_type, entry.source_id)
        };
    }

    private getJournalSourceDocument(sourceType?: string | null, sourceId?: string | null): any | null {
        if (!sourceType || !sourceId) return null;

        if (sourceType === 'POS_SALES') {
            const header = this.db.prepare(`
                SELECT o.id, o.order_number AS document_number, o.created_at AS date, o.status,
                       o.total_before_discount AS subtotal, o.discount_amount, o.service_charge,
                       o.tips_amount, o.total_amount, o.coupon_code, o.discount_reason, o.payment_method,
                       COALESCE(o.customer_name_snapshot, c.name) AS party_name, b.name AS branch_name
                FROM orders o
                LEFT JOIN customers c ON c.id = o.customer_id
                LEFT JOIN branches b ON b.id = o.branch_id
                WHERE o.id = ?
            `).get(sourceId) as any;
            if (!header) return null;
            const lines = this.db.prepare(`
                SELECT ol.id, p.name AS product_name, p.sku, ol.quantity, ol.unit_price,
                       ol.total_price, 0 AS discount_amount, ol.notes
                FROM order_lines ol
                JOIN products p ON p.id = ol.product_id
                WHERE ol.order_id = ?
                ORDER BY ol.id
            `).all(sourceId) as any[];
            const addons = this.db.prepare(`
                SELECT ola.order_line_id, ola.addon_name, ola.quantity, ola.unit_price, ola.total_price
                FROM order_line_addons ola
                JOIN order_lines ol ON ol.id = ola.order_line_id
                WHERE ol.order_id = ?
                ORDER BY ola.id
            `).all(sourceId) as any[];
            return {
                kind: 'POS_SALE',
                title: 'فاتورة بيع نقطة البيع',
                ...header,
                lines: lines.map(line => ({
                    ...line,
                    addons: addons.filter(addon => Number(addon.order_line_id) === Number(line.id))
                }))
            };
        }

        if (sourceType === 'POS_RETURNS') {
            const header = this.db.prepare(`
                SELECT r.id, ('RETURN-' || o.order_number) AS document_number, r.created_at AS date,
                       'POSTED' AS status, r.reason AS notes, r.total_refund AS total_amount,
                       r.total_refund AS subtotal, o.order_number AS original_document_number,
                       COALESCE(o.customer_name_snapshot, c.name) AS party_name, b.name AS branch_name
                FROM returns r
                JOIN orders o ON o.id = r.original_order_id
                LEFT JOIN customers c ON c.id = o.customer_id
                LEFT JOIN branches b ON b.id = o.branch_id
                WHERE r.id = ?
            `).get(sourceId) as any;
            if (!header) return null;
            const lines = this.db.prepare(`
                SELECT rl.id, p.name AS product_name, p.sku, rl.quantity, rl.unit_price,
                       rl.total_price, 0 AS discount_amount, 0 AS tax_amount
                FROM return_lines rl
                JOIN order_lines ol ON ol.id = rl.order_line_id
                JOIN products p ON p.id = ol.product_id
                WHERE rl.return_id = ?
                ORDER BY rl.id
            `).all(sourceId);
            return { kind: 'POS_RETURN', title: 'مرتجع نقطة البيع', ...header, lines };
        }

        if (sourceType === 'PURCHASE_RETURN' || sourceType === 'SALES_RETURN') {
            const purchase = sourceType === 'PURCHASE_RETURN';
            const prefix = purchase ? 'PURCHASE_RETURN-' : 'SALES_RETURN-';
            const originalId = sourceId.startsWith(prefix) ? sourceId.slice(prefix.length) : sourceId;
            const original = this.getJournalSourceDocument(purchase ? 'PURCHASE_INVOICE' : 'SALES_INVOICE', originalId);
            return original ? {
                ...original,
                kind: sourceType,
                title: purchase ? 'مرتجع فاتورة مشتريات' : 'مرتجع فاتورة مبيعات',
                document_number: `RETURN-${original.document_number || originalId}`,
                original_document_number: original.document_number || originalId,
                status: 'POSTED'
            } : null;
        }

        if (sourceType === 'PURCHASE_INVOICE' || sourceType === 'SALES_INVOICE') {
            const purchase = sourceType === 'PURCHASE_INVOICE';
            const invoiceTable = purchase ? 'purchase_invoices' : 'sales_invoices';
            const lineTable = purchase ? 'purchase_invoice_lines' : 'sales_invoice_lines';
            const partyTable = purchase ? 'suppliers' : 'customers';
            const partyKey = purchase ? 'supplier_id' : 'customer_id';
            const header = this.db.prepare(`
                SELECT i.id, i.invoice_number AS document_number, i.date, i.status,
                       (i.total_amount + COALESCE(i.discount_amount, 0)) AS subtotal,
                       COALESCE(i.discount_amount, 0) AS discount_amount,
                       COALESCE(i.tax_amount, 0) AS tax_amount,
                       (i.total_amount + COALESCE(i.tax_amount, 0)) AS total_amount,
                       i.notes, party.name AS party_name, b.name AS branch_name
                FROM ${invoiceTable} i
                JOIN ${partyTable} party ON party.id = i.${partyKey}
                LEFT JOIN branches b ON b.id = i.branch_id
                WHERE i.id = ?
            `).get(sourceId) as any;
            if (!header) return null;
            const lines = this.db.prepare(`
                SELECT p.name AS product_name, p.sku, il.quantity, il.unit_price,
                       il.total_price, COALESCE(il.discount_amount, 0) AS discount_amount,
                       COALESCE(il.tax_amount, 0) AS tax_amount
                FROM ${lineTable} il
                JOIN products p ON p.id = il.product_id
                WHERE il.invoice_id = ?
                ORDER BY il.id
            `).all(sourceId);
            return {
                kind: purchase ? 'PURCHASE_INVOICE' : 'SALES_INVOICE',
                title: purchase ? 'فاتورة مشتريات' : 'فاتورة مبيعات',
                ...header,
                lines
            };
        }

        if (sourceType === 'SUPPLIER_PAYMENT' || sourceType === 'CUSTOMER_RECEIPT') {
            const supplierPayment = sourceType === 'SUPPLIER_PAYMENT';
            const table = supplierPayment ? 'supplier_payments' : 'customer_receipts';
            const partyTable = supplierPayment ? 'suppliers' : 'customers';
            const partyKey = supplierPayment ? 'supplier_id' : 'customer_id';
            const row = this.db.prepare(`
                SELECT p.id, p.date, p.amount AS total_amount, p.payment_method,
                       p.reference_number AS document_number, p.notes,
                       party.name AS party_name, b.name AS branch_name
                FROM ${table} p
                JOIN ${partyTable} party ON party.id = p.${partyKey}
                LEFT JOIN branches b ON b.id = p.branch_id
                WHERE p.id = ?
            `).get(sourceId) as any;
            return row ? {
                kind: supplierPayment ? 'SUPPLIER_PAYMENT' : 'CUSTOMER_RECEIPT',
                title: supplierPayment ? 'دفعة مورد' : 'سند قبض زبون',
                status: 'POSTED',
                ...row,
                lines: []
            } : null;
        }

        return null;
    }

    updateJournalEntry(id: string, data: { date: string; description: string; lines: JournalLine[]; unbalancedReason?: string | null }) {
        const entry = this.db.prepare('SELECT posted FROM journal_entries WHERE id = ?').get(id) as { posted: number } | undefined;
        if (!entry) throw new Error('Entry not found');
        if (entry.posted) throw new Error('Posted journal entries cannot be edited');
        const totalDebit = data.lines.reduce((sum, line) => sum + (line.debit || 0), 0);
        const totalCredit = data.lines.reduce((sum, line) => sum + (line.credit || 0), 0);
        const isBalanced = Math.abs(totalDebit - totalCredit) <= 0.001;
        if (!isBalanced && !String(data.unbalancedReason || '').trim()) {
            throw new Error('A reason is required for an unbalanced draft journal entry');
        }

        const transaction = this.db.transaction(() => {
            this.db.prepare('UPDATE journal_entries SET date = ?, description = ?, unbalanced_reason = ?, updated_at = datetime(\'now\') WHERE id = ?')
                .run(data.date, data.description, isBalanced ? null : data.unbalancedReason ?? null, id);
            this.db.prepare('DELETE FROM journal_lines WHERE entry_id = ?').run(id);
            const currencyRow = this.db.prepare('SELECT currency_code, exchange_rate FROM journal_entries WHERE id = ?').get(id) as { currency_code: string; exchange_rate: number };
            const currency = this.currencyService.resolve(currencyRow?.currency_code, currencyRow?.exchange_rate);
            const insertLine = this.db.prepare(`
                INSERT INTO journal_lines (
                    entry_id, account_id, debit, credit, description,
                    currency_code, exchange_rate, foreign_debit, foreign_credit, base_debit, base_credit
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            `);
            for (const line of data.lines) {
                insertLine.run(
                    id, line.account_id, line.debit, line.credit, line.description || '',
                    currency.currencyCode, currency.exchangeRate,
                    line.debit, line.credit,
                    line.debit * currency.exchangeRate,
                    line.credit * currency.exchangeRate
                );
            }
        });

        transaction();
        return this.getJournalEntry(id);
    }

    reverseEntry(id: string, userId?: number, options: {
        sourceType?: string;
        sourceId?: string;
        description?: string;
        date?: string;
    } = {}) {
        const entry = this.getJournalEntry(id) as any;
        if (!entry) throw new Error('Entry not found');
        if (!entry.posted) throw new Error('Only posted entries can be reversed');

        const reverseLines = (entry.lines || []).map((line: any) => ({
            account_id: line.account_id,
            debit: line.credit || 0,
            credit: line.debit || 0,
            description: `Reversal of ${id}`
        }));

        const reversal = this.createJournalEntry({
            date: options.date || new Date().toISOString(),
            description: options.description || `Reversal of ${entry.description}`,
            source_type: options.sourceType || 'REVERSAL',
            source_id: options.sourceId || id,
            branch_id: entry.branch_id ?? null,
            lines: reverseLines,
            reversed_of: id
        } as any);

        this.postEntry(reversal.id!, userId);
        return reversal;
    }

    // --- Reporting ---

    getTrialBalance(filters: { startDate?: string; endDate?: string; branchId?: number } = {}) {
        const branchClause = filters.branchId !== undefined ? 'AND je.branch_id = ?' : '';
        const baseParams: any[] = filters.branchId !== undefined ? [filters.branchId] : [];

        const startDate = filters.startDate || null;
        const endDate = filters.endDate || null;

        const sql = `
            WITH account_lines AS (
                SELECT 
                    a.id,
                    a.code, 
                    a.name, 
                    a.type, 
                    COALESCE(jl.debit, 0) as debit,
                    COALESCE(jl.credit, 0) as credit,
                    je.date as entry_date
                FROM accounts a
                LEFT JOIN journal_lines jl ON a.id = jl.account_id
                LEFT JOIN journal_entries je ON jl.entry_id = je.id AND je.posted = 1 ${branchClause}
                WHERE a.is_active = 1
            ),
            account_totals AS (
                SELECT 
                    id,
                    code, 
                    name, 
                    type,
                    COALESCE(SUM(CASE WHEN ? IS NOT NULL AND entry_date < ? THEN debit ELSE 0 END), 0) as opening_debit,
                    COALESCE(SUM(CASE WHEN ? IS NOT NULL AND entry_date < ? THEN credit ELSE 0 END), 0) as opening_credit,
                    COALESCE(SUM(CASE 
                        WHEN (? IS NULL OR entry_date >= ?) AND (? IS NULL OR entry_date <= ?) THEN debit 
                        ELSE 0 
                    END), 0) as period_debit,
                    COALESCE(SUM(CASE 
                        WHEN (? IS NULL OR entry_date >= ?) AND (? IS NULL OR entry_date <= ?) THEN credit 
                        ELSE 0 
                    END), 0) as period_credit,
                    COALESCE(SUM(CASE WHEN ? IS NULL OR entry_date <= ? THEN debit ELSE 0 END), 0) as total_debit, 
                    COALESCE(SUM(CASE WHEN ? IS NULL OR entry_date <= ? THEN credit ELSE 0 END), 0) as total_credit
                FROM account_lines
                GROUP BY id
            )
            SELECT
                *,
                (total_debit - total_credit) as net_balance,
                (opening_debit - opening_credit) as opening_balance,
                CASE
                    WHEN type IN ('ASSET', 'EXPENSE') THEN 'DEBIT'
                    ELSE 'CREDIT'
                END as normal_side,
                CASE
                    WHEN type IN ('ASSET', 'EXPENSE') THEN (total_debit - total_credit)
                    ELSE -(total_debit - total_credit)
                END as signed_balance,
                CASE
                    WHEN (total_debit - total_credit) > 0 THEN (total_debit - total_credit)
                    ELSE 0
                END as debit_balance,
                CASE
                    WHEN (total_debit - total_credit) < 0 THEN ABS(total_debit - total_credit)
                    ELSE 0
                END as credit_balance
            FROM account_totals
            ORDER BY code
        `;

        const queryParams = [
            ...baseParams,
            startDate, startDate,
            startDate, startDate,
            startDate, startDate, endDate, endDate,
            startDate, startDate, endDate, endDate,
            endDate, endDate,
            endDate, endDate
        ];

        const items = this.db.prepare(sql).all(...queryParams) as any[];
        const totals = items.reduce(
            (acc, row) => ({
                total_debit: acc.total_debit + (row.total_debit || 0),
                total_credit: acc.total_credit + (row.total_credit || 0),
                debit_balance: acc.debit_balance + (row.debit_balance || 0),
                credit_balance: acc.credit_balance + (row.credit_balance || 0),
                signed_balance: acc.signed_balance + (row.signed_balance || 0),
                net_balance: acc.net_balance + (row.net_balance || 0),
                opening_debit: (acc.opening_debit || 0) + (row.opening_debit || 0),
                opening_credit: (acc.opening_credit || 0) + (row.opening_credit || 0),
                period_debit: (acc.period_debit || 0) + (row.period_debit || 0),
                period_credit: (acc.period_credit || 0) + (row.period_credit || 0)
            }),
            { total_debit: 0, total_credit: 0, debit_balance: 0, credit_balance: 0, signed_balance: 0, net_balance: 0, opening_debit: 0, opening_credit: 0, period_debit: 0, period_credit: 0 }
        );

        return { items, totals };
    }

    getLedgerReport(filters: {
        accountId: number;
        startDate?: string;
        endDate?: string;
        branchId?: number;
        sourceType?: string;
        partyType?: string;
        partyId?: number;
    }) {
        const account = this.db.prepare('SELECT id, code, name, type, party_type, party_id FROM accounts WHERE id = ?').get(filters.accountId) as any;
        if (!account) {
            throw new Error('Account not found');
        }
        if (filters.partyType && String(account.party_type || '').toUpperCase() !== String(filters.partyType).toUpperCase()) {
            throw new Error('Account does not belong to the requested party type');
        }
        if (filters.partyId !== undefined && Number(account.party_id) !== filters.partyId) {
            throw new Error('Account does not belong to the requested party');
        }

        const params: any[] = [filters.accountId];
        const clauses: string[] = ['je.posted = 1', 'jl.account_id = ?'];

        if (filters.startDate) {
            clauses.push('je.date >= ?');
            params.push(filters.startDate);
        }
        if (filters.endDate) {
            clauses.push('je.date <= ?');
            params.push(filters.endDate);
        }
        if (filters.sourceType) {
            clauses.push('je.source_type = ?');
            params.push(filters.sourceType);
        }
        if (filters.branchId !== undefined) {
            clauses.push('je.branch_id = ?');
            params.push(filters.branchId);
        }

        let openingBalance = 0;
        if (filters.startDate) {
            const openingClauses = ['je.posted = 1', 'jl.account_id = ?', 'je.date < ?'];
            const openingParams: any[] = [filters.accountId, filters.startDate];
            if (filters.sourceType) {
                openingClauses.push('je.source_type = ?');
                openingParams.push(filters.sourceType);
            }
            if (filters.branchId !== undefined) {
                openingClauses.push('je.branch_id = ?');
                openingParams.push(filters.branchId);
            }

            const openingRow = this.db.prepare(`
                SELECT COALESCE(SUM(jl.debit - jl.credit), 0) as balance
                FROM journal_lines jl
                JOIN journal_entries je ON jl.entry_id = je.id
                WHERE ${openingClauses.join(' AND ')}
            `).get(...openingParams) as { balance: number } | undefined;
            openingBalance = openingRow?.balance || 0;
        }

        const rows = this.db.prepare(`
            SELECT 
                je.id as entry_id,
                je.date,
                je.description as entry_description,
                je.source_type,
                je.source_id,
                jl.debit,
                jl.credit,
                jl.description as line_description
            FROM journal_lines jl
            JOIN journal_entries je ON jl.entry_id = je.id
            WHERE ${clauses.join(' AND ')}
            ORDER BY je.date ASC, je.created_at ASC, jl.id ASC
        `).all(...params) as any[];

        let runningBalance = openingBalance;
        let totalDebit = 0;
        let totalCredit = 0;
        const items = rows.map(row => {
            totalDebit += row.debit || 0;
            totalCredit += row.credit || 0;
            runningBalance += (row.debit || 0) - (row.credit || 0);
            return {
                ...row,
                running_balance: runningBalance
            };
        });

        return {
            account,
            openingBalance,
            closingBalance: runningBalance,
            totalDebit,
            totalCredit,
            items
        };
    }

    getJournalEntries(): JournalEntry[] {
        const entries = this.db.prepare('SELECT * FROM journal_entries ORDER BY created_at DESC').all() as any[];
        const linesFn = this.db.prepare('SELECT * FROM journal_lines WHERE entry_id = ?');

        return entries.map(e => ({
            ...e,
            lines: linesFn.all(e.id),
            posted: Boolean(e.posted)
        }));
    }
}
