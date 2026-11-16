import type { Database } from 'better-sqlite3';
import crypto from 'crypto';
import { InventoryService } from './inventoryService';
import { SettingsService } from './settingsService';

export interface CreateStocktakeInput {
    branchId: number;
    reason: string;
    notes?: string | null;
    countedAt?: string;
    createdBy?: number | null;
    items: Array<{ productId: number; actualQuantity: number }>;
}

export interface StartCountInput {
    branchId: number;
    reason: string;
    notes?: string | null;
    createdBy?: number | null;
    items: Array<{ productId: number }>;
    stocktakeId?: string | null;
}

export interface SubmitStocktakeInput {
    lines: Array<{ productId: number; actualQuantity: number }>;
    reconcile?: boolean;
    userId?: number | null;
}

export interface StocktakeConflict {
    productId: number;
    productName?: string | null;
    baselineQuantity: number;
    currentQuantity: number;
    countedActual: number;
    movementsSince: Array<{ id: string; date: string; type: string; quantity: number }>;
    message: string;
}

const EPSILON = 0.000001;

export class StocktakeService {
    private readonly inventory: InventoryService;
    private readonly settings: SettingsService;

    constructor(private readonly db: Database) {
        this.inventory = new InventoryService(db);
        this.settings = new SettingsService(db);
    }

    private quantityPrecision(): number {
        const raw = (this.settings.getSettings('inventory') || {}) as Record<string, unknown>;
        const precision = Number(raw.quantityPrecision ?? 2);
        return Number.isInteger(precision) && precision >= 0 && precision <= 3 ? precision : 2;
    }

    private roundToPrecision(value: number): number {
        const precision = this.quantityPrecision();
        const factor = 10 ** precision;
        return Math.round((value + Number.EPSILON) * factor) / factor;
    }

    private assertBranchId(branchId: unknown): number {
        if (!Number.isInteger(branchId) || Number(branchId) <= 0) throw new Error('الفرع مطلوب.');
        return Number(branchId);
    }

    private assertProductId(productId: unknown): number {
        if (!Number.isInteger(productId) || Number(productId) <= 0) {
            throw new Error('معرف الصنف غير صالح.');
        }
        return Number(productId);
    }

    // Strict actual validation: rejects NaN/Infinity, non-numeric types (no
    // silent ""→0 coercion), and any negative count. A recorded negative
    // balance is never itself a countable physical quantity.
    private assertValidActual(value: unknown): number {
        if (typeof value !== 'number' || !Number.isFinite(value)) {
            throw new Error('الكمية الفعلية يجب أن تكون رقمًا صالحًا (مرفوض: NaN/Infinity/نصوص).');
        }
        if (value < 0) {
            throw new Error('الكمية الفعلية لا يمكن أن تكون سالبة.');
        }
        return this.roundToPrecision(value);
    }

    private captureBaseline(branchId: number, productId: number): {
        quantity: number; movementId: string | null; takenAt: string;
    } {
        const stock = this.inventory.getStockLevel({ branchId, productId });
        const lastMovement = this.db.prepare(`
            SELECT id FROM inventory_movements
            WHERE branch_id = ? AND product_id = ?
            ORDER BY rowid DESC LIMIT 1
        `).get(branchId, productId) as { id: string } | undefined;
        return {
            quantity: Number(stock.quantityOnHand || 0),
            movementId: lastMovement?.id ?? null,
            takenAt: new Date().toISOString()
        };
    }

    private movementsSince(branchId: number, productId: number, baselineMovementId: string | null, baselineTakenAt: string | null) {
        if (baselineMovementId) {
            const baselineRow = this.db.prepare(
                'SELECT rowid FROM inventory_movements WHERE id = ?'
            ).get(baselineMovementId) as { rowid: number } | undefined;
            if (baselineRow) {
                return this.db.prepare(`
                    SELECT id, date, type, quantity FROM inventory_movements
                    WHERE branch_id = ? AND product_id = ? AND rowid > ?
                    ORDER BY rowid ASC LIMIT 20
                `).all(branchId, productId, baselineRow.rowid) as Array<{ id: string; date: string; type: string; quantity: number }>;
            }
        }
        return this.db.prepare(`
            SELECT id, date, type, quantity FROM inventory_movements
            WHERE branch_id = ? AND product_id = ?
              AND datetime(created_at) >= datetime(?)
            ORDER BY rowid ASC LIMIT 20
        `).all(branchId, productId, baselineTakenAt || '1970-01-01') as Array<{ id: string; date: string; type: string; quantity: number }>;
    }

