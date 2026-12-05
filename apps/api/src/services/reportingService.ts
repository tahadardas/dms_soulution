import Database, { Database as DatabaseType } from 'better-sqlite3';
import { CashReconciliationService } from './cashReconciliationService';

export class ReportingService {
    private db: DatabaseType;

    constructor(db: DatabaseType) {
        this.db = db;
    }

    getDashboardStats(startDate: string, endDate: string, branchId?: number) {
        const branchJournalClause = branchId !== undefined ? 'AND je.branch_id = ?' : '';
        const branchParams: any[] = branchId !== undefined ? [branchId] : [];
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

        const revenue = this.db.prepare(`
            SELECT SUM((${baseCreditExpr}) - (${baseDebitExpr})) as total
            FROM journal_lines jl
            JOIN accounts a ON jl.account_id = a.id
            JOIN journal_entries je ON jl.entry_id = je.id
            WHERE a.type = 'REVENUE'
            AND datetime(je.date) BETWEEN datetime(?) AND datetime(?)
            AND je.posted = 1
            ${branchJournalClause}
        `).get(startDate, endDate, ...branchParams) as { total: number };

        const cogs = this.db.prepare(`
            SELECT SUM((${baseDebitExpr}) - (${baseCreditExpr})) as total
            FROM journal_lines jl
            JOIN accounts a ON jl.account_id = a.id
            JOIN journal_entries je ON jl.entry_id = je.id
            WHERE a.code LIKE '51%' 
            AND datetime(je.date) BETWEEN datetime(?) AND datetime(?)
            AND je.posted = 1
            ${branchJournalClause}
        `).get(startDate, endDate, ...branchParams) as { total: number };

        const stockBranchFilter = branchId !== undefined ? 'WHERE branch_id = ?' : '';
        const lowStock = this.db.prepare(`
            SELECT count(*) as count
            FROM products p
            LEFT JOIN (
                SELECT product_id, SUM(quantity_on_hand) as stock_quantity
                FROM inventory_stock
                ${stockBranchFilter}
                GROUP BY product_id
            ) stock ON stock.product_id = p.id
            WHERE p.min_stock_level IS NOT NULL
              AND COALESCE(stock.stock_quantity, 0) <= p.min_stock_level
              AND p.type = 'RAW_MATERIAL'
        `).get(...branchParams) as { count: number };

        const lowStockItems = this.db.prepare(`
            SELECT p.id, p.name, COALESCE(stock.stock_quantity, 0) as stock_quantity, p.min_stock_level
            FROM products p
            LEFT JOIN (
                SELECT product_id, SUM(quantity_on_hand) as stock_quantity
                FROM inventory_stock
                ${stockBranchFilter}
                GROUP BY product_id
            ) stock ON stock.product_id = p.id
            WHERE p.min_stock_level IS NOT NULL
              AND COALESCE(stock.stock_quantity, 0) <= p.min_stock_level
              AND p.type = 'RAW_MATERIAL'
            ORDER BY stock_quantity ASC
            LIMIT 10
        `).all(...branchParams);

        const orders = this.db.prepare(`
            SELECT count(DISTINCT source_id) as count
            FROM journal_entries je
            WHERE je.source_type = 'POS_SALES'
            AND je.posted = 1
            AND datetime(je.date) BETWEEN datetime(?) AND datetime(?)
            ${branchJournalClause}
        `).get(startDate, endDate, ...branchParams) as { count: number };

        const totalSales = revenue.total || 0;
        const totalCOGS = cogs.total || 0;
        const totalOrders = orders.count || 0;

        const cashOnHand = new CashReconciliationService(this.db).getOpenSessions(branchId).expectedCash;

        return {
            totalSales,
            totalCOGS,
            grossMargin: totalSales - totalCOGS,
            totalOrders,
            averageOrderValue: totalOrders > 0 ? totalSales / totalOrders : 0,
            lowStockCount: lowStock.count || 0,
            lowStockItems,
            cashOnHand
        };
    }

    getDailySales(startDate: string, endDate: string, branchId?: number) {
        const branchClause = branchId !== undefined ? 'AND je.branch_id = ?' : '';
        const params: any[] = [startDate, endDate];
        if (branchId !== undefined) params.push(branchId);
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
        return this.db.prepare(`
            SELECT 
                date(je.date) as date,
                SUM((${baseCreditExpr}) - (${baseDebitExpr})) as revenue
            FROM journal_entries je
            JOIN journal_lines jl ON je.id = jl.entry_id
            JOIN accounts a ON jl.account_id = a.id
            WHERE a.type = 'REVENUE'
            AND datetime(je.date) BETWEEN datetime(?) AND datetime(?)
            AND je.posted = 1
            ${branchClause}
            GROUP BY date(je.date)
            ORDER BY date(je.date)
        `).all(...params);
    }

