import type { Database } from 'better-sqlite3';
import type { POSAddonInput, POSAddonUpdate } from '@dms/shared';

type AddonRow = {
    id: number;
    name: string;
    description: string | null;
    price: number;
    is_active: number;
    created_at: string;
    updated_at: string;
};

export class POSAddonService {
    constructor(private readonly db: Database) {}

    listAddons(options: { includeInactive?: boolean } = {}) {
        const addons = this.db.prepare(`
            SELECT id, name, description, price, is_active, created_at, updated_at
            FROM pos_addons
            ${options.includeInactive ? '' : 'WHERE is_active = 1'}
            ORDER BY is_active DESC, name COLLATE NOCASE, id
        `).all() as AddonRow[];

        const assignments = this.db.prepare(`
            SELECT pap.addon_id, p.id, p.name, p.sku, pap.sort_order
            FROM pos_addon_products pap
            JOIN products p ON p.id = pap.product_id
            ORDER BY pap.sort_order, p.name COLLATE NOCASE, p.id
        `).all() as Array<{ addon_id: number; id: number; name: string; sku: string; sort_order: number }>;
        const byAddon = new Map<number, Array<{ id: number; name: string; sku: string; sort_order: number }>>();
        for (const assignment of assignments) {
            const productList = byAddon.get(assignment.addon_id) || [];
            productList.push({
                id: Number(assignment.id),
                name: assignment.name,
                sku: assignment.sku,
                sort_order: Number(assignment.sort_order || 0)
            });
            byAddon.set(assignment.addon_id, productList);
        }

        return {
            items: addons.map(addon => ({
                ...addon,
                id: Number(addon.id),
                price: Number(addon.price || 0),
                is_active: Number(addon.is_active) === 1,
                products: byAddon.get(Number(addon.id)) || []
            }))
        };
    }

    listEligibleProducts() {
        return {
            items: this.db.prepare(`
                SELECT id, name, sku, price, is_active
                FROM products
                WHERE is_active = 1
                  AND UPPER(COALESCE(type, 'FINISHED_GOOD')) != 'RAW_MATERIAL'
                ORDER BY name COLLATE NOCASE, id
            `).all()
        };
    }

    listForProduct(productId: number) {
        this.requireSellableProduct(productId);
        return {
            items: this.db.prepare(`
                SELECT a.id, a.name, a.description, a.price
                FROM pos_addon_products pap
                JOIN pos_addons a ON a.id = pap.addon_id
                WHERE pap.product_id = ?
                  AND a.is_active = 1
                ORDER BY pap.sort_order, a.name COLLATE NOCASE, a.id
            `).all(productId).map((row: any) => ({ ...row, price: Number(row.price || 0) }))
        };
    }

    create(input: POSAddonInput, userId?: number) {
        this.assertUniqueName(input.name);
        const productIds = this.normalizeProductIds(input.productIds);
        this.assertProducts(productIds);

        const id = this.db.transaction(() => {
            const result = this.db.prepare(`
                INSERT INTO pos_addons (name, description, price, is_active, created_by, updated_by)
                VALUES (?, ?, ?, ?, ?, ?)
            `).run(
                input.name.trim(),
                input.description?.trim() || null,
                Number(input.price),
                input.isActive === false ? 0 : 1,
                userId ?? null,
                userId ?? null
            );
            const addonId = Number(result.lastInsertRowid);
            this.replaceAssignments(addonId, productIds);
            return addonId;
        })();
        return this.get(id);
    }

    update(id: number, input: POSAddonUpdate, userId?: number) {
        const existing = this.requireAddon(id);
        const nextName = input.name?.trim() || existing.name;
        this.assertUniqueName(nextName, id);
        const productIds = input.productIds === undefined
            ? undefined
            : this.normalizeProductIds(input.productIds);
        if (productIds) this.assertProducts(productIds);

        this.db.transaction(() => {
            this.db.prepare(`
                UPDATE pos_addons
                SET name = ?, description = ?, price = ?, is_active = ?,
                    updated_by = ?, updated_at = datetime('now')
                WHERE id = ?
            `).run(
                nextName,
                input.description === undefined ? existing.description : (input.description?.trim() || null),
                input.price === undefined ? Number(existing.price) : Number(input.price),
                input.isActive === undefined ? Number(existing.is_active) : (input.isActive ? 1 : 0),
                userId ?? null,
                id
            );
            if (productIds) this.replaceAssignments(id, productIds);
        })();
        return this.get(id);
    }

