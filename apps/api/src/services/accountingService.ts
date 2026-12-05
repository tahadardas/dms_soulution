import { Database as DatabaseType } from 'better-sqlite3';
import {
    JournalEntry,
    JournalLine,
    addMoney,
    compareMoney,
    multiplyMoney,
    quantize,
    resolveCurrencyPolicy
} from '@dms/shared';
import crypto from 'crypto';
import { InsightService } from './insightService';
import { CurrencyService } from './currencyService';
import { normalizePagination, paginationMeta } from '../utils/pagination';
import { AppError } from '../errors/errorContract';
import { OperationIdempotencyService } from './operationIdempotencyService';
import { AccessScopeService } from './accessScopeService';

const DATE_ONLY_REGEX = /^\d{4}-\d{2}-\d{2}$/;

function buildEntryDateCondition(column: string, rawDate: string, bound: 'start' | 'end', params: any[]): string {
    const trimmed = String(rawDate).trim();
    if (DATE_ONLY_REGEX.test(trimmed)) {
        params.push(trimmed);
        return bound === 'start' ? `substr(${column}, 1, 10) >= ?` : `substr(${column}, 1, 10) <= ?`;
    }
    params.push(trimmed);
    return bound === 'start' ? `datetime(${column}) >= datetime(?)` : `datetime(${column}) <= datetime(?)`;
}

const BASE_DEBIT_EXPR = `
    CASE
        WHEN COALESCE(jl.base_debit, 0) != 0 OR COALESCE(jl.base_credit, 0) != 0 THEN COALESCE(jl.base_debit, 0)
        WHEN COALESCE(NULLIF(je.currency_code, ''), 'SYP') = COALESCE(NULLIF(je.base_currency_code, ''), 'SYP')
             AND COALESCE(je.exchange_rate, 1) = 1 THEN COALESCE(jl.debit, 0)
        ELSE COALESCE(jl.base_debit, 0)
    END
`;