    getDailyExceptions(branchId?: number) {
        const branchParam = branchId !== undefined && branchId !== null ? Number(branchId) : null;
        const returns = this.db.prepare(`
            SELECT COUNT(*) AS count, COALESCE(SUM(r.total_refund), 0) AS amount
            FROM returns r
            JOIN orders o ON o.id = r.original_order_id
            LEFT JOIN pos_sessions s ON s.id = o.session_id
            WHERE date(r.created_at, 'localtime') = date('now', 'localtime')
              AND (? IS NULL OR COALESCE(o.branch_id, s.branch_id) = ?)
        `).get(branchParam, branchParam) as { count: number; amount: number };
        const voids = this.db.prepare(`
            SELECT COUNT(*) AS count, COALESCE(SUM(o.total_amount), 0) AS amount
            FROM orders o
            LEFT JOIN pos_sessions s ON s.id = o.session_id
            WHERE o.status = 'VOID'
              AND date(o.created_at, 'localtime') = date('now', 'localtime')
              AND (? IS NULL OR COALESCE(o.branch_id, s.branch_id) = ?)
        `).get(branchParam, branchParam) as { count: number; amount: number };
        const highDiscounts = this.db.prepare(`
            SELECT COUNT(*) AS count, COALESCE(SUM(o.discount_amount), 0) AS amount
            FROM orders o
            LEFT JOIN pos_sessions s ON s.id = o.session_id
            WHERE o.status <> 'VOID'
              AND date(o.created_at, 'localtime') = date('now', 'localtime')
              AND COALESCE(o.discount_amount, 0) > 0
              AND COALESCE(o.discount_amount, 0) >= (COALESCE(o.total_amount, 0) + COALESCE(o.discount_amount, 0)) * 0.1
              AND (? IS NULL OR COALESCE(o.branch_id, s.branch_id) = ?)
        `).get(branchParam, branchParam) as { count: number; amount: number };
        const cashVariance = this.db.prepare(`
            SELECT COUNT(*) AS count, COALESCE(SUM(cash_difference), 0) AS amount
            FROM pos_sessions
            WHERE date(end_time, 'localtime') = date('now', 'localtime')
              AND ABS(COALESCE(cash_difference, 0)) > 0.001
              AND (? IS NULL OR branch_id = ?)
        `).get(branchParam, branchParam) as { count: number; amount: number };
        const negativeStock = this.db.prepare(`
            SELECT COUNT(*) AS count
            FROM inventory_stock
            WHERE quantity_on_hand < 0
              AND (? IS NULL OR branch_id = ?)
        `).get(branchParam, branchParam) as { count: number };
        const waste = this.db.prepare(`
            SELECT COUNT(*) AS count, COALESCE(SUM(total_cost), 0) AS amount
            FROM waste_events
            WHERE date(created_at, 'localtime') = date('now', 'localtime')
              AND (? IS NULL OR branch_id = ?)
        `).get(branchParam, branchParam) as { count: number; amount: number };
        const failedPrinting = this.db.prepare(`
            SELECT COUNT(*) AS count
            FROM print_jobs
            WHERE status = 'FAILED'
              AND date(updated_at, 'localtime') = date('now', 'localtime')
              AND (? IS NULL OR branch_id = ?)
        `).get(branchParam, branchParam) as { count: number };
        return {
            returns,
            voids,
            highDiscounts,
            cashVariance,
            negativeStock: { count: Number(negativeStock.count || 0) },
            waste,
            failedPrinting: { count: Number(failedPrinting.count || 0) }
        };
    }

