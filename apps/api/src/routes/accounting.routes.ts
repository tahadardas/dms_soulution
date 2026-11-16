import { FastifyInstance } from 'fastify';
import z from 'zod';
import { AccountingService } from '../services/accountingService';
import { FinancialStatementService } from '../services/financialStatementService';
import { getDB } from '../database';
import { authenticate } from '../middleware/auth';
import { requireAnyPermission, requirePermission } from '../middleware/rbac';
import { auditAction } from '../middleware/audit';
import { PERMISSIONS } from '../config/permissions';
import { parseBody } from './validation';

const optionalTextSchema = z.preprocess(
    value => value === null ? undefined : value,
    z.string().optional()
);
const nullableNumberSchema = z.preprocess(
    value => value === '' || value === undefined ? undefined : value,
    z.union([z.coerce.number(), z.null()]).optional()
);
const optionalActiveSchema = z.preprocess(
    value => value === '' || value === null || value === undefined ? undefined : value,
    z.union([z.coerce.number(), z.boolean()]).optional()
);

const AccountTypeSchema = z.enum(['ASSET', 'LIABILITY', 'EQUITY', 'REVENUE', 'EXPENSE']);
const SourceTypeSchema = z.enum([
    'POS_SALES',
    'POS_RETURNS',
    'POS_DELIVERY_COLLECTION',
    'INVENTORY',
    'PURCHASE_INVOICE',
    'PURCHASE_RETURN',
    'SALES_INVOICE',
    'SALES_RETURN',
    'MANUAL',
    'SYSTEM',
    'REVERSAL',
    'SUPPLIER_PAYMENT',
    'CUSTOMER_RECEIPT',
    'OPENING_BALANCE'
]);

const AccountCreateSchema = z.object({
    code: z.string().trim().min(1),
    name: z.string().trim().min(1),
    type: AccountTypeSchema,
    parent_id: nullableNumberSchema,
    is_active: optionalActiveSchema,
    branch_id: nullableNumberSchema
}).passthrough();

const AccountUpdateSchema = AccountCreateSchema.omit({ branch_id: true }).partial().passthrough();

const JournalLineBodySchema = z.object({
    account_id: z.coerce.number().int().positive(),
    debit: z.coerce.number().min(0).default(0),
    credit: z.coerce.number().min(0).default(0),
    description: optionalTextSchema
}).passthrough();

const OpeningBalanceBodySchema = z.object({
    date: z.string().min(1),
    description: z.string().trim().min(1).optional(),
    lines: z.array(JournalLineBodySchema).min(1)
}).strict();

const JournalEntryBodySchema = z.object({
    date: z.string().min(1),
    description: z.string().min(1),
    source_type: SourceTypeSchema.optional().default('MANUAL'),
    source_id: optionalTextSchema,
    allowUnbalanced: z.coerce.boolean().optional(),
    unbalancedReason: optionalTextSchema,
    unbalanced_reason: optionalTextSchema,
    lines: z.array(JournalLineBodySchema).min(2)
}).passthrough();

const JournalEntryUpdateBodySchema = z.object({
    date: z.string().min(1),
    description: z.string().min(1),
    unbalancedReason: optionalTextSchema,
    unbalanced_reason: optionalTextSchema,
    lines: z.array(JournalLineBodySchema).min(2)
}).passthrough();

