import type { Database } from 'better-sqlite3';

export interface CashReconciliation {
    openingCash: number;
    cashSales: number;
    cashIn: number;
    cashRefunds: number;
    cashOut: number;
    expectedCash: number;
}

const BASE_PAYMENT_AMOUNT_EXPR = `
    CASE
        WHEN COALESCE(p.base_total_amount, 0) > 0 THEN p.base_total_amount
        WHEN COALESCE(NULLIF(p.currency_code, ''), 'SYP') = COALESCE(NULLIF(p.base_currency_code, ''), 'SYP')
             AND COALESCE(p.exchange_rate, 1) = 1 THEN p.amount
        ELSE 0
    END
`;

export class CashReconciliationService {
    constructor(private readonly db: Database) {}

    getSessionsCashMap(sessionIds: string[]): Map<string, CashReconciliation> {
        const result = new Map<string, CashReconciliation>();
        const uniqueIds = Array.from(new Set(sessionIds.map(id => String(id)).filter(Boolean)));
        if (uniqueIds.length === 0) return result;

        const placeholders = uniqueIds.map(() => '?').join(', ');
        const rows = this.db.prepare(`
            WITH payment_totals AS (
                SELECT
                    COALESCE(p.session_id, o.session_id) AS session_id,
                    COALESCE(SUM(CASE
                        WHEN p.method = 'CASH'
                         AND p.type IN ('PAYMENT', 'DELIVERY_COLLECTION')
                         AND p.status = 'COMPLETED'
                        THEN ${BASE_PAYMENT_AMOUNT_EXPR}
                        ELSE 0
                    END), 0) AS cash_sales,
                    COALESCE(SUM(CASE
                        WHEN p.method = 'CASH'
                         AND p.type = 'REFUND'
                         AND p.status = 'REFUNDED'
                        THEN ${BASE_PAYMENT_AMOUNT_EXPR}
                        ELSE 0
                    END), 0) AS cash_refunds
                FROM payments p
                LEFT JOIN orders o ON o.id = p.order_id
                WHERE COALESCE(p.session_id, o.session_id) IN (${placeholders})
                GROUP BY COALESCE(p.session_id, o.session_id)
            ),
            movement_totals AS (
                SELECT
                    session_id,
                    COALESCE(SUM(CASE WHEN type = 'CASH_IN' AND status = 'COMPLETED' THEN amount ELSE 0 END), 0) AS cash_in,
                    COALESCE(SUM(CASE WHEN type = 'CASH_OUT' AND status = 'COMPLETED' THEN amount ELSE 0 END), 0) AS cash_out
                FROM cash_movements
                WHERE session_id IN (${placeholders})
                GROUP BY session_id
            )
            SELECT
                s.id,
                s.opening_cash,
                COALESCE(pt.cash_sales, 0) AS cash_sales,
                COALESCE(pt.cash_refunds, 0) AS cash_refunds,
                COALESCE(mt.cash_in, 0) AS cash_in,
                COALESCE(mt.cash_out, 0) AS cash_out
            FROM pos_sessions s
            LEFT JOIN payment_totals pt ON pt.session_id = s.id
            LEFT JOIN movement_totals mt ON mt.session_id = s.id
            WHERE s.id IN (${placeholders})
        `).all(...uniqueIds, ...uniqueIds, ...uniqueIds) as Array<{
            id: string;
            opening_cash: number;
            cash_sales: number;
            cash_refunds: number;
            cash_in: number;
            cash_out: number;
        }>;

        for (const row of rows) {
            const openingCash = Number(row.opening_cash || 0);
            const cashSales = Number(row.cash_sales || 0);
            const cashIn = Number(row.cash_in || 0);
            const cashRefunds = Number(row.cash_refunds || 0);
            const cashOut = Number(row.cash_out || 0);
            result.set(row.id, {
                openingCash,
                cashSales,
                cashIn,
                cashRefunds,
                cashOut,
                expectedCash: openingCash + cashSales + cashIn - cashRefunds - cashOut
            });
        }
        return result;
    }

    getSession(sessionId: string): CashReconciliation {
        const mapped = this.getSessionsCashMap([sessionId]).get(sessionId);
        if (!mapped) throw new Error('Session not found');
        return mapped;
    }

    getOpenSessions(branchId?: number): CashReconciliation {
        const sessions = (branchId !== undefined
            ? this.db.prepare("SELECT id FROM pos_sessions WHERE status = 'OPEN' AND branch_id = ?").all(branchId)
            : this.db.prepare("SELECT id FROM pos_sessions WHERE status = 'OPEN'").all()
        ) as Array<{ id: string }>;
        const cashMap = this.getSessionsCashMap(sessions.map(s => s.id));
        let openingCash = 0;
        let cashSales = 0;
        let cashIn = 0;
        let cashRefunds = 0;
        let cashOut = 0;
        let expectedCash = 0;
        for (const item of cashMap.values()) {
            openingCash += item.openingCash;
            cashSales += item.cashSales;
            cashIn += item.cashIn;
            cashRefunds += item.cashRefunds;
            cashOut += item.cashOut;
            expectedCash += item.expectedCash;
        }
        return { openingCash, cashSales, cashIn, cashRefunds, cashOut, expectedCash };
    }
}