    getSalesReport(filters: { startDate: string; endDate: string; branchId?: number; groupBy?: string }) {
        const branchClause = filters.branchId ? 'AND s.branch_id = ?' : '';
        const groupBy = filters.groupBy || 'item';
        if (groupBy === 'payment') {
            const params: any[] = [filters.startDate, filters.endDate];
            if (filters.branchId) params.push(filters.branchId);
            const basePaymentAmountExpr = `
                CASE
                    WHEN COALESCE(p.base_total_amount, 0) > 0 THEN p.base_total_amount
                    WHEN COALESCE(NULLIF(p.currency_code, ''), 'SYP') = COALESCE(NULLIF(p.base_currency_code, ''), 'SYP')
                         AND COALESCE(p.exchange_rate, 1) = 1 THEN ABS(p.amount)
                    ELSE 0
                END
            `;
            const items = this.db.prepare(`
                SELECT
                    COALESCE(p.method, 'CASH') as key,
                    COALESCE(p.method, 'CASH') as label,
                    COUNT(DISTINCT p.order_id) as orders,
                    SUM(CASE WHEN p.type = 'REFUND' THEN -(${basePaymentAmountExpr}) ELSE (${basePaymentAmountExpr}) END) as revenue,
                    SUM(CASE WHEN p.type IN ('PAYMENT', 'DELIVERY_COLLECTION') AND p.method <> 'CREDIT' THEN (${basePaymentAmountExpr}) ELSE 0 END) as collected_receipts,
                    SUM(CASE WHEN p.type = 'PAYMENT' AND p.method = 'CREDIT' THEN (${basePaymentAmountExpr}) ELSE 0 END) as credit_sales,
                    SUM(CASE WHEN p.type = 'REFUND' THEN (${basePaymentAmountExpr}) ELSE 0 END) as refunds
                FROM payments p
                LEFT JOIN orders o ON o.id = p.order_id
                JOIN pos_sessions s ON s.id = COALESCE(p.session_id, o.session_id)
                WHERE datetime(p.created_at) BETWEEN datetime(?) AND datetime(?)
                  AND (
                    (p.type IN ('PAYMENT', 'DELIVERY_COLLECTION') AND p.status = 'COMPLETED')
                    OR (p.type = 'REFUND' AND p.status = 'REFUNDED')
                  )
                  ${branchClause}
                GROUP BY COALESCE(p.method, 'CASH')
                ORDER BY revenue DESC
            `).all(...params) as any[];

            const pendingBranchClause = filters.branchId ? 'AND COALESCE(o.branch_id, s.branch_id) = ?' : '';
            const pendingParams: any[] = [filters.startDate, filters.endDate];
            if (filters.branchId) pendingParams.push(filters.branchId);
            const pendingDelivery = this.db.prepare(`
                SELECT COALESCE(SUM(
                    CASE
                        WHEN COALESCE(o.base_total_amount, 0) > 0 THEN o.base_total_amount
                        WHEN COALESCE(NULLIF(o.currency_code, ''), 'SYP') = COALESCE(NULLIF(o.base_currency_code, ''), 'SYP')
                             AND COALESCE(o.exchange_rate, 1) = 1 THEN o.total_amount
                        ELSE 0
                    END
                ), 0) as amount
                FROM orders o
                LEFT JOIN pos_sessions s ON s.id = o.session_id
                WHERE o.status = 'PENDING_DELIVERY'
                  AND o.payment_status = 'UNPAID'
                  AND datetime(o.created_at) BETWEEN datetime(?) AND datetime(?)
                  ${pendingBranchClause}
            `).get(...pendingParams) as { amount: number };

            const summary = items.reduce((acc, row) => ({
                revenue: acc.revenue + Number(row.revenue || 0),
                collectedReceipts: acc.collectedReceipts + Number(row.collected_receipts || 0),
                cashCollected: acc.cashCollected + (row.key === 'CASH' ? Number(row.collected_receipts || 0) : 0),
                creditSales: acc.creditSales + Number(row.credit_sales || 0),
                refunds: acc.refunds + Number(row.refunds || 0),
                pendingDelivery: acc.pendingDelivery
            }), {
                revenue: 0,
                collectedReceipts: 0,
                cashCollected: 0,
                creditSales: 0,
                refunds: 0,
                pendingDelivery: Number(pendingDelivery?.amount || 0)
            });

            return { items, groupBy, summary };
        }

        const activityParams: any[] = [filters.startDate, filters.endDate];
        if (filters.branchId) activityParams.push(filters.branchId);
        activityParams.push(filters.startDate, filters.endDate);
        if (filters.branchId) activityParams.push(filters.branchId);

        const keyExpression = groupBy === 'category' ? 'COALESCE(c.id, 0)' : 'p.id';
        const labelExpression = groupBy === 'category' ? "COALESCE(c.name, 'Uncategorized')" : 'p.name';
        const items = this.db.prepare(`
            WITH sales_activity AS (
                SELECT
                    ol.product_id,
                    ol.quantity,
                    ol.total_price as revenue,
                    CASE WHEN COALESCE(ol.cost_recognition_status, 'POSTED') = 'POSTED'
                        THEN COALESCE(ol.cost_at_time, 0) * ol.quantity ELSE 0 END as cost
                FROM order_lines ol
                JOIN orders o ON o.id = ol.order_id
                JOIN pos_sessions s ON s.id = o.session_id
                WHERE datetime(o.created_at) BETWEEN datetime(?) AND datetime(?)
                  AND o.status IN ('COMPLETED', 'RETURNED')
                  ${branchClause}

                UNION ALL

                SELECT
                    ol.product_id,
                    -rl.quantity as quantity,
                    -rl.total_price as revenue,
                    -CASE WHEN COALESCE(ol.cost_recognition_status, 'POSTED') = 'POSTED'
                        THEN COALESCE(ol.cost_at_time, 0) * rl.quantity ELSE 0 END as cost
                FROM return_lines rl
                JOIN returns r ON r.id = rl.return_id
                JOIN order_lines ol ON ol.id = rl.order_line_id
                JOIN orders o ON o.id = r.original_order_id
                JOIN pos_sessions s ON s.id = o.session_id
                WHERE datetime(r.created_at) BETWEEN datetime(?) AND datetime(?)
                  ${branchClause}
            )
            SELECT
                ${keyExpression} as key,
                ${labelExpression} as label,
                ${groupBy === 'category' ? 'NULL' : 'c.name'} as category_name,
                SUM(sa.quantity) as quantity,
                SUM(sa.revenue) as revenue,
                SUM(sa.cost) as cost
            FROM sales_activity sa
            JOIN products p ON p.id = sa.product_id
            LEFT JOIN categories c ON c.id = p.category_id
            GROUP BY ${keyExpression}, ${labelExpression}
            ORDER BY revenue DESC
        `).all(...activityParams);

        return { items, groupBy };
    }

