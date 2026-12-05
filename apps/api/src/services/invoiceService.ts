import { Database as DatabaseType } from 'better-sqlite3';
import crypto from 'crypto';
import { InventoryService } from './inventoryService';
import { AccountingService } from './accountingService';
import { TABLES } from '../db/schema';
import { DocumentService, DocumentStatus, DocumentTypeCode } from './documentService';
import {
    addMoney,
    allocateProportionally,
    compareMoney,
    multiplyMoney,
    percentageOfMoney,
    quantize,
    subtractMoney,
    sumMoney
} from '@dms/shared';
import { normalizePagination, paginationMeta } from '../utils/pagination';
import { OperationIdempotencyService, hashOperationPayload } from './operationIdempotencyService';
import { getOrCreateDatabaseEpoch } from '../db/databaseEpoch';
import { AppError } from '../errors/errorContract';

export interface InvoiceLine {
    product_id: number;
    quantity: number;
    unit_price: number;
    tax_amount?: number;
    discount_amount?: number;
    discount_rate?: number;
    landed_cost_amount?: number;
}

export interface PurchaseInvoiceInput {
    supplier_id: number;
    branch_id: number;
    invoice_number: string;
    date: string;
    lines: InvoiceLine[];
    notes?: string;
    discount_amount?: number;
    landed_cost_amount?: number;
    /** Stable identity of one creation intent; replays return the original document. */
    clientOperationUuid?: string;
}

export interface SalesInvoiceInput {
    customer_id: number;
    branch_id: number;
    /** Ignored when supplied by older clients; sales numbers are server allocated. */
    invoice_number?: string;
    date: string;
    lines: (InvoiceLine & { cost_at_time?: number })[];
    notes?: string;
    discount_amount?: number;
    /** Stable identity of one creation intent; replays return the original document. */
    clientOperationUuid?: string;
}

export type InvoiceOperationType =
    | 'SALES_INVOICE_CREATE'
    | 'SALES_INVOICE_POST'
    | 'PURCHASE_INVOICE_CREATE'
    | 'PURCHASE_INVOICE_POST';

export interface SalesInvoiceListFilters {
    customerId?: number;
    branchId?: number;
    status?: string;
    search?: string;
    page?: number;
    pageSize?: number;
    sortBy?: string;
    sortDir?: 'asc' | 'desc' | string;
}

export interface PurchaseInvoiceListFilters {
    supplierId?: number;
    branchId?: number;
    status?: string;
    search?: string;
    page?: number;
    pageSize?: number;
}

export class InvoiceService {
    private db: DatabaseType;
    private inventoryService: InventoryService;
    private accountingService: AccountingService;
    private documentService: DocumentService;
    private operationIdempotency: OperationIdempotencyService;

    constructor(db: DatabaseType) {
        this.db = db;
        this.inventoryService = new InventoryService(db);
        this.accountingService = new AccountingService(db);
        this.documentService = new DocumentService(db);
        this.operationIdempotency = new OperationIdempotencyService(db);
    }

    private getInstallationId(): string | null {
        const row = this.db.prepare(
            'SELECT installation_id FROM server_identity WHERE singleton_id = 1'
        ).get() as { installation_id?: string } | undefined;
        return row?.installation_id ?? null;
    }

    /**
     * Binds an invoice operation to its installation, database epoch, document type and intent
     * payload. A restored database or a different payload can never replay the stored result.
     */
    private fingerprintInvoiceOperation(operationType: InvoiceOperationType, intent: unknown): string {
        return hashOperationPayload({
            installationId: this.getInstallationId(),
            databaseEpoch: getOrCreateDatabaseEpoch(),
            operationType,
            documentType: operationType.startsWith('SALES') ? 'SALES_INVOICE' : 'PURCHASE_INVOICE',
            intent
        });
    }

    private invoiceCreationIntent(input: PurchaseInvoiceInput | SalesInvoiceInput) {
        const optional = (value: unknown) => value === undefined || value === null ? null : Number(value);
        return {
            partyId: Number('supplier_id' in input ? input.supplier_id : (input as SalesInvoiceInput).customer_id),
            // Sales numbers are server allocated, so a client supplied value is not part of the intent.
            invoiceNumber: 'supplier_id' in input ? String(input.invoice_number) : null,
            date: String(input.date),
            notes: input.notes ?? null,
            discount: optional(input.discount_amount),
            landedCost: optional((input as PurchaseInvoiceInput).landed_cost_amount),
            lines: (input.lines || []).map((line: InvoiceLine & { cost_at_time?: number }) => ({
                productId: Number(line.product_id),
                quantity: Number(line.quantity),
                unitPrice: Number(line.unit_price),
                tax: optional(line.tax_amount),
                discount: optional(line.discount_amount),
                discountRate: optional(line.discount_rate),
                landedCost: optional(line.landed_cost_amount),
                costAtTime: optional(line.cost_at_time)
            }))
        };
    }

    private paymentIntent(data: {
        account_id: number;
        amount: number;
        date: string;
        payment_method: string;
        reference_number?: string;
        notes?: string;
    }) {
        return {
            accountId: Number(data.account_id),
            amount: Number(data.amount),
            date: String(data.date),
            paymentMethod: String(data.payment_method),
            referenceNumber: data.reference_number || null,
            notes: data.notes || null
        };
    }

    private executeInvoiceOperation<T extends object>(
        operationType: string,
        invoice: { branch_id: number } | null,
        userId: number | undefined,
        clientOperationUuid: string | undefined,
        intent: unknown,
        run: () => { resourceId: string; response: T }
    ) {
        if (!invoice) throw new Error('Invoice not found');
        const opScope = { operationType, userId: Number(userId || 0), branchId: Number(invoice.branch_id) };
        return this.operationIdempotency.executeOnce(opScope, clientOperationUuid, intent, operationType, run);
    }

    private requirePositiveAmount(value: number, fieldName: string): number {
        if (!Number.isFinite(value) || value <= 0) {
            throw new Error(`${fieldName} must be greater than zero`);
        }
        return value;
    }

    private requireNonNegativeAmount(value: number, fieldName: string): number {
        if (!Number.isFinite(value) || value < 0) {
            throw new Error(`${fieldName} cannot be negative`);
        }
        return value;
    }

    private moneyValue(value: number | string): number {
        return Number(quantize(String(value)));
    }

    private moneyTotal(values: Array<number | string>): number {
        return Number(sumMoney(values.map(value => String(value))));
    }

