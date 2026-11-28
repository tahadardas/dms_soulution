import type { Database } from 'better-sqlite3';

export interface CashReconciliation {
    openingCash: number;
    cashSales: number;
    cashIn: number;
    cashRefunds: number;
    cashOut: number;
    expectedCash: number;
}

export class CashReconciliationService {
    constructor(private readonly db: Database) {}

    getSession(sessionId: string): CashReconciliation {
        const session = this.db.prepare('SELECT opening_cash FROM pos_sessions WHERE id = ?').get(sessionId) as { opening_cash: number } | undefined;
        if (!session) throw new Error('Session not found');
        const payments = this.db.prepare(`
            SELECT
                COALESCE(SUM(CASE
                    WHEN p.method = 'CASH'
                     AND p.type IN ('PAYMENT', 'DELIVERY_COLLECTION')
                     AND p.status = 'COMPLETED'
                    THEN CASE
                        WHEN COALESCE(p.base_total_amount, 0) > 0 THEN p.base_total_amount
                        WHEN COALESCE(NULLIF(p.currency_code, ''), 'SYP') = COALESCE(NULLIF(p.base_currency_code, ''), 'SYP')
                             AND COALESCE(p.exchange_rate, 1) = 1 THEN p.amount
                        ELSE 0
                    END
                    ELSE 0
                END), 0) AS cash_sales,
                COALESCE(SUM(CASE
                    WHEN p.method = 'CASH'
                     AND p.type = 'REFUND'
                     AND p.status = 'REFUNDED'
                    THEN CASE
                        WHEN COALESCE(p.base_total_amount, 0) > 0 THEN p.base_total_amount
                        WHEN COALESCE(NULLIF(p.currency_code, ''), 'SYP') = COALESCE(NULLIF(p.base_currency_code, ''), 'SYP')
                             AND COALESCE(p.exchange_rate, 1) = 1 THEN p.amount
                        ELSE 0
                    END
                    ELSE 0
                END), 0) AS cash_refunds
            FROM payments p
            LEFT JOIN orders o ON o.id = p.order_id
            WHERE COALESCE(p.session_id, o.session_id) = ?
        `).get(sessionId) as { cash_sales: number; cash_refunds: number };
        const movements = this.db.prepare(`
            SELECT
                COALESCE(SUM(CASE WHEN type = 'CASH_IN' AND status = 'COMPLETED' THEN amount ELSE 0 END), 0) AS cash_in,
                COALESCE(SUM(CASE WHEN type = 'CASH_OUT' AND status = 'COMPLETED' THEN amount ELSE 0 END), 0) AS cash_out
            FROM cash_movements
            WHERE session_id = ?
        `).get(sessionId) as { cash_in: number; cash_out: number };
        const result = {
            openingCash: Number(session.opening_cash || 0),
            cashSales: Number(payments.cash_sales || 0),
            cashIn: Number(movements.cash_in || 0),
            cashRefunds: Number(payments.cash_refunds || 0),
            cashOut: Number(movements.cash_out || 0),
            expectedCash: 0
        };
        result.expectedCash = result.openingCash + result.cashSales + result.cashIn - result.cashRefunds - result.cashOut;
        return result;
    }

    getOpenSessions(branchId?: number): CashReconciliation {
        const sessions = (branchId !== undefined
            ? this.db.prepare("SELECT id FROM pos_sessions WHERE status = 'OPEN' AND branch_id = ?").all(branchId)
            : this.db.prepare("SELECT id FROM pos_sessions WHERE status = 'OPEN'").all()
        ) as Array<{ id: string }>;
        return sessions.reduce<CashReconciliation>((total, session) => {
            const item = this.getSession(session.id);
            return {
                openingCash: total.openingCash + item.openingCash,
                cashSales: total.cashSales + item.cashSales,
                cashIn: total.cashIn + item.cashIn,
                cashRefunds: total.cashRefunds + item.cashRefunds,
                cashOut: total.cashOut + item.cashOut,
                expectedCash: total.expectedCash + item.expectedCash
            };
        }, { openingCash: 0, cashSales: 0, cashIn: 0, cashRefunds: 0, cashOut: 0, expectedCash: 0 });
    }
}