    getSalesTransactions(filters: { startDate: string; endDate: string; branchId?: number; groupBy: string; key: string }) {
        const branchClause = filters.branchId ? 'AND s.branch_id = ?' : '';
        if (filters.groupBy === 'payment') {
            const paymentParams: any[] = [filters.startDate, filters.endDate, filters.key];
            if (filters.branchId) paymentParams.push(filters.branchId);
            const basePaymentAmountExpr = `
                CASE
                    WHEN COALESCE(p.base_total_amount, 0) > 0 THEN p.base_total_amount
                    WHEN COALESCE(NULLIF(p.currency_code, ''), 'SYP') = COALESCE(NULLIF(p.base_currency_code, ''), 'SYP')
                         AND COALESCE(p.exchange_rate, 1) = 1 THEN ABS(p.amount)
                    ELSE 0
                END
            `;

            const items = this.db.prepare(`
                SELECT
                    p.id as id,
                    o.id as order_id,
                    o.order_number,
                    p.created_at,
                    CASE WHEN p.type = 'REFUND' THEN -(${basePaymentAmountExpr}) ELSE (${basePaymentAmountExpr}) END as total_amount,
                    COALESCE(p.method, 'CASH') as payment_method,
                    p.type as transaction_type,
                    je.id as journal_entry_id
                FROM payments p
                LEFT JOIN orders o ON o.id = p.order_id
                JOIN pos_sessions s ON s.id = COALESCE(p.session_id, o.session_id)
                LEFT JOIN journal_entries je ON je.source_id = CASE WHEN p.type = 'REFUND' THEN (
                    SELECT r.id
                    FROM returns r
                    WHERE r.original_order_id = p.order_id
                      AND datetime(r.created_at) = datetime(p.created_at)
                    ORDER BY r.created_at DESC
                    LIMIT 1
                ) ELSE p.order_id END
                AND je.source_type = CASE
                    WHEN p.type = 'REFUND' THEN 'POS_RETURNS'
                    WHEN p.type = 'DELIVERY_COLLECTION' THEN 'POS_DELIVERY_COLLECTION'
                    ELSE 'POS_SALES'
                END
                WHERE datetime(p.created_at) BETWEEN datetime(?) AND datetime(?)
                  AND COALESCE(p.method, 'CASH') = ?
                  AND (
                    (p.type IN ('PAYMENT', 'DELIVERY_COLLECTION') AND p.status = 'COMPLETED')
                    OR (p.type = 'REFUND' AND p.status = 'REFUNDED')
                  )
                  ${branchClause}
                ORDER BY p.created_at DESC
            `).all(...paymentParams);
            return { items };
        }

        const filterClause = filters.groupBy === 'category' ? 'AND COALESCE(p.category_id, 0) = ?' : 'AND p.id = ?';
        const itemParams: any[] = [filters.startDate, filters.endDate, filters.key];
        if (filters.branchId) itemParams.push(filters.branchId);
        itemParams.push(filters.startDate, filters.endDate, filters.key);
        if (filters.branchId) itemParams.push(filters.branchId);
        const items = this.db.prepare(`
            SELECT
                'sale:' || ol.id as id,
                o.id as order_id,
                o.order_number,
                o.created_at,
                p.name as product_name,
                c.name as category_name,
                ol.quantity,
                ol.unit_price,
                ol.total_price,
                CASE WHEN COALESCE(ol.cost_recognition_status, 'POSTED') = 'POSTED'
                    THEN ol.cost_at_time ELSE 0 END as cost_at_time,
                COALESCE(ol.cost_recognition_status, 'POSTED') as cost_recognition_status,
                'PAYMENT' as transaction_type,
                je.id as journal_entry_id
            FROM order_lines ol
            JOIN orders o ON o.id = ol.order_id
            JOIN pos_sessions s ON s.id = o.session_id
            JOIN products p ON p.id = ol.product_id
            LEFT JOIN categories c ON c.id = p.category_id
            LEFT JOIN journal_entries je ON je.source_id = o.id AND je.source_type = 'POS_SALES'
            WHERE datetime(o.created_at) BETWEEN datetime(?) AND datetime(?)
              AND o.status IN ('COMPLETED', 'RETURNED')
              ${filterClause}
              ${branchClause}

            UNION ALL

            SELECT
                'return:' || rl.id as id,
                o.id as order_id,
                o.order_number,
                r.created_at,
                p.name as product_name,
                c.name as category_name,
                -rl.quantity as quantity,
                rl.unit_price,
                -rl.total_price as total_price,
                CASE WHEN COALESCE(ol.cost_recognition_status, 'POSTED') = 'POSTED'
                    THEN ol.cost_at_time ELSE 0 END as cost_at_time,
                COALESCE(ol.cost_recognition_status, 'POSTED') as cost_recognition_status,
                'REFUND' as transaction_type,
                je.id as journal_entry_id
            FROM return_lines rl
            JOIN returns r ON r.id = rl.return_id
            JOIN order_lines ol ON ol.id = rl.order_line_id
            JOIN orders o ON o.id = r.original_order_id
            JOIN pos_sessions s ON s.id = o.session_id
            JOIN products p ON p.id = ol.product_id
            LEFT JOIN categories c ON c.id = p.category_id
            LEFT JOIN journal_entries je ON je.source_id = r.id AND je.source_type = 'POS_RETURNS'
            WHERE datetime(r.created_at) BETWEEN datetime(?) AND datetime(?)
              ${filterClause}
              ${branchClause}
            ORDER BY 3 DESC
        `).all(...itemParams);
        return { items };
    }

