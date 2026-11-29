import { Database as DatabaseType } from 'better-sqlite3';

export interface ReconciliationFinding {
    category: string;
    severity: 'CRITICAL' | 'WARNING';
    entityType: string;
    entityId: string;
    branchId: number | null;
    message: string;
    details?: Record<string, unknown>;
}

export interface FinancialReconciliationReport {
    generatedAt: string;
    branchId: number | null;
    summary: {
        totalFindings: number;
        criticalCount: number;
        warningCount: number;
        byCategory: Record<string, number>;
    };
    findings: ReconciliationFinding[];
}

export class FinancialReconciliationService {
    constructor(private readonly db: DatabaseType) {}

    private getDeliveryAccountingPolicy(): 'RECOGNIZE_ON_ORDER' | 'RECOGNIZE_ON_COLLECTION' {
        const row = this.db.prepare("SELECT value FROM settings WHERE key = 'pos'").get() as { value: string } | undefined;
        if (!row) return 'RECOGNIZE_ON_COLLECTION';
        try {
            const parsed = JSON.parse(row.value);
            return parsed?.deliveryAccountingPolicy === 'RECOGNIZE_ON_ORDER'
                ? 'RECOGNIZE_ON_ORDER'
                : 'RECOGNIZE_ON_COLLECTION';
        } catch {
            return 'RECOGNIZE_ON_COLLECTION';
        }
    }

