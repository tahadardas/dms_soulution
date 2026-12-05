import { randomUUID } from 'crypto';
import type { Database } from 'better-sqlite3';
import { InventoryService } from './inventoryService';
import { AccountingService } from './accountingService';
import { SettingsService } from './settingsService';
import { OperationIdempotencyService } from './operationIdempotencyService';
import { AccessScopeService } from './accessScopeService';

type WasteReasonCode = 'EXPIRED' | 'DAMAGED' | 'KITCHEN_WASTE' | 'STAFF_MEAL' | 'OTHER';

type WasteInput = {
    branchId?: number | null;
    productId: number;
    quantity: number;
    reason: string;
    reasonCode: WasteReasonCode;
    referenceId?: string | null;
    notes?: string | null;
    clientOperationUuid?: string;
};

export class WasteService {
    private inventoryService: InventoryService;
    private accountingService: AccountingService;
    private settingsService: SettingsService;

    constructor(private db: Database) {
        this.inventoryService = new InventoryService(db);
        this.accountingService = new AccountingService(db);
        this.settingsService = new SettingsService(db);
    }

    listWaste(filters: { startDate?: string; endDate?: string; branchId?: number; productId?: number } = {}) {
        const where: string[] = [];
        const params: unknown[] = [];
        if (filters.startDate) {
            where.push('date(we.created_at) >= date(?)');
            params.push(filters.startDate);
        }
        if (filters.endDate) {
            where.push('date(we.created_at) <= date(?)');
            params.push(filters.endDate);
        }
        if (filters.branchId) {
            where.push('we.branch_id = ?');
            params.push(filters.branchId);
        }
        if (filters.productId) {
            where.push('we.product_id = ?');
            params.push(filters.productId);
        }

        const items = this.db.prepare(`
            SELECT we.*, p.name as product_name, p.sku
            FROM waste_events we
            JOIN products p ON p.id = we.product_id
            ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
            ORDER BY we.created_at DESC
        `).all(...params);
        return { items };
    }

    /** Records waste once per tracked client operation; a replay returns the first result. */
    createWaste(input: WasteInput, userId?: number | null) {
        const { clientOperationUuid, ...intent } = input;
        const opScope = {
            operationType: 'INVENTORY_WASTE',
            userId: Number(userId || 0),
            branchId: clientOperationUuid ? new AccessScopeService(this.db).actorOperationBranch(Number(userId)) : 0
        };
        return new OperationIdempotencyService(this.db).executeOnce(opScope, clientOperationUuid, intent, 'WASTE_EVENT', () => {
            const response = this.recordWaste(input, userId);
            return { resourceId: response.id, response };
        });
    }

    private recordWaste(input: WasteInput, userId?: number | null) {
        const productId = Number(input.productId);
        const quantity = Number(input.quantity);
        const reason = String(input.reason || '').trim();
        if (!productId || productId <= 0) throw new Error('الصنف مطلوب لتسجيل الهدر.');
        if (quantity <= 0) throw new Error('كمية الهدر يجب أن تكون أكبر من صفر.');
        if (!reason) throw new Error('سبب الهدر مطلوب.');

        const inventorySettings = this.settingsService.getSettings('inventory') || {};
        const id = randomUUID();
        const referenceId = input.referenceId || `WASTE-${id}`;
        const txn = this.db.transaction(() => {
            const movement = this.inventoryService.stockOut({
                branchId: input.branchId ?? null,
                productId,
                quantity,
                type: 'ADJUST',
                referenceId,
                sourceType: 'WASTE',
                description: 'Inventory waste/spoilage',
                reason,
                createdBy: userId ?? null,
                allowNegativeStock: inventorySettings.allowNegativeStock === true
            });

            const totalCost = movement.issuedCost;
            this.db.prepare(`
                INSERT INTO waste_events (
                    id, branch_id, product_id, quantity, reason, reason_code,
                    unit_cost, total_cost, reference_id, notes, created_by
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            `).run(
                id,
                input.branchId ?? null,
                productId,
                quantity,
                reason,
                input.reasonCode,
                movement.unitCost,
                totalCost,
                referenceId,
                input.notes || null,
                userId ?? null
            );

            this.createWasteJournalIfMapped(id, input.branchId ?? null, totalCost, userId ?? null);
            return { id, movementId: movement.movementId, totalCost };
        });
        return txn();
    }

    report(filters: { startDate?: string; endDate?: string; branchId?: number } = {}) {
        const where: string[] = [];
        const params: unknown[] = [];
        if (filters.startDate) {
            where.push('date(created_at) >= date(?)');
            params.push(filters.startDate);
        }
        if (filters.endDate) {
            where.push('date(created_at) <= date(?)');
            params.push(filters.endDate);
        }
        if (filters.branchId) {
            where.push('branch_id = ?');
            params.push(filters.branchId);
        }
        const byReason = this.db.prepare(`
            SELECT reason_code, COUNT(*) as count, SUM(quantity) as quantity, SUM(total_cost) as total_cost
            FROM waste_events
            ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
            GROUP BY reason_code
            ORDER BY total_cost DESC
        `).all(...params);
        const total = this.db.prepare(`
            SELECT COUNT(*) as count, COALESCE(SUM(total_cost), 0) as total_cost
            FROM waste_events
            ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
        `).get(...params);
        return { total, byReason };
    }

    private createWasteJournalIfMapped(wasteId: string, branchId: number | null, totalCost: number, userId: number | null) {
        if (totalCost <= 0) return;
        const inventory = this.db.prepare("SELECT id FROM accounts WHERE system_role = 'INVENTORY' OR code = '1200' ORDER BY system_role = 'INVENTORY' DESC LIMIT 1").get() as { id: number } | undefined;
        const wasteExpense = this.db.prepare(`
            SELECT a.id
            FROM accounts a
            WHERE COALESCE(a.is_active, 1) = 1
              AND NOT EXISTS (SELECT 1 FROM accounts child WHERE child.parent_id = a.id)
              AND (
                  a.system_role = 'WASTE_EXPENSE'
                  OR a.code IN ('5160', '5400', '5410', '5100')
              )
            ORDER BY
                CASE WHEN a.system_role = 'WASTE_EXPENSE' THEN 0 ELSE 1 END,
                CASE a.code WHEN '5160' THEN 0 WHEN '5400' THEN 1 WHEN '5410' THEN 2 WHEN '5100' THEN 3 ELSE 4 END
            LIMIT 1
        `).get() as { id: number } | undefined;
        if (!inventory || !wasteExpense) return;

        const entry = this.accountingService.createJournalEntry({
            date: new Date().toISOString(),
            description: `Waste ${wasteId}`,
            source_type: 'INVENTORY',
            source_id: wasteId,
            branch_id: branchId ?? undefined,
            lines: [
                { account_id: wasteExpense.id, debit: totalCost, credit: 0, description: 'Waste expense' },
                { account_id: inventory.id, debit: 0, credit: totalCost, description: 'Inventory waste reduction' }
            ]
        });
        this.accountingService.postEntry(entry.id!);
    }
}