    getMarginReport(filters: { startDate: string; endDate: string; branchId?: number; groupBy?: string }) {
        const report = this.getSalesReport({ ...filters, groupBy: filters.groupBy || 'item' });
        const branchClause = filters.branchId ? 'AND s.branch_id = ?' : '';
        const params: any[] = [filters.startDate, filters.endDate];
        if (filters.branchId) params.push(filters.branchId);
        const readiness = this.db.prepare(`
            SELECT COUNT(DISTINCT p.id) AS incomplete_items
            FROM order_lines ol
            JOIN orders o ON o.id = ol.order_id
            JOIN pos_sessions s ON s.id = o.session_id
            JOIN products p ON p.id = ol.product_id
            WHERE datetime(o.created_at) BETWEEN datetime(?) AND datetime(?)
              AND o.status IN ('COMPLETED', 'RETURNED')
              AND p.type <> 'SERVICE'
              AND COALESCE(ol.total_price, 0) > 0
              AND (
                    COALESCE(ol.cost_at_time, 0) <= 0
                    OR COALESCE(ol.cost_recognition_status, 'POSTED') != 'POSTED'
              )
              ${branchClause}
        `).get(...params) as { incomplete_items: number };
        const incompleteCostItems = Number(readiness.incomplete_items || 0);
        return { ...report, costReady: incompleteCostItems === 0, incompleteCostItems };
    }

    getMarginTransactions(filters: { startDate: string; endDate: string; branchId?: number; groupBy: string; key: string }) {
        return this.getSalesTransactions(filters);
    }