    listCandidates(branchId: number, search = '') {
        const query = search.trim();
        const params: any[] = [branchId];
        let filter = '';
        if (query) {
            filter = 'AND (p.name LIKE ? OR p.sku LIKE ?)';
            params.push(`%${query}%`, `%${query}%`);
        }
        return {
            items: this.db.prepare(`
                SELECT p.id, p.name, p.sku, p.type,
                    COALESCE(s.quantity_on_hand, 0) AS expected_quantity,
                    u.abbreviation AS unit_abbr
                FROM products p
                LEFT JOIN inventory_stock s ON s.product_id = p.id AND s.branch_id = ?
                LEFT JOIN units u ON u.id = p.unit_id
                WHERE COALESCE(p.is_active, 1) = 1 ${filter}
                ORDER BY p.name COLLATE NOCASE, p.id
            `).all(...params)
        };
    }

    // Phase 1: freeze a trusted server-side baseline per line. Never trusts the
    // browser clock alone: baseline quantity + latest movement id live in the DB
    // so the draft survives page closes. Merging into an existing DRAFT never
    // duplicates a product (UNIQUE(stocktake_id, product_id)).
    startCount(input: StartCountInput) {
        const branchId = this.assertBranchId(input.branchId);
        if (!String(input.reason || '').trim()) throw new Error('سبب الجرد مطلوب.');
        const productIds: number[] = [];
        const seen = new Set<number>();
        for (const item of input.items || []) {
            const productId = this.assertProductId((item as any)?.productId);
            if (seen.has(productId)) throw new Error('لا تسمح بتسجيل صنف مرتين في نفس الجرد.');
            seen.add(productId);
            productIds.push(productId);
        }
        if (!productIds.length) throw new Error('اختر صنفًا واحدًا على الأقل لبدء العد.');

        const transaction = this.db.transaction(() => {
            let stocktakeId = input.stocktakeId ? String(input.stocktakeId) : null;
            if (stocktakeId) {
                const existing = this.db.prepare('SELECT * FROM stocktakes WHERE id = ?').get(stocktakeId) as any;
                if (!existing) throw new Error('مسودة الجرد غير موجودة.');
                if (existing.status !== 'DRAFT') throw new Error('لا يمكن الإضافة إلى جرد مُعتمد أو ملغى.');
                if (Number(existing.branch_id) !== branchId) throw new Error('فرع المسودة لا يطابق الفرع المطلوب.');
            } else {
                stocktakeId = crypto.randomUUID();
                this.db.prepare(`
                    INSERT INTO stocktakes (id, branch_id, status, reason, notes, counted_at, created_by)
                    VALUES (?, ?, 'DRAFT', ?, ?, ?, ?)
                `).run(
                    stocktakeId, branchId, String(input.reason).trim(),
                    input.notes?.trim() || null, new Date().toISOString(), input.createdBy ?? null
                );
            }
            const added: Array<{ productId: number; baselineQuantity: number; baselineMovementId: string | null }> = [];
            const skipped: number[] = [];
            const insertLine = this.db.prepare(`
                INSERT INTO stocktake_lines (
                    stocktake_id, product_id, expected_quantity, actual_quantity, difference, movement_id,
                    baseline_quantity, baseline_movement_id, baseline_taken_at, posted_at
                ) VALUES (?, ?, ?, ?, 0, NULL, ?, ?, ?, NULL)
            `);
            for (const productId of productIds) {
                const already = this.db.prepare(
                    'SELECT id FROM stocktake_lines WHERE stocktake_id = ? AND product_id = ?'
                ).get(stocktakeId, productId) as { id: number } | undefined;
                if (already) {
                    skipped.push(productId);
                    continue;
                }
                const baseline = this.captureBaseline(branchId, productId);
                insertLine.run(
                    stocktakeId, productId, baseline.quantity, baseline.quantity,
                    baseline.quantity, baseline.movementId, baseline.takenAt
                );
                added.push({ productId, baselineQuantity: baseline.quantity, baselineMovementId: baseline.movementId });
            }
            return { id: stocktakeId as string, status: 'DRAFT', added, skipped };
        });
        return transaction();
    }