export async function accountingRoutes(fastify: FastifyInstance) {
    const db = getDB();
    const accountingService = new AccountingService(db);
    const statementService = new FinancialStatementService(db);

    fastify.post('/accounting/accounts', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.ACC_EDIT_COA)]
    }, async (request, reply) => {
        const body = parseBody(AccountCreateSchema, request.body, reply);
        if (!body) return;
        try {
            return accountingService.createAccount({
                code: body.code,
                name: body.name,
                type: body.type,
                parent_id: body.parent_id ?? null,
                is_active: body.is_active ?? 1,
                branch_id: body.branch_id ?? null
            });
        } catch (error: any) {
            reply.status(400).send({ error: error.message });
        }
    });

    fastify.get('/accounting/accounts', {
        preHandler: [authenticate, requireAnyPermission([PERMISSIONS.ACC_VIEW_COA, PERMISSIONS.ACC_CREATE_JOURNAL])]
    }, async (request) => {
        const query = request.query as any;
        const branchId = query.branchId !== undefined ? Number(query.branchId) : undefined;
        return { items: accountingService.listAccounts(query.search, Number.isNaN(branchId) ? undefined : branchId) };
    });

    fastify.put('/accounting/accounts/:id', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.ACC_EDIT_COA)]
    }, async (request, reply) => {
        const { id } = request.params as { id: string };
        const body = parseBody(AccountUpdateSchema, request.body, reply);
        if (!body) return;
        try {
            return accountingService.updateAccount(Number(id), {
                code: body.code,
                name: body.name,
                type: body.type,
                parent_id: body.parent_id ?? null,
                is_active: body.is_active ?? 1
            });
        } catch (error: any) {
            reply.status(400).send({ error: error.message });
        }
    });

    fastify.delete('/accounting/accounts/:id', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.ACC_EDIT_COA)]
    }, async (request, reply) => {
        const { id } = request.params as { id: string };
        try {
            return accountingService.deleteAccount(Number(id));
        } catch (error: any) {
            reply.status(400).send({ error: error.message });
        }
    });

    fastify.post('/accounting/entries', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.ACC_CREATE_JOURNAL), auditAction('Accounting.CreateEntry')]
    }, async (request, reply) => {
        const body = parseBody(JournalEntryBodySchema, request.body, reply);
        if (!body) return;
        try {
            const user = request.user;
            if (!body.lines || body.lines.length < 2) {
                reply.status(400).send({ error: 'At least two lines are required.' });
                return;
            }
            const entry = accountingService.createJournalEntry({
                date: body.date,
                description: body.description,
                source_type: body.source_type || 'MANUAL',
                source_id: body.source_id,
                branch_id: user?.branchId ?? null,
                lines: body.lines
            }, {
                allowUnbalanced: Boolean(body.allowUnbalanced),
                unbalancedReason: body.unbalancedReason ?? body.unbalanced_reason
            });
            return entry;
        } catch (error: any) {
            reply.status(400).send({ error: error.message });
        }
    });

    fastify.post('/accounting/opening-balances', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.ACC_CREATE_JOURNAL), auditAction('Accounting.OpeningBalanceCreate')]
    }, async (request, reply) => {
        const body = parseBody(OpeningBalanceBodySchema, request.body, reply);
        if (!body) return;
        try {
            return accountingService.createOpeningBalanceEntry({
                date: body.date,
                description: body.description,
                branchId: request.user?.branchId ?? null,
                createdBy: request.user?.userId ?? null,
                lines: body.lines
            });
        } catch (error: any) {
            reply.status(400).send({ error: error.message });
        }
    });

    fastify.get('/accounting/opening-balances', {
        preHandler: [authenticate, requireAnyPermission([PERMISSIONS.ACC_VIEW_REPORTS, PERMISSIONS.ACC_CREATE_JOURNAL])]
    }, async (request) => {
        const query = request.query as { branchId?: string };
        const requestedBranchId = query.branchId === undefined ? request.user?.branchId : Number(query.branchId);
        return {
            items: accountingService.listOpeningBalanceEntries(
                requestedBranchId === null || requestedBranchId === undefined || Number.isNaN(Number(requestedBranchId))
                    ? undefined
                    : Number(requestedBranchId)
            )
        };
    });

    fastify.post('/accounting/entries/:id/post', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.ACC_POST_JOURNAL), auditAction('Accounting.PostEntry')]
    }, async (request, reply) => {
        const { id } = request.params as { id: string };
        const user = request.user;
        try {
            accountingService.postEntry(id, user?.userId);
            return { success: true };
        } catch (error: any) {
            reply.status(400).send({ error: error.message });
        }
    });

    fastify.get('/accounting/reports/trial-balance', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.ACC_VIEW_REPORTS)]
    }, async (request) => {
        const query = request.query as any;
        const branchId = query.branchId !== undefined ? Number(query.branchId) : undefined;
        return accountingService.getTrialBalance({
            startDate: query.startDate,
            endDate: query.endDate,
            branchId: Number.isNaN(branchId) ? undefined : branchId
        });
    });

    fastify.get('/accounting/reports/income-statement', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.ACC_VIEW_REPORTS)]
    }, async (request) => {
        const query = request.query as any;
        const branchId = query.branchId !== undefined ? Number(query.branchId) : undefined;
        return statementService.getIncomeStatement({
            startDate: query.startDate,
            endDate: query.endDate,
            branchId: Number.isNaN(branchId) ? undefined : branchId
        });
    });

    fastify.get('/accounting/reports/balance-sheet', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.ACC_VIEW_REPORTS)]
    }, async (request) => {
        const query = request.query as any;
        const branchId = query.branchId !== undefined ? Number(query.branchId) : undefined;
        return statementService.getBalanceSheet({
            asOfDate: query.asOfDate || query.endDate,
            branchId: Number.isNaN(branchId) ? undefined : branchId
        });
    });

    fastify.get('/accounting/reports/ledger', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.ACC_VIEW_REPORTS)]
    }, async (request, reply) => {
        const query = request.query as any;
        const accountId = Number(query.accountId);
        if (!accountId || Number.isNaN(accountId)) {
            reply.status(400).send({ error: 'accountId is required.' });
            return;
        }
        const branchId = query.branchId !== undefined ? Number(query.branchId) : undefined;
        try {
            return accountingService.getLedgerReport({
                accountId,
                startDate: query.startDate,
                endDate: query.endDate,
                branchId: Number.isNaN(branchId) ? undefined : branchId,
                sourceType: query.sourceType,
                partyType: query.partyType,
                partyId: query.partyId ? Number(query.partyId) : undefined
            });
        } catch (error: any) {
            reply.status(400).send({ error: error.message });
        }
    });

    fastify.get('/accounting/entries', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.ACC_VIEW_REPORTS)]
    }, async (request) => {
        const query = request.query as any;
        const branchId = query.branchId !== undefined ? Number(query.branchId) : undefined;
        return {
            items: accountingService.listJournalEntries({
                status: query.status === 'draft' || query.status === 'posted' ? query.status : undefined,
                startDate: query.startDate,
                endDate: query.endDate,
                search: query.search,
                branchId: Number.isNaN(branchId) ? undefined : branchId
            })
        };
    });

    fastify.get('/accounting/entries/:id', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.ACC_VIEW_REPORTS)]
    }, async (request, reply) => {
        const { id } = request.params as { id: string };
        const entry = accountingService.getJournalEntry(id);
        if (!entry) {
            reply.status(404).send({ error: 'Entry not found' });
            return;
        }
        return entry;
    });

    fastify.put('/accounting/entries/:id', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.ACC_CREATE_JOURNAL), auditAction('Accounting.UpdateEntry')]
    }, async (request, reply) => {
        const { id } = request.params as { id: string };
        const body = parseBody(JournalEntryUpdateBodySchema, request.body, reply);
        if (!body) return;
        try {
            if (!body.lines || body.lines.length < 2) {
                reply.status(400).send({ error: 'At least two lines are required.' });
                return;
            }
            return accountingService.updateJournalEntry(id, {
                date: body.date,
                description: body.description,
                lines: body.lines,
                unbalancedReason: body.unbalancedReason ?? body.unbalanced_reason
            });
        } catch (error: any) {
            reply.status(400).send({ error: error.message });
        }
    });

    fastify.post('/accounting/entries/:id/reverse', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.ACC_REVERSE_JOURNAL), auditAction('Accounting.ReverseEntry')]
    }, async (request, reply) => {
        const { id } = request.params as { id: string };
        const user = request.user;
        try {
            const reversal = accountingService.reverseEntry(id, user?.userId);
            return { id: reversal.id };
        } catch (error: any) {
            reply.status(400).send({ error: error.message });
        }
    });
}