    getSessionsReport(filters: { startDate: string; endDate: string; branchId?: number }) {
        const branchClause = filters.branchId ? 'AND s.branch_id = ?' : '';
        const params: any[] = [filters.startDate, filters.endDate];
        if (filters.branchId) params.push(filters.branchId);
        const items = this.db.prepare(`
            SELECT
                s.id as session_id,
                s.start_time,
                s.end_time,
                s.opening_cash,
                s.closing_cash,
                s.expected_cash,
                s.actual_cash,
                s.cash_difference,
                s.cash_difference_reason,
                s.status,
                b.name as branch_name,
                u.username as user_name,
                approver.username as approved_by_name,
                (
                    SELECT COUNT(*)
                    FROM orders o
                    WHERE o.session_id = s.id AND o.status != 'VOID'
                ) as orders_count,
                (
                    SELECT COALESCE(SUM(amount), 0)
                    FROM payments p
                    LEFT JOIN orders o ON o.id = p.order_id
                    WHERE COALESCE(p.session_id, o.session_id) = s.id
                      AND p.type = 'PAYMENT'
                      AND p.method = 'CASH'
                      AND p.status = 'COMPLETED'
                ) as cash_sales,
                (
                    SELECT COALESCE(SUM(amount), 0)
                    FROM payments p
                    LEFT JOIN orders o ON o.id = p.order_id
                    WHERE COALESCE(p.session_id, o.session_id) = s.id
                      AND p.type = 'PAYMENT'
                      AND p.method = 'CARD'
                      AND p.status = 'COMPLETED'
                ) as card_sales,
                (
                    SELECT COALESCE(SUM(amount), 0)
                    FROM payments p
                    LEFT JOIN orders o ON o.id = p.order_id
                    WHERE COALESCE(p.session_id, o.session_id) = s.id
                      AND p.type = 'PAYMENT'
                      AND p.method = 'TRANSFER'
                      AND p.status = 'COMPLETED'
                ) as transfer_sales,
                (
                    SELECT COALESCE(SUM(amount), 0)
                    FROM payments p
                    LEFT JOIN orders o ON o.id = p.order_id
                    WHERE COALESCE(p.session_id, o.session_id) = s.id
                      AND p.type = 'PAYMENT'
                      AND p.method = 'CREDIT'
                      AND p.status = 'COMPLETED'
                ) as credit_sales,
                (
                    SELECT COALESCE(SUM(o.total_amount), 0)
                    FROM orders o
                    WHERE o.session_id = s.id
                      AND o.status = 'PENDING_DELIVERY'
                      AND o.payment_status = 'UNPAID'
                ) as delivery_pending,
                (
                    SELECT COALESCE(SUM(amount), 0)
                    FROM payments p
                    WHERE p.session_id = s.id
                      AND p.type = 'DELIVERY_COLLECTION'
                      AND p.status = 'COMPLETED'
                ) as delivery_collected,
                (
                    SELECT COALESCE(SUM(amount), 0)
                    FROM payments p
                    WHERE p.session_id = s.id
                      AND p.type = 'DELIVERY_COLLECTION'
                      AND p.method = 'CASH'
                      AND p.status = 'COMPLETED'
                ) as delivery_cash_collected,
                (
                    SELECT COALESCE(SUM(amount), 0)
                    FROM payments p
                    WHERE p.session_id = s.id
                      AND p.type = 'REFUND'
                      AND p.method = 'CASH'
                      AND p.status = 'REFUNDED'
                ) as cash_refunds,
                (
                    SELECT COALESCE(SUM(total_refund), 0)
                    FROM returns r
                    JOIN orders o ON o.id = r.original_order_id
                    WHERE o.session_id = s.id
                ) as returns,
                (
                    SELECT COALESCE(SUM(total_amount), 0)
                    FROM orders o
                    WHERE o.session_id = s.id AND o.status = 'VOID'
                ) as voids,
                (
                    SELECT COALESCE(SUM(discount_amount), 0)
                    FROM orders o
                    WHERE o.session_id = s.id AND o.status != 'VOID'
                ) as discounts,
                (
                    SELECT COALESCE(SUM(amount), 0)
                    FROM cash_movements cm
                    WHERE cm.session_id = s.id
                      AND cm.type = 'CASH_IN'
                      AND cm.status = 'COMPLETED'
                ) as cash_in,
                (
                    SELECT COALESCE(SUM(amount), 0)
                    FROM cash_movements cm
                    WHERE cm.session_id = s.id
                      AND cm.type = 'CASH_OUT'
                      AND cm.status = 'COMPLETED'
                ) as cash_out,
                (
                    SELECT COALESCE(SUM(amount), 0)
                    FROM payments p
                    LEFT JOIN orders o ON o.id = p.order_id
                    WHERE COALESCE(p.session_id, o.session_id) = s.id
                      AND p.status = 'COMPLETED'
                      AND p.type IN ('PAYMENT', 'DELIVERY_COLLECTION')
                ) as total_sales
            FROM pos_sessions s
            LEFT JOIN branches b ON b.id = s.branch_id
            LEFT JOIN users u ON u.id = s.user_id
            LEFT JOIN users approver ON approver.id = s.close_approved_by
            WHERE datetime(s.start_time) BETWEEN datetime(?) AND datetime(?)
              ${branchClause}
            ORDER BY s.start_time DESC
        `).all(...params) as Array<Record<string, string | number | null>>;

        return {
            items: items.map(item => {
                const reconciliation = new CashReconciliationService(this.db).getSession(String(item.session_id));
                const computedExpectedCash = reconciliation.expectedCash;
                return {
                    ...item,
                    opening_cash: reconciliation.openingCash,
                    cash_sales: reconciliation.cashSales,
                    cash_in: reconciliation.cashIn,
                    cash_refunds: reconciliation.cashRefunds,
                    cash_out: reconciliation.cashOut,
                    expected_cash: item.status === 'OPEN' || item.expected_cash === null || item.expected_cash === 0
                        ? computedExpectedCash
                        : item.expected_cash,
                    actual_cash: item.actual_cash ?? item.closing_cash ?? null,
                    difference: item.cash_difference ?? (
                        item.actual_cash === null || item.actual_cash === undefined
                            ? null
                            : Number(item.actual_cash) - computedExpectedCash
                    )
                };
            })
        };
    }

    getSessionOrders(filters: { sessionId: string }) {
        const items = this.db.prepare(`
            SELECT 
                o.id as order_id,
                o.order_number,
                o.created_at,
                o.total_amount,
                o.payment_method,
                je.id as journal_entry_id
            FROM orders o
            LEFT JOIN journal_entries je ON je.source_id = o.id AND je.source_type = 'POS_SALES'
            WHERE o.session_id = ?
            ORDER BY o.created_at DESC
        `).all(filters.sessionId);
        return { items };
    }