const BASE_CREDIT_EXPR = `
    CASE
        WHEN COALESCE(jl.base_debit, 0) != 0 OR COALESCE(jl.base_credit, 0) != 0 THEN COALESCE(jl.base_credit, 0)
        WHEN COALESCE(NULLIF(je.currency_code, ''), 'SYP') = COALESCE(NULLIF(je.base_currency_code, ''), 'SYP')
             AND COALESCE(je.exchange_rate, 1) = 1 THEN COALESCE(jl.credit, 0)
        ELSE COALESCE(jl.base_credit, 0)
    END
`;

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
            const parent = this.db.prepare('SELECT id, type, branch_id FROM accounts WHERE id = ?').get(account.parent_id) as { id: number; type: string; branch_id: number | null } | undefined;
            if (!parent) {
                throw new Error('الحساب الأب المحدد غير موجود.');
            }
            if (parent.branch_id !== null && parent.branch_id !== undefined) {
                if (account.branch_id === null || account.branch_id === undefined || Number(parent.branch_id) !== Number(account.branch_id)) {
                    throw new AppError('JOURNAL_ACCOUNT_BRANCH_MISMATCH', 422, {
                        parentId: parent.id,
                        parentBranchId: parent.branch_id,
                        branchId: account.branch_id ?? null
                    });
                }
            }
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
        this.insightService.suggestAccountClassification(account.name, accountId);

        return { ...account, id: accountId };
    }

    listAccounts(search?: string, branchId?: number | null, options: { balanceBranchId?: number | null } = {}) {
        const clauses: string[] = [];
        const params: any[] = [];
        const balanceBranchId = options.balanceBranchId !== undefined
            ? options.balanceBranchId
            : (typeof branchId === 'number' ? branchId : undefined);

        const balanceParams: any[] = [];
        const balanceBranchClause = balanceBranchId !== undefined && balanceBranchId !== null
            ? 'AND je.branch_id = ?'
            : '';
        if (balanceBranchId !== undefined && balanceBranchId !== null) {
            balanceParams.push(balanceBranchId);
        }

        const query = (search || '').trim();
        if (query.length >= 2) {
            clauses.push('(a.code LIKE ? OR a.name LIKE ?)');
            params.push(`%${query}%`, `%${query}%`);
        }
        if (branchId !== undefined) {
            if (branchId === null) {
                clauses.push('a.branch_id IS NULL');
            } else {
                clauses.push('(a.branch_id IS NULL OR a.branch_id = ?)');
                params.push(branchId);
            }
        }
        const whereClause = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
        return this.db.prepare(`
            SELECT
                a.*,
                (SELECT COUNT(*) FROM accounts c WHERE c.parent_id = a.id) AS children_count,
                (
                    SELECT COALESCE(SUM(${BASE_DEBIT_EXPR} - ${BASE_CREDIT_EXPR}), 0)
                    FROM journal_lines jl
                    JOIN journal_entries je ON jl.entry_id = je.id
                    WHERE jl.account_id = a.id
                      AND je.posted = 1
                      ${balanceBranchClause}
                ) AS current_balance
            FROM accounts a
            ${whereClause}
            ORDER BY a.code
        `).all(...balanceParams, ...params);
    }

    updateAccount(id: number, updates: { code?: string; name?: string; type?: string; parent_id?: number | null; is_active?: number | boolean }) {
        const current = this.db.prepare('SELECT * FROM accounts WHERE id = ?').get(id) as any;
        if (!current) throw new Error('Account not found');
        const next = {
            ...current,
            code: updates.code !== undefined ? updates.code : current.code,
            name: updates.name !== undefined ? updates.name : current.name,
            type: updates.type !== undefined ? updates.type : current.type,
            parent_id: updates.parent_id !== undefined ? updates.parent_id : current.parent_id,
            is_active: updates.is_active !== undefined ? updates.is_active : current.is_active
        };

        if (updates.parent_id !== undefined && updates.parent_id !== null) {
            if (updates.parent_id === id) {
                throw new Error('لا يمكن تعيين الحساب كأب لنفسه.');
            }
            if (this.isAccountDescendant(id, updates.parent_id)) {
                throw new Error('لا يمكن تعيين حساب فرعي كأب لحساب رئيسي (تكرار دائري).');
            }
            const parent = this.db.prepare('SELECT id, type, branch_id FROM accounts WHERE id = ?').get(updates.parent_id) as { id: number; type: string; branch_id: number | null } | undefined;
            if (!parent) {
                throw new Error('الحساب الأب المحدد غير موجود.');
            }
            if (parent.branch_id !== null && parent.branch_id !== undefined) {
                if (current.branch_id === null || current.branch_id === undefined || Number(parent.branch_id) !== Number(current.branch_id)) {
                    throw new AppError('JOURNAL_ACCOUNT_BRANCH_MISMATCH', 422, {
                        parentId: parent.id,
                        parentBranchId: parent.branch_id,
                        branchId: current.branch_id ?? null
                    });
                }
            }
            next.type = parent.type;
        }

        if (next.type !== current.type) {
            if (Number(current.is_system) === 1) {
                throw new AppError('JOURNAL_VALIDATION_FAILED', 422, { reason: 'system_account_type_immutable' });
            }
            const postedRef = this.db.prepare(`
                SELECT 1
                FROM journal_lines jl
                JOIN journal_entries je ON je.id = jl.entry_id
                WHERE jl.account_id = ? AND je.posted = 1
                LIMIT 1
            `).get(id);
            if (postedRef) {
                throw new AppError('JOURNAL_VALIDATION_FAILED', 422, { reason: 'account_type_immutable_with_posted_entries' });
            }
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
        this.db.prepare('DELETE FROM accounts WHERE id = ?').run(id);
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
                SELECT a.id, a.code, a.is_active, a.branch_id,
                       EXISTS(SELECT 1 FROM accounts child WHERE child.parent_id = a.id) AS has_children
                FROM accounts a
                WHERE a.id = ?
            `).get(line.account_id) as { id: number; code: string; is_active: number; branch_id: number | null; has_children: number } | undefined;
            if (!account || Number(account.is_active) !== 1) throw new Error('أحد الحسابات غير موجود أو غير فعال.');
            if (account.branch_id !== null && account.branch_id !== undefined) {
                if (input.branchId === null || input.branchId === undefined || Number(account.branch_id) !== Number(input.branchId)) {
                    throw new AppError('JOURNAL_ACCOUNT_BRANCH_MISMATCH', 422, {
                        accountId: account.id,
                        accountCode: account.code,
                        accountBranchId: account.branch_id,
                        entryBranchId: input.branchId ?? null
                    });
                }
            }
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

        const basePolicy = resolveCurrencyPolicy('SYP');
        const quantizedLines = lines.map(line => ({
            ...line,
            debit: Number(quantize(line.debit, basePolicy)),
            credit: Number(quantize(line.credit, basePolicy))
        }));
        const totalDebit = quantizedLines.reduce((sum, line) => sum + line.debit, 0);
        const totalCredit = quantizedLines.reduce((sum, line) => sum + line.credit, 0);
        const difference = Number(quantize(totalDebit - totalCredit, basePolicy));
        if (Math.abs(difference) > 0.001) {
            quantizedLines.push({
                account_id: openingEquity.id,
                debit: difference < 0 ? Number(quantize(Math.abs(difference), basePolicy)) : 0,
                credit: difference > 0 ? Number(quantize(difference, basePolicy)) : 0,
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
                lines: quantizedLines
            }, { createdBy: input.createdBy ?? null });
            this.postEntry(entry.id!, input.createdBy ?? undefined);
            return this.getJournalEntry(entry.id!);
        })();
    }

    /** Records opening balances once per tracked client operation; a replay returns the same entry. */
    createOpeningBalanceAsOperation(
        input: Parameters<AccountingService['createOpeningBalanceEntry']>[0],
        userId: number,
        clientOperationUuid?: string
    ) {
        const opScope = {
            operationType: 'OPENING_BALANCE_POST',
            userId,
            branchId: new AccessScopeService(this.db).actorOperationBranch(userId)
        };
        const intent = { date: input.date, description: input.description ?? null, branchId: input.branchId ?? null, lines: input.lines };
        return new OperationIdempotencyService(this.db).executeOnce(opScope, clientOperationUuid, intent, 'JOURNAL_ENTRY', () => {
            const entry = this.createOpeningBalanceEntry(input) as { id: string };
            return { resourceId: entry.id, response: entry };
        });
    }

    listOpeningBalanceEntries(branchId?: number) {
        return this.listJournalEntries({
            status: 'posted',
            branchId
        }).filter((entry: any) => entry.source_type === 'OPENING_BALANCE');
    }

    // --- Shared Journal Entry Validation ---

    private validateJournalLinesAndTotals(
        lines: Array<{
            account_id: number;
            debit?: number;
            credit?: number;
            base_debit?: number;
            base_credit?: number;
        }>,
        options: {
            allowUnbalanced?: boolean;
            unbalancedReason?: string | null;
            isPosting?: boolean;
            currencyCode: string;
            baseCurrencyCode: string;
            exchangeRate: number;
            sourceType?: string;
            isReversal?: boolean;
            branchId?: number | null;
        }
    ) {
        if (!Array.isArray(lines) || lines.length === 0) {
            throw new AppError('JOURNAL_VALIDATION_FAILED', 422, { reason: 'At least two lines are required' });
        }

        const currencyPolicy = resolveCurrencyPolicy(options.currencyCode);
        const basePolicy = resolveCurrencyPolicy(options.baseCurrencyCode);
        const baseScale = Number.isFinite(basePolicy.moneyScale) ? basePolicy.moneyScale : 2;
        const basePrecisionTolerance = baseScale <= 0
            ? 1
            : Number((Math.pow(10, -baseScale) * 1.5).toFixed(6));

        const accountIds = Array.from(new Set(lines.map(l => Number(l.account_id))));
        const validIds = accountIds.filter(id => Number.isInteger(id) && id > 0);
        if (validIds.length !== accountIds.length) {
            throw new Error('Account not found for invalid account_id');
        }
        const placeholders = validIds.map(() => '?').join(', ');
        const accountRows = this.db.prepare(`
            SELECT a.id, a.code, a.is_active, a.system_role, a.branch_id,
                   EXISTS(SELECT 1 FROM accounts c WHERE c.parent_id = a.id) AS has_children
            FROM accounts a
            WHERE a.id IN (${placeholders})
        `).all(...validIds) as Array<{
            id: number;
            code: string;
            is_active: number;
            system_role: string | null;
            branch_id: number | null;
            has_children: number;
        }>;
        const accountsById = new Map(accountRows.map(row => [Number(row.id), row]));

        let totalDebit = quantize(0, currencyPolicy);
        let totalCredit = quantize(0, currencyPolicy);
        let totalBaseDebit = quantize(0, basePolicy);
        let totalBaseCredit = quantize(0, basePolicy);
        let financialLineCount = 0;

        for (const line of lines) {
            const account = accountsById.get(Number(line.account_id));
            if (!account) {
                throw new Error(`Account not found for ID ${line.account_id}`);
            }
            if (account.branch_id !== null && account.branch_id !== undefined) {
                if (options.branchId === null || options.branchId === undefined || Number(account.branch_id) !== Number(options.branchId)) {
                    throw new AppError('JOURNAL_ACCOUNT_BRANCH_MISMATCH', 422, {
                        accountId: account.id,
                        accountCode: account.code,
                        accountBranchId: account.branch_id,
                        entryBranchId: options.branchId ?? null
                    });
                }
            }
            if (Number(account.is_active) !== 1 && options.sourceType !== 'REVERSAL') {
                throw new AppError('JOURNAL_VALIDATION_FAILED', 422, { reason: `Account ${account.code} is inactive` });
            }
            if (Number(account.has_children) === 1 && !account.system_role && options.sourceType !== 'REVERSAL') {
                throw new AppError('JOURNAL_VALIDATION_FAILED', 422, { reason: `Account ${account.code} is a summary account` });
            }

            const rawDebit = line.debit ?? 0;
            const rawCredit = line.credit ?? 0;
            if (typeof rawDebit !== 'number' || typeof rawCredit !== 'number' || !Number.isFinite(rawDebit) || !Number.isFinite(rawCredit)) {
                throw new AppError('JOURNAL_VALIDATION_FAILED', 422, { reason: 'Debit and credit must be finite numbers' });
            }
            if (rawDebit < 0 || rawCredit < 0) {
                throw new Error('Journal lines cannot contain negative amounts');
            }
            if (rawDebit > 0 && rawCredit > 0) {
                throw new Error('A journal line cannot contain both debit and credit amounts');
            }

            if (line.base_debit !== undefined && (typeof line.base_debit !== 'number' || !Number.isFinite(line.base_debit))) {
                throw new AppError('JOURNAL_VALIDATION_FAILED', 422, { reason: 'Base debit must be a finite number' });
            }
            if (line.base_credit !== undefined && (typeof line.base_credit !== 'number' || !Number.isFinite(line.base_credit))) {
                throw new AppError('JOURNAL_VALIDATION_FAILED', 422, { reason: 'Base credit must be a finite number' });
            }
            if ((line.base_debit ?? 0) < 0 || (line.base_credit ?? 0) < 0) {
                throw new AppError('JOURNAL_VALIDATION_FAILED', 422, { reason: 'Journal lines cannot contain negative base amounts' });
            }

            const qDebit = quantize(rawDebit, currencyPolicy);
            const qCredit = quantize(rawCredit, currencyPolicy);
            const expectedBaseDebit = multiplyMoney(qDebit, options.exchangeRate, basePolicy);
            const expectedBaseCredit = multiplyMoney(qCredit, options.exchangeRate, basePolicy);
            const qBaseDebit = line.base_debit !== undefined
                ? quantize(line.base_debit, basePolicy)
                : expectedBaseDebit;
            const qBaseCredit = line.base_credit !== undefined
                ? quantize(line.base_credit, basePolicy)
                : expectedBaseCredit;

            if (Number(qBaseDebit) > 0 && Number(qBaseCredit) > 0) {
                throw new AppError('JOURNAL_VALIDATION_FAILED', 422, { reason: 'A journal line cannot contain both base debit and base credit amounts' });
            }
            if ((Number(qDebit) > 0 && Number(qBaseCredit) > 0) || (Number(qCredit) > 0 && Number(qBaseDebit) > 0)) {
                throw new AppError('JOURNAL_VALIDATION_FAILED', 422, { reason: 'Base amount direction must match original debit/credit' });
            }
            if (line.base_debit !== undefined && Number(qDebit) === 0 && Number(qBaseDebit) > 0) {
                throw new AppError('JOURNAL_VALIDATION_FAILED', 422, { reason: 'Base debit must be zero when original debit is zero' });
            }
            if (line.base_credit !== undefined && Number(qCredit) === 0 && Number(qBaseCredit) > 0) {
                throw new AppError('JOURNAL_VALIDATION_FAILED', 422, { reason: 'Base credit must be zero when original credit is zero' });
            }

            if (!(options.isReversal || options.sourceType === 'REVERSAL')) {
                if (line.base_debit !== undefined && Math.abs(Number(qBaseDebit) - Number(expectedBaseDebit)) > basePrecisionTolerance) {
                    throw new AppError('JOURNAL_VALIDATION_FAILED', 422, { reason: 'Base debit does not match exchange rate conversion' });
                }
                if (line.base_credit !== undefined && Math.abs(Number(qBaseCredit) - Number(expectedBaseCredit)) > basePrecisionTolerance) {
                    throw new AppError('JOURNAL_VALIDATION_FAILED', 422, { reason: 'Base credit does not match exchange rate conversion' });
                }
            }

            if (Number(qDebit) > 0 || Number(qCredit) > 0) {
                financialLineCount += 1;
            }

            totalDebit = addMoney(totalDebit, qDebit, currencyPolicy);
            totalCredit = addMoney(totalCredit, qCredit, currencyPolicy);
            totalBaseDebit = addMoney(totalBaseDebit, qBaseDebit, basePolicy);
            totalBaseCredit = addMoney(totalBaseCredit, qBaseCredit, basePolicy);
        }

        const isBalanced = compareMoney(totalDebit, totalCredit) === 0;
        const isBaseBalanced = compareMoney(totalBaseDebit, totalBaseCredit) === 0;
        const hasPositiveTotals = compareMoney(totalDebit, '0') > 0 && compareMoney(totalCredit, '0') > 0;
        const hasPositiveBaseTotals = compareMoney(totalBaseDebit, '0') > 0 && compareMoney(totalBaseCredit, '0') > 0;

        if (options.isPosting) {
            if (!hasPositiveTotals) {
                throw new AppError('JOURNAL_VALIDATION_FAILED', 422, { reason: 'Zero-value journal entries cannot be posted' });
            }
            if (financialLineCount < 2) {
                throw new Error('At least two lines are required');
            }
            if (!isBalanced) {
                throw new Error('Entry is not balanced');
            }
            if (!isBaseBalanced) {
                throw new Error('Entry base amounts are not balanced');
            }
            if (!hasPositiveBaseTotals) {
                throw new Error('Entry base amounts must be populated before posting');
            }
        } else {
            if (!options.allowUnbalanced && !isBalanced) {
                throw new Error(`Unbalanced Entry: Debit ${totalDebit} != Credit ${totalCredit}`);
            }
            if (!options.allowUnbalanced && !isBaseBalanced) {
                throw new Error(`Unbalanced base amounts: Debit ${totalBaseDebit} != Credit ${totalBaseCredit}`);
            }
            if (options.allowUnbalanced && (!isBalanced || !isBaseBalanced) && !String(options.unbalancedReason || '').trim()) {
                throw new Error('A reason is required for an unbalanced draft journal entry');
            }
        }

        return {
            totalDebit: Number(totalDebit),
            totalCredit: Number(totalCredit),
            totalBaseDebit: Number(totalBaseDebit),
            totalBaseCredit: Number(totalBaseCredit),
            isBalanced: isBalanced && isBaseBalanced
        };
    }

    // --- Journal Entry Management ---

    createJournalEntry(
        entry: Omit<JournalEntry, 'id' | 'posted'> & {
            branch_id?: number | null;
            reversed_of?: string | null;
            currency_code?: string;
            base_currency_code?: string;
            exchange_rate?: number;
            lines: Array<JournalLine & { base_debit?: number; base_credit?: number; foreign_debit?: number; foreign_credit?: number }>;
        },
        options: { allowUnbalanced?: boolean; unbalancedReason?: string | null; createdBy?: number | null } = {}
    ): JournalEntry {
        const currency = this.currencyService.resolve((entry as any).currency_code, (entry as any).exchange_rate);
        const baseCurrencyCode = (entry as any).base_currency_code || currency.baseCurrencyCode;
        const exchangeRate = Number((entry as any).exchange_rate ?? currency.exchangeRate);
        if (!Number.isFinite(exchangeRate) || exchangeRate <= 0) {
            throw new AppError('JOURNAL_VALIDATION_FAILED', 422, { reason: 'Exchange rate must be greater than zero' });
        }

        const validation = this.validateJournalLinesAndTotals(entry.lines, {
            allowUnbalanced: options.allowUnbalanced,
            unbalancedReason: options.unbalancedReason,
            isPosting: false,
            currencyCode: currency.currencyCode,
            baseCurrencyCode,
            exchangeRate,
            sourceType: entry.source_type,
            isReversal: Boolean((entry as any).reversed_of || entry.source_type === 'REVERSAL'),
            branchId: entry.branch_id ?? null
        });

        const reversedOf = (entry as any).reversed_of || null;
        if (reversedOf) {
            const targetEntry = this.db.prepare('SELECT id, posted FROM journal_entries WHERE id = ?').get(reversedOf) as { id: string; posted: number } | undefined;
            if (!targetEntry || !targetEntry.posted) {
                throw new AppError('JOURNAL_VALIDATION_FAILED', 422, { reason: 'reversed_of_must_reference_posted_entry' });
            }
        }

        this.assertSourceCanBeUsed(entry.source_type, entry.source_id ?? null);

        const id = crypto.randomUUID();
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

        const currencyPolicy = resolveCurrencyPolicy(currency.currencyCode);
        const basePolicy = resolveCurrencyPolicy(baseCurrencyCode);

        const transaction = this.db.transaction(() => {
            insertEntry.run(
                id,
                entry.date,
                entry.description,
                0,
                entry.source_type,
                entry.source_id,
                reversedOf,
                entry.branch_id ?? null,
                validation.isBalanced ? null : options.unbalancedReason ?? null,
                options.createdBy ?? null,
                currency.currencyCode,
                baseCurrencyCode,
                exchangeRate
            );
            for (const line of entry.lines) {
                const debit = Number(quantize(Number(line.debit || 0), currencyPolicy));
                const credit = Number(quantize(Number(line.credit || 0), currencyPolicy));
                const foreignDebit = line.foreign_debit !== undefined
                    ? Number(quantize(Number(line.foreign_debit), currencyPolicy))
                    : debit;
                const foreignCredit = line.foreign_credit !== undefined
                    ? Number(quantize(Number(line.foreign_credit), currencyPolicy))
                    : credit;
                const baseDebit = line.base_debit !== undefined
                    ? Number(quantize(Number(line.base_debit), basePolicy))
                    : Number(multiplyMoney(debit, exchangeRate, basePolicy));
                const baseCredit = line.base_credit !== undefined
                    ? Number(quantize(Number(line.base_credit), basePolicy))
                    : Number(multiplyMoney(credit, exchangeRate, basePolicy));
                insertLine.run(
                    id, line.account_id, debit, credit, line.description || '',
                    currency.currencyCode, exchangeRate,
                    foreignDebit, foreignCredit,
                    baseDebit, baseCredit
                );
            }
        });

        transaction();

        return {
            ...entry,
            id,
            posted: false,
            currency_code: currency.currencyCode,
            base_currency_code: baseCurrencyCode,
            exchange_rate: exchangeRate
        } as JournalEntry;
    }

    private hasJournalCancelColumns(): boolean {
        const cols = this.db.prepare('PRAGMA table_info(journal_entries)').all() as Array<{ name: string }>;
        return cols.some(col => col.name === 'cancelled_at');
    }

    cancelDraftEntry(id: string, userId?: number | null, reason?: string | null): void {
        if (!this.hasJournalCancelColumns()) {
            throw new AppError('DATABASE_UPGRADE_REQUIRED', 503, { reason: 'journal_cancel_columns_missing' });
        }
        const entry = this.db.prepare(`
            SELECT id, posted, cancelled_at
            FROM journal_entries
            WHERE id = ?
        `).get(id) as { id: string; posted: number; cancelled_at?: string | null } | undefined;
        if (!entry) throw new Error('Entry not found');
        if (entry.posted) throw new Error('Posted journal entries cannot be cancelled; use reverseEntry instead');
        if (entry.cancelled_at) return;

        const info = this.db.prepare(`
            UPDATE journal_entries
            SET cancelled_at = datetime('now'),
                cancelled_by = ?,
                cancellation_reason = ?,
                updated_at = datetime('now')
            WHERE id = ? AND posted = 0 AND cancelled_at IS NULL
        `).run(userId ?? null, reason || 'Source document cancelled', id);
        if (info.changes !== 1) {
            throw new Error('Unable to cancel unposted journal entry');
        }
    }

    /** Posts on behalf of a tracked client operation; a replay of that operation reports success again. */
    postEntryAsOperation(id: string, userId: number, clientOperationUuid?: string) {
        const entry = this.db.prepare('SELECT branch_id FROM journal_entries WHERE id = ?').get(id) as { branch_id: number | null } | undefined;
        if (!entry) throw new Error('Entry not found');
        const opScope = { operationType: 'JOURNAL_POST', userId, branchId: Number(entry.branch_id ?? 0) };
        return new OperationIdempotencyService(this.db).executeOnce(opScope, clientOperationUuid, { entryId: id }, 'JOURNAL_ENTRY', () => {
            this.postEntry(id, userId);
            return { resourceId: id, response: { success: true } };
        });
    }

    postEntry(id: string, userId?: number): void {
        const hasCancel = this.hasJournalCancelColumns();
        const entry = this.db.prepare(`
            SELECT id, posted, source_type, source_id, reversed_of, branch_id, currency_code, base_currency_code, exchange_rate
                   ${hasCancel ? ', cancelled_at' : ', NULL AS cancelled_at'}
            FROM journal_entries
            WHERE id = ?
        `).get(id) as {
            id: string;
            posted: number;
            source_type: string;
            source_id: string | null;
            reversed_of: string | null;
            branch_id: number | null;
            currency_code: string;
            base_currency_code: string;
            exchange_rate: number;
            cancelled_at?: string | null;
        } | undefined;
        if (!entry) {
            throw new Error('Entry not found');
        }
        if (entry.cancelled_at) {
            throw new AppError('JOURNAL_CANCELLED', 409, { entryId: id });
        }
        if (entry.posted) {
            throw new Error('Entry is already posted');
        }

        const lines = this.db.prepare(`
            SELECT account_id, debit, credit, base_debit, base_credit
            FROM journal_lines
            WHERE entry_id = ?
        `).all(id) as Array<{
            account_id: number;
            debit: number;
            credit: number;
            base_debit: number;
            base_credit: number;
        }>;

        this.validateJournalLinesAndTotals(lines, {
            isPosting: true,
            currencyCode: entry.currency_code || 'SYP',
            baseCurrencyCode: entry.base_currency_code || entry.currency_code || 'SYP',
            exchangeRate: Number(entry.exchange_rate || 1),
            sourceType: entry.source_type,
            isReversal: Boolean(entry.reversed_of || entry.source_type === 'REVERSAL'),
            branchId: entry.branch_id ?? null
        });

        this.assertSourceCanBeUsed(entry.source_type, entry.source_id, id);

        const stmt = this.db.prepare(`
            UPDATE journal_entries
            SET posted = 1, posted_at = datetime('now'), posted_by = ?
            WHERE id = ? AND posted = 0${hasCancel ? ' AND cancelled_at IS NULL' : ''}
        `);
        const info = stmt.run(userId ?? null, id);
        if (info.changes !== 1) {
            throw new AppError('JOURNAL_CANCELLED', 409, { entryId: id });
        }
    }

    private assertSourceCanBeUsed(sourceType: string, sourceId?: string | null, currentEntryId?: string): void {
        if (!sourceId || sourceType === 'MANUAL' || sourceType === 'REVERSAL') {
            return;
        }
        if (sourceType === 'POS_SALES' || sourceType === 'POS_DELIVERY_COLLECTION') {
            const ord = this.db.prepare('SELECT status FROM orders WHERE id = ?').get(sourceId) as { status?: string } | undefined;
            if (ord && String(ord.status) === 'VOID') {
                throw new AppError('JOURNAL_CANCELLED', 409, {
                    reason: 'source_order_voided',
                    sourceType,
                    sourceId
                });
            }
        }
        if (this.hasJournalCancelColumns() && currentEntryId) {
            const currentCancelled = this.db.prepare(
                'SELECT cancelled_at FROM journal_entries WHERE id = ?'
            ).get(currentEntryId) as { cancelled_at?: string | null } | undefined;
            if (currentCancelled?.cancelled_at) {
                throw new AppError('JOURNAL_CANCELLED', 409, { entryId: currentEntryId });
            }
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

    private buildJournalEntryWhere(filters: { status?: 'draft' | 'posted'; startDate?: string; endDate?: string; search?: string; branchId?: number } = {}) {
        const clauses: string[] = [];
        const params: any[] = [];

        if (filters.status === 'posted') {
            clauses.push('je.posted = 1');
        }
        if (filters.status === 'draft') {
            clauses.push('je.posted = 0');
        }
        if (filters.startDate) {
            clauses.push(buildEntryDateCondition('je.date', filters.startDate, 'start', params));
        }
        if (filters.endDate) {
            clauses.push(buildEntryDateCondition('je.date', filters.endDate, 'end', params));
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

        return { sql: clauses.length ? `WHERE ${clauses.join(' AND ')}` : '', params };
    }

    listJournalEntries(filters: { status?: 'draft' | 'posted'; startDate?: string; endDate?: string; search?: string; branchId?: number } = {}) {
        const where = this.buildJournalEntryWhere(filters);
        return this.db.prepare(`
            SELECT je.*, SUM(jl.debit) as total_debit, SUM(jl.credit) as total_credit
            FROM journal_entries je
            LEFT JOIN journal_lines jl ON je.id = jl.entry_id
            ${where.sql}
            GROUP BY je.id
            ORDER BY je.date DESC, je.created_at DESC
        `).all(...where.params);
    }

    listJournalEntriesPage(filters: {
        status?: 'draft' | 'posted';
        startDate?: string;
        endDate?: string;
        search?: string;
        branchId?: number;
        page?: number;
        pageSize?: number;
    } = {}) {
        const pagination = normalizePagination(filters, { defaultPageSize: 25, maxPageSize: 200 });
        const where = this.buildJournalEntryWhere(filters);
        const items = this.db.prepare(`
            SELECT je.*, SUM(jl.debit) as total_debit, SUM(jl.credit) as total_credit
            FROM journal_entries je
            LEFT JOIN journal_lines jl ON je.id = jl.entry_id
            ${where.sql}
            GROUP BY je.id
            ORDER BY je.date DESC, je.created_at DESC
            LIMIT ? OFFSET ?
        `).all(...where.params, pagination.pageSize, pagination.offset);
        const count = this.db.prepare(`
            SELECT COUNT(*) AS count
            FROM journal_entries je
            ${where.sql}
        `).get(...where.params) as { count: number };
        const summary = this.db.prepare(`
            SELECT
                SUM(CASE WHEN je.posted = 0 THEN 1 ELSE 0 END) AS drafts,
                SUM(CASE WHEN je.posted = 1 THEN 1 ELSE 0 END) AS posted,
                SUM(CASE WHEN ABS(COALESCE(t.total_debit, 0) - COALESCE(t.total_credit, 0)) > 0.001 THEN 1 ELSE 0 END) AS unbalanced,
                COALESCE(SUM(t.total_debit), 0) AS total_debit,
                COALESCE(SUM(t.total_credit), 0) AS total_credit
            FROM journal_entries je
            LEFT JOIN (
                SELECT entry_id, SUM(debit) AS total_debit, SUM(credit) AS total_credit
                FROM journal_lines
                GROUP BY entry_id
            ) t ON t.entry_id = je.id
            ${where.sql}
        `).get(...where.params) as any;
        return {
            items,
            summary: {
                drafts: Number(summary?.drafts || 0),
                posted: Number(summary?.posted || 0),
                unbalanced: Number(summary?.unbalanced || 0),
                totalDebit: Number(summary?.total_debit || 0),
                totalCredit: Number(summary?.total_credit || 0)
            },
            pagination: paginationMeta(Number(count?.count || 0), pagination)
        };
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
            SELECT SUM(debit) as total_debit, SUM(credit) as total_credit,
                   SUM(base_debit) as total_base_debit, SUM(base_credit) as total_base_credit
            FROM journal_lines WHERE entry_id = ?
        `).get(id) as { total_debit: number; total_credit: number; total_base_debit: number; total_base_credit: number };
        return {
            ...entry,
            posted: Boolean(entry.posted),
            lines,
            total_debit: totals.total_debit || 0,
            total_credit: totals.total_credit || 0,
            total_base_debit: totals.total_base_debit || 0,
            total_base_credit: totals.total_base_credit || 0,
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

    updateJournalEntry(id: string, data: { date: string; description: string; lines: JournalLine[]; unbalancedReason?: string | null; allowUnbalanced?: boolean }) {
        const hasCancel = this.hasJournalCancelColumns();
        const entry = this.db.prepare(`
            SELECT posted, source_type, branch_id, currency_code, base_currency_code, exchange_rate
                   ${hasCancel ? ', cancelled_at' : ', NULL AS cancelled_at'}
            FROM journal_entries
            WHERE id = ?
        `).get(id) as {
            posted: number;
            source_type: string;
            branch_id: number | null;
            currency_code: string;
            base_currency_code: string;
            exchange_rate: number;
            cancelled_at?: string | null;
        } | undefined;
        if (!entry) throw new Error('Entry not found');
        if (entry.cancelled_at) throw new AppError('JOURNAL_CANCELLED', 409, { entryId: id });
        if (entry.posted) throw new Error('Posted journal entries cannot be edited');

        const currencyCode = entry.currency_code || 'SYP';
        const baseCurrencyCode = entry.base_currency_code || currencyCode;
        const exchangeRate = Number(entry.exchange_rate || 1);
        const allowUnbalanced = data.allowUnbalanced ?? Boolean(data.unbalancedReason && String(data.unbalancedReason).trim());

        const validation = this.validateJournalLinesAndTotals(data.lines, {
            allowUnbalanced,
            unbalancedReason: data.unbalancedReason,
            isPosting: false,
            currencyCode,
            baseCurrencyCode,
            exchangeRate,
            sourceType: entry.source_type,
            branchId: entry.branch_id ?? null
        });

        const currencyPolicy = resolveCurrencyPolicy(currencyCode);
        const basePolicy = resolveCurrencyPolicy(baseCurrencyCode);

        const transaction = this.db.transaction(() => {
            this.db.prepare('UPDATE journal_entries SET date = ?, description = ?, unbalanced_reason = ?, updated_at = datetime(\'now\') WHERE id = ?')
                .run(data.date, data.description, validation.isBalanced ? null : data.unbalancedReason ?? null, id);
            this.db.prepare('DELETE FROM journal_lines WHERE entry_id = ?').run(id);
            const insertLine = this.db.prepare(`
                INSERT INTO journal_lines (
                    entry_id, account_id, debit, credit, description,
                    currency_code, exchange_rate, foreign_debit, foreign_credit, base_debit, base_credit
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            `);
            for (const line of data.lines) {
                const debit = Number(quantize(Number(line.debit || 0), currencyPolicy));
                const credit = Number(quantize(Number(line.credit || 0), currencyPolicy));
                const baseDebit = Number(multiplyMoney(debit, exchangeRate, basePolicy));
                const baseCredit = Number(multiplyMoney(credit, exchangeRate, basePolicy));
                insertLine.run(
                    id, line.account_id, debit, credit, line.description || '',
                    currencyCode, exchangeRate,
                    debit, credit,
                    baseDebit,
                    baseCredit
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
        return this.db.transaction(() => {
            const entry = this.getJournalEntry(id) as any;
            if (!entry) throw new Error('Entry not found');
            if (!entry.posted) throw new Error('Only posted entries can be reversed');

            const requestedSourceType = options.sourceType || 'REVERSAL';
            const requestedSourceId = options.sourceId || id;

            const existingReversal = this.db.prepare(`
                SELECT id, source_type, source_id
                FROM journal_entries
                WHERE reversed_of = ? AND posted = 1
                LIMIT 1
            `).get(id) as { id: string; source_type: string; source_id: string | null } | undefined;

            if (existingReversal) {
                if (existingReversal.source_type === requestedSourceType && (existingReversal.source_id || null) === (requestedSourceId || null)) {
                    return this.getJournalEntry(existingReversal.id);
                }
                throw new AppError('DUPLICATE_RECORD', 409, { reason: 'Entry has already been reversed' });
            }

            const reverseLines = (entry.lines || []).map((line: any) => {
                const debit = Number(line.credit || 0);
                const credit = Number(line.debit || 0);
                const foreignDebit = line.foreign_credit !== undefined && line.foreign_credit !== null
                    ? Number(line.foreign_credit)
                    : debit;
                const foreignCredit = line.foreign_debit !== undefined && line.foreign_debit !== null
                    ? Number(line.foreign_debit)
                    : credit;
                const baseDebit = line.base_credit !== undefined && line.base_credit !== null
                    ? Number(line.base_credit)
                    : debit * Number(entry.exchange_rate || 1);
                const baseCredit = line.base_debit !== undefined && line.base_debit !== null
                    ? Number(line.base_debit)
                    : credit * Number(entry.exchange_rate || 1);
                return {
                    account_id: line.account_id,
                    debit,
                    credit,
                    foreign_debit: foreignDebit,
                    foreign_credit: foreignCredit,
                    base_debit: baseDebit,
                    base_credit: baseCredit,
                    description: `Reversal of ${id}`
                };
            });

            const reversal = this.createJournalEntry({
                date: options.date || new Date().toISOString(),
                description: options.description || `Reversal of ${entry.description}`,
                source_type: requestedSourceType,
                source_id: requestedSourceId,
                branch_id: entry.branch_id ?? null,
                currency_code: entry.currency_code || 'SYP',
                base_currency_code: entry.base_currency_code || entry.currency_code || 'SYP',
                exchange_rate: Number(entry.exchange_rate || 1),
                lines: reverseLines,
                reversed_of: id
            } as any, { createdBy: userId ?? null });

            this.postEntry(reversal.id!, userId);
            return this.getJournalEntry(reversal.id!);
        })();
    }

    // --- Reporting ---

    getTrialBalance(filters: { startDate?: string; endDate?: string; branchId?: number } = {}) {
        const eligibleParams: any[] = [];
        const branchClause = filters.branchId !== undefined ? 'AND je.branch_id = ?' : '';
        if (filters.branchId !== undefined) {
            eligibleParams.push(filters.branchId);
        }

        const startDate = filters.startDate ? String(filters.startDate).trim() : null;
        const endDate = filters.endDate ? String(filters.endDate).trim() : null;
        const isStartDateOnly = startDate ? DATE_ONLY_REGEX.test(startDate) : false;
        const isEndDateOnly = endDate ? DATE_ONLY_REGEX.test(endDate) : false;

        const entryDateExprStart = isStartDateOnly ? 'substr(el.entry_date, 1, 10)' : 'datetime(el.entry_date)';
        const startValExpr = isStartDateOnly ? '?' : 'datetime(?)';
        const entryDateExprEnd = isEndDateOnly ? 'substr(el.entry_date, 1, 10)' : 'datetime(el.entry_date)';
        const endValExpr = isEndDateOnly ? '?' : 'datetime(?)';

        const openingCond = startDate ? `el.entry_date IS NOT NULL AND ${entryDateExprStart} < ${startValExpr}` : '0';
        const periodStartCond = startDate ? `(el.entry_date IS NOT NULL AND ${entryDateExprStart} >= ${startValExpr})` : '1';
        const periodEndCond = endDate ? `(el.entry_date IS NOT NULL AND ${entryDateExprEnd} <= ${endValExpr})` : '1';
        const totalEndCond = endDate ? `(el.entry_date IS NOT NULL AND ${entryDateExprEnd} <= ${endValExpr})` : 'el.entry_date IS NOT NULL';

        const sql = `
            WITH eligible_lines AS (
                SELECT
                    jl.account_id,
                    ${BASE_DEBIT_EXPR} AS base_debit,
                    ${BASE_CREDIT_EXPR} AS base_credit,
                    je.date AS entry_date
                FROM journal_lines jl
                INNER JOIN journal_entries je ON je.id = jl.entry_id
                WHERE je.posted = 1
                ${branchClause}
            ),
            account_totals AS (
                SELECT
                    a.id,
                    a.code,
                    a.name,
                    a.type,
                    COALESCE(SUM(CASE WHEN ${openingCond} THEN el.base_debit ELSE 0 END), 0) as opening_debit,
                    COALESCE(SUM(CASE WHEN ${openingCond} THEN el.base_credit ELSE 0 END), 0) as opening_credit,
                    COALESCE(SUM(CASE WHEN el.entry_date IS NOT NULL AND ${periodStartCond} AND ${periodEndCond} THEN el.base_debit ELSE 0 END), 0) as period_debit,
                    COALESCE(SUM(CASE WHEN el.entry_date IS NOT NULL AND ${periodStartCond} AND ${periodEndCond} THEN el.base_credit ELSE 0 END), 0) as period_credit,
                    COALESCE(SUM(CASE WHEN ${totalEndCond} THEN el.base_debit ELSE 0 END), 0) as total_debit,
                    COALESCE(SUM(CASE WHEN ${totalEndCond} THEN el.base_credit ELSE 0 END), 0) as total_credit
                FROM accounts a
                LEFT JOIN eligible_lines el ON el.account_id = a.id
                ${filters.branchId !== undefined ? 'WHERE a.branch_id IS NULL OR a.branch_id = ?' : ''}
                GROUP BY a.id
                HAVING a.is_active = 1 OR COUNT(el.account_id) > 0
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

        const queryParams: any[] = [...eligibleParams];
        if (startDate) queryParams.push(startDate);
        if (startDate) queryParams.push(startDate);
        if (startDate) queryParams.push(startDate);
        if (endDate) queryParams.push(endDate);
        if (startDate) queryParams.push(startDate);
        if (endDate) queryParams.push(endDate);
        if (endDate) queryParams.push(endDate);
        if (endDate) queryParams.push(endDate);
        if (filters.branchId !== undefined) queryParams.push(filters.branchId);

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
        const account = this.db.prepare('SELECT id, code, name, type, party_type, party_id, branch_id FROM accounts WHERE id = ?').get(filters.accountId) as any;
        if (!account) {
            throw new Error('Account not found');
        }
        if (filters.branchId !== undefined && account.branch_id !== null && account.branch_id !== undefined && Number(account.branch_id) !== Number(filters.branchId)) {
            throw new AppError('BRANCH_ACCESS_DENIED', 403, {
                userBranchId: filters.branchId,
                accountBranchId: account.branch_id
            });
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
            clauses.push(buildEntryDateCondition('je.date', filters.startDate, 'start', params));
        }
        if (filters.endDate) {
            clauses.push(buildEntryDateCondition('je.date', filters.endDate, 'end', params));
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
            const openingParams: any[] = [filters.accountId];
            const trimmedStart = String(filters.startDate).trim();
            const openingDateClause = DATE_ONLY_REGEX.test(trimmedStart)
                ? 'substr(je.date, 1, 10) < ?'
                : 'datetime(je.date) < datetime(?)';
            openingParams.push(trimmedStart);
            const openingClauses = ['je.posted = 1', 'jl.account_id = ?', openingDateClause];
            if (filters.sourceType) {
                openingClauses.push('je.source_type = ?');
                openingParams.push(filters.sourceType);
            }
            if (filters.branchId !== undefined) {
                openingClauses.push('je.branch_id = ?');
                openingParams.push(filters.branchId);
            }

            const openingRow = this.db.prepare(`
                SELECT COALESCE(SUM((${BASE_DEBIT_EXPR}) - (${BASE_CREDIT_EXPR})), 0) as balance
                FROM journal_lines jl
                JOIN journal_entries je ON jl.entry_id = je.id
                WHERE ${openingClauses.join(' AND ')}
            `).get(...openingParams) as { balance: number } | undefined;
            openingBalance = Number(openingRow?.balance || 0);
        }

        const rows = this.db.prepare(`
            SELECT
                je.id as entry_id,
                je.date,
                je.description as entry_description,
                je.source_type,
                je.source_id,
                (${BASE_DEBIT_EXPR}) as base_debit,
                (${BASE_CREDIT_EXPR}) as base_credit,
                jl.debit as original_debit,
                jl.credit as original_credit,
                COALESCE(jl.currency_code, je.currency_code, 'SYP') as currency_code,
                COALESCE(jl.exchange_rate, je.exchange_rate, 1) as exchange_rate,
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
            const baseDebit = Number(row.base_debit || 0);
            const baseCredit = Number(row.base_credit || 0);
            totalDebit += baseDebit;
            totalCredit += baseCredit;
            runningBalance += baseDebit - baseCredit;
            return {
                ...row,
                debit: baseDebit,
                credit: baseCredit,
                base_debit: baseDebit,
                base_credit: baseCredit,
                original_debit: Number(row.original_debit || 0),
                original_credit: Number(row.original_credit || 0),
                exchange_rate: Number(row.exchange_rate || 1),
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