    private toDocumentDate(value: string): Date {
        const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(value || ''));
        if (!match) throw new Error('Document date is invalid');
        return new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]), 12, 0, 0);
    }

    private getOrAllocateInvoiceDocumentNumber(
        documentTypeCode: Extract<DocumentTypeCode, 'PURCHASE_INVOICE' | 'SALES_INVOICE'>,
        sourceId: string,
        branchId: number,
        date: string
    ): string {
        const existing = this.documentService.getDocument(documentTypeCode, sourceId) as { document_number?: string | null } | undefined;
        return existing?.document_number
            || this.documentService.allocateDocumentNumber(documentTypeCode, branchId, this.toDocumentDate(date));
    }

    private calculateLineNet(line: InvoiceLine) {
        const quantity = this.requirePositiveAmount(Number(line.quantity), 'quantity');
        const unitPrice = this.requireNonNegativeAmount(Number(line.unit_price), 'unit_price');
        const gross = Number(multiplyMoney(String(quantity), String(unitPrice)));
        const discountRate = this.requireNonNegativeAmount(Number(line.discount_rate || 0), 'discount_rate');
        if (discountRate > 100) throw new Error('discount_rate cannot exceed 100');
        const discountAmount = line.discount_amount !== undefined
            ? Number(quantize(String(this.requireNonNegativeAmount(Number(line.discount_amount), 'discount_amount'))))
            : Number(percentageOfMoney(String(gross), String(discountRate)));
        if (compareMoney(String(discountAmount), String(gross)) > 0) throw new Error('Line discount cannot exceed line gross amount');
        const taxAmount = Number(quantize(String(this.requireNonNegativeAmount(Number(line.tax_amount || 0), 'tax_amount'))));
        const landedCostAmount = Number(quantize(String(this.requireNonNegativeAmount(Number(line.landed_cost_amount || 0), 'landed_cost_amount'))));
        return {
            quantity,
            unitPrice,
            gross,
            discountRate,
            discountAmount,
            net: Number(subtractMoney(String(gross), String(discountAmount))),
            taxAmount,
            landedCostAmount
        };
    }

    private assertNoPartyDuplicate(tableName: 'customers' | 'suppliers', data: { name: string; phone?: string; tax_number?: string }) {
        const name = String(data.name || '').trim();
        if (!name) throw new Error('Name is required');
        const checks: Array<{ field: string; value?: string }> = [
            { field: 'tax_number', value: data.tax_number },
            { field: 'phone', value: data.phone },
            // Customers with different phone numbers may share a full name.
            { field: 'name', value: tableName === 'customers' && data.phone?.trim() ? undefined : name }
        ];
        for (const check of checks) {
            const value = String(check.value || '').trim();
            if (!value) continue;
            const existing = this.db.prepare(`SELECT id FROM ${tableName} WHERE ${check.field} = ? LIMIT 1`).get(value);
            if (existing) {
                throw new Error(`${tableName.slice(0, -1)} already exists with the same ${check.field}`);
            }
        }
    }

    private syncInvoiceDocument(input: {
        documentTypeCode: Extract<DocumentTypeCode, 'PURCHASE_INVOICE' | 'SALES_INVOICE'>;
        sourceTable: 'purchase_invoices' | 'sales_invoices';
        id: string;
        invoiceNumber: string;
        documentNumber?: string;
        status: DocumentStatus;
        branchId: number;
        totalBeforeDiscount?: number;
        totalAmount: number;
        taxAmount?: number;
        discountAmount?: number;
        currencyCode?: string | null;
        exchangeRate?: number | null;
        journalEntryId?: string | null;
        postedBy?: number | null;
        postedAt?: string | null;
        reversedBy?: number | null;
        reversedAt?: string | null;
        reversalReason?: string | null;
        createdBy?: number | null;
    }): void {
        const taxAmount = Number(quantize(String(input.taxAmount || 0)));
        const discountAmount = Number(quantize(String(input.discountAmount || 0)));
        this.documentService.upsertDocument({
            documentTypeCode: input.documentTypeCode,
            sourceTable: input.sourceTable,
            sourceId: input.id,
            documentNumber: input.documentNumber || input.invoiceNumber,
            status: input.status,
            branchId: input.branchId,
            currencyCode: input.currencyCode || 'SYP',
            exchangeRate: input.exchangeRate || 1,
            totalBeforeDiscount: input.totalBeforeDiscount ?? Number(addMoney(String(input.totalAmount || 0), String(discountAmount))),
            discountAmount,
            taxAmount,
            totalAmount: Number(addMoney(String(input.totalAmount || 0), String(taxAmount))),
            journalEntryId: input.journalEntryId ?? null,
            postedBy: input.postedBy ?? null,
            postedAt: input.postedAt ?? null,
            reversedBy: input.reversedBy ?? null,
            reversedAt: input.reversedAt ?? null,
            reversalReason: input.reversalReason ?? null,
            createdBy: input.createdBy ?? null
        });
    }

    private syncPaymentDocument(input: {
        documentTypeCode: Extract<DocumentTypeCode, 'CUSTOMER_RECEIPT' | 'SUPPLIER_PAYMENT'>;
        sourceTable: 'customer_receipts' | 'supplier_payments';
        id: string;
        branchId: number;
        amount: number;
        journalEntryId: string;
        documentNumber: string;
        createdBy?: number | null;
    }): void {
        this.documentService.upsertDocument({
            documentTypeCode: input.documentTypeCode,
            sourceTable: input.sourceTable,
            sourceId: input.id,
            documentNumber: input.documentNumber,
            status: 'POSTED',
            branchId: input.branchId,
            currencyCode: 'SYP',
            exchangeRate: 1,
            totalBeforeDiscount: input.amount,
            totalAmount: input.amount,
            journalEntryId: input.journalEntryId,
            postedBy: input.createdBy ?? null,
            postedAt: new Date().toISOString(),
            createdBy: input.createdBy ?? null
        });
    }

    private calculateStoredLineDiscountTotal(lines: Array<{ discount_amount?: number | null }> = []): number {
        return Number(sumMoney(lines.map(line => String(line.discount_amount || 0))));
    }

    private allocateLandedCosts(
        lineAmounts: Array<{ net: number; landedCostAmount: number }>,
        totalLandedCost: number
    ): number[] {
        if (totalLandedCost <= 0) {
            return lineAmounts.map(() => 0);
        }

        const explicitTotal = Number(sumMoney(lineAmounts.map(line => String(line.landedCostAmount || 0))));
        if (explicitTotal > 0 && compareMoney(String(explicitTotal), String(totalLandedCost)) === 0) {
            return lineAmounts.map(line => Number(quantize(String(line.landedCostAmount || 0))));
        }

        const basisTotal = Number(sumMoney(lineAmounts.map(line => String(line.net || 0))));
        return this.allocateByLineNet(lineAmounts, totalLandedCost, basisTotal);
    }

    private allocateByLineNet(
        lineAmounts: Array<{ net: number }>,
        totalAmount: number,
        basisTotal = lineAmounts.reduce((sum, line) => sum + Number(line.net || 0), 0)
    ): number[] {
        if (totalAmount <= 0) {
            return lineAmounts.map(() => 0);
        }
        if (basisTotal <= 0) {
            return allocateProportionally(String(totalAmount), lineAmounts.map(() => '1')).map(Number);
        }
        return allocateProportionally(
            String(totalAmount),
            lineAmounts.map(line => String(line.net || 0))
        ).map(Number);
    }

    // --- Suppliers ---

    createSupplier(data: {
        name: string; 
        phone?: string; 
        email?: string; 
        address?: string; 
        tax_number?: string;
        currency_code?: string;
        payment_terms_days?: number;
        opening_balance?: number;
    }, context: { branchId?: number | null; userId?: number | null; date?: string } = {}) {
        const openingBalance = Number(data.opening_balance || 0);
        if (!Number.isFinite(openingBalance)) throw new Error('الرصيد الافتتاحي غير صحيح.');
        this.assertNoPartyDuplicate('suppliers', data);
        return this.db.transaction(() => {
            const stmt = this.db.prepare(`
                INSERT INTO suppliers (name, phone, email, address, tax_number, currency_code, payment_terms_days, opening_balance)
                VALUES (@name, @phone, @email, @address, @tax_number, @currency_code, @payment_terms_days, @opening_balance)
            `);
            const info = stmt.run({
                name: data.name,
                phone: data.phone ?? null,
                email: data.email ?? null,
                address: data.address ?? null,
                tax_number: data.tax_number ?? null,
                currency_code: data.currency_code || 'SYP',
                payment_terms_days: data.payment_terms_days || 0,
                opening_balance: 0
            });
            const supplierId = info.lastInsertRowid;

            // Generate Accounting Accounts
            const apControl = this.getAccountBySystemRole('AP_CONTROL');
            const advControl = this.db.prepare("SELECT id FROM accounts WHERE code = '1160'").get() as { id: number } | undefined;

            if (!apControl || !advControl) {
                throw new Error('Accounting control accounts (AP_CONTROL or 1160) not found');
            }

            // AP Account
            const lastAp = this.db.prepare("SELECT code FROM accounts WHERE parent_id = ? AND code LIKE '2110.%' ORDER BY code DESC LIMIT 1").get(apControl.id) as { code: string } | undefined;
            let nextApCode = '2110.0001';
            if (lastAp) {
                const parts = lastAp.code.split('.');
                if (parts.length > 1) {
                    const num = parseInt(parts[1]) + 1;
                    nextApCode = `2110.${num.toString().padStart(4, '0')}`;
                }
            }

            const apId = this.db.prepare(`
                INSERT INTO accounts (code, name, type, parent_id, party_type, party_id, is_system)
                VALUES (?, ?, 'LIABILITY', ?, 'SUPPLIER', ?, 1)
            `).run(nextApCode, `ذمم دائنة - ${data.name}`, apControl.id, supplierId).lastInsertRowid;

            // Advances Account
            const lastAdv = this.db.prepare("SELECT code FROM accounts WHERE parent_id = ? AND code LIKE '1160.%' ORDER BY code DESC LIMIT 1").get(advControl.id) as { code: string } | undefined;
            let nextAdvCode = '1160.0001';
            if (lastAdv) {
                const parts = lastAdv.code.split('.');
                if (parts.length > 1) {
                    const num = parseInt(parts[1]) + 1;
                    nextAdvCode = `1160.${num.toString().padStart(4, '0')}`;
                }
            }

            const advId = this.db.prepare(`
                INSERT INTO accounts (code, name, type, parent_id, party_type, party_id, is_system)
                VALUES (?, ?, 'ASSET', ?, 'SUPPLIER', ?, 1)
            `).run(nextAdvCode, `دفعات مقدمة للمورد - ${data.name}`, advControl.id, supplierId).lastInsertRowid;

            // Update supplier with account IDs
            this.db.prepare('UPDATE suppliers SET payable_account_id = ?, advance_account_id = ? WHERE id = ?')
                .run(apId, advId, supplierId);

            let openingJournalEntryId: string | null = null;
            if (Math.abs(openingBalance) > 0.001) {
                const openingEntry = this.accountingService.createOpeningBalanceEntry({
                    date: context.date || new Date().toISOString(),
                    description: `رصيد افتتاحي للمورد: ${data.name}`,
                    branchId: context.branchId ?? this.getDefaultBranchId(),
                    createdBy: context.userId ?? null,
                    sourceId: `SUPPLIER-${supplierId}`,
                    lines: [{
                        account_id: Number(openingBalance > 0 ? apId : advId),
                        debit: openingBalance < 0 ? Math.abs(openingBalance) : 0,
                        credit: openingBalance > 0 ? openingBalance : 0,
                        description: `رصيد افتتاحي للمورد ${data.name}`
                    }]
                }) as any;
                openingJournalEntryId = openingEntry?.id || null;
            }

            return { 
                ...data, 
                id: supplierId,
                payable_account_id: apId,
                advance_account_id: advId,
                payable_account_code: nextApCode,
                advance_account_code: nextAdvCode,
                opening_balance: openingBalance,
                opening_journal_entry_id: openingJournalEntryId
            };
        })();
    }

    updateSupplier(id: number, data: {
        name?: string;
        phone?: string;
        email?: string;
        address?: string;
        tax_number?: string;
        is_active?: number;
        currency_code?: string;
        payment_terms_days?: number;
    }) {
        const sets: string[] = [];
        const params: any = { id };
        const allowedFields = ['name', 'phone', 'email', 'address', 'tax_number', 'is_active', 'currency_code', 'payment_terms_days'];
        Object.entries(data).filter(([key]) => allowedFields.includes(key)).forEach(([key, value]) => {
            if (value !== undefined) {
                sets.push(`${key} = @${key}`);
                params[key] = value;
            }
        });

        if (sets.length === 0) return;

        this.db.prepare(`
            UPDATE suppliers SET ${sets.join(', ')} WHERE id = @id
        `).run(params);

        // If name updated, update account names too
        if (data.name) {
            this.db.prepare(`
                UPDATE accounts SET name = ? WHERE party_type = 'SUPPLIER' AND party_id = ? AND code LIKE '2110.%'
            `).run(`ذمم دائنة - ${data.name}`, id);
            this.db.prepare(`
                UPDATE accounts SET name = ? WHERE party_type = 'SUPPLIER' AND party_id = ? AND code LIKE '1160.%'
            `).run(`دفعات مقدمة - ${data.name}`, id);
        }
    }

    listSuppliers(filters: { search?: string; pageSize?: number } = {}) {
        const search = String(filters.search || '').trim();
        const pageSize = Math.min(Math.max(Number(filters.pageSize || 100), 1), 200);
        const where = search ? 'WHERE s.name LIKE ? OR COALESCE(s.phone, \'\') LIKE ?' : '';
        const params: Array<string | number> = search
            ? [`%${search}%`, `%${search}%`, pageSize]
            : [pageSize];
        return this.db.prepare(`
            SELECT s.*, a.code as payable_account_code, a.name as payable_account_name,
                   COALESCE((
                       SELECT SUM(jl.credit - jl.debit)
                       FROM journal_lines jl
                       JOIN journal_entries je ON je.id = jl.entry_id
                       WHERE jl.account_id = s.payable_account_id AND je.posted = 1
                   ), 0) AS current_balance,
                   (SELECT COUNT(*) FROM purchase_invoices pi WHERE pi.supplier_id = s.id AND pi.status = 'POSTED') AS posted_invoice_count,
                   (SELECT COUNT(*) FROM supplier_payments sp WHERE sp.supplier_id = s.id) AS payment_count
            FROM suppliers s
            LEFT JOIN accounts a ON s.payable_account_id = a.id
            ${where}
            ORDER BY s.name ASC
            LIMIT ?
        `).all(...params);
    }

    getSupplier(id: number) {
        return this.db.prepare(`
            SELECT s.*, a.code as payable_account_code, a.name as payable_account_name 
            FROM suppliers s
            LEFT JOIN accounts a ON s.payable_account_id = a.id
            WHERE s.id = ?
        `).get(id) as any;
    }

    listSupplierPaymentAccounts() {
        return this.db.prepare(`
            SELECT id, code, name, type, is_control, is_active, branch_id
            FROM accounts
            WHERE type = 'ASSET'
              AND is_active = 1
              AND COALESCE(is_control, 0) = 0
              AND (
                  code IN ('1010', '1020')
                  OR code LIKE '1010.%'
                  OR code LIKE '1020.%'
                  OR parent_id IN (SELECT id FROM accounts WHERE code IN ('1010', '1020'))
              )
            ORDER BY code ASC
        `).all();
    }

    listCustomerPaymentAccounts() {
        return this.listSupplierPaymentAccounts();
    }

    recordSupplierPayment(data: {
        supplier_id: number;
        branch_id: number;
        account_id: number; // Source (Cash/Bank)
        amount: number;
        date: string;
        payment_method: string;
        reference_number?: string;
        notes?: string;
        clientOperationUuid?: string;
    }, userId?: number) {
        const opScope = { operationType: 'SUPPLIER_PAYMENT', userId: Number(userId || 0), branchId: Number(data.branch_id) };
        const intent = { supplierId: Number(data.supplier_id), ...this.paymentIntent(data) };
        return this.operationIdempotency.executeOnce(opScope, data.clientOperationUuid, intent, 'SUPPLIER_PAYMENT', () => {
            const response = this.createSupplierPayment(data, userId);
            return { resourceId: response.payment_id, response };
        });
    }

    private createSupplierPayment(data: {
        supplier_id: number;
        branch_id: number;
        account_id: number;
        amount: number;
        date: string;
        payment_method: string;
        reference_number?: string;
        notes?: string;
    }, userId?: number) {
        return this.db.transaction(() => {
            const amount = this.requirePositiveAmount(Number(data.amount), 'amount');
            const supplier = this.db.prepare('SELECT name, payable_account_id FROM suppliers WHERE id = ?').get(data.supplier_id) as { name: string, payable_account_id: number } | undefined;
            if (!supplier) throw new Error('Supplier not found');
            if (!supplier.payable_account_id) throw new Error('Supplier does not have a linked payable account');
            const allowedPaymentAccount = this.listSupplierPaymentAccounts().some((account: any) => account.id === data.account_id);
            if (!allowedPaymentAccount) throw new Error('Supplier payments must use an active cash or bank account');

            const paymentId = crypto.randomUUID();
            const documentNumber = this.documentService.allocateDocumentNumber(
                'SUPPLIER_PAYMENT',
                data.branch_id,
                this.toDocumentDate(data.date)
            );

            // 1. Create Journal Entry
            const journal = this.accountingService.createJournalEntry({
                date: data.date,
                description: `دفعة إلى المورد: ${supplier.name} (${data.payment_method})${data.reference_number ? ` - المرجع: ${data.reference_number}` : ''}`,
                source_type: 'SUPPLIER_PAYMENT',
                source_id: paymentId,
                branch_id: data.branch_id,
                lines: [
                    {
                        account_id: supplier.payable_account_id,
                        debit: amount,
                        credit: 0,
                        description: `سداد للمورد ${supplier.name}`
                    },
                    {
                        account_id: data.account_id,
                        debit: 0,
                        credit: amount,
                        description: `سداد للمورد ${supplier.name}`
                    }
                ]
            });

            this.accountingService.postEntry(journal.id!, userId);

            // 2. Insert Payment Record
            this.db.prepare(`
                INSERT INTO supplier_payments (id, supplier_id, branch_id, account_id, amount, date, reference_number, payment_method, notes, journal_entry_id, created_by)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            `).run(
                paymentId,
                data.supplier_id,
                data.branch_id,
                data.account_id,
                amount,
                data.date,
                data.reference_number || null,
                data.payment_method,
                data.notes || null,
                journal.id,
                userId ?? null
            );

            this.syncPaymentDocument({
                documentTypeCode: 'SUPPLIER_PAYMENT',
                sourceTable: 'supplier_payments',
                id: paymentId,
                branchId: data.branch_id,
                amount,
                journalEntryId: journal.id!,
                documentNumber,
                createdBy: userId ?? null
            });

            return { success: true, payment_id: paymentId, document_number: documentNumber, journal_entry_id: journal.id };
        })();
    }

    listCustomers(filters: { search?: string; pageSize?: number; activeOnly?: boolean } = {}) {
        const search = String(filters.search || '').trim();
        const pageSize = Math.min(Math.max(Number(filters.pageSize || 100), 1), 200);
        const conditions: string[] = [];
        const params: Array<string | number> = [];
        if (filters.activeOnly) conditions.push('COALESCE(c.is_active, 1) = 1');
        if (search) {
            const pattern = `%${search.replace(/[!%_]/g, character => `!${character}`)}%`;
            conditions.push("(c.name LIKE ? ESCAPE '!' OR COALESCE(c.phone, '') LIKE ? ESCAPE '!')");
            params.push(pattern, pattern);
        }
        const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
        return this.db.prepare(`
            SELECT c.*, a.code as receivable_account_code, a.name as receivable_account_name 
            FROM customers c
            LEFT JOIN accounts a ON c.receivable_account_id = a.id
            ${where}
            ORDER BY c.name COLLATE NOCASE ASC, c.phone ASC, c.id ASC
            LIMIT ?
        `).all(...params, pageSize);
    }

    getCustomer(id: number) {
        return this.db.prepare(`
            SELECT c.*, a.code as receivable_account_code, a.name as receivable_account_name 
            FROM customers c
            LEFT JOIN accounts a ON c.receivable_account_id = a.id
            WHERE c.id = ?
        `).get(id) as any;
    }

    createCustomer(data: {
        name: string; 
        phone?: string; 
        email?: string; 
        address?: string; 
        tax_number?: string;
        currency_code?: string;
        opening_balance?: number;
    }, context: { branchId?: number | null; userId?: number | null; date?: string } = {}) {
        const openingBalance = Number(data.opening_balance || 0);
        if (!Number.isFinite(openingBalance)) throw new Error('الرصيد الافتتاحي غير صحيح.');
        return this.db.transaction(() => {
            this.assertNoPartyDuplicate('customers', data);
            const stmt = this.db.prepare(`
                INSERT INTO customers (name, phone, email, address, tax_number, currency_code, opening_balance)
                VALUES (@name, @phone, @email, @address, @tax_number, @currency_code, @opening_balance)
            `);
            const info = stmt.run({
                name: data.name,
                phone: data.phone ?? null,
                email: data.email ?? null,
                address: data.address ?? null,
                tax_number: data.tax_number ?? null,
                currency_code: data.currency_code || 'SYP',
                opening_balance: 0
            });
            const customerId = info.lastInsertRowid;

            // Generate Accounting Accounts
            const arControl = this.getAccountBySystemRole('AR_CONTROL');
            const advControl = this.db.prepare("SELECT id FROM accounts WHERE code = '2130'").get() as { id: number } | undefined;

            if (!arControl || !advControl) {
                throw new Error('Accounting control accounts (AR_CONTROL or 2130) not found');
            }

            // AR Account
            const lastAr = this.db.prepare("SELECT code FROM accounts WHERE parent_id = ? AND code LIKE '1110.%' ORDER BY code DESC LIMIT 1").get(arControl.id) as { code: string } | undefined;
            let nextArCode = '1110.0001';
            if (lastAr) {
                const parts = lastAr.code.split('.');
                if (parts.length > 1) {
                    const num = parseInt(parts[1]) + 1;
                    nextArCode = `1110.${num.toString().padStart(4, '0')}`;
                }
            }

            const arId = this.db.prepare(`
                INSERT INTO accounts (code, name, type, parent_id, party_type, party_id, is_system)
                VALUES (?, ?, 'ASSET', ?, 'CUSTOMER', ?, 1)
            `).run(nextArCode, `ذمم مدينة - ${data.name}`, arControl.id, customerId).lastInsertRowid;

            // Advances Account
            const lastAdv = this.db.prepare("SELECT code FROM accounts WHERE parent_id = ? AND code LIKE '2130.%' ORDER BY code DESC LIMIT 1").get(advControl.id) as { code: string } | undefined;
            let nextAdvCode = '2130.0001';
            if (lastAdv) {
                const parts = lastAdv.code.split('.');
                if (parts.length > 1) {
                    const num = parseInt(parts[1]) + 1;
                    nextAdvCode = `2130.${num.toString().padStart(4, '0')}`;
                }
            }

            const advId = this.db.prepare(`
                INSERT INTO accounts (code, name, type, parent_id, party_type, party_id, is_system)
                VALUES (?, ?, 'LIABILITY', ?, 'CUSTOMER', ?, 1)
            `).run(nextAdvCode, `دفعات مقدمة من الزبون - ${data.name}`, advControl.id, customerId).lastInsertRowid;

            this.db.prepare('UPDATE customers SET receivable_account_id = ?, advance_account_id = ? WHERE id = ?')
                .run(arId, advId, customerId);

            let openingJournalEntryId: string | null = null;
            if (Math.abs(openingBalance) > 0.001) {
                const openingEntry = this.accountingService.createOpeningBalanceEntry({
                    date: context.date || new Date().toISOString(),
                    description: `رصيد افتتاحي للزبون: ${data.name}`,
                    branchId: context.branchId ?? this.getDefaultBranchId(),
                    createdBy: context.userId ?? null,
                    sourceId: `CUSTOMER-${customerId}`,
                    lines: [{
                        account_id: Number(openingBalance > 0 ? arId : advId),
                        debit: openingBalance > 0 ? openingBalance : 0,
                        credit: openingBalance < 0 ? Math.abs(openingBalance) : 0,
                        description: `رصيد افتتاحي للزبون ${data.name}`
                    }]
                }) as any;
                openingJournalEntryId = openingEntry?.id || null;
            }

            return {
                id: customerId,
                receivable_account_id: arId,
                advance_account_id: advId,
                opening_balance: openingBalance,
                opening_journal_entry_id: openingJournalEntryId
            };
        })();
    }

    updateCustomer(id: number, data: any) {
        const sets: string[] = [];
        const params: any = { id };
        const allowedFields = ['name', 'phone', 'email', 'address', 'tax_number', 'is_active', 'currency_code'];
        Object.entries(data).filter(([key]) => allowedFields.includes(key)).forEach(([key, value]) => {
            if (value !== undefined) {
                sets.push(`${key} = @${key}`);
                params[key] = value;
            }
        });

        if (sets.length === 0) return;

        this.db.prepare(`UPDATE customers SET ${sets.join(', ')} WHERE id = @id`).run(params);

        if (data.name) {
            this.db.prepare(`UPDATE accounts SET name = ? WHERE party_type = 'CUSTOMER' AND party_id = ? AND code LIKE '1110.%'`).run(`ذمم مدينة - ${data.name}`, id);
            this.db.prepare(`UPDATE accounts SET name = ? WHERE party_type = 'CUSTOMER' AND party_id = ? AND code LIKE '2130.%'`).run(`دفعات مقدمة من الزبون - ${data.name}`, id);
        }
    }

    recordCustomerReceipt(data: {
        customer_id: number;
        branch_id: number;
        account_id: number; // Destination (Cash/Bank)
        amount: number;
        date: string;
        payment_method: string;
        reference_number?: string;
        notes?: string;
        clientOperationUuid?: string;
    }, userId?: number) {
        const opScope = { operationType: 'CUSTOMER_RECEIPT', userId: Number(userId || 0), branchId: Number(data.branch_id) };
        const intent = { customerId: Number(data.customer_id), ...this.paymentIntent(data) };
        return this.operationIdempotency.executeOnce(opScope, data.clientOperationUuid, intent, 'CUSTOMER_RECEIPT', () => {
            const response = this.createCustomerReceipt(data, userId);
            return { resourceId: response.receipt_id, response };
        });
    }

    private createCustomerReceipt(data: {
        customer_id: number;
        branch_id: number;
        account_id: number;
        amount: number;
        date: string;
        payment_method: string;
        reference_number?: string;
        notes?: string;
    }, userId?: number) {
        return this.db.transaction(() => {
            const customer = this.db.prepare('SELECT name, receivable_account_id FROM customers WHERE id = ?').get(data.customer_id) as { name: string, receivable_account_id: number } | undefined;
            if (!customer) throw new Error('Customer not found');
            if (!customer.receivable_account_id) throw new Error('Customer does not have a linked receivable account');

            const receiptId = crypto.randomUUID();
            const documentNumber = this.documentService.allocateDocumentNumber(
                'CUSTOMER_RECEIPT',
                data.branch_id,
                this.toDocumentDate(data.date)
            );

            const journal = this.accountingService.createJournalEntry({
                date: data.date,
                description: `Receipt from Customer: ${customer.name} (${data.payment_method})${data.reference_number ? ` Ref: ${data.reference_number}` : ''}`,
                source_type: 'CUSTOMER_RECEIPT',
                source_id: receiptId,
                branch_id: data.branch_id,
                lines: [
                    {
                        account_id: data.account_id,
                        debit: data.amount,
                        credit: 0,
                        description: `Receipt from ${customer.name}`
                    },
                    {
                        account_id: customer.receivable_account_id,
                        debit: 0,
                        credit: data.amount,
                        description: `Receipt from ${customer.name}`
                    }
                ]
            });

            this.accountingService.postEntry(journal.id!, userId);

            this.db.prepare(`
                INSERT INTO customer_receipts (id, customer_id, branch_id, account_id, amount, date, reference_number, payment_method, notes, journal_entry_id, created_by)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            `).run(
                receiptId,
                data.customer_id,
                data.branch_id,
                data.account_id,
                data.amount,
                data.date,
                data.reference_number || null,
                data.payment_method,
                data.notes || null,
                journal.id,
                userId ?? null
            );

            this.syncPaymentDocument({
                documentTypeCode: 'CUSTOMER_RECEIPT',
                sourceTable: 'customer_receipts',
                id: receiptId,
                branchId: data.branch_id,
                amount: data.amount,
                journalEntryId: journal.id!,
                documentNumber,
                createdBy: userId ?? null
            });

            return { success: true, receipt_id: receiptId, document_number: documentNumber, journal_entry_id: journal.id };
        })();
    }

    // --- Purchase Invoices ---

    createPurchaseInvoice(input: PurchaseInvoiceInput, userId: number) {
        return this.db.transaction(() => {
            const opScope = { operationType: 'PURCHASE_INVOICE_CREATE' as const, userId, branchId: Number(input.branch_id) };
            const payloadHash = this.fingerprintInvoiceOperation(opScope.operationType, this.invoiceCreationIntent(input));
            // Replay is resolved before rules that may have changed since the original execution.
            const replay = this.operationIdempotency.lookup<{ id: string }>(opScope, input.clientOperationUuid, payloadHash);
            if (replay.hit) {
                const original = this.getPurchaseInvoice(replay.resourceId);
                if (!original) throw new AppError('OPERATION_UNCERTAIN', 409, { operationType: opScope.operationType });
                return { ...original, replayed: true };
            }

            this.validatePurchaseInvoiceReferences(input);
            // Check for unique invoice number per supplier
            const existing = this.db.prepare('SELECT id FROM purchase_invoices WHERE supplier_id = ? AND invoice_number = ?').get(input.supplier_id, input.invoice_number);
            if (existing) throw new Error(`Invoice number ${input.invoice_number} already exists for this supplier`);

            const id = crypto.randomUUID();
            const internalDocumentNumber = this.documentService.allocateDocumentNumber(
                'PURCHASE_INVOICE',
                input.branch_id,
                this.toDocumentDate(input.date)
            );
            if (!input.lines || input.lines.length === 0) throw new Error('Invoice must have at least one line');
            const lineAmounts = input.lines.map(line => this.calculateLineNet(line));
            const lineGrossTotal = this.moneyTotal(lineAmounts.map(line => line.gross));
            const lineDiscountTotal = this.moneyTotal(lineAmounts.map(line => line.discountAmount));
            const lineNetTotal = this.moneyTotal(lineAmounts.map(line => line.net));
            const invoiceDiscount = this.moneyValue(this.requireNonNegativeAmount(Number(input.discount_amount || 0), 'discount_amount'));
            if (compareMoney(String(invoiceDiscount), String(lineNetTotal)) > 0) throw new Error('Invoice discount cannot exceed invoice subtotal');
            const totalAmount = Number(subtractMoney(String(lineNetTotal), String(invoiceDiscount)));
            const totalTax = this.moneyTotal(lineAmounts.map(line => line.taxAmount));
            const landedCostAmount = this.moneyValue(this.requireNonNegativeAmount(
                Number(input.landed_cost_amount ?? this.moneyTotal(lineAmounts.map(line => line.landedCostAmount))),
                'landed_cost_amount'
            ));
            const landedCostAllocations = this.allocateLandedCosts(lineAmounts, landedCostAmount);
            const invoiceDiscountAllocations = this.allocateByLineNet(lineAmounts, invoiceDiscount);

            this.db.prepare(`
                INSERT INTO purchase_invoices (
                    id, supplier_id, branch_id, invoice_number, date, status,
                    total_amount, tax_amount, discount_amount, landed_cost_amount, notes, created_by
                )
                VALUES (
                    @id, @supplier_id, @branch_id, @invoice_number, @date, 'DRAFT',
                    @total_amount, @tax_amount, @discount_amount, @landed_cost_amount, @notes, @created_by
                )
            `).run({
                id,
                ...input,
                total_amount: totalAmount,
                tax_amount: totalTax,
                discount_amount: invoiceDiscount,
                landed_cost_amount: landedCostAmount,
                notes: input.notes ?? null,
                created_by: userId
            });

            const lineStmt = this.db.prepare(`
                INSERT INTO purchase_invoice_lines (
                    invoice_id, product_id, quantity, unit_price, total_price, tax_amount,
                    discount_amount, discount_rate, landed_cost_amount
                )
                VALUES (
                    @invoice_id, @product_id, @quantity, @unit_price, @total_price, @tax_amount,
                    @discount_amount, @discount_rate, @landed_cost_amount
                )
            `);

            for (const [index, line] of input.lines.entries()) {
                const amounts = lineAmounts[index];
                lineStmt.run({
                    invoice_id: id,
                    product_id: line.product_id,
                    quantity: amounts.quantity,
                    unit_price: amounts.unitPrice,
                    total_price: Number(subtractMoney(String(amounts.net), String(invoiceDiscountAllocations[index]))),
                    tax_amount: amounts.taxAmount,
                    discount_amount: amounts.discountAmount,
                    discount_rate: amounts.discountRate,
                    landed_cost_amount: landedCostAllocations[index]
                });
            }

            this.syncInvoiceDocument({
                documentTypeCode: 'PURCHASE_INVOICE',
                sourceTable: 'purchase_invoices',
                id,
                invoiceNumber: input.invoice_number,
                documentNumber: internalDocumentNumber,
                status: 'DRAFT',
                branchId: input.branch_id,
                totalBeforeDiscount: lineGrossTotal,
                totalAmount,
                taxAmount: totalTax,
                discountAmount: Number(addMoney(String(lineDiscountTotal), String(invoiceDiscount))),
                createdBy: userId
            });

            const created = this.getPurchaseInvoice(id)!;
            this.operationIdempotency.save(
                opScope, input.clientOperationUuid, payloadHash, 'PURCHASE_INVOICE', id,
                { id, status: created.status, invoice_number: created.invoice_number }
            );
            return created;
        })();
    }

    updatePurchaseInvoice(id: string, input: PurchaseInvoiceInput) {
        return this.db.transaction(() => {
            const current = this.getPurchaseInvoice(id);
            if (!current) throw new Error('Invoice not found');
            if (current.status !== 'DRAFT') throw new Error('Only draft invoices can be updated');
            this.validatePurchaseInvoiceReferences(input);
            const internalDocumentNumber = this.getOrAllocateInvoiceDocumentNumber(
                'PURCHASE_INVOICE',
                id,
                input.branch_id,
                input.date
            );

            const duplicate = this.db.prepare(`
                SELECT id FROM purchase_invoices
                WHERE supplier_id = ? AND invoice_number = ? AND id <> ?
            `).get(input.supplier_id, input.invoice_number, id);
            if (duplicate) throw new Error(`Invoice number ${input.invoice_number} already exists for this supplier`);

            if (!input.lines || input.lines.length === 0) throw new Error('Invoice must have at least one line');
            const lineAmounts = input.lines.map(line => this.calculateLineNet(line));
            const lineGrossTotal = this.moneyTotal(lineAmounts.map(line => line.gross));
            const lineDiscountTotal = this.moneyTotal(lineAmounts.map(line => line.discountAmount));
            const lineNetTotal = this.moneyTotal(lineAmounts.map(line => line.net));
            const invoiceDiscount = this.moneyValue(this.requireNonNegativeAmount(Number(input.discount_amount || 0), 'discount_amount'));
            if (compareMoney(String(invoiceDiscount), String(lineNetTotal)) > 0) throw new Error('Invoice discount cannot exceed invoice subtotal');
            const totalAmount = Number(subtractMoney(String(lineNetTotal), String(invoiceDiscount)));
            const totalTax = this.moneyTotal(lineAmounts.map(line => line.taxAmount));
            const landedCostAmount = this.moneyValue(this.requireNonNegativeAmount(
                Number(input.landed_cost_amount ?? this.moneyTotal(lineAmounts.map(line => line.landedCostAmount))),
                'landed_cost_amount'
            ));
            const landedCostAllocations = this.allocateLandedCosts(lineAmounts, landedCostAmount);
            const invoiceDiscountAllocations = this.allocateByLineNet(lineAmounts, invoiceDiscount);

            this.db.prepare(`
                UPDATE purchase_invoices 
                SET supplier_id = @supplier_id, branch_id = @branch_id, invoice_number = @invoice_number, 
                    date = @date, total_amount = @total_amount, tax_amount = @total_tax,
                    discount_amount = @discount_amount, landed_cost_amount = @landed_cost_amount, notes = @notes
                WHERE id = @id
            `).run({
                id,
                ...input,
                total_amount: totalAmount,
                total_tax: totalTax,
                discount_amount: invoiceDiscount,
                landed_cost_amount: landedCostAmount,
                notes: input.notes ?? null
            });

            this.db.prepare('DELETE FROM purchase_invoice_lines WHERE invoice_id = ?').run(id);

            const lineStmt = this.db.prepare(`
                INSERT INTO purchase_invoice_lines (
                    invoice_id, product_id, quantity, unit_price, total_price, tax_amount,
                    discount_amount, discount_rate, landed_cost_amount
                )
                VALUES (
                    @invoice_id, @product_id, @quantity, @unit_price, @total_price, @tax_amount,
                    @discount_amount, @discount_rate, @landed_cost_amount
                )
            `);

            for (const [index, line] of input.lines.entries()) {
                const amounts = lineAmounts[index];
                lineStmt.run({
                    invoice_id: id,
                    product_id: line.product_id,
                    quantity: amounts.quantity,
                    unit_price: amounts.unitPrice,
                    total_price: Number(subtractMoney(String(amounts.net), String(invoiceDiscountAllocations[index]))),
                    tax_amount: amounts.taxAmount,
                    discount_amount: amounts.discountAmount,
                    discount_rate: amounts.discountRate,
                    landed_cost_amount: landedCostAllocations[index]
                });
            }

            this.syncInvoiceDocument({
                documentTypeCode: 'PURCHASE_INVOICE',
                sourceTable: 'purchase_invoices',
                id,
                invoiceNumber: input.invoice_number,
                documentNumber: internalDocumentNumber,
                status: 'DRAFT',
                branchId: input.branch_id,
                totalBeforeDiscount: lineGrossTotal,
                totalAmount,
                taxAmount: totalTax,
                discountAmount: Number(addMoney(String(lineDiscountTotal), String(invoiceDiscount)))
            });

            return this.getPurchaseInvoice(id);
        })();
    }

    getPurchaseInvoice(id: string) {
        const invoice = this.db.prepare(`
            SELECT pi.*, s.name AS supplier_name, s.phone AS supplier_phone,
                   s.payable_account_id, a.code AS payable_account_code,
                   b.name AS branch_name, d.document_number AS internal_document_number
            FROM purchase_invoices pi
            JOIN suppliers s ON s.id = pi.supplier_id
            LEFT JOIN accounts a ON a.id = s.payable_account_id
            JOIN branches b ON b.id = pi.branch_id
            LEFT JOIN documents d ON d.document_type_code = 'PURCHASE_INVOICE' AND d.source_id = pi.id
            WHERE pi.id = ?
        `).get(id) as any;
        if (!invoice) return null;
        const lines = this.db.prepare(`
            SELECT pil.*, p.name AS product_name, p.sku AS product_sku,
                   p.unit_id, u.name AS unit_name, u.abbreviation AS unit_abbr
            FROM purchase_invoice_lines pil
            JOIN products p ON p.id = pil.product_id
            LEFT JOIN units u ON u.id = p.unit_id
            WHERE pil.invoice_id = ?
            ORDER BY pil.id ASC
        `).all(id);
        return { ...invoice, lines };
    }

    private validatePurchaseInvoiceReferences(input: PurchaseInvoiceInput): void {
        const supplier = this.db.prepare('SELECT id, is_active FROM suppliers WHERE id = ?').get(input.supplier_id) as { id: number; is_active: number } | undefined;
        if (!supplier) throw new Error('Supplier not found');
        if (supplier.is_active !== 1) throw new Error('Inactive supplier cannot be used on a purchase invoice');

        const branch = this.db.prepare('SELECT id FROM branches WHERE id = ?').get(input.branch_id);
        if (!branch) throw new Error('Branch not found');

        const productLookup = this.db.prepare('SELECT id, is_active, type FROM products WHERE id = ?');
        for (const line of input.lines || []) {
            const product = productLookup.get(line.product_id) as { id: number; is_active: number; type: string } | undefined;
            if (!product) throw new Error(`Product not found: ${line.product_id}`);
            if (product.is_active !== 1) throw new Error(`Inactive product cannot be purchased: ${line.product_id}`);
            if (String(product.type).toUpperCase() !== 'RAW_MATERIAL') {
                throw new Error(`يمكن إضافة المواد الخام فقط إلى فاتورة المشتريات: ${line.product_id}`);
            }
        }
    }

    postPurchaseInvoice(id: string, userId: number, clientOperationUuid?: string) {
        return this.db.transaction(() => {
            const invoice = this.getPurchaseInvoice(id);
            if (!invoice) throw new Error('Invoice not found');
            const opScope = { operationType: 'PURCHASE_INVOICE_POST' as const, userId, branchId: Number(invoice.branch_id) };
            const payloadHash = this.fingerprintInvoiceOperation(opScope.operationType, { invoiceId: id });
            // Only the proven original posting operation (same key, owner, branch and document) may replay.
            const replay = this.operationIdempotency.lookup<{ success: boolean; invoice_id: string; journal_entry_id: string; status: string }>(
                opScope, clientOperationUuid, payloadHash
            );
            if (replay.hit) return { ...replay.response, status: invoice.status, replayed: true };
            if (invoice.status !== 'DRAFT') throw new Error('Only draft invoices can be posted');
            if (invoice.journal_entry_id) throw new Error('Invoice is already linked to a posted journal entry');

            // --- Strict Validation ---
            if (!invoice.lines || invoice.lines.length === 0) throw new Error('Invoice must have at least one line');
            this.validatePurchaseInvoiceReferences({
                supplier_id: invoice.supplier_id,
                branch_id: invoice.branch_id,
                invoice_number: invoice.invoice_number,
                date: invoice.date,
                lines: invoice.lines
            });
            
            const supplier = this.db.prepare('SELECT * FROM suppliers WHERE id = ?').get(invoice.supplier_id) as any;
            if (!supplier) throw new Error('Supplier not found');
            if (!supplier.payable_account_id) throw new Error('Supplier does not have a linked payable account');

            const branch = this.db.prepare('SELECT id FROM branches WHERE id = ?').get(invoice.branch_id);
            if (!branch) throw new Error('Branch not found');

            if (!invoice.invoice_number) throw new Error('Invoice number is required');

            // 1. Update Inventory
            for (const line of invoice.lines) {
                if (line.product_id <= 0) throw new Error(`Invalid product ID: ${line.product_id}`);
                if (line.quantity <= 0) throw new Error(`Invalid quantity for product ${line.product_id}`);
                if (line.unit_price < 0) throw new Error(`Invalid unit price for product ${line.product_id}`);
                if (line.tax_amount < 0) throw new Error(`Invalid tax amount for product ${line.product_id}`);

                this.inventoryService.stockIn({
                    branchId: invoice.branch_id,
                    productId: line.product_id,
                    quantity: line.quantity,
                    unitCost: (line.total_price + (line.landed_cost_amount || 0)) / line.quantity,
                    type: 'PURCHASE',
                    referenceId: invoice.id,
                    sourceType: 'PURCHASE_INVOICE',
                    description: `فاتورة شراء ${invoice.invoice_number}`,
                    date: invoice.date,
                    createdBy: userId
                });
            }

            // 2. Accounting Entry
            // Debit: Inventory (SYSTEM_ROLE: INVENTORY)
            // Debit: VAT Input (SYSTEM_ROLE: VAT_INPUT)
            // Credit: Supplier Payable (supplier.payable_account_id)
            const inventoryAccount = this.getAccountBySystemRole('INVENTORY');
            const vatInputAccount = this.getAccountBySystemRole('VAT_INPUT');

            if (!inventoryAccount) throw new Error('Inventory account (SYSTEM_ROLE: INVENTORY) not found');

            const inventoryValue = invoice.total_amount + (invoice.landed_cost_amount || 0);
            const journalLines = [
                { 
                    account_id: inventoryAccount.id, 
                    debit: inventoryValue, 
                    credit: 0, 
        description: `زيادة مخزون - فاتورة ${invoice.invoice_number}`
                },
                { 
                    account_id: supplier.payable_account_id, 
                    debit: 0, 
                    credit: inventoryValue + (invoice.tax_amount || 0), 
        description: `ذمة المورد ${supplier.name} - فاتورة ${invoice.invoice_number}`
                }
            ];

            if (invoice.tax_amount > 0) {
                if (!vatInputAccount) throw new Error('VAT Input account (SYSTEM_ROLE: VAT_INPUT) not found');
                journalLines.push({
                    account_id: vatInputAccount.id,
                    debit: invoice.tax_amount,
                    credit: 0,
                    description: `ضريبة مدخلات - فاتورة ${invoice.invoice_number}`
                });
            }

            const journal = this.accountingService.createJournalEntry({
                date: invoice.date,
                description: `فاتورة شراء ${invoice.invoice_number} - المورد ${supplier.name}`,
                source_type: 'PURCHASE_INVOICE',
                source_id: invoice.id,
                branch_id: invoice.branch_id,
                lines: journalLines
            });

            this.accountingService.postEntry(journal.id!, userId);

            // 3. Update Invoice Status
            this.db.prepare(`
                UPDATE purchase_invoices
                SET status = 'POSTED',
                    journal_entry_id = ?,
                    posted_by = ?,
                    posted_at = datetime('now')
                WHERE id = ?
            `).run(journal.id, userId, id);

            this.syncInvoiceDocument({
                documentTypeCode: 'PURCHASE_INVOICE',
                sourceTable: 'purchase_invoices',
                id: invoice.id,
                invoiceNumber: invoice.invoice_number,
                documentNumber: this.getOrAllocateInvoiceDocumentNumber(
                    'PURCHASE_INVOICE',
                    invoice.id,
                    invoice.branch_id,
                    invoice.date
                ),
                status: 'DRAFT',
                branchId: invoice.branch_id,
                totalBeforeDiscount: Number(invoice.total_amount || 0)
                    + Number(invoice.discount_amount || 0)
                    + this.calculateStoredLineDiscountTotal(invoice.lines || []),
                totalAmount: invoice.total_amount,
                taxAmount: invoice.tax_amount,
                discountAmount: Number(invoice.discount_amount || 0) + this.calculateStoredLineDiscountTotal(invoice.lines || []),
                journalEntryId: journal.id,
                createdBy: invoice.created_by
            });
            this.documentService.markPosted({
                documentTypeCode: 'PURCHASE_INVOICE',
                sourceId: invoice.id,
                journalEntryId: journal.id!,
                postedBy: userId
            });

            const response = { success: true, invoice_id: id, journal_entry_id: journal.id!, status: 'POSTED' };
            this.operationIdempotency.save(
                opScope, clientOperationUuid, payloadHash, 'PURCHASE_INVOICE', id, response
            );
            return response;
        })();
    }

    // --- Sales Invoices ---

    createSalesInvoice(input: SalesInvoiceInput, userId: number) {
        return this.db.transaction(() => {
            const opScope = { operationType: 'SALES_INVOICE_CREATE' as const, userId, branchId: Number(input.branch_id) };
            const payloadHash = this.fingerprintInvoiceOperation(opScope.operationType, this.invoiceCreationIntent(input));
            const replay = this.operationIdempotency.lookup<{ id: string }>(opScope, input.clientOperationUuid, payloadHash);
            if (replay.hit) {
                const original = this.getSalesInvoice(replay.resourceId);
                if (!original) throw new AppError('OPERATION_UNCERTAIN', 409, { operationType: opScope.operationType });
                return { ...original, replayed: true };
            }

            const id = crypto.randomUUID();
            if (!input.lines || input.lines.length === 0) throw new Error('Invoice must have at least one line');
            if (!this.getCustomer(input.customer_id)) throw new Error('Customer not found');
            if (!this.db.prepare('SELECT id FROM branches WHERE id = ?').get(input.branch_id)) throw new Error('Branch not found');
            const invoiceNumber = this.documentService.allocateDocumentNumber(
                'SALES_INVOICE',
                input.branch_id,
                new Date(`${input.date}T12:00:00`)
            );
            const lineAmounts = input.lines.map(line => this.calculateLineNet(line));
            const lineGrossTotal = this.moneyTotal(lineAmounts.map(line => line.gross));
            const lineDiscountTotal = this.moneyTotal(lineAmounts.map(line => line.discountAmount));
            const lineNetTotal = this.moneyTotal(lineAmounts.map(line => line.net));
            const invoiceDiscount = this.moneyValue(this.requireNonNegativeAmount(Number(input.discount_amount || 0), 'discount_amount'));
            if (compareMoney(String(invoiceDiscount), String(lineNetTotal)) > 0) throw new Error('Invoice discount cannot exceed invoice subtotal');
            const totalAmount = Number(subtractMoney(String(lineNetTotal), String(invoiceDiscount)));
            const totalTax = this.moneyTotal(lineAmounts.map(line => line.taxAmount));

            this.db.prepare(`
                INSERT INTO sales_invoices (
                    id, customer_id, branch_id, invoice_number, date, status,
                    total_amount, tax_amount, discount_amount, payment_status, notes, created_by
                )
                VALUES (
                    @id, @customer_id, @branch_id, @invoice_number, @date, 'DRAFT',
                    @total_amount, @tax_amount, @discount_amount, 'UNPAID', @notes, @created_by
                )
            `).run({
                id,
                ...input,
                invoice_number: invoiceNumber,
                total_amount: totalAmount,
                tax_amount: totalTax,
                discount_amount: invoiceDiscount,
                notes: input.notes ?? null,
                created_by: userId
            });

            const lineStmt = this.db.prepare(`
                INSERT INTO sales_invoice_lines (
                    invoice_id, product_id, quantity, unit_price, cost_at_time,
                    total_price, tax_amount, discount_amount, discount_rate
                )
                VALUES (
                    @invoice_id, @product_id, @quantity, @unit_price, @cost_at_time,
                    @total_price, @tax_amount, @discount_amount, @discount_rate
                )
            `);

            for (const [index, line] of input.lines.entries()) {
                const amounts = lineAmounts[index];
                // Get current cost if not provided
                let cost = line.cost_at_time;
                if (cost === undefined) {
                    const stock = this.inventoryService.getStockLevel({ branchId: input.branch_id, productId: line.product_id });
                    cost = stock.averageCost;
                }

                lineStmt.run({
                    invoice_id: id,
                    product_id: line.product_id,
                    quantity: amounts.quantity,
                    unit_price: amounts.unitPrice,
                    cost_at_time: cost,
                    total_price: amounts.net,
                    tax_amount: amounts.taxAmount,
                    discount_amount: amounts.discountAmount,
                    discount_rate: amounts.discountRate
                });
            }

            this.syncInvoiceDocument({
                documentTypeCode: 'SALES_INVOICE',
                sourceTable: 'sales_invoices',
                id,
                invoiceNumber,
                status: 'DRAFT',
                branchId: input.branch_id,
                totalBeforeDiscount: lineGrossTotal,
                totalAmount,
                taxAmount: totalTax,
                discountAmount: Number(addMoney(String(lineDiscountTotal), String(invoiceDiscount))),
                createdBy: userId
            });

            const created = this.getSalesInvoice(id)!;
            this.operationIdempotency.save(
                opScope, input.clientOperationUuid, payloadHash, 'SALES_INVOICE', id,
                { id, status: created.status, invoice_number: created.invoice_number }
            );
            return created;
        })();
    }

    updateSalesInvoice(id: string, input: SalesInvoiceInput) {
        return this.db.transaction(() => {
            const current = this.getSalesInvoice(id);
            if (!current) throw new Error('Invoice not found');
            if (current.status !== 'DRAFT') throw new Error('Only draft invoices can be updated');

            if (!input.lines || input.lines.length === 0) throw new Error('Invoice must have at least one line');
            const lineAmounts = input.lines.map(line => this.calculateLineNet(line));
            const lineGrossTotal = this.moneyTotal(lineAmounts.map(line => line.gross));
            const lineDiscountTotal = this.moneyTotal(lineAmounts.map(line => line.discountAmount));
            const lineNetTotal = this.moneyTotal(lineAmounts.map(line => line.net));
            const invoiceDiscount = this.moneyValue(this.requireNonNegativeAmount(Number(input.discount_amount || 0), 'discount_amount'));
            if (compareMoney(String(invoiceDiscount), String(lineNetTotal)) > 0) throw new Error('Invoice discount cannot exceed invoice subtotal');
            const totalAmount = Number(subtractMoney(String(lineNetTotal), String(invoiceDiscount)));
            const totalTax = this.moneyTotal(lineAmounts.map(line => line.taxAmount));

            this.db.prepare(`
                UPDATE sales_invoices 
                SET customer_id = @customer_id, branch_id = @branch_id,
                    date = @date, total_amount = @total_amount, tax_amount = @total_tax,
                    discount_amount = @discount_amount, notes = @notes
                WHERE id = @id
            `).run({
                id,
                ...input,
                total_amount: totalAmount,
                total_tax: totalTax,
                discount_amount: invoiceDiscount,
                notes: input.notes ?? null
            });

            this.db.prepare('DELETE FROM sales_invoice_lines WHERE invoice_id = ?').run(id);

            const lineStmt = this.db.prepare(`
                INSERT INTO sales_invoice_lines (
                    invoice_id, product_id, quantity, unit_price, cost_at_time,
                    total_price, tax_amount, discount_amount, discount_rate
                )
                VALUES (
                    @invoice_id, @product_id, @quantity, @unit_price, @cost_at_time,
                    @total_price, @tax_amount, @discount_amount, @discount_rate
                )
            `);

            for (const [index, line] of input.lines.entries()) {
                const amounts = lineAmounts[index];
                let cost = line.cost_at_time;
                if (cost === undefined) {
                    const stock = this.inventoryService.getStockLevel({ branchId: input.branch_id, productId: line.product_id });
                    cost = stock.averageCost;
                }
                lineStmt.run({
                    invoice_id: id,
                    product_id: line.product_id,
                    quantity: amounts.quantity,
                    unit_price: amounts.unitPrice,
                    cost_at_time: cost,
                    total_price: amounts.net,
                    tax_amount: amounts.taxAmount,
                    discount_amount: amounts.discountAmount,
                    discount_rate: amounts.discountRate
                });
            }

            this.syncInvoiceDocument({
                documentTypeCode: 'SALES_INVOICE',
                sourceTable: 'sales_invoices',
                id,
                invoiceNumber: current.invoice_number,
                status: 'DRAFT',
                branchId: input.branch_id,
                totalBeforeDiscount: lineGrossTotal,
                totalAmount,
                taxAmount: totalTax,
                discountAmount: Number(addMoney(String(lineDiscountTotal), String(invoiceDiscount)))
            });

            return this.getSalesInvoice(id);
        })();
    }

    getSalesInvoice(id: string) {
        const invoice = this.db.prepare(`
            SELECT si.*, c.name AS customer_name, c.phone AS customer_phone,
                   b.name AS branch_name,
                   MAX(0, (si.total_amount + si.tax_amount) - COALESCE(si.paid_amount, 0)) AS due_amount,
                   (si.total_amount + si.tax_amount) AS invoice_total
            FROM sales_invoices si
            JOIN customers c ON c.id = si.customer_id
            JOIN branches b ON b.id = si.branch_id
            WHERE si.id = ?
        `).get(id) as any;
        if (!invoice) return null;
        const lines = this.db.prepare(`
            SELECT sil.*, p.name AS product_name, p.sku AS product_sku,
                   u.name AS unit_name, u.abbreviation AS unit_abbr
            FROM sales_invoice_lines sil
            JOIN products p ON p.id = sil.product_id
            LEFT JOIN units u ON u.id = p.unit_id
            WHERE sil.invoice_id = ?
            ORDER BY sil.id
        `).all(id);
        return { ...invoice, lines };
    }

    postSalesInvoice(id: string, userId: number, clientOperationUuid?: string) {
        return this.db.transaction(() => {
            const invoice = this.getSalesInvoice(id);
            if (!invoice) throw new Error('Invoice not found');
            const opScope = { operationType: 'SALES_INVOICE_POST' as const, userId, branchId: Number(invoice.branch_id) };
            const payloadHash = this.fingerprintInvoiceOperation(opScope.operationType, { invoiceId: id });
            // Only the proven original posting operation (same key, owner, branch and document) may replay.
            const replay = this.operationIdempotency.lookup<{ success: boolean; invoice_id: string; journal_entry_id: string; status: string }>(
                opScope, clientOperationUuid, payloadHash
            );
            if (replay.hit) return { ...replay.response, status: invoice.status, replayed: true };
            if (invoice.status !== 'DRAFT') throw new Error('Only draft invoices can be posted');
            if (invoice.journal_entry_id) throw new Error('Invoice is already linked to a posted journal entry');

            // --- Strict Validation ---
            if (!invoice.lines || invoice.lines.length === 0) throw new Error('Invoice must have at least one line');
            
            const customer = this.db.prepare('SELECT * FROM customers WHERE id = ?').get(invoice.customer_id) as any;
            if (!customer) throw new Error('Customer not found');

            const branch = this.db.prepare('SELECT id FROM branches WHERE id = ?').get(invoice.branch_id);
            if (!branch) throw new Error('Branch not found');

            if (!invoice.invoice_number) throw new Error('Invoice number is required');

            // 1. Update Inventory and calculate actual COGS
            let totalActualCost = 0;
            for (const line of invoice.lines) {
                if (line.product_id <= 0) throw new Error(`Invalid product ID: ${line.product_id}`);
                if (line.quantity <= 0) throw new Error(`Invalid quantity for product ${line.product_id}`);
                if (line.unit_price < 0) throw new Error(`Invalid unit price for product ${line.product_id}`);
                if (line.tax_amount < 0) throw new Error(`Invalid tax amount for product ${line.product_id}`);

                const stockOutResult = this.inventoryService.stockOut({
                    branchId: invoice.branch_id,
                    productId: line.product_id,
                    quantity: line.quantity,
                    type: 'SALE',
                    referenceId: invoice.id,
                    sourceType: 'SALES_INVOICE',
                    description: `Sales Invoice ${invoice.invoice_number}`,
                    date: invoice.date,
                    createdBy: userId
                });
                
                totalActualCost += stockOutResult.issuedCost;

                // Update line with actual cost if different (for reporting)
                this.db.prepare('UPDATE sales_invoice_lines SET cost_at_time = ? WHERE id = ?')
                    .run(stockOutResult.unitCost, line.id);
            }

            // 2. Accounting Entry
            // Dr Accounts Receivable (1100)
            // Cr Sales Revenue (SYSTEM_ROLE: SALES_REVENUE)
            // Cr VAT Output (SYSTEM_ROLE: VAT_OUTPUT)
            // Dr COGS (SYSTEM_ROLE: COGS)
            // Cr Inventory (SYSTEM_ROLE: INVENTORY)
            
            const salesAccount = this.getAccountBySystemRole('SALES_REVENUE');
            const vatOutputAccount = this.getAccountBySystemRole('VAT_OUTPUT');
            const cogsAccount = this.getAccountBySystemRole('COGS');
            const inventoryAccount = this.getAccountBySystemRole('INVENTORY');
            const totalDiscount = Number(invoice.discount_amount || 0) + this.calculateStoredLineDiscountTotal(invoice.lines || []);
            const grossSalesAmount = Number(invoice.total_amount || 0) + totalDiscount;

            if (!customer.receivable_account_id) {
                throw new Error('Customer does not have a linked receivable account');
            }

            if (!salesAccount || !cogsAccount || !inventoryAccount) {
                throw new Error('Required accounting roles (Sales, COGS, or Inventory) not found');
            }

            const discountAccount = totalDiscount > 0 ? this.getAccountByCode('4200') : undefined;
            if (totalDiscount > 0 && !discountAccount) {
                throw new Error('Sales discount account code 4200 not found');
            }

            const journalLines = [
                { 
                    account_id: customer.receivable_account_id, 
                    debit: invoice.total_amount + (invoice.tax_amount || 0), 
                    credit: 0, 
                    description: `Receivable from ${customer.name} - Inv ${invoice.invoice_number}` 
                },
                ...(totalDiscount > 0 ? [{
                    account_id: discountAccount!.id,
                    debit: totalDiscount,
                    credit: 0,
                    description: `Sales Discount - Inv ${invoice.invoice_number}`
                }] : []),
                { 
                    account_id: salesAccount.id, 
                    debit: 0, 
                    credit: grossSalesAmount, 
                    description: `Sales Revenue - Inv ${invoice.invoice_number}` 
                },
                { 
                    account_id: cogsAccount.id, 
                    debit: totalActualCost, 
                    credit: 0, 
                    description: `COGS - Inv ${invoice.invoice_number}` 
                },
                { 
                    account_id: inventoryAccount.id, 
                    debit: 0, 
                    credit: totalActualCost, 
                    description: `Inventory Decrease - Inv ${invoice.invoice_number}` 
                }
            ];

            if (invoice.tax_amount > 0) {
                if (!vatOutputAccount) throw new Error('VAT Output account (SYSTEM_ROLE: VAT_OUTPUT) not found');
                journalLines.push({
                    account_id: vatOutputAccount.id,
                    debit: 0,
                    credit: invoice.tax_amount,
                    description: `VAT Output - Inv ${invoice.invoice_number}`
                });
            }

            const journal = this.accountingService.createJournalEntry({
                date: invoice.date,
                description: `Sales Invoice ${invoice.invoice_number} - Customer ${customer.name}`,
                source_type: 'SALES_INVOICE',
                source_id: invoice.id,
                branch_id: invoice.branch_id,
                lines: journalLines
            });

            this.accountingService.postEntry(journal.id!, userId);

            // 3. Update Invoice Status
            this.db.prepare(`
                UPDATE sales_invoices
                SET status = 'POSTED',
                    journal_entry_id = ?,
                    posted_by = ?,
                    posted_at = datetime('now')
                WHERE id = ?
            `).run(journal.id, userId, id);

            this.syncInvoiceDocument({
                documentTypeCode: 'SALES_INVOICE',
                sourceTable: 'sales_invoices',
                id: invoice.id,
                invoiceNumber: invoice.invoice_number,
                status: 'DRAFT',
                branchId: invoice.branch_id,
                totalBeforeDiscount: Number(invoice.total_amount || 0)
                    + Number(invoice.discount_amount || 0)
                    + this.calculateStoredLineDiscountTotal(invoice.lines || []),
                totalAmount: invoice.total_amount,
                taxAmount: invoice.tax_amount,
                discountAmount: Number(invoice.discount_amount || 0) + this.calculateStoredLineDiscountTotal(invoice.lines || []),
                journalEntryId: journal.id,
                createdBy: invoice.created_by
            });
            this.documentService.markPosted({
                documentTypeCode: 'SALES_INVOICE',
                sourceId: invoice.id,
                journalEntryId: journal.id!,
                postedBy: userId
            });

            const response = { success: true, invoice_id: id, journal_entry_id: journal.id!, status: 'POSTED' };
            this.operationIdempotency.save(
                opScope, clientOperationUuid, payloadHash, 'SALES_INVOICE', id, response
            );
            return response;
        })();
    }

    recordSalesInvoicePayment(id: string, data: {
        account_id: number;
        amount: number;
        date: string;
        payment_method: string;
        reference_number?: string;
        notes?: string;
        clientOperationUuid?: string;
    }, userId?: number) {
        const intent = { invoiceId: id, ...this.paymentIntent(data) };
        return this.executeInvoiceOperation('SALES_INVOICE_PAYMENT', this.getSalesInvoice(id), userId, data.clientOperationUuid, intent, () => {
            const response = this.createSalesInvoicePayment(id, data, userId);
            return { resourceId: response.receipt_id, response };
        });
    }

    private createSalesInvoicePayment(id: string, data: {
        account_id: number;
        amount: number;
        date: string;
        payment_method: string;
        reference_number?: string;
        notes?: string;
    }, userId?: number) {
        return this.db.transaction(() => {
            const invoice = this.getSalesInvoice(id);
            if (!invoice) throw new Error('Invoice not found');
            if (invoice.status !== 'POSTED') throw new Error('Only posted invoices can receive payments');
            const amount = this.requirePositiveAmount(Number(data.amount), 'amount');
            const allowedPaymentAccount = this.listCustomerPaymentAccounts().some((account: any) => account.id === data.account_id);
            if (!allowedPaymentAccount) throw new Error('Customer receipts must use an active cash or bank account');
            const invoiceTotal = Number(invoice.total_amount || 0) + Number(invoice.tax_amount || 0);
            const paidAmount = Number(invoice.paid_amount || 0);
            if (paidAmount + amount > invoiceTotal + 0.001) {
                throw new Error('Payment exceeds invoice outstanding amount');
            }
            const receipt = this.recordCustomerReceipt({
                customer_id: invoice.customer_id,
                branch_id: invoice.branch_id,
                account_id: data.account_id,
                amount,
                date: data.date,
                payment_method: data.payment_method,
                reference_number: data.reference_number || id,
                notes: data.notes || `Payment for sales invoice ${invoice.invoice_number}`
            }, userId);
            const nextPaid = paidAmount + amount;
            const nextStatus = nextPaid >= invoiceTotal - 0.001 ? 'PAID' : 'PARTIAL';
            this.db.prepare(`
                UPDATE sales_invoices
                SET paid_amount = ?,
                    payment_status = ?
                WHERE id = ?
            `).run(nextPaid, nextStatus, id);
            this.documentService.linkDocuments({
                sourceDocumentType: 'CUSTOMER_RECEIPT',
                sourceDocumentId: receipt.receipt_id,
                linkedDocumentType: 'SALES_INVOICE',
                linkedDocumentId: id,
                linkType: 'PAYMENT_FOR',
                createdBy: userId ?? null,
                metadata: { allocated_amount: amount }
            });
            return { ...receipt, paid_amount: nextPaid, payment_status: nextStatus };
        })();
    }

    reversePostedPurchaseInvoice(id: string, userId?: number, reversalReason = 'Purchase invoice reversal', clientOperationUuid?: string) {
        const intent = { invoiceId: id, reason: reversalReason };
        return this.executeInvoiceOperation('PURCHASE_INVOICE_RETURN', this.getPurchaseInvoice(id), userId, clientOperationUuid, intent, () => ({
            resourceId: id,
            response: this.applyPurchaseInvoiceReversal(id, userId, reversalReason)
        }));
    }

    private applyPurchaseInvoiceReversal(id: string, userId: number | undefined, reversalReason: string) {
        return this.db.transaction(() => {
            const invoice = this.getPurchaseInvoice(id);
            if (!invoice) throw new Error('Invoice not found');
            if (invoice.status !== 'POSTED' || !invoice.journal_entry_id) {
                throw new Error('Only posted purchase invoices can be reversed');
            }
            for (const line of invoice.lines || []) {
                this.inventoryService.stockOut({
                    branchId: invoice.branch_id,
                    productId: line.product_id,
                    quantity: line.quantity,
                    type: 'OUT',
                    referenceId: `PURCHASE_RETURN-${invoice.id}`,
                    sourceType: 'PURCHASE_RETURN',
                    description: `Purchase return ${invoice.invoice_number}`,
                    date: new Date().toISOString(),
                    createdBy: userId ?? null
                });
            }
            const reversalSourceId = `PURCHASE_RETURN-${invoice.id}`;
            const reversal = this.accountingService.reverseEntry(invoice.journal_entry_id, userId, {
                sourceType: 'PURCHASE_RETURN',
                sourceId: reversalSourceId,
                description: `مرتجع شراء ${invoice.invoice_number} - ${reversalReason}`
            });
            this.db.prepare(`
                UPDATE purchase_invoices
                SET status = 'CANCELLED',
                    reversed_by = ?,
                    reversed_at = datetime('now'),
                    reversal_reason = ?
                WHERE id = ?
            `).run(userId ?? null, reversalReason, id);
            this.documentService.markReversed({
                documentTypeCode: 'PURCHASE_INVOICE',
                sourceId: id,
                reversedBy: userId ?? null,
                reversalReason
            });
            this.documentService.upsertDocument({
                documentTypeCode: 'PURCHASE_RETURN',
                sourceTable: null,
                sourceId: reversalSourceId,
                documentNumber: `RETURN-${invoice.invoice_number}`,
                status: 'POSTED',
                branchId: invoice.branch_id,
                totalBeforeDiscount: invoice.total_amount + Number(invoice.discount_amount || 0),
                discountAmount: invoice.discount_amount || 0,
                taxAmount: invoice.tax_amount || 0,
                totalAmount: invoice.total_amount + Number(invoice.tax_amount || 0),
                journalEntryId: reversal.id,
                postedBy: userId ?? null,
                postedAt: new Date().toISOString(),
                createdBy: userId ?? null
            });
            this.documentService.linkDocuments({
                sourceDocumentType: 'PURCHASE_RETURN',
                sourceDocumentId: reversalSourceId,
                linkedDocumentType: 'PURCHASE_INVOICE',
                linkedDocumentId: id,
                linkType: 'REVERSAL_OF',
                createdBy: userId ?? null
            });
            return { success: true, reversal_journal_entry_id: reversal.id };
        })();
    }

    reversePostedSalesInvoice(id: string, userId?: number, reversalReason = 'Sales invoice reversal', clientOperationUuid?: string) {
        const intent = { invoiceId: id, reason: reversalReason };
        return this.executeInvoiceOperation('SALES_INVOICE_RETURN', this.getSalesInvoice(id), userId, clientOperationUuid, intent, () => ({
            resourceId: id,
            response: this.applySalesInvoiceReversal(id, userId, reversalReason)
        }));
    }

    private applySalesInvoiceReversal(id: string, userId: number | undefined, reversalReason: string) {
        return this.db.transaction(() => {
            const invoice = this.getSalesInvoice(id);
            if (!invoice) throw new Error('Invoice not found');
            if (invoice.status !== 'POSTED' || !invoice.journal_entry_id) {
                throw new Error('Only posted sales invoices can be reversed');
            }
            if (Number(invoice.paid_amount || 0) > 0.001) {
                throw new Error('Paid sales invoices cannot be returned before reversing their receipts');
            }
            if (!String(reversalReason || '').trim()) throw new Error('Reversal reason is required');
            for (const line of invoice.lines || []) {
                this.inventoryService.returnStock({
                    branchId: invoice.branch_id,
                    productId: line.product_id,
                    quantity: line.quantity,
                    unitCost: line.cost_at_time,
                    referenceId: `SALES_RETURN-${invoice.id}`,
                    sourceType: 'SALES_RETURN',
                    description: `Sales return ${invoice.invoice_number}`,
                    date: new Date().toISOString(),
                    createdBy: userId ?? null
                });
            }
            const reversalSourceId = `SALES_RETURN-${invoice.id}`;
            const reversal = this.accountingService.reverseEntry(invoice.journal_entry_id, userId, {
                sourceType: 'SALES_RETURN',
                sourceId: reversalSourceId,
                description: `Sales Return ${invoice.invoice_number} - ${reversalReason}`
            });
            this.db.prepare(`
                UPDATE sales_invoices
                SET status = 'CANCELLED',
                    reversed_by = ?,
                    reversed_at = datetime('now'),
                    reversal_reason = ?
                WHERE id = ?
            `).run(userId ?? null, reversalReason, id);
            this.documentService.markReversed({
                documentTypeCode: 'SALES_INVOICE',
                sourceId: id,
                reversedBy: userId ?? null,
                reversalReason
            });
            this.documentService.upsertDocument({
                documentTypeCode: 'SALES_RETURN',
                sourceTable: 'returns',
                sourceId: reversalSourceId,
                documentNumber: `RETURN-${invoice.invoice_number}`,
                status: 'POSTED',
                branchId: invoice.branch_id,
                totalBeforeDiscount: invoice.total_amount + Number(invoice.discount_amount || 0),
                discountAmount: invoice.discount_amount || 0,
                taxAmount: invoice.tax_amount || 0,
                totalAmount: invoice.total_amount + Number(invoice.tax_amount || 0),
                journalEntryId: reversal.id,
                postedBy: userId ?? null,
                postedAt: new Date().toISOString(),
                createdBy: userId ?? null
            });
            this.documentService.linkDocuments({
                sourceDocumentType: 'SALES_RETURN',
                sourceDocumentId: reversalSourceId,
                linkedDocumentType: 'SALES_INVOICE',
                linkedDocumentId: id,
                linkType: 'REVERSAL_OF',
                createdBy: userId ?? null
            });
            return { success: true, reversal_journal_entry_id: reversal.id };
        })();
    }

    getCustomerStatement(customerId: number, filters: { startDate?: string; endDate?: string; branchId?: number } = {}) {
        const customer = this.getCustomer(customerId);
        if (!customer?.receivable_account_id) throw new Error('Customer does not have a linked receivable account');
        return this.getPartyStatement({
            accountId: customer.receivable_account_id,
            party: customer,
            startDate: filters.startDate,
            endDate: filters.endDate,
            branchId: filters.branchId,
            normalSide: 'DEBIT',
            invoiceTypes: ['SALES_INVOICE', 'POS_SALES'],
            paymentTypes: ['CUSTOMER_RECEIPT', 'POS_DELIVERY_COLLECTION'],
            returnTypes: ['SALES_RETURN', 'POS_RETURNS']
        });
    }

    getSupplierStatement(supplierId: number, filters: { startDate?: string; endDate?: string; branchId?: number } = {}) {
        const supplier = this.getSupplier(supplierId);
        if (!supplier?.payable_account_id) throw new Error('Supplier does not have a linked payable account');
        const statement = this.getPartyStatement({
            accountId: supplier.payable_account_id,
            party: supplier,
            startDate: filters.startDate,
            endDate: filters.endDate,
            branchId: filters.branchId,
            normalSide: 'CREDIT',
            invoiceTypes: ['PURCHASE_INVOICE'],
            paymentTypes: ['SUPPLIER_PAYMENT'],
            returnTypes: ['PURCHASE_RETURN']
        });
        const invoiceIds = Array.from(new Set(
            statement.items
                .filter(item => item.source_type === 'PURCHASE_INVOICE' && item.source_id)
                .map(item => String(item.source_id))
        ));
        if (!invoiceIds.length) return statement;

        const placeholders = invoiceIds.map(() => '?').join(', ');
        const invoiceLines = this.db.prepare(`
            SELECT pil.invoice_id, pil.product_id, p.name as product_name, p.sku,
                   pil.quantity, pil.unit_price, pil.total_price, pil.tax_amount
            FROM purchase_invoice_lines pil
            JOIN products p ON p.id = pil.product_id
            WHERE pil.invoice_id IN (${placeholders})
            ORDER BY pil.invoice_id, pil.id
        `).all(...invoiceIds) as any[];
        const linesByInvoice = new Map<string, any[]>();
        for (const line of invoiceLines) {
            const key = String(line.invoice_id);
            const lines = linesByInvoice.get(key) || [];
            lines.push({
                product_id: Number(line.product_id),
                product_name: line.product_name,
                sku: line.sku,
                quantity: Number(line.quantity || 0),
                unit_price: Number(line.unit_price || 0),
                total_price: Number(line.total_price || 0),
                tax_amount: Number(line.tax_amount || 0)
            });
            linesByInvoice.set(key, lines);
        }

        return {
            ...statement,
            items: statement.items.map(item => ({
                ...item,
                invoice_items: item.source_type === 'PURCHASE_INVOICE' && item.source_id
                    ? (linesByInvoice.get(String(item.source_id)) || [])
                    : []
            }))
        };
    }

    private getPartyStatement(input: {
        accountId: number;
        party: any;
        startDate?: string;
        endDate?: string;
        branchId?: number;
        normalSide: 'DEBIT' | 'CREDIT';
        invoiceTypes: string[];
        paymentTypes: string[];
        returnTypes: string[];
    }) {
        const sign = (debit: number, credit: number) => input.normalSide === 'DEBIT'
            ? debit - credit
            : credit - debit;
        const baseDebitExpr = `
            CASE
                WHEN COALESCE(jl.base_debit, 0) != 0 OR COALESCE(jl.base_credit, 0) != 0 THEN COALESCE(jl.base_debit, 0)
                WHEN COALESCE(NULLIF(je.currency_code, ''), 'SYP') = COALESCE(NULLIF(je.base_currency_code, ''), 'SYP')
                     AND COALESCE(je.exchange_rate, 1) = 1 THEN COALESCE(jl.debit, 0)
                ELSE COALESCE(jl.base_debit, 0)
            END
        `;
        const baseCreditExpr = `
            CASE
                WHEN COALESCE(jl.base_debit, 0) != 0 OR COALESCE(jl.base_credit, 0) != 0 THEN COALESCE(jl.base_credit, 0)
                WHEN COALESCE(NULLIF(je.currency_code, ''), 'SYP') = COALESCE(NULLIF(je.base_currency_code, ''), 'SYP')
                     AND COALESCE(je.exchange_rate, 1) = 1 THEN COALESCE(jl.credit, 0)
                ELSE COALESCE(jl.base_credit, 0)
            END
        `;
        const openingParams: any[] = [input.accountId];
        const openingClauses = ['jl.account_id = ?', 'je.posted = 1'];
        if (input.startDate) {
            openingClauses.push('date(je.date) < date(?)');
            openingParams.push(input.startDate);
        }
        if (input.branchId !== undefined) {
            openingClauses.push('je.branch_id = ?');
            openingParams.push(input.branchId);
        }
        const opening = input.startDate
            ? this.db.prepare(`
                SELECT COALESCE(SUM(${baseDebitExpr}), 0) as debit, COALESCE(SUM(${baseCreditExpr}), 0) as credit
                FROM journal_lines jl
                JOIN journal_entries je ON je.id = jl.entry_id
                WHERE ${openingClauses.join(' AND ')}
            `).get(...openingParams) as { debit: number; credit: number }
            : { debit: 0, credit: 0 };

        const params: any[] = [input.accountId];
        const clauses = ['jl.account_id = ?', 'je.posted = 1'];
        if (input.startDate) {
            clauses.push('date(je.date) >= date(?)');
            params.push(input.startDate);
        }
        if (input.endDate) {
            clauses.push('date(je.date) <= date(?)');
            params.push(input.endDate);
        }
        if (input.branchId !== undefined) {
            clauses.push('je.branch_id = ?');
            params.push(input.branchId);
        }
        const rows = this.db.prepare(`
            SELECT je.id as journal_entry_id, je.date, je.description, je.source_type, je.source_id,
                   (${baseDebitExpr}) as debit, (${baseCreditExpr}) as credit,
                   jl.debit as original_debit, jl.credit as original_credit,
                   COALESCE(jl.currency_code, je.currency_code, 'SYP') as currency_code,
                   COALESCE(jl.exchange_rate, je.exchange_rate, 1) as exchange_rate,
                   jl.description as line_description,
                   COALESCE(pi.invoice_number, si.invoice_number, d.document_number) as document_number,
                   d.document_number as internal_document_number,
                   COALESCE(pi.status, si.status, d.status) as document_status,
                   COALESCE(sp.reference_number, cr.reference_number) as reference_number,
                   COALESCE(sp.payment_method, cr.payment_method) as payment_method,
                   COALESCE(sp.notes, cr.notes) as notes,
                   b.name as branch_name
            FROM journal_lines jl
            JOIN journal_entries je ON je.id = jl.entry_id
            LEFT JOIN documents d
                   ON d.document_type_code = je.source_type AND d.source_id = je.source_id
            LEFT JOIN purchase_invoices pi
                   ON je.source_type = 'PURCHASE_INVOICE' AND pi.id = je.source_id
            LEFT JOIN sales_invoices si
                   ON je.source_type = 'SALES_INVOICE' AND si.id = je.source_id
            LEFT JOIN supplier_payments sp
                   ON je.source_type = 'SUPPLIER_PAYMENT' AND sp.id = je.source_id
            LEFT JOIN customer_receipts cr
                   ON je.source_type = 'CUSTOMER_RECEIPT' AND cr.id = je.source_id
            LEFT JOIN branches b ON b.id = je.branch_id
            WHERE ${clauses.join(' AND ')}
            ORDER BY je.date ASC, je.created_at ASC, jl.id ASC
        `).all(...params) as any[];

        let running = sign(opening.debit || 0, opening.credit || 0);
        const items = rows.map(row => {
            const amount = sign(row.debit || 0, row.credit || 0);
            running += amount;
            const type = input.invoiceTypes.includes(row.source_type)
                ? 'invoice'
                : input.paymentTypes.includes(row.source_type)
                    ? 'payment'
                    : input.returnTypes.includes(row.source_type)
                        ? 'return'
                        : row.source_type === 'OPENING_BALANCE'
                            ? 'opening'
                            : 'journal';
            return { ...row, type, amount, running_balance: running };
        });

        return {
            party: input.party,
            opening_balance: sign(opening.debit || 0, opening.credit || 0),
            items,
            closing_balance: running
        };
    }

    private getAccountByCode(code: string) {
        return this.db.prepare('SELECT id FROM accounts WHERE code = ?').get(code) as { id: number } | undefined;
    }

    private getDefaultBranchId(): number | null {
        const branch = this.db.prepare('SELECT id FROM branches ORDER BY id LIMIT 1').get() as { id: number } | undefined;
        return branch ? Number(branch.id) : null;
    }

    private getAccountBySystemRole(role: string) {
        return this.db.prepare('SELECT id FROM accounts WHERE system_role = ?').get(role) as { id: number } | undefined;
    }

    private buildPurchaseInvoiceWhere(filters: PurchaseInvoiceListFilters = {}) {
        const clauses: string[] = [];
        const params: any[] = [];
        if (filters.supplierId) { clauses.push('pi.supplier_id = ?'); params.push(Number(filters.supplierId)); }
        if (filters.branchId) { clauses.push('pi.branch_id = ?'); params.push(Number(filters.branchId)); }
        if (filters.status) { clauses.push('pi.status = ?'); params.push(String(filters.status).toUpperCase()); }
        const search = String(filters.search || '').trim();
        if (search) {
            clauses.push('(pi.invoice_number LIKE ? OR s.name LIKE ?)');
            const pattern = `%${search}%`;
            params.push(pattern, pattern);
        }
        return { sql: clauses.length ? `WHERE ${clauses.join(' AND ')}` : '', params };
    }

    listPurchaseInvoices(filters: PurchaseInvoiceListFilters = {}) {
        const where = this.buildPurchaseInvoiceWhere(filters);
        return this.db.prepare(`
            SELECT pi.*, s.name as supplier_name
            FROM purchase_invoices pi
            JOIN suppliers s ON s.id = pi.supplier_id
            ${where.sql}
            ORDER BY pi.date DESC, pi.created_at DESC
        `).all(...where.params);
    }

    listPurchaseInvoicesPage(filters: PurchaseInvoiceListFilters = {}) {
        const pagination = normalizePagination(filters, { defaultPageSize: 25, maxPageSize: 200 });
        const where = this.buildPurchaseInvoiceWhere(filters);
        const items = this.db.prepare(`
            SELECT pi.*, s.name as supplier_name
            FROM purchase_invoices pi
            JOIN suppliers s ON s.id = pi.supplier_id
            ${where.sql}
            ORDER BY pi.date DESC, pi.created_at DESC
            LIMIT ? OFFSET ?
        `).all(...where.params, pagination.pageSize, pagination.offset);
        const count = this.db.prepare(`
            SELECT COUNT(*) AS count
            FROM purchase_invoices pi
            JOIN suppliers s ON s.id = pi.supplier_id
            ${where.sql}
        `).get(...where.params) as { count: number };
        const summary = this.db.prepare(`
            SELECT
                COALESCE(SUM(CASE WHEN pi.status = 'POSTED'
                    THEN pi.total_amount + pi.tax_amount + COALESCE(pi.landed_cost_amount, 0)
                    ELSE 0 END), 0) AS total_purchases,
                SUM(CASE WHEN pi.status = 'DRAFT' THEN 1 ELSE 0 END) AS draft_count,
                SUM(CASE WHEN pi.status = 'CANCELLED' THEN 1 ELSE 0 END) AS cancelled_count
            FROM purchase_invoices pi
            JOIN suppliers s ON s.id = pi.supplier_id
            ${where.sql}
        `).get(...where.params) as { total_purchases: number; draft_count: number; cancelled_count: number };
        return {
            items,
            summary: {
                totalPurchases: Number(summary?.total_purchases || 0),
                draftCount: Number(summary?.draft_count || 0),
                cancelledCount: Number(summary?.cancelled_count || 0)
            },
            pagination: paginationMeta(Number(count?.count || 0), pagination)
        };
    }

    private buildSalesInvoiceWhere(filters: SalesInvoiceListFilters = {}, forcePosted = false) {
        const clauses: string[] = [];
        const params: Array<string | number> = [];
        if (filters.customerId) { clauses.push('si.customer_id = ?'); params.push(Number(filters.customerId)); }
        if (filters.branchId) { clauses.push('si.branch_id = ?'); params.push(Number(filters.branchId)); }
        if (forcePosted) {
            clauses.push("si.status = 'POSTED'");
            if (filters.status && String(filters.status).toUpperCase() !== 'POSTED') clauses.push('1 = 0');
        } else if (filters.status) {
            clauses.push('si.status = ?');
            params.push(String(filters.status).toUpperCase());
        }
        const search = String(filters.search || '').trim();
        if (search) {
            clauses.push('(si.invoice_number LIKE ? OR c.name LIKE ? OR b.name LIKE ?)');
            const pattern = `%${search}%`;
            params.push(pattern, pattern, pattern);
        }
        return {
            sql: clauses.length ? `WHERE ${clauses.join(' AND ')}` : '',
            params
        };
    }

    listSalesInvoices(filters: SalesInvoiceListFilters = {}) {
        const where = this.buildSalesInvoiceWhere(filters);
        return this.db.prepare(`
            SELECT si.*, c.name AS customer_name, b.name AS branch_name,
                   (si.total_amount + si.tax_amount) AS invoice_total,
                   MAX(0, (si.total_amount + si.tax_amount) - COALESCE(si.paid_amount, 0)) AS due_amount
            FROM sales_invoices si
            JOIN customers c ON c.id = si.customer_id
            JOIN branches b ON b.id = si.branch_id
            ${where.sql}
            ORDER BY si.date DESC, si.created_at DESC, si.id ASC
        `).all(...where.params);
    }

    listSalesInvoicesPage(filters: SalesInvoiceListFilters = {}) {
        const requestedPage = Number(filters.page || 1);
        const requestedPageSize = Number(filters.pageSize || 25);
        const page = Number.isFinite(requestedPage) ? Math.max(1, Math.trunc(requestedPage)) : 1;
        const pageSize = Number.isFinite(requestedPageSize)
            ? Math.min(200, Math.max(10, Math.trunc(requestedPageSize)))
            : 25;
        const offset = (page - 1) * pageSize;
        const where = this.buildSalesInvoiceWhere(filters);
        const sortColumns: Record<string, string> = {
            invoice_number: 'si.invoice_number',
            date: 'si.date',
            customer_name: 'c.name',
            branch_name: 'b.name',
            invoice_total: '(si.total_amount + si.tax_amount)',
            status: 'si.status',
            payment_status: 'si.payment_status',
            created_at: 'si.created_at'
        };
        const sortColumn = sortColumns[String(filters.sortBy || '')] || 'si.date';
        const sortDirection = String(filters.sortDir || 'desc').toLowerCase() === 'asc' ? 'ASC' : 'DESC';
        const items = this.db.prepare(`
            SELECT si.*, c.name AS customer_name, b.name AS branch_name,
                   (si.total_amount + si.tax_amount) AS invoice_total,
                   MAX(0, (si.total_amount + si.tax_amount) - COALESCE(si.paid_amount, 0)) AS due_amount
            FROM sales_invoices si
            JOIN customers c ON c.id = si.customer_id
            JOIN branches b ON b.id = si.branch_id
            ${where.sql}
            ORDER BY ${sortColumn} ${sortDirection}, si.id ASC
            LIMIT ? OFFSET ?
        `).all(...where.params, pageSize, offset);
        const count = this.db.prepare(`
            SELECT COUNT(*) AS count
            FROM sales_invoices si
            JOIN customers c ON c.id = si.customer_id
            JOIN branches b ON b.id = si.branch_id
            ${where.sql}
        `).get(...where.params) as { count: number };
        const total = Number(count?.count || 0);
        return {
            items,
            pagination: {
                page,
                pageSize,
                total,
                pageCount: Math.max(1, Math.ceil(total / pageSize))
            }
        };
    }

    getSalesInvoiceSummary(filters: SalesInvoiceListFilters = {}) {
        const where = this.buildSalesInvoiceWhere(filters, true);
        return this.db.prepare(`
            SELECT COUNT(*) AS posted_count,
                   COALESCE(SUM(si.total_amount + si.tax_amount), 0) AS total_sales,
                   COALESCE(SUM(MAX(0, (si.total_amount + si.tax_amount) - COALESCE(si.paid_amount, 0))), 0) AS outstanding_amount
            FROM sales_invoices si
            JOIN customers c ON c.id = si.customer_id
            JOIN branches b ON b.id = si.branch_id
            ${where.sql}
        `).get(...where.params) as { posted_count: number; total_sales: number; outstanding_amount: number };
    }
}