    getSessionReport(filters: { sessionId: string }) {
        const sessionRow = this.db.prepare(`
            SELECT id, branch_id
            FROM pos_sessions
            WHERE id = ?
        `).get(filters.sessionId) as { id: string; branch_id?: number | null } | undefined;
        if (!sessionRow) throw new Error('جلسة نقطة البيع غير موجودة.');

        const sessionSummaries = this.getSessionsReport({
            startDate: '1900-01-01T00:00:00.000Z',
            endDate: '9999-12-31T23:59:59.999Z',
            branchId: sessionRow.branch_id ?? undefined
        }) as { items: Array<Record<string, any>> };
        const summary = sessionSummaries.items.find(item => item.session_id === filters.sessionId);
        if (!summary) throw new Error('تعذر إنشاء ملخص الجلسة.');

        const orders = this.db.prepare(`
            SELECT
                o.id as order_id,
                o.order_number,
                o.created_at,
                o.status,
                o.order_type,
                o.payment_method,
                o.payment_status,
                o.table_number,
                o.total_amount,
                o.discount_amount,
                o.service_charge,
                o.tips_amount,
                c.name as customer_name
            FROM orders o
            LEFT JOIN customers c ON c.id = o.customer_id
            WHERE o.session_id = ?
            ORDER BY o.created_at
        `).all(filters.sessionId);

        const payments = this.db.prepare(`
            SELECT
                p.id,
                p.order_id,
                o.order_number,
                p.type,
                p.method,
                p.amount,
                p.status,
                p.notes,
                p.created_at
            FROM payments p
            LEFT JOIN orders o ON o.id = p.order_id
            WHERE COALESCE(p.session_id, o.session_id) = ?
            ORDER BY p.created_at
        `).all(filters.sessionId);

        const cashMovements = this.db.prepare(`
            SELECT
                cm.id,
                cm.type,
                cm.method,
                cm.amount,
                cm.reason,
                cm.status,
                cm.created_at,
                creator.username as created_by_name,
                approver.username as approved_by_name
            FROM cash_movements cm
            LEFT JOIN users creator ON creator.id = cm.created_by
            LEFT JOIN users approver ON approver.id = cm.approved_by
            WHERE cm.session_id = ?
            ORDER BY cm.created_at
        `).all(filters.sessionId);

        const returns = this.db.prepare(`
            SELECT
                r.id,
                r.original_order_id,
                o.order_number,
                r.reason,
                r.total_refund,
                r.created_at,
                u.username as created_by_name
            FROM returns r
            JOIN orders o ON o.id = r.original_order_id
            LEFT JOIN users u ON u.id = r.created_by
            WHERE o.session_id = ?
            ORDER BY r.created_at
        `).all(filters.sessionId);

        const products = this.db.prepare(`
            SELECT
                p.id as product_id,
                p.name as product_name,
                SUM(ol.quantity) as sold_quantity,
                SUM(ol.total_price) as gross_sales,
                COALESCE((
                    SELECT SUM(rl.quantity)
                    FROM return_lines rl
                    JOIN returns r ON r.id = rl.return_id
                    JOIN order_lines original_line ON original_line.id = rl.order_line_id
                    JOIN orders original_order ON original_order.id = r.original_order_id
                    WHERE original_order.session_id = ? AND original_line.product_id = p.id
                ), 0) as returned_quantity,
                COALESCE((
                    SELECT SUM(rl.total_price)
                    FROM return_lines rl
                    JOIN returns r ON r.id = rl.return_id
                    JOIN order_lines original_line ON original_line.id = rl.order_line_id
                    JOIN orders original_order ON original_order.id = r.original_order_id
                    WHERE original_order.session_id = ? AND original_line.product_id = p.id
                ), 0) as returned_amount
            FROM order_lines ol
            JOIN orders o ON o.id = ol.order_id
            JOIN products p ON p.id = ol.product_id
            WHERE o.session_id = ? AND o.status != 'VOID'
            GROUP BY p.id, p.name
            ORDER BY gross_sales DESC, p.name
        `).all(filters.sessionId, filters.sessionId, filters.sessionId) as Array<Record<string, any>>;

        return {
            summary,
            orders,
            payments,
            cashMovements,
            returns,
            products: products.map(product => ({
                ...product,
                net_quantity: Number(product.sold_quantity || 0) - Number(product.returned_quantity || 0),
                net_sales: Number(product.gross_sales || 0) - Number(product.returned_amount || 0)
            }))
        };
    }