    // Phase 2: approve the count inside one transaction. A line whose baseline
    // moved (sale/purchase/return since Start Count) is NOT overwritten: it is
    // reported as a conflict with the current balance and later movements, and
    // only non-conflicted lines are posted (draft survives). With
    // reconcile=true the counted actual is rebased onto the new movements
    // (target = actual + (current - baseline)) under one explicit policy.
    // Lines already posted are skipped, so repeating Submit never double-posts.
    submit(stocktakeId: string, input: SubmitStocktakeInput) {
        const id = String(stocktakeId || '');
        if (!id) throw new Error('معرف الجرد مطلوب.');
        const reconcile = input.reconcile === true;
        const requested = new Map<number, number>();
        for (const line of input.lines || []) {
            const productId = this.assertProductId((line as any)?.productId);
            if (requested.has(productId)) throw new Error('لا تسمح بتسجيل صنف مرتين في نفس الجرد.');
            requested.set(productId, this.assertValidActual((line as any)?.actualQuantity));
        }
        if (!requested.size) throw new Error('أدخل الكمية الفعلية لصنف واحد على الأقل.');

        const transaction = this.db.transaction(() => {
            const stocktake = this.db.prepare('SELECT * FROM stocktakes WHERE id = ?').get(id) as any;
            if (!stocktake) throw new Error('عملية الجرد غير موجودة.');
            const branchId = Number(stocktake.branch_id);
            const posted: Array<{ productId: number; actual: number; difference: number; movementId: string | null }> = [];
            const skippedReplay: number[] = [];
            const conflicts: StocktakeConflict[] = [];

            for (const [productId, actual] of requested) {
                const line = this.db.prepare(`
                    SELECT sl.*, p.name AS product_name
                    FROM stocktake_lines sl
                    LEFT JOIN products p ON p.id = sl.product_id
                    WHERE sl.stocktake_id = ? AND sl.product_id = ?
                `).get(id, productId) as any;
                if (!line) {
                    throw new Error(`الصنف ${productId} ليس ضمن أصناف العد — ابدأ عدّه أولًا.`);
                }
                if (line.posted_at) {
                    if (Math.abs(Number(line.actual_quantity) - actual) <= EPSILON) {
                        skippedReplay.push(productId);
                        continue;
                    }
                    throw new Error(`الصنف ${line.product_name || productId} مُعتمد مسبقًا ولا يمكن تعديله.`);
                }
                if (stocktake.status !== 'DRAFT') {
                    throw new Error('لا يمكن الاعتماد على جرد مُعتمد أو ملغى.');
                }

                const baselineQty = Number(line.baseline_quantity ?? line.expected_quantity ?? 0);
                const baselineMovementId = (line.baseline_movement_id as string | null) ?? null;
                const current = this.captureBaseline(branchId, productId);
                const moved = current.movementId !== baselineMovementId
                    || Math.abs(current.quantity - baselineQty) > EPSILON;

                let target = actual;
                if (moved) {
                    if (!reconcile) {
                        conflicts.push({
                            productId,
                            productName: line.product_name ?? null,
                            baselineQuantity: baselineQty,
                            currentQuantity: current.quantity,
                            countedActual: actual,
                            movementsSince: this.movementsSince(branchId, productId, baselineMovementId, line.baseline_taken_at),
                            message: 'تغير الرصيد بعد بدء العد (بيع/شراء/مرتجع) — أعد العد أو اعتمد مع التسوية.'
                        });
                        continue;
                    }
                    target = this.roundToPrecision(actual + (current.quantity - baselineQty));
                    if (target < 0) {
                        conflicts.push({
                            productId,
                            productName: line.product_name ?? null,
                            baselineQuantity: baselineQty,
                            currentQuantity: current.quantity,
                            countedActual: actual,
                            movementsSince: this.movementsSince(branchId, productId, baselineMovementId, line.baseline_taken_at),
                            message: 'التسوية تعطي رصيدًا سالبًا — أعد العد الفعلي.'
                        });
                        continue;
                    }
                }

                const delta = this.roundToPrecision(target - current.quantity);
                let movementId: string | null = null;
                if (Math.abs(delta) > EPSILON) {
                    const result = this.inventory.adjustStock({
                        branchId,
                        productId,
                        quantityDelta: delta,
                        reason: `جرد مخزون: ${String(stocktake.reason || '').trim() || 'تسوية جرد'}`,
                        referenceId: `STOCKTAKE:${id}:${productId}`,
                        sourceType: 'STOCKTAKE',
                        description: stocktake.notes || null,
                        createdBy: input.userId ?? stocktake.created_by ?? null,
                        allowNegativeStock: true
                    });
                    movementId = result.movementId;
                }
                this.db.prepare(`
                    UPDATE stocktake_lines
                    SET actual_quantity = ?, difference = ?, movement_id = ?, posted_at = datetime('now')
                    WHERE id = ?
                `).run(actual, delta, movementId, line.id);
                posted.push({ productId, actual, difference: delta, movementId });
            }

            const remaining = (this.db.prepare(
                'SELECT COUNT(*) AS count FROM stocktake_lines WHERE stocktake_id = ? AND posted_at IS NULL'
            ).get(id) as { count: number }).count;
            const status = remaining === 0 ? 'POSTED' : 'DRAFT';
            if (status !== stocktake.status) {
                this.db.prepare("UPDATE stocktakes SET status = ? WHERE id = ?").run(status, id);
            }
            return { id, status, posted, skippedReplay, conflicts };
        });
        return transaction();
    }