    remove(id: number, userId?: number) {
        this.requireAddon(id);
        const used = this.db.prepare('SELECT 1 FROM order_line_addons WHERE addon_id = ? LIMIT 1').get(id);
        if (used) {
            this.db.prepare(`
                UPDATE pos_addons
                SET is_active = 0, updated_by = ?, updated_at = datetime('now')
                WHERE id = ?
            `).run(userId ?? null, id);
            return { success: true, deleted: false, archived: true };
        }
        this.db.prepare('DELETE FROM pos_addons WHERE id = ?').run(id);
        return { success: true, deleted: true, archived: false };
    }

    get(id: number) {
        const row = this.requireAddon(id);
        const products = this.db.prepare(`
            SELECT p.id, p.name, p.sku, pap.sort_order
            FROM pos_addon_products pap
            JOIN products p ON p.id = pap.product_id
            WHERE pap.addon_id = ?
            ORDER BY pap.sort_order, p.name COLLATE NOCASE, p.id
        `).all(id);
        return {
            ...row,
            id: Number(row.id),
            price: Number(row.price || 0),
            is_active: Number(row.is_active) === 1,
            products
        };
    }

    private requireAddon(id: number): AddonRow {
        const row = this.db.prepare(`
            SELECT id, name, description, price, is_active, created_at, updated_at
            FROM pos_addons
            WHERE id = ?
        `).get(id) as AddonRow | undefined;
        if (!row) throw new Error('الإضافة غير موجودة.');
        return row;
    }

    private requireSellableProduct(productId: number) {
        const row = this.db.prepare(`
            SELECT id
            FROM products
            WHERE id = ?
              AND is_active = 1
              AND UPPER(COALESCE(type, 'FINISHED_GOOD')) != 'RAW_MATERIAL'
        `).get(productId);
        if (!row) throw new Error('المنتج غير موجود أو غير متاح في نقطة البيع.');
    }

    private assertUniqueName(name: string, excludedId?: number) {
        const row = this.db.prepare(`
            SELECT id FROM pos_addons
            WHERE name = ? COLLATE NOCASE
              AND (? IS NULL OR id != ?)
            LIMIT 1
        `).get(name.trim(), excludedId ?? null, excludedId ?? null);
        if (row) throw new Error('يوجد إضافة أخرى بالاسم نفسه.');
    }

    private normalizeProductIds(productIds: number[]): number[] {
        return Array.from(new Set(productIds.map(Number))).filter(id => Number.isInteger(id) && id > 0);
    }

    private assertProducts(productIds: number[]) {
        if (!productIds.length) return;
        const placeholders = productIds.map(() => '?').join(', ');
        const rows = this.db.prepare(`
            SELECT id FROM products
            WHERE id IN (${placeholders})
              AND is_active = 1
              AND UPPER(COALESCE(type, 'FINISHED_GOOD')) != 'RAW_MATERIAL'
        `).all(...productIds) as Array<{ id: number }>;
        if (rows.length !== productIds.length) {
            throw new Error('تتضمن قائمة المنتجات مادة خام أو منتجاً غير فعال.');
        }
    }

    private replaceAssignments(addonId: number, productIds: number[]) {
        this.db.prepare('DELETE FROM pos_addon_products WHERE addon_id = ?').run(addonId);
        const insert = this.db.prepare(`
            INSERT INTO pos_addon_products (addon_id, product_id, sort_order)
            VALUES (?, ?, ?)
        `);
        productIds.forEach((productId, index) => insert.run(addonId, productId, (index + 1) * 10));
    }
}