    getInventoryMovementsReport(filters: { startDate: string; endDate: string; branchId?: number; groupBy?: string }) {
        const branchClause = filters.branchId ? 'AND m.branch_id = ?' : '';
        const params: any[] = [filters.startDate, filters.endDate];
        if (filters.branchId) params.push(filters.branchId);
        const groupBy = filters.groupBy || 'detail';

        if (groupBy === 'product') {
            const items = this.db.prepare(`
                SELECT 
                    p.id as key,
                    p.name as label,
                    SUM(CASE WHEN m.quantity > 0 THEN m.quantity ELSE 0 END) as qty_in,
                    SUM(CASE WHEN m.quantity < 0 THEN ABS(m.quantity) ELSE 0 END) as qty_out,
                    SUM(m.quantity) as net
                FROM inventory_movements m
                JOIN products p ON p.id = m.product_id
                WHERE datetime(m.date) BETWEEN datetime(?) AND datetime(?)
                  ${branchClause}
                GROUP BY p.id
                ORDER BY p.name
            `).all(...params);
            return { items, groupBy };
        }

        if (groupBy === 'type') {
            const items = this.db.prepare(`
                SELECT 
                    m.type as key,
                    m.type as label,
                    SUM(m.quantity) as net
                FROM inventory_movements m
                WHERE datetime(m.date) BETWEEN datetime(?) AND datetime(?)
                  ${branchClause}
                GROUP BY m.type
                ORDER BY m.type
            `).all(...params);
            return { items, groupBy };
        }

        const items = this.db.prepare(`
            SELECT 
                m.*,
                p.name as product_name,
                b.name as branch_name,
                je.id as journal_entry_id
            FROM inventory_movements m
            JOIN products p ON p.id = m.product_id
            LEFT JOIN branches b ON b.id = m.branch_id
            LEFT JOIN journal_entries je ON je.source_id = m.reference_id
            WHERE datetime(m.date) BETWEEN datetime(?) AND datetime(?)
              ${branchClause}
            ORDER BY m.date DESC
        `).all(...params);
        return { items, groupBy };
    }

    getInventoryMovementTransactions(filters: { startDate: string; endDate: string; branchId?: number; groupBy: string; key: string }) {
        const branchClause = filters.branchId ? 'AND m.branch_id = ?' : '';
        const filterClause = filters.groupBy === 'product' ? 'AND m.product_id = ?' : 'AND m.type = ?';

        // Build params in EXACT same order as SQL placeholders:
        // WHERE m.date BETWEEN ?[0] AND ?[1]  ${filterClause} ?[2]  ${branchClause} ?[3]
        const params: any[] = [filters.startDate, filters.endDate];
        params.push(filters.key); // filterClause placeholder
        if (filters.branchId) params.push(filters.branchId); // branchClause placeholder

        const items = this.db.prepare(`
            SELECT 
                m.*,
                p.name as product_name,
                b.name as branch_name,
                je.id as journal_entry_id
            FROM inventory_movements m
            JOIN products p ON p.id = m.product_id
            LEFT JOIN branches b ON b.id = m.branch_id
            LEFT JOIN journal_entries je ON je.source_id = m.reference_id
            WHERE datetime(m.date) BETWEEN datetime(?) AND datetime(?)
              ${filterClause}
              ${branchClause}
            ORDER BY m.date DESC
        `).all(...params);
        return { items };
    }

    getInventoryValuationReport(filters: { asOfDate: string; branchId?: number }) {
        const branchClause = filters.branchId ? 'AND m.branch_id = ?' : '';
        const params: any[] = [filters.asOfDate];
        if (filters.branchId) params.push(filters.branchId);

        const items = this.db.prepare(`
            WITH movement_values AS (
                SELECT
                    m.product_id,
                    m.branch_id,
                    SUM(COALESCE(m.base_quantity, m.quantity)) as quantity_on_hand,
                    SUM(COALESCE(m.base_quantity, m.quantity) * COALESCE(m.unit_cost, 0)) as signed_value
                FROM inventory_movements m
                WHERE datetime(m.date) <= datetime(?)
                  ${branchClause}
                GROUP BY m.product_id, m.branch_id
            )
            SELECT
                mv.product_id,
                p.name as product_name,
                mv.branch_id,
                b.name as branch_name,
                mv.quantity_on_hand,
                CASE
                    WHEN mv.quantity_on_hand != 0 THEN ABS(mv.signed_value / mv.quantity_on_hand)
                    ELSE COALESCE(p.cost, 0)
                END as unit_cost,
                CASE
                    WHEN mv.quantity_on_hand != 0 THEN mv.quantity_on_hand * ABS(mv.signed_value / mv.quantity_on_hand)
                    ELSE 0
                END as inventory_value
            FROM movement_values mv
            JOIN products p ON p.id = mv.product_id
            LEFT JOIN branches b ON b.id = mv.branch_id
            ORDER BY p.name, b.name
        `).all(...params) as any[];

        const totals = items.reduce((acc, row) => ({
            quantity_on_hand: acc.quantity_on_hand + Number(row.quantity_on_hand || 0),
            inventory_value: acc.inventory_value + Number(row.inventory_value || 0)
        }), { quantity_on_hand: 0, inventory_value: 0 });

        return { asOfDate: filters.asOfDate, branchId: filters.branchId ?? null, items, totals };
    }
}