    cancel(stocktakeId: string) {
        const id = String(stocktakeId || '');
        if (!id) throw new Error('معرف الجرد مطلوب.');
        const stocktake = this.db.prepare('SELECT status FROM stocktakes WHERE id = ?').get(id) as any;
        if (!stocktake) throw new Error('عملية الجرد غير موجودة.');
        if (stocktake.status !== 'DRAFT') throw new Error('لا يمكن إلغاء جرد مُعتمد.');
        this.db.prepare("UPDATE stocktakes SET status = 'CANCELLED' WHERE id = ?").run(id);
        return { id, status: 'CANCELLED' };
    }

    create(input: CreateStocktakeInput) {
        if (!Number.isInteger(input.branchId) || input.branchId <= 0) throw new Error('الفرع مطلوب.');
        if (!String(input.reason || '').trim()) throw new Error('سبب الجرد مطلوب.');
        const uniqueItems = new Map<number, number>();
        for (const item of input.items || []) {
            const productId = this.assertProductId((item as any)?.productId);
            if (uniqueItems.has(productId)) throw new Error('لا تسمح بتسجيل صنف مرتين في نفس الجرد.');
            uniqueItems.set(productId, this.assertValidActual((item as any)?.actualQuantity));
        }
        if (!uniqueItems.size) throw new Error('أدخل الكمية الفعلية لصنف واحد على الأقل.');

        const stocktakeId = crypto.randomUUID();
        const countedAt = input.countedAt || new Date().toISOString();
        const transaction = this.db.transaction(() => {
            this.db.prepare(`
                INSERT INTO stocktakes (id, branch_id, status, reason, notes, counted_at, created_by)
                VALUES (?, ?, 'POSTED', ?, ?, ?, ?)
            `).run(stocktakeId, input.branchId, input.reason.trim(), input.notes?.trim() || null, countedAt, input.createdBy ?? null);

            const insertLine = this.db.prepare(`
                INSERT INTO stocktake_lines (
                    stocktake_id, product_id, expected_quantity, actual_quantity, difference, movement_id
                ) VALUES (?, ?, ?, ?, ?, ?)
            `);
            let adjustedItems = 0;
            for (const [productId, actualQuantity] of uniqueItems) {
                const stock = this.inventory.getStockLevel({ branchId: input.branchId, productId });
                const expectedQuantity = Number(stock.quantityOnHand || 0);
                const difference = actualQuantity - expectedQuantity;
                let movementId: string | null = null;
                if (Math.abs(difference) > 0.000001) {
                    const result = this.inventory.adjustStock({
                        branchId: input.branchId,
                        productId,
                        quantityDelta: difference,
                        reason: `جرد مخزون: ${input.reason.trim()}`,
                        referenceId: `STOCKTAKE:${stocktakeId}:${productId}`,
                        sourceType: 'STOCKTAKE',
                        description: input.notes?.trim() || null,
                        date: countedAt,
                        createdBy: input.createdBy ?? null,
                        allowNegativeStock: true
                    });
                    movementId = result.movementId;
                    adjustedItems += 1;
                }
                insertLine.run(stocktakeId, productId, expectedQuantity, actualQuantity, difference, movementId);
            }
            return { id: stocktakeId, countedItems: uniqueItems.size, adjustedItems };
        });
        return transaction();
    }

    list(branchId?: number, limit = 50) {
        const clause = branchId ? 'WHERE st.branch_id = ?' : '';
        const params = branchId ? [branchId, limit] : [limit];
        return {
            items: this.db.prepare(`
                SELECT st.*, b.name AS branch_name, u.username AS created_by_name,
                    COUNT(sl.id) AS items_count,
                    SUM(CASE WHEN ABS(sl.difference) > 0.000001 THEN 1 ELSE 0 END) AS adjusted_items_count
                FROM stocktakes st
                JOIN branches b ON b.id = st.branch_id
                LEFT JOIN users u ON u.id = st.created_by
                LEFT JOIN stocktake_lines sl ON sl.stocktake_id = st.id
                ${clause}
                GROUP BY st.id
                ORDER BY st.counted_at DESC
                LIMIT ?
            `).all(...params)
        };
    }

    get(id: string) {
        const stocktake = this.db.prepare(`
            SELECT st.*, b.name AS branch_name, u.username AS created_by_name
            FROM stocktakes st
            JOIN branches b ON b.id = st.branch_id
            LEFT JOIN users u ON u.id = st.created_by
            WHERE st.id = ?
        `).get(id) as any;
        if (!stocktake) return null;
        const items = this.db.prepare(`
            SELECT sl.*, p.name AS product_name, p.sku, u.abbreviation AS unit_abbr
            FROM stocktake_lines sl
            JOIN products p ON p.id = sl.product_id
            LEFT JOIN units u ON u.id = p.unit_id
            WHERE sl.stocktake_id = ?
            ORDER BY p.name COLLATE NOCASE
        `).all(id);
        return { ...stocktake, items };
    }
}