    runReport(filters: { branchId?: number | null; startDate?: string; endDate?: string } = {}): FinancialReconciliationReport {
        const branchId = filters.branchId !== undefined && filters.branchId !== null
            ? Number(filters.branchId)
            : null;
        const findings: ReconciliationFinding[] = [];
        const branchFilter = (alias: string) => branchId !== null ? ` AND ${alias}.branch_id = ?` : '';
        const branchParam = branchId !== null ? [branchId] : [];

        // 1. Unbalanced journal entries
        const unbalanced = this.db.prepare(`
            SELECT je.id, je.branch_id, je.source_type, je.source_id, je.posted,
                   COALESCE(SUM(COALESCE(jl.base_debit, jl.debit, 0)), 0) AS sum_debit,
                   COALESCE(SUM(COALESCE(jl.base_credit, jl.credit, 0)), 0) AS sum_credit
            FROM journal_entries je
            LEFT JOIN journal_lines jl ON jl.entry_id = je.id
            WHERE 1=1 ${branchFilter('je')}
            GROUP BY je.id
            HAVING ABS(sum_debit - sum_credit) > 0.005
        `).all(...branchParam) as any[];
        for (const row of unbalanced) {
            findings.push({
                category: 'UNBALANCED_JOURNAL',
                severity: Number(row.posted) === 1 ? 'CRITICAL' : 'WARNING',
                entityType: 'JOURNAL_ENTRY',
                entityId: String(row.id),
                branchId: row.branch_id ?? null,
                message: `Journal entry ${row.id} is unbalanced (${row.sum_debit} vs ${row.sum_credit}).`,
                details: { posted: Number(row.posted), sumDebit: row.sum_debit, sumCredit: row.sum_credit, sourceType: row.source_type, sourceId: row.source_id }
            });
        }

        // 2. Orphan journal lines
        const orphanLines = this.db.prepare(`
            SELECT jl.id, jl.entry_id, jl.account_id
            FROM journal_lines jl
            LEFT JOIN journal_entries je ON je.id = jl.entry_id
            LEFT JOIN accounts a ON a.id = jl.account_id
            WHERE je.id IS NULL OR a.id IS NULL
        `).all() as any[];
        for (const row of orphanLines) {
            findings.push({
                category: 'ORPHAN_JOURNAL_LINE',
                severity: 'CRITICAL',
                entityType: 'JOURNAL_LINE',
                entityId: String(row.id),
                branchId: null,
                message: `Journal line ${row.id} references missing entry (${row.entry_id}) or account (${row.account_id}).`,
                details: { entryId: row.entry_id, accountId: row.account_id }
            });
        }

        // 3a. Orphan payments without a valid order
        const orphanPayments = this.db.prepare(`
            SELECT p.id, p.order_id, p.session_id, p.type, p.method, COALESCE(p.base_total_amount, p.amount) AS base_amount
            FROM payments p
            LEFT JOIN orders o ON o.id = p.order_id
            LEFT JOIN pos_sessions ps ON ps.id = p.session_id
            WHERE o.id IS NULL
              ${branchId !== null ? ' AND ps.branch_id = ?' : ''}
        `).all(...branchParam) as any[];
        for (const row of orphanPayments) {
            findings.push({
                category: 'ORPHAN_PAYMENT',
                severity: 'CRITICAL',
                entityType: 'PAYMENT',
                entityId: String(row.id),
                branchId: null,
                message: `Payment ${row.id} references missing order (${row.order_id}).`,
                details: { orderId: row.order_id, sessionId: row.session_id, type: row.type, method: row.method, baseAmount: row.base_amount }
            });
        }

        // 3b. Cross-branch payment/session links
        const crossBranchPayments = this.db.prepare(`
            SELECT p.id, p.order_id, p.session_id, o.branch_id AS order_branch_id, ps.branch_id AS session_branch_id
            FROM payments p
            JOIN orders o ON o.id = p.order_id
            JOIN pos_sessions ps ON ps.id = p.session_id
            WHERE o.branch_id IS NOT NULL
              AND ps.branch_id IS NOT NULL
              AND o.branch_id <> ps.branch_id
              ${branchId !== null ? ' AND (o.branch_id = ? OR ps.branch_id = ?)' : ''}
        `).all(...(branchId !== null ? [branchId, branchId] : [])) as any[];
        for (const row of crossBranchPayments) {
            findings.push({
                category: 'CROSS_BRANCH_PAYMENT',
                severity: 'CRITICAL',
                entityType: 'PAYMENT',
                entityId: String(row.id),
                branchId: row.order_branch_id ?? null,
                message: `Payment ${row.id} links order branch ${row.order_branch_id} to session branch ${row.session_branch_id}.`,
                details: { orderId: row.order_id, sessionId: row.session_id, orderBranchId: row.order_branch_id, sessionBranchId: row.session_branch_id }
            });
        }

        // 3c. Unlinked regular sale payments (PAYMENT must have POS_SALES entry)
        const unlinkedSalePayments = this.db.prepare(`
            SELECT p.id, p.order_id, o.branch_id, p.type, p.method, COALESCE(p.base_total_amount, p.amount) AS base_amount
            FROM payments p
            JOIN orders o ON o.id = p.order_id
            WHERE p.status = 'COMPLETED'
              AND p.type = 'PAYMENT'
              AND o.status IN ('COMPLETED', 'RETURNED')
              AND NOT EXISTS (
                  SELECT 1 FROM journal_entries je
                  WHERE je.id = o.journal_entry_id
                     OR (je.source_id = p.order_id AND je.source_type = 'POS_SALES')
              )
              ${branchFilter('o')}
        `).all(...branchParam) as any[];
        for (const row of unlinkedSalePayments) {
            findings.push({
                category: 'UNLINKED_PAYMENT',
                severity: 'CRITICAL',
                entityType: 'PAYMENT',
                entityId: String(row.id),
                branchId: row.branch_id ?? null,
                message: `Payment ${row.id} for order ${row.order_id} has no matching POS_SALES journal entry.`,
                details: { orderId: row.order_id, type: row.type, method: row.method, baseAmount: row.base_amount }
            });
        }

        // 3d. Unlinked delivery collections (DELIVERY_COLLECTION must have independent POS_DELIVERY_COLLECTION entry)
        const unlinkedDeliveryCollections = this.db.prepare(`
            SELECT p.id, p.order_id, o.branch_id, p.type, p.method, COALESCE(p.base_total_amount, p.amount) AS base_amount
            FROM payments p
            JOIN orders o ON o.id = p.order_id
            WHERE p.status = 'COMPLETED'
              AND p.type = 'DELIVERY_COLLECTION'
              AND NOT EXISTS (
                  SELECT 1 FROM journal_entries je
                  WHERE je.source_id = p.order_id
                    AND je.source_type = 'POS_DELIVERY_COLLECTION'
              )
              ${branchFilter('o')}
        `).all(...branchParam) as any[];
        for (const row of unlinkedDeliveryCollections) {
            findings.push({
                category: 'UNLINKED_DELIVERY_COLLECTION',
                severity: 'CRITICAL',
                entityType: 'PAYMENT',
                entityId: String(row.id),
                branchId: row.branch_id ?? null,
                message: `Delivery collection payment ${row.id} for order ${row.order_id} has no matching POS_DELIVERY_COLLECTION journal entry.`,
                details: { orderId: row.order_id, type: row.type, method: row.method, baseAmount: row.base_amount }
            });
        }

        // 3e. Returns & refund payments must link to POS_RETURNS where source_id = return.id (NOT order.id)
        const hasStrictLineageCol = (this.db.prepare('PRAGMA table_info(returns)').all() as Array<{ name: string }>)
            .some(col => col.name === 'strict_lineage_version');
        const hasCancelledCol = (this.db.prepare('PRAGMA table_info(journal_entries)').all() as Array<{ name: string }>)
            .some(col => col.name === 'cancelled_at');
        const activeJeJoinFilter = hasCancelledCol ? 'AND je.cancelled_at IS NULL' : '';

        const unlinkedReturns = this.db.prepare(`
            SELECT r.id AS return_id, r.original_order_id AS order_id, o.branch_id, COALESCE(r.base_total_amount, r.total_refund) AS base_amount
            FROM returns r
            JOIN orders o ON o.id = r.original_order_id
            WHERE NOT EXISTS (
                SELECT 1 FROM journal_entries je
                WHERE je.source_id = r.id
                  AND je.source_type = 'POS_RETURNS'
                  ${activeJeJoinFilter}
            )
            ${branchFilter('o')}
        `).all(...branchParam) as any[];
        for (const row of unlinkedReturns) {
            findings.push({
                category: 'UNLINKED_RETURN',
                severity: 'CRITICAL',
                entityType: 'RETURN',
                entityId: String(row.return_id),
                branchId: row.branch_id ?? null,
                message: `Return ${row.return_id} for order ${row.order_id} has no valid non-cancelled POS_RETURNS journal entry (source_id = return.id).`,
                details: { orderId: row.order_id, baseAmount: row.base_amount }
            });
        }

        const draftPendingReturns = this.db.prepare(`
            SELECT r.id AS return_id, r.original_order_id AS order_id, o.branch_id, je.id AS entry_id
            FROM returns r
            JOIN orders o ON o.id = r.original_order_id
            JOIN journal_entries je ON je.source_id = r.id AND je.source_type = 'POS_RETURNS'
            WHERE je.posted = 0
              ${hasCancelledCol ? 'AND je.cancelled_at IS NULL' : ''}
              ${branchFilter('o')}
        `).all(...branchParam) as any[];
        for (const row of draftPendingReturns) {
            findings.push({
                category: 'UNPOSTED_RETURN_DRAFT',
                severity: 'WARNING',
                entityType: 'RETURN',
                entityId: String(row.return_id),
                branchId: row.branch_id ?? null,
                message: `Return ${row.return_id} journal entry ${row.entry_id} is DRAFT awaiting posting.`,
                details: { orderId: row.order_id, journalEntryId: row.entry_id }
            });
        }

        const paymentCols = this.db.prepare('PRAGMA table_info(payments)').all() as Array<{ name: string }>;
        const hasReturnIdColumn = paymentCols.some(col => col.name === 'return_id');

        if (hasReturnIdColumn) {
            const unlinkedLinkedRefunds = this.db.prepare(`
                SELECT p.id, p.order_id, p.return_id, o.branch_id, p.type, p.method, COALESCE(p.base_total_amount, p.amount) AS base_amount
                FROM payments p
                JOIN orders o ON o.id = p.order_id
                LEFT JOIN returns r ON r.id = p.return_id
                LEFT JOIN journal_entries je ON je.source_id = r.id AND je.source_type = 'POS_RETURNS' ${activeJeJoinFilter}
                WHERE p.type = 'REFUND'
                  AND p.status = 'REFUNDED'
                  AND p.return_id IS NOT NULL
                  AND (
                      r.id IS NULL
                      OR r.original_order_id <> p.order_id
                      OR je.id IS NULL
                  )
                  ${branchFilter('o')}
            `).all(...branchParam) as any[];
            for (const row of unlinkedLinkedRefunds) {
                findings.push({
                    category: 'UNLINKED_PAYMENT',
                    severity: 'CRITICAL',
                    entityType: 'PAYMENT',
                    entityId: String(row.id),
                    branchId: row.branch_id ?? null,
                    message: `Refund payment ${row.id} (return_id=${row.return_id}) is missing a valid matching POS_RETURNS journal entry or return record.`,
                    details: { orderId: row.order_id, returnId: row.return_id, type: row.type, method: row.method, baseAmount: row.base_amount }
                });
            }

            if (hasStrictLineageCol) {
                const strictReturnsMissingPayments = this.db.prepare(`
                    SELECT r.id AS return_id, r.original_order_id AS order_id, o.branch_id,
                           COALESCE(r.base_total_amount, r.total_refund) AS return_amount
                    FROM returns r
                    JOIN orders o ON o.id = r.original_order_id
                    WHERE COALESCE(r.strict_lineage_version, 1) >= 2
                      AND COALESCE(r.base_total_amount, r.total_refund) > 0.01
                      AND NOT EXISTS (
                          SELECT 1 FROM payments p
                          WHERE p.return_id = r.id
                            AND p.type = 'REFUND'
                            AND p.status = 'REFUNDED'
                      )
                      ${branchFilter('o')}
                `).all(...branchParam) as any[];
                for (const row of strictReturnsMissingPayments) {
                    findings.push({
                        category: 'UNLINKED_PAYMENT',
                        severity: 'CRITICAL',
                        entityType: 'RETURN',
                        entityId: String(row.return_id),
                        branchId: row.branch_id ?? null,
                        message: `Non-zero return ${row.return_id} has no linked REFUND payment row.`,
                        details: { orderId: row.order_id, returnAmount: row.return_amount }
                    });
                }
            }

            const mismatchedReturnTotals = this.db.prepare(`
                SELECT r.id AS return_id, r.original_order_id AS order_id, o.branch_id,
                       COALESCE(r.base_total_amount, r.total_refund) AS return_amount,
                       COALESCE(SUM(COALESCE(p.base_total_amount, p.amount)), 0) AS refund_payments_total
                FROM returns r
                JOIN orders o ON o.id = r.original_order_id
                LEFT JOIN payments p ON p.return_id = r.id AND p.type = 'REFUND' AND p.status = 'REFUNDED'
                GROUP BY r.id
                HAVING ABS(COALESCE(r.base_total_amount, r.total_refund) - COALESCE(SUM(COALESCE(p.base_total_amount, p.amount)), 0)) > 0.05
                   AND (
                       EXISTS (SELECT 1 FROM payments p2 WHERE p2.return_id = r.id)
                       ${hasStrictLineageCol ? 'OR COALESCE(r.strict_lineage_version, 1) >= 2' : ''}
                   )
                ${branchId !== null ? ' AND o.branch_id = ?' : ''}
            `).all(...branchParam) as any[];
            for (const row of mismatchedReturnTotals) {
                findings.push({
                    category: 'UNLINKED_PAYMENT',
                    severity: 'CRITICAL',
                    entityType: 'RETURN',
                    entityId: String(row.return_id),
                    branchId: row.branch_id ?? null,
                    message: `Return ${row.return_id} refund payments (${row.refund_payments_total}) do not match return total (${row.return_amount}).`,
                    details: { orderId: row.order_id, returnAmount: row.return_amount, refundPaymentsTotal: row.refund_payments_total }
                });
            }

            const inventoryAccountRow = this.db.prepare("SELECT id FROM accounts WHERE code = '1200' LIMIT 1").get() as { id?: number } | undefined;
            if (inventoryAccountRow?.id) {
                const returnCogsMismatches = this.db.prepare(`
                    SELECT
                        r.id AS return_id,
                        r.original_order_id AS order_id,
                        o.branch_id,
                        COALESCE((
                            SELECT SUM(ABS(COALESCE(im.base_quantity, im.quantity)) * COALESCE(im.unit_cost, 0))
                            FROM inventory_movements im
                            WHERE im.reference_id = r.id
                              AND im.type = 'RETURN'
                        ), 0) AS movement_cost,
                        COALESCE((
                            SELECT SUM(jl.debit)
                            FROM journal_entries je
                            JOIN journal_lines jl ON jl.entry_id = je.id
                            WHERE je.source_id = r.id
                              AND je.source_type = 'POS_RETURNS'
                              ${activeJeJoinFilter}
                              AND jl.account_id = ?
                        ), 0) AS journal_inventory_debit
                    FROM returns r
                    JOIN orders o ON o.id = r.original_order_id
                    WHERE 1=1
                      ${branchFilter('o')}
                `).all(inventoryAccountRow.id, ...branchParam) as Array<{
                    return_id: string;
                    order_id: string;
                    branch_id: number | null;
                    movement_cost: number;
                    journal_inventory_debit: number;
                }>;
                for (const row of returnCogsMismatches) {
                    if (Math.abs(Number(row.movement_cost || 0) - Number(row.journal_inventory_debit || 0)) > 0.05) {
                        findings.push({
                            category: 'RETURN_INVENTORY_COGS_MISMATCH',
                            severity: 'CRITICAL',
                            entityType: 'RETURN',
                            entityId: String(row.return_id),
                            branchId: row.branch_id ?? null,
                            message: `Return ${row.return_id} restored inventory movement cost (${row.movement_cost}) differs from journal inventory debit (${row.journal_inventory_debit}).`,
                            details: {
                                orderId: row.order_id,
                                movementCost: row.movement_cost,
                                journalInventoryDebit: row.journal_inventory_debit
                            }
                        });
                    }
                }
            }

            const legacyNullReturnIdRefunds = this.db.prepare(`
                SELECT p.id, p.order_id, o.branch_id, p.type, p.method, COALESCE(p.base_total_amount, p.amount) AS base_amount
                FROM payments p
                JOIN orders o ON o.id = p.order_id
                WHERE p.type = 'REFUND'
                  AND p.status = 'REFUNDED'
                  AND p.return_id IS NULL
                  ${branchFilter('o')}
            `).all(...branchParam) as any[];
            for (const row of legacyNullReturnIdRefunds) {
                findings.push({
                    category: 'LEGACY_REFUND_LINK_UNVERIFIED',
                    severity: 'WARNING',
                    entityType: 'PAYMENT',
                    entityId: String(row.id),
                    branchId: row.branch_id ?? null,
                    message: `Historical refund payment ${row.id} for order ${row.order_id} has return_id = NULL and cannot be deterministically verified.`,
                    details: { orderId: row.order_id, type: row.type, method: row.method, baseAmount: row.base_amount }
                });
            }
        } else {
            const unlinkedRefundPayments = this.db.prepare(`
                SELECT p.id, p.order_id, o.branch_id, p.type, p.method, COALESCE(p.base_total_amount, p.amount) AS base_amount
                FROM payments p
                JOIN orders o ON o.id = p.order_id
                WHERE p.type = 'REFUND'
                  AND p.status = 'REFUNDED'
                  AND NOT EXISTS (
                      SELECT 1 FROM returns r
                      JOIN journal_entries je ON je.source_id = r.id AND je.source_type = 'POS_RETURNS'
                      WHERE r.original_order_id = p.order_id
                  )
                  ${branchFilter('o')}
            `).all(...branchParam) as any[];
            for (const row of unlinkedRefundPayments) {
                findings.push({
                    category: 'UNLINKED_PAYMENT',
                    severity: 'CRITICAL',
                    entityType: 'PAYMENT',
                    entityId: String(row.id),
                    branchId: row.branch_id ?? null,
                    message: `Refund payment ${row.id} for order ${row.order_id} has no matching POS_RETURNS journal entry for a return record.`,
                    details: { orderId: row.order_id, type: row.type, method: row.method, baseAmount: row.base_amount }
                });
            }
        }

        // 3f. Payment currency/FX conflicts
        const paymentCurrencyMismatches = this.db.prepare(`
            SELECT p.id, p.order_id, o.branch_id, p.currency_code, p.base_currency_code, p.exchange_rate, p.amount, p.base_total_amount
            FROM payments p
            LEFT JOIN orders o ON o.id = p.order_id
            WHERE (
                COALESCE(p.exchange_rate, 1) <= 0
                OR (
                    p.currency_code IS NOT NULL AND p.base_currency_code IS NOT NULL
                    AND p.currency_code = p.base_currency_code AND ABS(COALESCE(p.exchange_rate, 1) - 1) > 0.000001
                )
                OR (
                    p.base_total_amount IS NOT NULL AND ABS(p.base_total_amount - (p.amount * COALESCE(p.exchange_rate, 1))) > 0.05
                )
                OR (
                    o.id IS NOT NULL AND o.currency_code IS NOT NULL AND p.currency_code IS NOT NULL
                    AND o.currency_code <> p.currency_code
                )
            )
            ${branchId !== null ? ' AND o.branch_id = ?' : ''}
        `).all(...branchParam) as any[];
        for (const row of paymentCurrencyMismatches) {
            findings.push({
                category: 'PAYMENT_CURRENCY_MISMATCH',
                severity: 'CRITICAL',
                entityType: 'PAYMENT',
                entityId: String(row.id),
                branchId: row.branch_id ?? null,
                message: `Payment ${row.id} has currency or FX conversion mismatch.`,
                details: {
                    orderId: row.order_id,
                    currencyCode: row.currency_code,
                    baseCurrencyCode: row.base_currency_code,
                    exchangeRate: row.exchange_rate
                }
            });
        }

        // 4. Orders missing required journal (honoring deferred policies: UNPAID OPEN_CHECK & RECOGNIZE_ON_COLLECTION pending delivery)
        const deliveryPolicy = this.getDeliveryAccountingPolicy();
        const missingOrderJournals = this.db.prepare(`
            SELECT o.id, o.order_number, o.branch_id, o.status, o.order_type, o.payment_status, o.total_amount
            FROM orders o
            WHERE o.total_amount > 0
              AND o.status <> 'VOID'
              AND (
                  o.status IN ('COMPLETED', 'RETURNED')
                  OR (? = 'RECOGNIZE_ON_ORDER' AND o.status = 'PENDING_DELIVERY' AND o.order_type = 'DELIVERY')
              )
              AND NOT EXISTS (
                  SELECT 1 FROM journal_entries je
                  WHERE (je.id = o.journal_entry_id OR (je.source_id = o.id AND je.source_type IN ('POS_SALES', 'POS_DELIVERY_COLLECTION')))
              )
              ${branchFilter('o')}
        `).all(deliveryPolicy, ...branchParam) as any[];
        for (const row of missingOrderJournals) {
            findings.push({
                category: 'ORDER_MISSING_JOURNAL',
                severity: 'CRITICAL',
                entityType: 'ORDER',
                entityId: String(row.id),
                branchId: row.branch_id ?? null,
                message: `Order ${row.order_number || row.id} (${row.status}) is missing its accounting journal entry.`,
                details: { orderNumber: row.order_number, status: row.status, totalAmount: row.total_amount }
            });
        }

        // 5. Over-refunded orders
        const overRefunded = this.db.prepare(`
            SELECT o.id, o.order_number, o.branch_id,
                   COALESCE(SUM(CASE WHEN p.type IN ('PAYMENT', 'DELIVERY_COLLECTION') AND p.status = 'COMPLETED' THEN COALESCE(p.base_total_amount, p.amount) ELSE 0 END), 0) AS paid_total,
                   COALESCE(SUM(CASE WHEN p.type = 'REFUND' AND p.status = 'REFUNDED' THEN COALESCE(p.base_total_amount, p.amount) ELSE 0 END), 0) AS refund_total
            FROM orders o
            JOIN payments p ON p.order_id = o.id
            WHERE 1=1 ${branchFilter('o')}
            GROUP BY o.id
            HAVING refund_total > paid_total + 0.005
        `).all(...branchParam) as any[];
        for (const row of overRefunded) {
            findings.push({
                category: 'OVER_REFUNDED_ORDER',
                severity: 'CRITICAL',
                entityType: 'ORDER',
                entityId: String(row.id),
                branchId: row.branch_id ?? null,
                message: `Order ${row.order_number || row.id} refunds (${row.refund_total}) exceed collected payments (${row.paid_total}).`,
                details: { paidTotal: row.paid_total, refundTotal: row.refund_total }
            });
        }

        // 6. Invalid session or cross-branch order/session links
        const invalidSessions = this.db.prepare(`
            SELECT o.id, o.order_number, o.branch_id, o.session_id, s.branch_id AS session_branch_id
            FROM orders o
            LEFT JOIN pos_sessions s ON s.id = o.session_id
            WHERE o.session_id IS NOT NULL
              AND (s.id IS NULL OR (o.branch_id IS NOT NULL AND s.branch_id IS NOT NULL AND o.branch_id <> s.branch_id))
              ${branchFilter('o')}
        `).all(...branchParam) as any[];
        for (const row of invalidSessions) {
            findings.push({
                category: 'INVALID_SESSION_LINK',
                severity: 'CRITICAL',
                entityType: 'ORDER',
                entityId: String(row.id),
                branchId: row.branch_id ?? null,
                message: `Order ${row.order_number || row.id} has missing or cross-branch session (${row.session_id}).`,
                details: { orderBranchId: row.branch_id, sessionId: row.session_id, sessionBranchId: row.session_branch_id ?? null }
            });
        }

        // 7. Currency / FX conversion mismatches in journal lines
        const currencyMismatches = this.db.prepare(`
            SELECT jl.id, jl.entry_id, je.branch_id, jl.currency_code, je.base_currency_code, jl.exchange_rate,
                   jl.debit, jl.credit, jl.base_debit, jl.base_credit
            FROM journal_lines jl
            JOIN journal_entries je ON je.id = jl.entry_id
            WHERE (
                COALESCE(jl.exchange_rate, 1) <= 0
                OR (
                    jl.currency_code IS NOT NULL AND je.base_currency_code IS NOT NULL
                    AND jl.currency_code = je.base_currency_code AND ABS(COALESCE(jl.exchange_rate, 1) - 1) > 0.000001
                )
                OR (
                    jl.base_debit IS NOT NULL AND ABS(jl.base_debit - (jl.debit * COALESCE(jl.exchange_rate, 1))) > 0.05
                )
                OR (
                    jl.base_credit IS NOT NULL AND ABS(jl.base_credit - (jl.credit * COALESCE(jl.exchange_rate, 1))) > 0.05
                )
            )
            ${branchFilter('je')}
        `).all(...branchParam) as any[];
        for (const row of currencyMismatches) {
            findings.push({
                category: 'CURRENCY_MISMATCH',
                severity: 'WARNING',
                entityType: 'JOURNAL_LINE',
                entityId: String(row.id),
                branchId: row.branch_id ?? null,
                message: `Journal line ${row.id} has inconsistent currency/FX conversion.`,
                details: {
                    entryId: row.entry_id,
                    currencyCode: row.currency_code,
                    baseCurrencyCode: row.base_currency_code,
                    exchangeRate: row.exchange_rate
                }
            });
        }

        // 8. Duplicate documents on same source record
        const duplicateDocs = this.db.prepare(`
            SELECT source_table, source_id, document_type_code, MIN(branch_id) AS branch_id, COUNT(*) AS cnt
            FROM documents
            WHERE source_table IS NOT NULL AND source_id IS NOT NULL
            ${branchId !== null ? ' AND branch_id = ?' : ''}
            GROUP BY source_table, source_id, document_type_code
            HAVING cnt > 1
        `).all(...branchParam) as any[];
        for (const row of duplicateDocs) {
            findings.push({
                category: 'DUPLICATE_DOCUMENT',
                severity: 'WARNING',
                entityType: 'DOCUMENT',
                entityId: `${row.source_table}:${row.source_id}`,
                branchId: row.branch_id ?? null,
                message: `Duplicate documents (${row.cnt}) found for ${row.source_table} ${row.source_id}.`,
                details: { documentTypeCode: row.document_type_code, count: row.cnt }
            });
        }

        // 9. Inventory stock snapshot vs movement ledger mismatches
        const stockMismatches = this.db.prepare(`
            SELECT st.product_id, st.branch_id, st.quantity_on_hand AS snapshot_qty,
                   COALESCE(SUM(CASE
                       WHEN m.type IN ('IN', 'RETURN', 'TRANSFER_IN') THEN m.quantity
                       WHEN m.type IN ('OUT', 'SALE', 'TRANSFER_OUT', 'RECIPE_CONSUMPTION') THEN -ABS(m.quantity)
                       WHEN m.type = 'ADJUST' THEN m.quantity
                       ELSE 0
                   END), 0) AS ledger_qty
            FROM inventory_stock st
            LEFT JOIN inventory_movements m ON m.product_id = st.product_id AND m.branch_id = st.branch_id
            WHERE 1=1 ${branchFilter('st')}
            GROUP BY st.product_id, st.branch_id
            HAVING ABS(snapshot_qty - ledger_qty) > 0.01
        `).all(...branchParam) as any[];
        for (const row of stockMismatches) {
            findings.push({
                category: 'INVENTORY_SNAPSHOT_MISMATCH',
                severity: 'WARNING',
                entityType: 'INVENTORY_STOCK',
                entityId: `${row.product_id}:${row.branch_id}`,
                branchId: row.branch_id ?? null,
                message: `Product ${row.product_id} branch ${row.branch_id} stock snapshot (${row.snapshot_qty}) differs from movement ledger (${row.ledger_qty}).`,
                details: { productId: row.product_id, snapshotQty: row.snapshot_qty, ledgerQty: row.ledger_qty }
            });
        }

        const byCategory: Record<string, number> = {};
        let criticalCount = 0;
        let warningCount = 0;
        for (const f of findings) {
            byCategory[f.category] = (byCategory[f.category] || 0) + 1;
            if (f.severity === 'CRITICAL') criticalCount += 1;
            else warningCount += 1;
        }

        return {
            generatedAt: new Date().toISOString(),
            branchId,
            summary: {
                totalFindings: findings.length,
                criticalCount,
                warningCount,
                byCategory
            },
            findings
        };
    }
}
