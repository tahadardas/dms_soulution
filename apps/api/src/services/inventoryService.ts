import { Database as DatabaseType } from 'better-sqlite3';
import crypto from 'crypto';
import { InsightService } from './insightService';
import { SettingsService } from './settingsService';
import { OperationIdempotencyService, hashOperationPayload } from './operationIdempotencyService';
import {
    clearStockSnapshot,
    getProductById as getRepositoryProductById,
    getRecipeComponents,
    getStockRow,
    insertInventoryMovement,
    InventoryMovementType,
    listMovementsForRebuild,
    listProductIdsWithStock,
    ProductStockRow,
    syncLegacyProductStock,
    upsertStockRow
} from '../repositories/inventory.repository';
import { normalizePagination } from '../utils/pagination';
import { AppError } from '../errors/errorContract';

function appendProductSearchFilter(
    rawSearch: string,
    clauses: string[],
    params: unknown[]
): { joinSearch: string } {
    const search = (rawSearch || '').trim();
    if (search.length < 2) {
        return { joinSearch: '' };
    }
    const tokens = search
        .replace(/[^\p{L}\p{N}_]+/gu, ' ')
        .trim()
        .split(/\s+/)
        .filter(Boolean);

    if (tokens.length === 0) {
        const escaped = `%${search.replace(/[\\%_]/g, '\\$&')}%`;
        clauses.push("(p.name LIKE ? ESCAPE '\\' OR COALESCE(p.sku, '') LIKE ? ESCAPE '\\')");
        params.push(escaped, escaped);
        return { joinSearch: '' };
    }

    const ftsQuery = tokens.map(term => `"${term.replace(/"/g, '')}"*`).join(' ');
    clauses.push('products_fts MATCH ?');
    params.push(ftsQuery);
    return { joinSearch: 'JOIN products_fts fts ON p.id = fts.rowid' };
}

export interface ProductExactMatch {
    status: 'MATCHED' | 'AMBIGUOUS' | 'NOT_FOUND';
    matchType?: 'SKU' | 'BARCODE' | 'NAME';
    matchCount: number;
    candidates: Array<{
        id: number;
        name: string;
        sku: string;
        type: string;
        price: number;
        cost: number;
        is_active: number;
        unit_id: number | null;
        unit_name: string | null;
        unit_abbr: string | null;
    }>;
}

export function normalizeProductReference(value: unknown): string {
    return String(value ?? '').normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase();
}

export interface ProductFilters {
    search?: string;
    categoryId?: number;
    type?: string;
    isActive?: boolean;
    page?: number;
    pageSize?: number;
}

export interface ProductInput {
    name: string;
    sku?: string;
    type: string;
    price: number;
    description?: string | null;
    image_url?: string | null;
    image_path?: string | null;
    thumbnail_url?: string | null;
    min_stock_level?: number | null;
    category_id?: number | null;
    unit_id?: number | null;
    base_unit_id?: number | null;
    is_active?: number | boolean;
}

export interface RecipeLineInput {
    ingredient_id: number;
    quantity: number;
    unit_id?: number | null;
    waste_percent?: number | null;
    notes?: string | null;
}

export interface ProductNotePreset {
    id: number;
    product_id: number;
    label: string;
    is_active: number;
    sort_order: number;
    created_by?: number | null;
    created_at?: string | null;
    updated_by?: number | null;
    updated_at?: string | null;
}

export interface ProductNotePresetInput {
    label: string;
    is_active?: number | boolean | null;
    sort_order?: number | null;
}

export interface InventoryItemFilters {
    search?: string;
    categoryId?: number;
    isActive?: boolean;
    branchId?: number;
    page?: number;
    pageSize?: number;
}

export interface MovementFilters {
    startDate?: string;
    endDate?: string;
    type?: string;
    branchId?: number;
    productId?: number;
    page?: number;
    pageSize?: number;
    sortBy?: string;
    sortDir?: string;
}

export interface TransferInput {
    from_branch_id: number;
    to_branch_id: number;
    product_id: number;
    quantity: number;
    reason: string;
    reference_id?: string | null;
    description?: string | null;
    unit_cost?: number | null;
    date?: string;
}

export interface GetStockLevelInput {
    branchId: string | number | null;
    productId: string | number;
}

export interface StockLevelResult {
    branchId: string | number;
    productId: string | number;
    quantityOnHand: number;
    averageCost: number;
}

export interface EnsureStockAvailableInput extends GetStockLevelInput {
    quantity: number;
    allowNegativeStock?: boolean;
}

export interface StockInInput extends GetStockLevelInput {
    quantity: number;
    unitCost?: number | null;
    type?: InventoryMovementType;
    referenceId?: string | null;
    sourceType?: string | null;
    enteredUnitId?: number | null;
    enteredQuantity?: number | null;
    description?: string | null;
    reason?: string | null;
    date?: string;
    createdBy?: number | null;
}

export interface StockOutInput extends GetStockLevelInput {
    quantity: number;
    type?: InventoryMovementType;
    referenceId?: string | null;
    sourceType?: string | null;
    enteredUnitId?: number | null;
    enteredQuantity?: number | null;
    description?: string | null;
    reason?: string | null;
    date?: string;
    createdBy?: number | null;
    allowNegativeStock?: boolean;
}

export interface StockOutResult {
    movementId: string;
    issuedCost: number;
    unitCost: number;
    quantityOnHand: number;
    averageCost: number;
}

export interface AdjustStockInput extends GetStockLevelInput {
    quantityDelta: number;
    unitCost?: number | null;
    reason: string;
    referenceId?: string | null;
    sourceType?: string | null;
    enteredUnitId?: number | null;
    enteredQuantity?: number | null;
    description?: string | null;
    date?: string;
    createdBy?: number | null;
    allowNegativeStock?: boolean;
    clientOperationUuid?: string;
}

export interface TransferStockItemInput {
    productId: string | number;
    quantity: number;
}

export interface TransferStockInput {
    fromBranchId: string | number;
    toBranchId: string | number;
    items: TransferStockItemInput[];
    reason: string;
    referenceId?: string | null;
    description?: string | null;
    date?: string;
    createdBy?: number | null;
    allowNegativeStock?: boolean;
    clientOperationUuid?: string;
}

export interface ReturnStockInput extends GetStockLevelInput {
    quantity: number;
    unitCost?: number | null;
    referenceId: string;
    sourceType?: string | null;
    enteredUnitId?: number | null;
    enteredQuantity?: number | null;
    description?: string | null;
    reason?: string | null;
    date?: string;
    createdBy?: number | null;
}

export interface ConsumeRecipeInput extends GetStockLevelInput {
    quantity: number;
    referenceId: string;
    sourceType?: string | null;
    date?: string;
    createdBy?: number | null;
    allowNegativeStock?: boolean;
}

export interface RebuildStockSnapshotResult {
    rebuiltRows: number;
    warnings: string[];
}

type InventoryMovementInput = {
    date: string;
    type: InventoryMovementType | string;
    product_id: number;
    quantity: number;
    unit_cost?: number | null;
    reference_id?: string | null;
    source_type?: string | null;
    entered_unit_id?: number | null;
    entered_quantity?: number | null;
    description?: string | null;
    branch_id?: number | null;
    reason?: string | null;
    created_by?: number | null;
    clientOperationUuid?: string;
};

export class InventoryService {
    private db: DatabaseType;
    private insightService: InsightService;
    private settingsService: SettingsService;
    private operationIdempotency: OperationIdempotencyService;

    constructor(db: DatabaseType) {
        this.db = db;
        this.insightService = new InsightService(db);
        this.settingsService = new SettingsService(db);
        this.operationIdempotency = new OperationIdempotencyService(db);
    }

    private buildAutomaticProductSku(productId: number): string {
        let sequence = productId;
        while (true) {
            const candidate = `PRD-${String(sequence).padStart(6, '0')}`;
            const existing = this.db.prepare('SELECT 1 FROM products WHERE sku = ?').get(candidate);
            if (!existing) return candidate;
            sequence += 1;
        }
    }

    private normalizeProductInput(product: ProductInput): ProductInput {
        const name = String(product.name || '').trim();
        const type = String(product.type || '').toUpperCase();
        const price = Number(product.price);
        const minStockLevel = product.min_stock_level === null || product.min_stock_level === undefined
            ? null
            : Number(product.min_stock_level);

        if (!name) throw new Error('Product name is required');
        if (!['FINISHED_GOOD', 'RAW_MATERIAL', 'SERVICE'].includes(type)) {
            throw new Error('Invalid product type');
        }
        if (!Number.isFinite(price) || price < 0) throw new Error('Product price must be zero or greater');
        if (minStockLevel !== null && (!Number.isFinite(minStockLevel) || minStockLevel < 0)) {
            throw new Error('Minimum stock level must be zero or greater');
        }

        return {
            ...product,
            name,
            type,
            price,
            min_stock_level: minStockLevel
        };
    }

    createProduct(product: ProductInput, userId?: number) {
        const stmt = this.db.prepare(`
            INSERT INTO products (
                name, sku, type, description, price, cost, stock_quantity, min_stock_level,
                category_id, unit_id, base_unit_id, image_url, image_path, thumbnail_url,
                is_active, pos_sort_order, created_by, updated_by, updated_at
            )
            VALUES (
                @name, @sku, @type, @description, @price, 0, 0, @min_stock_level,
                @category_id, @unit_id, @base_unit_id, @image_url, @image_path, @thumbnail_url,
                @is_active, (SELECT COALESCE(MAX(pos_sort_order), 0) + 10 FROM products),
                @created_by, @updated_by, datetime('now')
            )
        `);
        return this.db.transaction(() => {
            const normalizedProduct = this.normalizeProductInput(product);
            const payload = {
                ...normalizedProduct,
                sku: `__AUTO__${crypto.randomUUID()}`,
                description: normalizedProduct.description ?? null,
                image_url: normalizedProduct.image_url ?? null,
                image_path: normalizedProduct.image_path ?? null,
                thumbnail_url: normalizedProduct.thumbnail_url ?? null,
                min_stock_level: normalizedProduct.min_stock_level ?? null,
                category_id: normalizedProduct.category_id ?? null,
                unit_id: normalizedProduct.unit_id ?? null,
                base_unit_id: normalizedProduct.base_unit_id ?? normalizedProduct.unit_id ?? null,
                is_active: typeof normalizedProduct.is_active === 'boolean'
                    ? (normalizedProduct.is_active ? 1 : 0)
                    : (normalizedProduct.is_active ?? 1),
                created_by: userId ?? null,
                updated_by: userId ?? null
            };
            const info = stmt.run(payload);
            const id = Number(info.lastInsertRowid);
            const sku = this.buildAutomaticProductSku(id);
            this.db.prepare('UPDATE products SET sku = ? WHERE id = ?').run(sku, id);
            return this.getProductById(id);
        })();
    }

    private ensureCategoryExists(categoryId: number | null | undefined): void {
        if (categoryId === null || categoryId === undefined) return;
        const row = this.db.prepare('SELECT id FROM categories WHERE id = ?').get(categoryId) as { id: number } | undefined;
        if (!row) throw new Error(`التصنيف ${categoryId} غير موجود`);
    }

    private ensureUnitExists(unitId: number | null | undefined, fieldName = 'unit'): void {
        if (unitId === null || unitId === undefined) return;
        const row = this.db.prepare('SELECT id FROM units WHERE id = ?').get(unitId) as { id: number } | undefined;
        if (!row) {
            const label = fieldName === 'Base unit' ? 'وحدة القياس الأساسية' : fieldName === 'Recipe unit' ? 'وحدة مكون الوصفة' : 'وحدة القياس';
            throw new Error(`${label} ${unitId} غير موجودة`);
        }
    }

    updateProduct(id: number, updates: Partial<ProductInput>, userId?: number) {
        const current = this.getProductById(id) as (ProductInput & { id: number; sku: string }) | undefined;
        if (!current) throw new Error('Product not found');
        const next = this.normalizeProductInput({
            ...current,
            ...updates,
            sku: current.sku
        });
        // Validate foreign keys before update to provide clear errors instead of raw FK constraint
        this.ensureCategoryExists(next.category_id);
        this.ensureUnitExists(next.unit_id, 'Unit');
        const effectiveBaseUnitId = next.base_unit_id ?? next.unit_id ?? null;
        this.ensureUnitExists(effectiveBaseUnitId, 'Base unit');
        try {
            this.db.prepare(`
            UPDATE products
            SET name = @name,
                sku = @sku,
                type = @type,
                description = @description,
                image_url = @image_url,
                image_path = @image_path,
                thumbnail_url = @thumbnail_url,
                price = @price,
                min_stock_level = @min_stock_level,
                category_id = @category_id,
                unit_id = @unit_id,
                base_unit_id = @base_unit_id,
                is_active = @is_active,
                updated_by = @updated_by,
                updated_at = datetime('now')
            WHERE id = @id
        `).run({
                id,
                name: next.name,
                sku: next.sku,
                type: next.type,
                description: next.description ?? null,
                image_url: next.image_url ?? null,
                image_path: next.image_path ?? null,
                thumbnail_url: next.thumbnail_url ?? null,
                price: next.price,
                min_stock_level: next.min_stock_level ?? null,
                category_id: next.category_id ?? null,
                unit_id: next.unit_id ?? null,
                base_unit_id: effectiveBaseUnitId,
                is_active: typeof next.is_active === 'boolean' ? (next.is_active ? 1 : 0) : (next.is_active ?? 1),
                updated_by: userId ?? null
            });
        } catch (error: unknown) {
            const msg = error instanceof Error ? error.message : String(error);
            if (msg.includes('FOREIGN KEY constraint failed')) {
                throw new Error('بيانات التصنيف أو وحدة القياس غير صحيحة');
            }
            throw error;
        }
        return this.getProductById(id);
    }

    updateProductImage(id: number, imageUrl: string | null, imagePath?: string | null, thumbnailUrl?: string | null) {
        this.db.prepare(`
            UPDATE products
            SET image_url = ?,
                image_path = ?,
                thumbnail_url = ?,
                image_updated_at = CASE WHEN ? IS NOT NULL THEN datetime('now') ELSE image_updated_at END,
                updated_at = datetime('now')
            WHERE id = ?
        `).run(imageUrl, imagePath ?? null, thumbnailUrl ?? null, imageUrl, id);
        return this.getProductById(id);
    }

    archiveProduct(id: number, userId?: number) {
        this.db.prepare(`
            UPDATE products SET is_active = 0, updated_by = ?, updated_at = datetime('now') WHERE id = ?
        `).run(userId ?? null, id);
        return { success: true };
    }

    getProductById(id: number) {
        return this.db.prepare(`
            SELECT p.*, c.name as category_name, u.name as unit_name, u.abbreviation as unit_abbr,
                   bu.name as base_unit_name, bu.abbreviation as base_unit_abbr
            FROM products p
            LEFT JOIN categories c ON c.id = p.category_id
            LEFT JOIN units u ON u.id = p.unit_id
            LEFT JOIN units bu ON bu.id = p.base_unit_id
            WHERE p.id = ?
        `).get(id);
    }

    getProducts(filters: ProductFilters = {}) {
        const { page, pageSize, offset } = normalizePagination(filters, { defaultPageSize: 20, maxPageSize: 200 });
        const clauses: string[] = [];
        const params: any[] = [];
        const { joinSearch } = appendProductSearchFilter(filters.search || '', clauses, params);
        if (filters.categoryId) {
            clauses.push('p.category_id = ?');
            params.push(filters.categoryId);
        }
        if (filters.type) {
            clauses.push('p.type = ?');
            params.push(filters.type);
        }
        if (typeof filters.isActive === 'boolean') {
            clauses.push('p.is_active = ?');
            params.push(filters.isActive ? 1 : 0);
        }

        const whereClause = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';

        const countRow = this.db.prepare(`
            SELECT COUNT(*) as count
            FROM products p
            ${joinSearch}
            ${whereClause}
        `).get(...params) as { count: number };

        const items = this.db.prepare(`
            SELECT p.*, c.name as category_name, u.name as unit_name, u.abbreviation as unit_abbr
            FROM products p
            ${joinSearch}
            LEFT JOIN categories c ON c.id = p.category_id
            LEFT JOIN units u ON u.id = p.unit_id
            ${whereClause}
            ORDER BY p.name
            LIMIT ? OFFSET ?
        `).all(...params, pageSize, offset);

        return { items, total: countRow.count || 0, page, pageSize };
    }

    /**
     * Proves a product reference against the whole catalog: exact SKU first, then exact normalized
     * name. Counts come from SQLite, so uniqueness never depends on a search result page.
     * Barcodes are not part of the product schema.
     */
    matchProductExact(rawQuery: string, filters: { type?: string } = {}): ProductExactMatch {
        const needle = normalizeProductReference(rawQuery);
        if (!needle) return { status: 'NOT_FOUND', matchCount: 0, candidates: [] };
        this.db.function('dms_product_reference', { deterministic: true }, (value: unknown) => normalizeProductReference(value));

        const clauses = ['p.is_active = 1'];
        const params: unknown[] = [];
        if (filters.type) {
            clauses.push('p.type = ?');
            params.push(filters.type);
        }

        for (const [matchType, column] of [['SKU', 'p.sku'], ['NAME', 'p.name']] as const) {
            const where = `WHERE ${[...clauses, `dms_product_reference(${column}) = ?`].join(' AND ')}`;
            const matchCount = (this.db.prepare(`SELECT COUNT(*) AS count FROM products p ${where}`)
                .get(...params, needle) as { count: number }).count;
            if (matchCount === 0) continue;
            const candidates = this.db.prepare(`
                SELECT p.id, p.name, p.sku, p.type, p.price, p.cost, p.is_active, p.unit_id,
                       u.name AS unit_name, u.abbreviation AS unit_abbr
                FROM products p
                LEFT JOIN units u ON u.id = p.unit_id
                ${where}
                ORDER BY p.id
                LIMIT 20
            `).all(...params, needle) as ProductExactMatch['candidates'];
            return { status: matchCount === 1 ? 'MATCHED' : 'AMBIGUOUS', matchType, matchCount, candidates };
        }
        return { status: 'NOT_FOUND', matchCount: 0, candidates: [] };
    }

    getPOSProducts(search: string, page: number, pageSize: number, categoryId?: number) {
        const pagination = normalizePagination({ page, pageSize }, { defaultPageSize: 20, maxPageSize: 200 });
        page = pagination.page;
        pageSize = pagination.pageSize;
        const offset = pagination.offset;
        const clauses: string[] = ['p.is_active = 1', "p.type <> 'RAW_MATERIAL'"];
        const params: any[] = [];
        const { joinSearch } = appendProductSearchFilter(search || '', clauses, params);
        if (categoryId) {
            clauses.push('p.category_id = ?');
            params.push(categoryId);
        }

        const whereClause = `WHERE ${clauses.join(' AND ')}`;

        const countRow = this.db.prepare(`
            SELECT COUNT(*) as count FROM products p ${joinSearch} ${whereClause}
        `).get(...params) as { count: number };

        const items = this.db.prepare(`
            SELECT p.id, p.name, p.sku, p.type, p.description, p.price, p.cost,
                   p.stock_quantity, p.min_stock_level, p.category_id, p.unit_id,
                   p.image_url, p.image_path, p.thumbnail_url,
                   c.name as category_name, u.name as unit_name, u.abbreviation as unit_abbr
            FROM products p
            ${joinSearch}
            LEFT JOIN categories c ON c.id = p.category_id
            LEFT JOIN units u ON u.id = p.unit_id
            ${whereClause}
            ORDER BY p.name
            LIMIT ? OFFSET ?
        `).all(...params, pageSize, offset);

        return { items, total: countRow.count || 0, page, pageSize };
    }

    listCategories(includeInactive = true) {
        const clause = includeInactive ? '' : 'WHERE c.is_active = 1';
        return this.db.prepare(`
            SELECT c.*, ks.name AS kitchen_station_name,
                   (SELECT COUNT(*) FROM products p WHERE p.category_id = c.id AND p.is_active = 1) AS product_count
            FROM categories c
            LEFT JOIN kitchen_stations ks ON ks.id = c.kitchen_station_id
            ${clause}
            ORDER BY c.name COLLATE NOCASE, c.id
        `).all();
    }

    getCategoryById(id: number) {
        return this.db.prepare(`
            SELECT c.*, ks.name AS kitchen_station_name,
                   (SELECT COUNT(*) FROM products p WHERE p.category_id = c.id AND p.is_active = 1) AS product_count
            FROM categories c
            LEFT JOIN kitchen_stations ks ON ks.id = c.kitchen_station_id
            WHERE c.id = ?
        `).get(id);
    }

    private ensureKitchenStationExists(stationId?: number | null): void {
        if (stationId === null || stationId === undefined) return;
        const row = this.db.prepare(
            'SELECT id, is_active FROM kitchen_stations WHERE id = ?'
        ).get(stationId) as { id: number; is_active: number } | undefined;
        if (!row) throw new Error('محطة التحضير المحددة غير موجودة.');
        if (Number(row.is_active) !== 1) throw new Error('محطة التحضير المحددة غير نشطة.');
    }

    private normalizeCategoryName(name: unknown, current?: string): string {
        const normalized = name === undefined ? (current ?? '') : String(name).trim();
        if (!normalized) throw new Error('اسم القسم مطلوب.');
        return normalized;
    }

    private assertCategoryNameAvailable(name: string, excludeId?: number): void {
        const duplicate = this.db.prepare(
            'SELECT id FROM categories WHERE lower(name) = lower(?) AND (? IS NULL OR id <> ?) LIMIT 1'
        ).get(name, excludeId ?? null, excludeId ?? null) as { id: number } | undefined;
        if (duplicate) throw new Error('اسم القسم مستخدم بالفعل.');
    }

    createCategory(data: {
        name: string;
        description?: string | null;
        color?: string | null;
        kitchen_station_id?: number | null;
    }, userId?: number) {
        const name = this.normalizeCategoryName(data.name);
        this.assertCategoryNameAvailable(name);
        const stationId = data.kitchen_station_id ?? null;
        this.ensureKitchenStationExists(stationId);
        const info = this.db.prepare(`
            INSERT INTO categories (name, description, color, kitchen_station_id, is_active, created_by, updated_by, updated_at)
            VALUES (@name, @description, @color, @kitchen_station_id, 1, @created_by, @updated_by, datetime('now'))
        `).run({
            name,
            description: data.description ?? null,
            color: data.color ?? null,
            kitchen_station_id: stationId,
            created_by: userId ?? null,
            updated_by: userId ?? null
        });
        return this.getCategoryById(Number(info.lastInsertRowid));
    }

    updateCategory(id: number, data: {
        name?: string;
        description?: string | null;
        color?: string | null;
        kitchen_station_id?: number | null;
        is_active?: number | boolean;
    }, userId?: number) {
        const current = this.db.prepare('SELECT * FROM categories WHERE id = ?').get(id) as {
            id: number;
            name: string;
            description?: string | null;
            color?: string | null;
            kitchen_station_id?: number | null;
            is_active?: number | boolean;
        } | undefined;
        if (!current) throw new Error('القسم غير موجود.');

        const name = this.normalizeCategoryName(data.name, current.name);
        this.assertCategoryNameAvailable(name, id);
        const stationId = data.kitchen_station_id !== undefined
            ? data.kitchen_station_id
            : (current.kitchen_station_id ?? null);
        this.ensureKitchenStationExists(stationId);
        this.db.prepare(`
            UPDATE categories
            SET name = @name,
                description = @description,
                color = @color,
                kitchen_station_id = @kitchen_station_id,
                is_active = @is_active,
                updated_by = @updated_by,
                updated_at = datetime('now')
            WHERE id = @id
        `).run({
            id,
            name,
            description: data.description !== undefined ? (data.description ?? null) : (current.description ?? null),
            color: data.color !== undefined ? (data.color ?? null) : (current.color ?? null),
            kitchen_station_id: stationId,
            is_active: data.is_active === undefined
                ? Number(current.is_active ?? 1)
                : (typeof data.is_active === 'boolean' ? (data.is_active ? 1 : 0) : data.is_active),
            updated_by: userId ?? null
        });
        return this.getCategoryById(id);
    }

    assignProductsToCategory(categoryId: number, productIds: number[], userId?: number) {
        const category = this.db.prepare('SELECT id FROM categories WHERE id = ?').get(categoryId);
        if (!category) throw new Error('القسم غير موجود.');
        const ids = Array.from(new Set(
            (Array.isArray(productIds) ? productIds : [])
                .map(value => Number(value))
                .filter(value => Number.isInteger(value) && value > 0)
        ));

        const run = this.db.transaction(() => {
            const placeholders = ids.map(() => '?').join(', ');
            const clearClause = ids.length > 0 ? `AND id NOT IN (${placeholders})` : '';
            const cleared = this.db.prepare(`
                UPDATE products
                SET category_id = NULL, updated_by = ?, updated_at = datetime('now')
                WHERE category_id = ? AND is_active = 1 ${clearClause}
            `).run(userId ?? null, categoryId, ...ids).changes;
            const assigned = ids.length > 0
                ? this.db.prepare(`
                    UPDATE products
                    SET category_id = ?, updated_by = ?, updated_at = datetime('now')
                    WHERE id IN (${placeholders})
                `).run(categoryId, userId ?? null, ...ids).changes
                : 0;
            return { assigned, cleared };
        });

        return { success: true, ...run() };
    }

    archiveCategory(id: number, userId?: number) {
        this.db.prepare(`
            UPDATE categories SET is_active = 0, updated_by = ?, updated_at = datetime('now') WHERE id = ?
        `).run(userId ?? null, id);
        // A deactivated department must stop receiving kitchen tickets.
        this.db.prepare(`
            DELETE FROM printer_routes
            WHERE job_type = 'KOT' AND scope_type = 'CATEGORY' AND scope_value = ?
        `).run(String(id));
        return { success: true };
    }

    listUnits(includeInactive = true) {
        const clause = includeInactive ? '' : 'WHERE is_active = 1';
        return this.db.prepare(`
            SELECT * FROM units ${clause} ORDER BY name
        `).all();
    }

    createUnit(data: { name: string; abbreviation: string }, userId?: number) {
        const info = this.db.prepare(`
            INSERT INTO units (name, abbreviation, is_active, created_by, updated_by, updated_at)
            VALUES (@name, @abbr, 1, @created_by, @updated_by, datetime('now'))
        `).run({
            name: data.name,
            abbr: data.abbreviation,
            created_by: userId ?? null,
            updated_by: userId ?? null
        });
        return { id: info.lastInsertRowid, name: data.name, abbreviation: data.abbreviation, is_active: 1 };
    }

    updateUnit(id: number, data: { name: string; abbreviation: string; is_active?: number | boolean }, userId?: number) {
        this.db.prepare(`
            UPDATE units
            SET name = @name,
                abbreviation = @abbr,
                is_active = @is_active,
                updated_by = @updated_by,
                updated_at = datetime('now')
            WHERE id = @id
        `).run({
            id,
            name: data.name,
            abbr: data.abbreviation,
            is_active: typeof data.is_active === 'boolean' ? (data.is_active ? 1 : 0) : (data.is_active ?? 1),
            updated_by: userId ?? null
        });
        return this.db.prepare('SELECT * FROM units WHERE id = ?').get(id);
    }

    archiveUnit(id: number, userId?: number) {
        this.db.prepare(`
            UPDATE units SET is_active = 0, updated_by = ?, updated_at = datetime('now') WHERE id = ?
        `).run(userId ?? null, id);
        return { success: true };
    }

    listUnitConversions() {
        return this.db.prepare(`
            SELECT uc.*, fu.name as from_name, fu.abbreviation as from_abbr,
                   tu.name as to_name, tu.abbreviation as to_abbr
            FROM unit_conversions uc
            JOIN units fu ON fu.id = uc.from_unit_id
            JOIN units tu ON tu.id = uc.to_unit_id
            ORDER BY fu.name, tu.name
        `).all();
    }

    upsertUnitConversion(data: { from_unit_id: number; to_unit_id: number; multiplier: number }, userId?: number) {
        this.db.prepare(`
            INSERT INTO unit_conversions (from_unit_id, to_unit_id, multiplier, created_by, updated_by, updated_at)
            VALUES (@from_unit_id, @to_unit_id, @multiplier, @created_by, @updated_by, datetime('now'))
            ON CONFLICT(from_unit_id, to_unit_id) DO UPDATE SET
                multiplier = excluded.multiplier,
                updated_by = excluded.updated_by,
                updated_at = datetime('now')
        `).run({
            ...data,
            created_by: userId ?? null,
            updated_by: userId ?? null
        });
        return { success: true };
    }

    deleteUnitConversion(id: number) {
        this.db.prepare('DELETE FROM unit_conversions WHERE id = ?').run(id);
        return { success: true };
    }

    getRecipe(productId: number) {
        return this.db.prepare(`
            SELECT r.*, p.name as ingredient_name, u.name as unit_name, u.abbreviation as unit_abbr
            FROM recipes r
            JOIN products p ON p.id = r.ingredient_id
            LEFT JOIN units u ON u.id = r.unit_id
            WHERE r.product_id = ?
            ORDER BY p.name
        `).all(productId);
    }

    replaceRecipe(productId: number, items: RecipeLineInput[], userId?: number) {
        // Validate product exists
        const product = this.getProductById(productId) as { id: number } | undefined;
        if (!product) throw new Error('Product not found');
        // Sanitize and validate items before transaction
        const sanitized: RecipeLineInput[] = [];
        for (const raw of items) {
            const ingredientId = Number(raw.ingredient_id);
            if (!Number.isInteger(ingredientId) || ingredientId <= 0) {
                throw new Error('يجب اختيار مكون صحيح لكل سطر في الوصفة');
            }
            const ingredient = this.db.prepare('SELECT id FROM products WHERE id = ?').get(ingredientId) as { id: number } | undefined;
            if (!ingredient) throw new Error(`المكون ${ingredientId} غير موجود`);
            if (ingredientId === productId) throw new Error('لا يمكن أن يكون المنتج مكوناً لنفسه');
            const quantity = Number(raw.quantity);
            if (!Number.isFinite(quantity) || quantity <= 0) {
                throw new Error('يجب أن تكون الكمية لكل سطر أكبر من الصفر');
            }
            let unitId: number | null = null;
            if (raw.unit_id !== null && raw.unit_id !== undefined && String(raw.unit_id).trim() !== '') {
                const parsed = Number(raw.unit_id);
                if (!Number.isInteger(parsed) || parsed <= 0) {
                    throw new Error('وحدة القياس في الوصفة غير صحيحة');
                }
                this.ensureUnitExists(parsed, 'Recipe unit');
                unitId = parsed;
            }
            let wastePercent: number | null = null;
            if (raw.waste_percent !== null && raw.waste_percent !== undefined && String(raw.waste_percent).trim() !== '') {
                wastePercent = Number(raw.waste_percent);
                if (!Number.isFinite(wastePercent) || wastePercent < 0 || wastePercent > 100) {
                    throw new Error('نسبة الهدر يجب أن تكون بين 0 و 100');
                }
            }
            sanitized.push({
                ingredient_id: ingredientId,
                quantity,
                unit_id: unitId,
                waste_percent: wastePercent,
                notes: raw.notes ?? null
            });
        }

        const txn = this.db.transaction(() => {
            this.db.prepare('DELETE FROM recipes WHERE product_id = ?').run(productId);
            const insert = this.db.prepare(`
                INSERT INTO recipes (product_id, ingredient_id, quantity, unit_id, waste_percent, notes, created_by, updated_by, updated_at)
                VALUES (@product_id, @ingredient_id, @quantity, @unit_id, @waste_percent, @notes, @created_by, @updated_by, datetime('now'))
            `);
            for (const item of sanitized) {
                try {
                    insert.run({
                        product_id: productId,
                        ingredient_id: item.ingredient_id,
                        quantity: item.quantity,
                        unit_id: item.unit_id ?? null,
                        waste_percent: item.waste_percent ?? null,
                        notes: item.notes ?? null,
                        created_by: userId ?? null,
                        updated_by: userId ?? null
                    });
                } catch (error: unknown) {
                    const msg = error instanceof Error ? error.message : String(error);
                    if (msg.includes('FOREIGN KEY constraint failed')) {
                        throw new Error('مكون أو وحدة القياس في الوصفة غير صحيحة');
                    }
                    throw error;
                }
            }
            this.db.prepare('UPDATE products SET updated_by = ?, updated_at = datetime(\'now\') WHERE id = ?')
                .run(userId ?? null, productId);
        });
        try {
            txn();
        } catch (error: unknown) {
            const msg = error instanceof Error ? error.message : String(error);
            if (msg.includes('FOREIGN KEY constraint failed')) {
                throw new Error('مكون أو وحدة القياس في الوصفة غير صحيحة');
            }
            throw error;
        }
        return this.getRecipe(productId);
    }

    getProductNotePresets(productId: number): ProductNotePreset[] {
        const product = this.getProductById(productId) as { id: number } | undefined;
        if (!product) throw new Error('Product not found');
        return this.db.prepare(`
            SELECT * FROM product_note_presets
            WHERE product_id = ? AND is_active = 1
            ORDER BY sort_order ASC, id ASC
        `).all(productId) as ProductNotePreset[];
    }

    listProductNotePresets(productId: number, includeInactive = false): ProductNotePreset[] {
        const product = this.getProductById(productId) as { id: number } | undefined;
        if (!product) throw new Error('Product not found');
        const clause = includeInactive ? '' : 'WHERE product_id = ? AND is_active = 1';
        const params = includeInactive ? [] : [productId];
        const sqlAll = includeInactive
            ? `SELECT * FROM product_note_presets WHERE product_id = ? ORDER BY sort_order ASC, id ASC`
            : `SELECT * FROM product_note_presets WHERE product_id = ? AND is_active = 1 ORDER BY sort_order ASC, id ASC`;
        return this.db.prepare(sqlAll).all(productId) as ProductNotePreset[];
    }

    replaceProductNotePresets(productId: number, items: ProductNotePresetInput[], userId?: number): ProductNotePreset[] {
        const product = this.getProductById(productId) as { id: number } | undefined;
        if (!product) throw new Error('Product not found');
        // Validate and sanitize
        const sanitized: { label: string; sort_order: number }[] = [];
        const seen = new Set<string>();
        for (let idx = 0; idx < items.length; idx++) {
            const raw = items[idx];
            const label = String(raw.label || '').trim();
            if (!label) throw new Error('نص الملاحظة مطلوب');
            if (label.length > 80) throw new Error('نص الملاحظة طويل جداً (الحد 80 حرف)');
            const normalized = label.toLowerCase();
            if (seen.has(normalized)) throw new Error(`ملاحظة مكررة: ${label}`);
            seen.add(normalized);
            sanitized.push({ label, sort_order: idx });
        }
        if (sanitized.length > 20) throw new Error('الحد الأقصى 20 ملاحظة لكل منتج');

        const txn = this.db.transaction(() => {
            this.db.prepare('DELETE FROM product_note_presets WHERE product_id = ?').run(productId);
            const insert = this.db.prepare(`
                INSERT INTO product_note_presets (product_id, label, is_active, sort_order, created_by, updated_by, updated_at)
                VALUES (@product_id, @label, 1, @sort_order, @created_by, @updated_by, datetime('now'))
            `);
            for (const item of sanitized) {
                insert.run({
                    product_id: productId,
                    label: item.label,
                    sort_order: item.sort_order,
                    created_by: userId ?? null,
                    updated_by: userId ?? null
                });
            }
            this.db.prepare('UPDATE products SET updated_by = ?, updated_at = datetime(\'now\') WHERE id = ?').run(userId ?? null, productId);
        });
        txn();
        return this.getProductNotePresets(productId);
    }

    private getInventorySettings() {
        const raw = (this.settingsService.getSettings('inventory') || {}) as Record<string, unknown>;
        const valuationMethod = raw.valuationMethod === 'FIFO' ? 'FIFO' : 'WAC';
        return {
            valuationMethod,
            lowStockThresholdGlobal: typeof raw.lowStockThresholdGlobal === 'number' ? raw.lowStockThresholdGlobal : 0,
            autoDeductStockOnSale: raw.autoDeductStockOnSale !== false,
            allowNegativeStock: raw.allowNegativeStock === true
        };
    }

    private runAtomic<T>(work: () => T): T {
        if (this.db.inTransaction) {
            return work();
        }
        return this.db.transaction(work)();
    }

    private normalizeId(value: string | number | null | undefined, fieldName: string): number {
        const id = typeof value === 'number' ? value : Number(value);
        if (!Number.isInteger(id) || id <= 0) {
            throw new Error(`${fieldName} must be a valid positive id`);
        }
        return id;
    }

    private requirePositiveQuantity(value: number, fieldName = 'quantity'): number {
        if (!Number.isFinite(value) || value <= 0) {
            throw new Error(`${fieldName} must be greater than zero`);
        }
        return value;
    }

    private requireNonZeroQuantity(value: number, fieldName = 'quantity'): number {
        if (!Number.isFinite(value) || value === 0) {
            throw new Error(`${fieldName} must be non-zero`);
        }
        return value;
    }

    private resolveBranchId(branchId?: string | number | null): number {
        if (branchId !== undefined && branchId !== null && branchId !== '') {
            return this.normalizeId(branchId, 'branchId');
        }

        const existing = this.db.prepare('SELECT id FROM branches ORDER BY id LIMIT 1').get() as { id: number } | undefined;
        if (existing) {
            return existing.id;
        }

        const created = this.db.prepare('INSERT INTO branches (name, settings) VALUES (?, ?)').run('الفرع الرئيسي', '{}');
        return Number(created.lastInsertRowid);
    }

    private requireProduct(productId: number): ProductStockRow {
        const product = getRepositoryProductById(this.db, productId);
        if (!product) {
            throw new Error(`Product ${productId} not found`);
        }
        return product;
    }

    private getBaseUnitId(product: ProductStockRow): number | null {
        return product.base_unit_id ?? product.unit_id ?? null;
    }

    private convertEnteredQuantityToBase(product: ProductStockRow, enteredUnitId: number | null | undefined, enteredQuantity: number | null | undefined, fallbackQuantity: number) {
        const normalizedEnteredQuantity = enteredQuantity ?? Math.abs(fallbackQuantity);
        if (!Number.isFinite(normalizedEnteredQuantity) || normalizedEnteredQuantity <= 0) {
            throw new Error('enteredQuantity must be greater than zero');
        }

        const baseUnitId = this.getBaseUnitId(product);
        if (!enteredUnitId || !baseUnitId || enteredUnitId === baseUnitId) {
            return {
                baseQuantity: normalizedEnteredQuantity,
                enteredUnitId: enteredUnitId ?? baseUnitId,
                enteredQuantity: normalizedEnteredQuantity
            };
        }

        const conversion = this.db.prepare(`
            SELECT multiplier
            FROM unit_conversions
            WHERE from_unit_id = ? AND to_unit_id = ?
        `).get(enteredUnitId, baseUnitId) as { multiplier: number } | undefined;

        if (!conversion) {
            throw new Error(`Missing unit conversion from unit ${enteredUnitId} to product base unit ${baseUnitId}`);
        }

        return {
            baseQuantity: normalizedEnteredQuantity * conversion.multiplier,
            enteredUnitId,
            enteredQuantity: normalizedEnteredQuantity
        };
    }

    private normalizeMovementType(type: string): InventoryMovementType {
        const normalized = type.toUpperCase();
        const allowed: readonly string[] = [
            'IN',
            'OUT',
            'ADJUST',
            'ADJUSTMENT',
            'PURCHASE',
            'SALE',
            'RETURN',
            'TRANSFER_IN',
            'TRANSFER_OUT',
            'RECIPE_CONSUMPTION',
            'OPENING_BALANCE'
        ];
        if (!allowed.includes(normalized)) {
            throw new Error(`Unsupported inventory movement type: ${type}`);
        }
        return normalized as InventoryMovementType;
    }

    private applyWeightedAverageCost(currentQty: number, currentCost: number, incomingQty: number, unitCost: number) {
        if (currentQty <= 0) {
            return unitCost;
        }
        const totalValue = (currentQty * currentCost) + (incomingQty * unitCost);
        const totalQty = currentQty + incomingQty;
        return totalQty > 0 ? totalValue / totalQty : unitCost;
    }

    private applyFifoCost(currentQty: number, currentCost: number, incomingQty: number, unitCost: number): never {
        throw new Error('FIFO valuation is not enabled in this build. Set inventory.valuationMethod to WAC.');
    }

    private applyCosting(currentQty: number, currentCost: number, incomingQty: number, unitCost: number): number {
        const { valuationMethod } = this.getInventorySettings();
        if (valuationMethod === 'FIFO') {
            return this.applyFifoCost(currentQty, currentCost, incomingQty, unitCost);
        }
        return this.applyWeightedAverageCost(currentQty, currentCost, incomingQty, unitCost);
    }

    private stockInCore(input: StockInInput): StockLevelResult & { movementId: string } {
        const branchId = this.resolveBranchId(input.branchId);
        const productId = this.normalizeId(input.productId, 'productId');
        this.requirePositiveQuantity(input.quantity);
        const product = this.requireProduct(productId);
        const movementQuantity = this.convertEnteredQuantityToBase(product, input.enteredUnitId, input.enteredQuantity, input.quantity);
        const quantity = this.requirePositiveQuantity(movementQuantity.baseQuantity);
        const current = getStockRow(this.db, branchId, productId);
        const oldQuantity = current?.quantity_on_hand ?? 0;
        const oldAverageCost = current?.average_cost ?? product.cost ?? 0;
        const unitCost = input.unitCost ?? oldAverageCost;
        const nextAverageCost = this.applyCosting(oldQuantity, oldAverageCost, quantity, unitCost);
        const nextQuantity = oldQuantity + quantity;
        const movementId = crypto.randomUUID();
        const type = input.type ? this.normalizeMovementType(input.type) : 'IN';

        if (type === 'OUT' || type === 'SALE' || type === 'TRANSFER_OUT' || type === 'RECIPE_CONSUMPTION') {
            throw new Error(`${type} is not valid for stockIn`);
        }

        if (unitCost > 0) {
            void this.insightService.checkCostAnomaly(productId, unitCost);
        }

        insertInventoryMovement(this.db, {
            id: movementId,
            date: input.date || new Date().toISOString(),
            type,
            product_id: productId,
            quantity,
            unit_cost: unitCost,
            reference_id: input.referenceId ?? movementId,
            source_type: input.sourceType ?? type,
            entered_unit_id: movementQuantity.enteredUnitId,
            entered_quantity: movementQuantity.enteredQuantity,
            base_quantity: quantity,
            description: input.description ?? null,
            branch_id: branchId,
            reason: input.reason ?? null,
            created_by: input.createdBy ?? null
        });
        upsertStockRow(this.db, branchId, productId, nextQuantity, nextAverageCost);
        syncLegacyProductStock(this.db, productId);

        return {
            movementId,
            branchId,
            productId,
            quantityOnHand: nextQuantity,
            averageCost: nextAverageCost
        };
    }

    private stockOutCore(input: StockOutInput): StockOutResult {
        const branchId = this.resolveBranchId(input.branchId);
        const productId = this.normalizeId(input.productId, 'productId');
        this.requirePositiveQuantity(input.quantity);
        const product = this.requireProduct(productId);
        const movementQuantity = this.convertEnteredQuantityToBase(product, input.enteredUnitId, input.enteredQuantity, input.quantity);
        const quantity = this.requirePositiveQuantity(movementQuantity.baseQuantity);
        const current = getStockRow(this.db, branchId, productId);
        const currentQuantity = current?.quantity_on_hand ?? 0;
        const currentAverageCost = current?.average_cost ?? product.cost ?? 0;
        const allowNegativeStock = input.allowNegativeStock ?? this.getInventorySettings().allowNegativeStock;

        if (!allowNegativeStock && currentQuantity + 0.000001 < quantity) {
            throw new Error(
                `Insufficient stock for productId=${productId}, branchId=${branchId}, requested=${quantity}, available=${currentQuantity}`
            );
        }

        const movementId = crypto.randomUUID();
        const type = input.type ? this.normalizeMovementType(input.type) : 'OUT';
        if (type === 'IN' || type === 'PURCHASE' || type === 'TRANSFER_IN' || type === 'RETURN' || type === 'OPENING_BALANCE') {
            throw new Error(`${type} is not valid for stockOut`);
        }

        const nextQuantity = currentQuantity - quantity;
        const issuedCost = quantity * currentAverageCost;

        insertInventoryMovement(this.db, {
            id: movementId,
            date: input.date || new Date().toISOString(),
            type,
            product_id: productId,
            quantity: -quantity,
            unit_cost: currentAverageCost,
            reference_id: input.referenceId ?? movementId,
            source_type: input.sourceType ?? type,
            entered_unit_id: movementQuantity.enteredUnitId,
            entered_quantity: movementQuantity.enteredQuantity,
            base_quantity: -quantity,
            description: input.description ?? null,
            branch_id: branchId,
            reason: input.reason ?? null,
            created_by: input.createdBy ?? null
        });
        upsertStockRow(this.db, branchId, productId, nextQuantity, currentAverageCost);
        syncLegacyProductStock(this.db, productId);

        return {
            movementId,
            issuedCost,
            unitCost: currentAverageCost,
            quantityOnHand: nextQuantity,
            averageCost: currentAverageCost
        };
    }

    getStockLevel(input: GetStockLevelInput): StockLevelResult {
        const branchId = this.resolveBranchId(input.branchId);
        const productId = this.normalizeId(input.productId, 'productId');
        const product = this.requireProduct(productId);
        const row = getStockRow(this.db, branchId, productId);
        return {
            branchId,
            productId,
            quantityOnHand: row?.quantity_on_hand ?? 0,
            averageCost: row?.average_cost ?? product.cost ?? 0
        };
    }

    ensureStockAvailable(input: EnsureStockAvailableInput): void {
        const quantity = this.requirePositiveQuantity(input.quantity);
        const level = this.getStockLevel(input);
        const allowNegativeStock = input.allowNegativeStock ?? this.getInventorySettings().allowNegativeStock;
        if (!allowNegativeStock && level.quantityOnHand + 0.000001 < quantity) {
            throw new Error(
                `Insufficient stock for productId=${level.productId}, branchId=${level.branchId}, requested=${quantity}, available=${level.quantityOnHand}`
            );
        }
    }

    stockIn(input: StockInInput): StockLevelResult & { movementId: string } {
        return this.runAtomic(() => this.stockInCore(input));
    }

    stockOut(input: StockOutInput): StockOutResult {
        return this.runAtomic(() => this.stockOutCore(input));
    }

    adjustStock(input: AdjustStockInput) {
        return this.runAtomic(() => {
            const branchId = this.resolveBranchId(input.branchId);
            const productId = this.normalizeId(input.productId, 'productId');
            const quantityDelta = this.requireNonZeroQuantity(input.quantityDelta, 'quantityDelta');
            const opScope = {
                operationType: 'INVENTORY_ADJUST',
                userId: Number(input.createdBy || 0),
                branchId
            };
            const payloadHash = hashOperationPayload({
                branchId,
                productId,
                quantityDelta,
                unitCost: input.unitCost ?? null,
                reason: String(input.reason || '').trim(),
                userId: opScope.userId
            });
            const replayed = this.operationIdempotency.lookup<any>(opScope, input.clientOperationUuid, payloadHash);
            if (replayed.hit) {
                return { ...replayed.response, idempotent: true };
            }

            const result = quantityDelta > 0
                ? this.stockInCore({
                    ...input,
                    branchId,
                    productId,
                    quantity: quantityDelta,
                    type: 'ADJUST',
                    referenceId: input.referenceId ?? `ADJ-${crypto.randomUUID()}`
                })
                : this.stockOutCore({
                    ...input,
                    branchId,
                    productId,
                    quantity: Math.abs(quantityDelta),
                    type: 'ADJUST',
                    referenceId: input.referenceId ?? `ADJ-${crypto.randomUUID()}`
                });

            this.operationIdempotency.save(
                opScope,
                input.clientOperationUuid,
                payloadHash,
                'INVENTORY_ADJUST',
                result.movementId,
                result,
                2
            );
            return result;
        });
    }

    transferStock(input: TransferStockInput) {
        return this.runAtomic(() => {
            const fromBranchId = this.resolveBranchId(input.fromBranchId);
            const toBranchId = this.resolveBranchId(input.toBranchId);
            if (fromBranchId === toBranchId) {
                throw new Error('Transfer requires different source and destination branches.');
            }
            if (!input.items.length) {
                throw new Error('Transfer must include at least one item');
            }

            const opScope = {
                operationType: 'INVENTORY_TRANSFER',
                userId: Number(input.createdBy || 0),
                branchId: fromBranchId
            };
            const payloadHash = hashOperationPayload({
                fromBranchId,
                toBranchId,
                items: input.items.map(i => ({
                    productId: this.normalizeId(i.productId, 'productId'),
                    quantity: this.requirePositiveQuantity(i.quantity)
                })),
                reason: String(input.reason || '').trim(),
                userId: opScope.userId
            });
            const replayed = this.operationIdempotency.lookup<any>(opScope, input.clientOperationUuid, payloadHash);
            if (replayed.hit) {
                return { ...replayed.response, idempotent: true };
            }

            const referenceId = input.referenceId ?? `TR-${crypto.randomUUID()}`;
            const date = input.date || new Date().toISOString();
            const movements: { productId: number; outMovementId: string; inMovementId: string; unitCost: number; issuedCost: number }[] = [];

            for (const item of input.items) {
                const productId = this.normalizeId(item.productId, 'productId');
                const quantity = this.requirePositiveQuantity(item.quantity);
                const out = this.stockOutCore({
                    branchId: fromBranchId,
                    productId,
                    quantity,
                    type: 'TRANSFER_OUT',
                    referenceId,
                    sourceType: 'TRANSFER',
                    description: input.description ?? 'Transfer out',
                    reason: input.reason,
                    date,
                    createdBy: input.createdBy ?? null,
                    allowNegativeStock: input.allowNegativeStock
                });
                const incoming = this.stockInCore({
                    branchId: toBranchId,
                    productId,
                    quantity,
                    unitCost: out.unitCost,
                    type: 'TRANSFER_IN',
                    referenceId,
                    sourceType: 'TRANSFER',
                    description: input.description ?? 'Transfer in',
                    reason: input.reason,
                    date,
                    createdBy: input.createdBy ?? null
                });
                movements.push({
                    productId,
                    outMovementId: out.movementId,
                    inMovementId: incoming.movementId,
                    unitCost: out.unitCost,
                    issuedCost: out.issuedCost
                });
            }

            const response = { success: true, reference_id: referenceId, movements };
            this.operationIdempotency.save(
                opScope,
                input.clientOperationUuid,
                payloadHash,
                'INVENTORY_TRANSFER',
                referenceId,
                response,
                2
            );
            return response;
        });
    }

    returnStock(input: ReturnStockInput) {
        return this.runAtomic(() => {
            const level = this.getStockLevel(input);
            const unitCost = input.unitCost ?? level.averageCost;
            return this.stockInCore({
                ...input,
                unitCost,
                type: 'RETURN',
                referenceId: input.referenceId,
                description: input.description ?? `Return ${input.referenceId}`
            });
        });
    }

    consumeRecipe(input: ConsumeRecipeInput) {
        return this.runAtomic(() => {
            const productId = this.normalizeId(input.productId, 'productId');
            const branchId = this.resolveBranchId(input.branchId);
            const quantity = this.requirePositiveQuantity(input.quantity);
            const product = this.requireProduct(productId);
            if (String(product.type).toUpperCase() === 'SERVICE') {
                return {
                    totalCost: 0,
                    unitCost: 0,
                    recognitionKind: 'NON_STOCK' as const,
                    components: [] as { productId: number; quantity: number; issuedCost: number }[],
                    movements: [] as Array<{
                        movementId: string;
                        productId: number;
                        quantity: number;
                        issuedCost: number;
                        unitCost: number;
                        type: 'SALE' | 'RECIPE_CONSUMPTION';
                    }>
                };
            }

            const components = getRecipeComponents(this.db, productId);
            if (components.length === 0) {
                const out = this.stockOutCore({
                    branchId,
                    productId,
                    quantity,
                    type: 'SALE',
                    referenceId: input.referenceId,
                    description: `Sale ${input.referenceId}`,
                    date: input.date,
                    createdBy: input.createdBy ?? null,
                    allowNegativeStock: input.allowNegativeStock
                });
                const unitCost = quantity > 0 ? out.issuedCost / quantity : 0;
                return {
                    totalCost: out.issuedCost,
                    unitCost,
                    recognitionKind: 'DIRECT' as const,
                    components: [{ productId, quantity, issuedCost: out.issuedCost }],
                    movements: [{
                        movementId: out.movementId,
                        productId,
                        quantity,
                        issuedCost: out.issuedCost,
                        unitCost,
                        type: 'SALE' as const
                    }]
                };
            }

            const consumed: { productId: number; quantity: number; issuedCost: number }[] = [];
            const movements: Array<{
                movementId: string;
                productId: number;
                quantity: number;
                issuedCost: number;
                unitCost: number;
                type: 'SALE' | 'RECIPE_CONSUMPTION';
            }> = [];
            let totalCost = 0;
            for (const component of components) {
                const wasteMultiplier = 1 + ((component.waste_percent || 0) / 100);
                const componentQuantity = component.quantity * quantity * wasteMultiplier;
                const out = this.stockOutCore({
                    branchId,
                    productId: component.ingredient_id,
                    quantity: componentQuantity,
                    type: 'RECIPE_CONSUMPTION',
                    referenceId: input.referenceId,
                    description: `Recipe consumption for product ${productId}`,
                    date: input.date,
                    createdBy: input.createdBy ?? null,
                    allowNegativeStock: input.allowNegativeStock
                });
                totalCost += out.issuedCost;
                consumed.push({ productId: component.ingredient_id, quantity: componentQuantity, issuedCost: out.issuedCost });
                movements.push({
                    movementId: out.movementId,
                    productId: component.ingredient_id,
                    quantity: componentQuantity,
                    issuedCost: out.issuedCost,
                    unitCost: componentQuantity > 0 ? out.issuedCost / componentQuantity : 0,
                    type: 'RECIPE_CONSUMPTION'
                });
            }

            return {
                totalCost,
                unitCost: quantity > 0 ? totalCost / quantity : 0,
                recognitionKind: 'RECIPE' as const,
                components: consumed,
                movements
            };
        });
    }

    createMovement(movement: InventoryMovementInput) {
        return this.runAtomic(() => {
            const type = this.normalizeMovementType(movement.type);
            const branchId = this.resolveBranchId(movement.branch_id);
            const productId = this.normalizeId(movement.product_id, 'productId');
            const quantity = this.requireNonZeroQuantity(movement.quantity);
            const common = {
                branchId,
                productId,
                referenceId: movement.reference_id ?? `${type}-${crypto.randomUUID()}`,
                sourceType: movement.source_type ?? type,
                enteredUnitId: movement.entered_unit_id ?? null,
                enteredQuantity: movement.entered_quantity ?? Math.abs(quantity),
                description: movement.description,
                reason: movement.reason,
                date: movement.date,
                createdBy: movement.created_by ?? null
            };

            if (type === 'IN' || type === 'PURCHASE' || type === 'TRANSFER_IN' || type === 'OPENING_BALANCE') {
                return this.stockInCore({ ...common, quantity: Math.abs(quantity), unitCost: movement.unit_cost ?? null, type });
            }
            if (type === 'OUT' || type === 'SALE' || type === 'TRANSFER_OUT' || type === 'RECIPE_CONSUMPTION') {
                return this.stockOutCore({ ...common, quantity: Math.abs(quantity), type });
            }
            if (type === 'RETURN') {
                return this.stockInCore({ ...common, quantity: Math.abs(quantity), unitCost: movement.unit_cost ?? null, type });
            }
            return this.adjustStock({
                ...common,
                quantityDelta: quantity,
                unitCost: movement.unit_cost ?? null,
                reason: movement.reason || 'Inventory adjustment',
                clientOperationUuid: movement.clientOperationUuid
            });
        });
    }

    createTransfer(data: TransferInput, userId?: number) {
        return this.transferStock({
            fromBranchId: data.from_branch_id,
            toBranchId: data.to_branch_id,
            items: [{ productId: data.product_id, quantity: data.quantity }],
            reason: data.reason,
            referenceId: data.reference_id,
            description: data.description,
            date: data.date,
            createdBy: userId ?? null
        });
    }

    listMovements(filters: MovementFilters = {}) {
        const requestedPage = Number(filters.page || 1);
        const requestedPageSize = Number(filters.pageSize || 50);
        const page = Number.isFinite(requestedPage) ? Math.max(1, Math.trunc(requestedPage)) : 1;
        const pageSize = Number.isFinite(requestedPageSize)
            ? Math.min(200, Math.max(10, Math.trunc(requestedPageSize)))
            : 50;
        const offset = (page - 1) * pageSize;
        const clauses: string[] = [];
        const params: any[] = [];

        if (filters.startDate) {
            clauses.push('m.date >= ?');
            params.push(filters.startDate);
        }
        if (filters.endDate) {
            clauses.push('m.date <= ?');
            params.push(filters.endDate);
        }
        if (filters.type) {
            clauses.push('m.type = ?');
            params.push(filters.type);
        }
        if (filters.branchId) {
            clauses.push('m.branch_id = ?');
            params.push(filters.branchId);
        }
        if (filters.productId) {
            clauses.push('m.product_id = ?');
            params.push(filters.productId);
        }

        const whereClause = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
        const sortColumns: Record<string, string> = {
            date: 'm.date',
            product_name: 'p.name',
            type: 'm.type',
            quantity: 'm.quantity',
            branch_name: 'b.name'
        };
        const sortColumn = sortColumns[String(filters.sortBy || '')] || 'm.date';
        const sortDirection = String(filters.sortDir || 'desc').toLowerCase() === 'asc' ? 'ASC' : 'DESC';

        const countRow = this.db.prepare(`
            SELECT COUNT(*) as count
            FROM inventory_movements m
            ${whereClause}
        `).get(...params) as { count: number };

        const items = this.db.prepare(`
            SELECT m.*, p.name as product_name, b.name as branch_name, u.username as created_by_name
            FROM inventory_movements m
            JOIN products p ON p.id = m.product_id
            LEFT JOIN branches b ON b.id = m.branch_id
            LEFT JOIN users u ON u.id = m.created_by
            ${whereClause}
            ORDER BY ${sortColumn} ${sortDirection}, m.id ASC
            LIMIT ? OFFSET ?
        `).all(...params, pageSize, offset);

        const summary = this.db.prepare(`
            SELECT COUNT(*) AS total_movements,
                   COALESCE(SUM(CASE WHEN m.type IN ('IN', 'RETURN', 'TRANSFER_IN') THEN ABS(m.quantity) ELSE 0 END), 0) AS inbound_quantity,
                   COALESCE(SUM(CASE WHEN m.type IN ('OUT', 'SALE', 'TRANSFER_OUT', 'RECIPE_CONSUMPTION') THEN ABS(m.quantity) ELSE 0 END), 0) AS outbound_quantity
            FROM inventory_movements m
            JOIN products p ON p.id = m.product_id
            LEFT JOIN branches b ON b.id = m.branch_id
            ${whereClause}
        `).get(...params) as { total_movements: number; inbound_quantity: number; outbound_quantity: number };

        return {
            items,
            total: countRow.count || 0,
            page,
            pageSize,
            pageCount: Math.max(1, Math.ceil((countRow.count || 0) / pageSize)),
            summary: {
                total: Number(summary.total_movements || 0),
                inbound: Number(summary.inbound_quantity || 0),
                outbound: Number(summary.outbound_quantity || 0)
            }
        };
    }

    listInventoryItems(filters: InventoryItemFilters = {}) {
        const { page, pageSize, offset } = normalizePagination(filters, { defaultPageSize: 20, maxPageSize: 200 });
        const clauses: string[] = [];
        const params: any[] = [];
        const { joinSearch } = appendProductSearchFilter(filters.search || '', clauses, params);
        if (filters.categoryId) {
            clauses.push('p.category_id = ?');
            params.push(filters.categoryId);
        }
        if (typeof filters.isActive === 'boolean') {
            clauses.push('p.is_active = ?');
            params.push(filters.isActive ? 1 : 0);
        }

        const whereClause = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
        const stockClause = filters.branchId ? 'WHERE branch_id = ?' : '';
        const stockParams = filters.branchId ? [filters.branchId] : [];

        const countRow = this.db.prepare(`
            SELECT COUNT(*) as count
            FROM products p
            ${joinSearch}
            ${whereClause}
        `).get(...params) as { count: number };

        const items = this.db.prepare(`
            SELECT p.*, c.name as category_name, u.name as unit_name, u.abbreviation as unit_abbr,
                   COALESCE(stock.on_hand, 0) as on_hand,
                   COALESCE(stock.average_cost, p.cost, 0) as average_cost
            FROM products p
            ${joinSearch}
            LEFT JOIN categories c ON c.id = p.category_id
            LEFT JOIN units u ON u.id = p.unit_id
            LEFT JOIN (
                SELECT
                    product_id,
                    SUM(quantity_on_hand) as on_hand,
                    CASE
                        WHEN SUM(quantity_on_hand) > 0 THEN
                            SUM(quantity_on_hand * average_cost) / SUM(quantity_on_hand)
                        ELSE 0
                    END as average_cost
                FROM inventory_stock
                ${stockClause}
                GROUP BY product_id
            ) stock ON stock.product_id = p.id
            ${whereClause}
            ORDER BY p.name
            LIMIT ? OFFSET ?
        `).all(...stockParams, ...params, pageSize, offset);

        return { items, total: countRow.count || 0, page, pageSize };
    }

    getLowStockAlerts(branchId?: number, thresholdOverride?: number) {
        const settings = this.getInventorySettings();
        const threshold = thresholdOverride ?? settings.lowStockThresholdGlobal ?? 0;
        const stockClause = branchId ? 'WHERE branch_id = ?' : '';
        const stockParams = branchId ? [branchId] : [];

        const items = this.db.prepare(`
            SELECT p.*, c.name as category_name, u.name as unit_name, u.abbreviation as unit_abbr,
                   COALESCE(stock.on_hand, 0) as on_hand,
                   COALESCE(p.min_stock_level, ?) as threshold
            FROM products p
            LEFT JOIN categories c ON c.id = p.category_id
            LEFT JOIN units u ON u.id = p.unit_id
            LEFT JOIN (
                SELECT product_id, SUM(quantity_on_hand) as on_hand
                FROM inventory_stock
                ${stockClause}
                GROUP BY product_id
            ) stock ON stock.product_id = p.id
            WHERE p.is_active = 1
              AND COALESCE(stock.on_hand, 0) <= COALESCE(p.min_stock_level, ?)
            ORDER BY on_hand ASC, p.name
        `).all(threshold, ...stockParams, threshold);

        return { items, threshold };
    }

    processSale(productId: number, quantity: number, orderId: string, branchId?: number, userId?: number, allowNegativeStock?: boolean) {
        return this.consumeRecipe({
            branchId: branchId ?? null,
            productId,
            quantity,
            referenceId: orderId,
            createdBy: userId ?? null,
            allowNegativeStock
        });
    }

    settleStock(input: {
        productId: number;
        branchId?: string | number | null;
        actualQuantity: number;
        reason: string;
        date?: string;
        createdBy?: number | null;
        clientOperationUuid?: string;
    }) {
        // The request states an absolute count, so replaying it later would erase newer movements.
        const branchId = this.resolveBranchId(input.branchId);
        const opScope = { operationType: 'INVENTORY_SETTLE', userId: Number(input.createdBy || 0), branchId };
        const intent = {
            branchId,
            productId: Number(input.productId),
            actualQuantity: Number(input.actualQuantity),
            reason: String(input.reason || '').trim(),
            date: input.date ?? null
        };
        return this.operationIdempotency.executeOnce(opScope, input.clientOperationUuid, intent, 'INVENTORY_SETTLE', () => {
            const response = this.applySettlement(input);
            return { resourceId: response.movementId ?? `SETTLE-NOOP-${input.clientOperationUuid}`, response };
        });
    }

    private applySettlement(input: {
        productId: number;
        branchId?: string | number | null;
        actualQuantity: number;
        reason: string;
        date?: string;
        createdBy?: number | null;
    }) {
        return this.runAtomic(() => {
            const branchId = this.resolveBranchId(input.branchId);
            const productId = this.normalizeId(input.productId, 'productId');
            this.requireProduct(productId);
            const actual = Number(input.actualQuantity);
            if (!Number.isFinite(actual) || actual < 0) {
                throw new Error('actualQuantity must be zero or greater');
            }
            const reason = String(input.reason || '').trim();
            if (!reason) {
                throw new Error('Settlement reason is required');
            }
            const current = getStockRow(this.db, branchId, productId);
            const previousQuantity = current?.quantity_on_hand ?? 0;
            const difference = actual - previousQuantity;
            if (difference === 0) {
                return {
                    previousQuantity,
                    actualQuantity: actual,
                    difference: 0,
                    movementId: null,
                    newQuantity: previousQuantity
                };
            }
            const result = this.adjustStock({
                branchId,
                productId,
                quantityDelta: difference,
                reason: `Settle: ${reason}`,
                referenceId: `SETTLE-${crypto.randomUUID()}`,
                sourceType: 'SETTLEMENT',
                date: input.date,
                createdBy: input.createdBy ?? null
            });
            return {
                previousQuantity,
                actualQuantity: actual,
                difference,
                movementId: result.movementId,
                newQuantity: actual
            };
        });
    }

    private getAllocationColumns(): Set<string> {
        const rows = this.db.prepare('PRAGMA table_info(order_line_inventory_allocations)').all() as Array<{ name: string }>;
        return new Set(rows.map(r => r.name));
    }

    recordOrderLineInventoryAllocations(
        orderLineId: number,
        movements: Array<{
            movementId: string;
            quantity: number;
            unitCost: number;
            type: 'SALE' | 'RECIPE_CONSUMPTION' | 'OUT';
        }>
    ): void {
        if (!Number.isInteger(orderLineId) || orderLineId <= 0) return;
        const validMovements = movements.filter(m => Number(m.quantity || 0) > 0);
        if (validMovements.length === 0) return;
        const cols = this.getAllocationColumns();
        if (cols.size === 0) {
            throw new AppError('DATABASE_UPGRADE_REQUIRED', 503, { reason: 'order_line_inventory_allocations_missing' });
        }
        const hasLineageMeta = cols.has('is_restorable') && cols.has('movement_type');
        const insertStmt = this.db.prepare(
            hasLineageMeta
                ? `
                    INSERT INTO order_line_inventory_allocations (
                        order_line_id, inventory_movement_id, allocated_quantity, returned_quantity, unit_cost, is_restorable, movement_type
                    )
                    VALUES (?, ?, ?, 0, ?, ?, ?)
                `
                : `
                    INSERT INTO order_line_inventory_allocations (
                        order_line_id, inventory_movement_id, allocated_quantity, returned_quantity, unit_cost
                    )
                    VALUES (?, ?, ?, 0, ?)
                `
        );
        for (const mov of validMovements) {
            const isDirect = mov.type === 'SALE' || mov.type === 'OUT';
            if (hasLineageMeta) {
                insertStmt.run(orderLineId, mov.movementId, mov.quantity, mov.unitCost, isDirect ? 1 : 0, mov.type);
            } else if (isDirect) {
                insertStmt.run(orderLineId, mov.movementId, mov.quantity, mov.unitCost);
            }
        }
    }

    splitOrderLineAllocations(
        sourceLineId: number,
        targetLineId: number,
        movedQuantity: number,
        totalQuantityBeforeSplit: number
    ): void {
        if (!Number.isInteger(sourceLineId) || !Number.isInteger(targetLineId) || sourceLineId <= 0 || targetLineId <= 0) return;
        if (movedQuantity <= 0 || totalQuantityBeforeSplit <= 0) return;
        const cols = this.getAllocationColumns();
        if (cols.size === 0) {
            throw new AppError('DATABASE_UPGRADE_REQUIRED', 503, { reason: 'order_line_inventory_allocations_missing' });
        }
        const hasLineageMeta = cols.has('is_restorable') && cols.has('movement_type');

        const rows = this.db.prepare(
            hasLineageMeta
                ? `
                    SELECT id, inventory_movement_id, allocated_quantity, returned_quantity, unit_cost, is_restorable, movement_type
                    FROM order_line_inventory_allocations
                    WHERE order_line_id = ?
                    ORDER BY id ASC
                `
                : `
                    SELECT id, inventory_movement_id, allocated_quantity, returned_quantity, unit_cost,
                           1 AS is_restorable, 'SALE' AS movement_type
                    FROM order_line_inventory_allocations
                    WHERE order_line_id = ?
                    ORDER BY id ASC
                `
        ).all(sourceLineId) as Array<{
            id: number;
            inventory_movement_id: string;
            allocated_quantity: number;
            returned_quantity: number;
            unit_cost: number;
            is_restorable: number;
            movement_type: string;
        }>;
        if (rows.length === 0) return;

        const moveRatio = movedQuantity / totalQuantityBeforeSplit;
        const updateSource = this.db.prepare(`
            UPDATE order_line_inventory_allocations
            SET allocated_quantity = ?
            WHERE id = ?
        `);
        const insertTarget = this.db.prepare(
            hasLineageMeta
                ? `
                    INSERT INTO order_line_inventory_allocations (
                        order_line_id, inventory_movement_id, allocated_quantity, returned_quantity, unit_cost, is_restorable, movement_type
                    )
                    VALUES (?, ?, ?, 0, ?, ?, ?)
                `
                : `
                    INSERT INTO order_line_inventory_allocations (
                        order_line_id, inventory_movement_id, allocated_quantity, returned_quantity, unit_cost
                    )
                    VALUES (?, ?, ?, 0, ?)
                `
        );

        for (const row of rows) {
            const details = { sourceLineId, targetLineId, allocationId: row.id };
            const allocated = this.requireRecordedAmount(row.allocated_quantity, { ...details, reason: 'invalid_allocated_quantity' });
            const alreadyReturned = this.requireRecordedAmount(row.returned_quantity, { ...details, reason: 'invalid_returned_quantity' });
            const historicalUnitCost = this.requireRecordedAmount(row.unit_cost, { ...details, reason: 'invalid_historical_unit_cost' });
            if (alreadyReturned - allocated > 0.0001) {
                throw this.lineageError({ ...details, reason: 'returned_quantity_exceeds_allocated_quantity' });
            }
            const availableUnreturned = alreadyReturned >= allocated ? 0 : allocated - alreadyReturned;
            const desiredMoved = Math.min(availableUnreturned, Number((allocated * moveRatio).toFixed(6)));
            const remainingForSource = Number((allocated - desiredMoved).toFixed(6));
            if (remainingForSource + 0.000001 < alreadyReturned) {
                throw new AppError('INVENTORY_LINEAGE_REVIEW_REQUIRED', 409, {
                    sourceLineId,
                    targetLineId,
                    reason: 'split_exceeds_unreturned_allocation'
                });
            }
            if (desiredMoved > 0.000001) {
                updateSource.run(remainingForSource, row.id);
                if (hasLineageMeta) {
                    insertTarget.run(
                        targetLineId,
                        row.inventory_movement_id,
                        desiredMoved,
                        historicalUnitCost,
                        Number(row.is_restorable ?? 1),
                        row.movement_type || 'SALE'
                    );
                } else {
                    insertTarget.run(targetLineId, row.inventory_movement_id, desiredMoved, historicalUnitCost);
                }
            }
        }
    }

    private lineageError(details: Record<string, string | number | boolean | null>): AppError {
        return new AppError('INVENTORY_LINEAGE_REVIEW_REQUIRED', 409, details);
    }

    /** A historical quantity or cost must be recorded; a missing value is never read as zero. */
    private requireRecordedAmount(value: unknown, details: Record<string, string | number | boolean | null>): number {
        const parsed = value === null || value === undefined || value === '' ? Number.NaN : Number(value);
        if (!Number.isFinite(parsed) || parsed < 0) {
            throw this.lineageError(details);
        }
        return parsed;
    }

    private requireMovementQuantity(orderId: string, movement: { id: string; quantity: number | null; base_quantity?: number | null }): number {
        const raw = movement.base_quantity ?? movement.quantity;
        return this.requireRecordedAmount(
            raw === null || raw === undefined ? null : Math.abs(Number(raw)),
            { orderId, movementId: movement.id, reason: 'missing_original_movement_quantity' }
        );
    }

    /** Orders connected through split/merge, whose lines may legitimately share original movements. */
    private getOrderLineageFamily(orderId: string): Set<string> {
        const family = new Set<string>([orderId]);
        const queue = [orderId];
        const links = this.db.prepare(`
            SELECT split_from_order_id AS linked FROM orders WHERE id = ? AND split_from_order_id IS NOT NULL
            UNION SELECT merged_into_order_id FROM orders WHERE id = ? AND merged_into_order_id IS NOT NULL
            UNION SELECT id FROM orders WHERE split_from_order_id = ? OR merged_into_order_id = ?
        `);
        while (queue.length > 0) {
            const current = queue.pop()!;
            for (const row of links.all(current, current, current, current) as Array<{ linked: string }>) {
                if (!family.has(row.linked)) {
                    family.add(row.linked);
                    queue.push(row.linked);
                }
            }
        }
        return family;
    }

    /** Allocations across every order must never exceed the quantity the original movement consumed. */
    private assertMovementsNotOverAllocated(orderId: string, movementIds: string[]): void {
        if (movementIds.length === 0) return;
        const totals = this.db.prepare(`
            SELECT a.inventory_movement_id AS movement_id,
                   SUM(a.allocated_quantity) AS allocated,
                   COALESCE(im.base_quantity, im.quantity) AS consumed
            FROM order_line_inventory_allocations a
            JOIN inventory_movements im ON im.id = a.inventory_movement_id
            WHERE a.inventory_movement_id IN (${movementIds.map(() => '?').join(', ')})
            GROUP BY a.inventory_movement_id
        `).all(...movementIds) as Array<{ movement_id: string; allocated: number; consumed: number | null }>;
        for (const total of totals) {
            const consumed = this.requireRecordedAmount(
                total.consumed === null ? null : Math.abs(Number(total.consumed)),
                { orderId, movementId: total.movement_id, reason: 'missing_original_movement_quantity' }
            );
            if (Number(total.allocated) - consumed > 0.0001) {
                throw this.lineageError({
                    orderId,
                    movementId: total.movement_id,
                    reason: 'allocated_quantity_exceeds_movement'
                });
            }
        }
    }

    getRecognizedConsumptionForOrder(orderId: string): {
        totalCost: number;
        restorableCost: number;
        nonRestorableCost: number;
        hasLegacyFallback: boolean;
    } {
        const orderRow = this.db.prepare(`
            SELECT id, branch_id, split_from_order_id, merged_into_order_id
            FROM orders
            WHERE id = ?
        `).get(orderId) as {
            id: string;
            branch_id: number | null;
            split_from_order_id?: string | null;
            merged_into_order_id?: string | null;
        } | undefined;
        if (!orderRow) {
            throw new AppError('ORDER_NOT_FOUND', 404, { orderId });
        }

        const isSplitOrMerged = Boolean(
            orderRow.split_from_order_id
            || orderRow.merged_into_order_id
            || this.db.prepare('SELECT 1 FROM orders WHERE split_from_order_id = ? OR merged_into_order_id = ? LIMIT 1').get(orderId, orderId)
        );

        const cols = this.getAllocationColumns();
        const hasLineageMeta = cols.has('is_restorable') && cols.has('movement_type');
        const hasRecognitionKind = this.db.prepare('PRAGMA table_info(order_lines)').all()
            .some((c: any) => c.name === 'inventory_recognition_kind');

        const lineRows = this.db.prepare(`
            SELECT ol.id AS order_line_id,
                   ol.product_id,
                   ol.quantity AS line_quantity,
                   p.type AS product_type,
                   ${hasRecognitionKind ? 'ol.inventory_recognition_kind' : 'NULL'} AS inventory_recognition_kind,
                   ${cols.size > 0 ? 'a.id' : 'NULL'} AS allocation_id,
                   ${cols.size > 0 ? 'a.inventory_movement_id' : 'NULL'} AS inventory_movement_id,
                   ${cols.size > 0 ? 'a.allocated_quantity' : '0'} AS allocated_quantity,
                   ${cols.size > 0 ? 'a.returned_quantity' : '0'} AS returned_quantity,
                   ${cols.size > 0 ? 'a.unit_cost' : '0'} AS unit_cost,
                   ${hasLineageMeta ? 'COALESCE(a.is_restorable, 1)' : '1'} AS is_restorable,
                   ${hasLineageMeta ? "COALESCE(a.movement_type, 'SALE')" : "'SALE'"} AS movement_type,
                   ${cols.size > 0 ? 'im.branch_id' : 'NULL'} AS movement_branch_id,
                   ${cols.size > 0 ? 'im.type' : 'NULL'} AS actual_movement_type,
                   ${cols.size > 0 ? 'im.id' : 'NULL'} AS movement_id,
                   ${cols.size > 0 ? 'im.product_id' : 'NULL'} AS movement_product_id,
                   ${cols.size > 0 ? 'im.reference_id' : 'NULL'} AS movement_reference_id
            FROM order_lines ol
            JOIN products p ON p.id = ol.product_id
            ${cols.size > 0 ? 'LEFT JOIN order_line_inventory_allocations a ON a.order_line_id = ol.id' : ''}
            ${cols.size > 0 ? 'LEFT JOIN inventory_movements im ON im.id = a.inventory_movement_id' : ''}
            WHERE ol.order_id = ?
              AND COALESCE(ol.cost_recognition_status, 'POSTED') = 'POSTED'
        `).all(orderId) as Array<{
            order_line_id: number;
            product_id: number;
            line_quantity: number;
            product_type: string | null;
            inventory_recognition_kind: string | null;
            allocation_id: number | null;
            inventory_movement_id: string | null;
            allocated_quantity: number;
            returned_quantity: number;
            unit_cost: number;
            is_restorable: number;
            movement_type: string;
            movement_branch_id: number | null;
            actual_movement_type: string | null;
            movement_id: string | null;
            movement_product_id: number | null;
            movement_reference_id: string | null;
        }>;

        const family = this.getOrderLineageFamily(orderId);
        const allocatedMovementIds = new Set<string>();
        const linesWithAlloc = new Set<number>();
        const allocatedProductIds = new Set<number>();
        const unallocatedLines: typeof lineRows = [];
        let totalCost = 0;
        let restorableCost = 0;
        let nonRestorableCost = 0;

        for (const row of lineRows) {
            if (row.allocation_id !== null && row.allocation_id !== undefined) {
                linesWithAlloc.add(Number(row.order_line_id));
                allocatedProductIds.add(Number(row.product_id));
                const lineDetails = { orderId, orderLineId: row.order_line_id };
                if (!row.movement_id) {
                    throw this.lineageError({ ...lineDetails, reason: 'allocation_movement_missing' });
                }
                if (!row.movement_reference_id || !family.has(String(row.movement_reference_id))) {
                    throw this.lineageError({ ...lineDetails, reason: 'allocation_movement_not_owned_by_order' });
                }
                if (
                    String(row.movement_type) !== 'RECIPE_CONSUMPTION'
                    && Number(row.movement_product_id) !== Number(row.product_id)
                ) {
                    throw this.lineageError({ ...lineDetails, reason: 'allocation_movement_product_mismatch' });
                }
                allocatedMovementIds.add(row.movement_id);
                if (
                    orderRow.branch_id !== null
                    && orderRow.branch_id !== undefined
                    && (row.movement_branch_id === null
                        || row.movement_branch_id === undefined
                        || Number(row.movement_branch_id) !== Number(orderRow.branch_id))
                ) {
                    throw new AppError('INVENTORY_LINEAGE_REVIEW_REQUIRED', 409, {
                        orderId,
                        orderLineId: row.order_line_id,
                        reason: 'allocation_branch_mismatch'
                    });
                }
                if (row.actual_movement_type && !['SALE', 'RECIPE_CONSUMPTION', 'OUT'].includes(row.actual_movement_type)) {
                    throw new AppError('INVENTORY_LINEAGE_REVIEW_REQUIRED', 409, {
                        orderId,
                        orderLineId: row.order_line_id,
                        reason: 'unexpected_allocation_movement_type'
                    });
                }
                const allocatedQty = this.requireRecordedAmount(row.allocated_quantity, { ...lineDetails, reason: 'invalid_allocated_quantity' });
                const returnedQty = this.requireRecordedAmount(row.returned_quantity, { ...lineDetails, reason: 'invalid_returned_quantity' });
                const unitCost = this.requireRecordedAmount(row.unit_cost, { ...lineDetails, reason: 'invalid_historical_unit_cost' });
                if (returnedQty - allocatedQty > 0.0001) {
                    throw new AppError('INVENTORY_LINEAGE_REVIEW_REQUIRED', 409, {
                        orderId,
                        orderLineId: row.order_line_id,
                        reason: 'returned_quantity_exceeds_allocated_quantity'
                    });
                }
                // Within rounding tolerance only; real inconsistencies were rejected above.
                const unreturnedQty = returnedQty >= allocatedQty ? 0 : allocatedQty - returnedQty;
                const cost = Number((unreturnedQty * unitCost).toFixed(6));
                totalCost += cost;
                if (Number(row.is_restorable ?? 1) === 1) {
                    restorableCost += cost;
                } else {
                    nonRestorableCost += cost;
                }
            }
        }

        this.assertMovementsNotOverAllocated(orderId, [...allocatedMovementIds]);

        for (const row of lineRows) {
            if (!linesWithAlloc.has(Number(row.order_line_id))) {
                const kind = String(row.inventory_recognition_kind || '').toUpperCase();
                if (kind === 'NON_STOCK' || (!kind && String(row.product_type || '').toUpperCase() === 'SERVICE')) {
                    continue;
                }
                if (!unallocatedLines.some(u => u.order_line_id === row.order_line_id)) {
                    unallocatedLines.push(row);
                }
            }
        }

        let hasLegacyFallback = false;
        if (unallocatedLines.length > 0) {
            if (isSplitOrMerged || unallocatedLines.some(u => u.inventory_recognition_kind === 'DIRECT' || u.inventory_recognition_kind === 'RECIPE')) {
                throw new AppError('INVENTORY_LINEAGE_REVIEW_REQUIRED', 409, {
                    orderId,
                    reason: 'missing_order_line_allocations_on_posted_order'
                });
            }

            const refMovements = this.db.prepare(`
                SELECT id, branch_id, product_id, type, quantity, base_quantity, unit_cost
                FROM inventory_movements
                WHERE reference_id = ?
            `).all(orderId) as Array<{
                id: string;
                branch_id: number | null;
                product_id: number;
                type: string;
                quantity: number;
                base_quantity?: number | null;
                unit_cost?: number | null;
            }>;

            for (const movement of refMovements) {
                if (
                    orderRow.branch_id !== null
                    && orderRow.branch_id !== undefined
                    && movement.branch_id !== null
                    && movement.branch_id !== undefined
                    && Number(movement.branch_id) !== Number(orderRow.branch_id)
                ) {
                    throw new AppError('INVENTORY_LINEAGE_REVIEW_REQUIRED', 409, {
                        orderId,
                        movementId: movement.id,
                        reason: 'legacy_movement_branch_mismatch'
                    });
                }
            }

            const consumedMovements = refMovements.filter(
                m => Number(m.quantity || 0) < 0 && ['SALE', 'RECIPE_CONSUMPTION', 'OUT'].includes(String(m.type || '').toUpperCase())
            );
            const returnMovements = refMovements.filter(
                m => Number(m.quantity || 0) > 0 && String(m.type || '').toUpperCase() === 'RETURN'
            );

            // Query allocations per movement across ALL orders so shared or partially allocated movements are never double-counted.
            const movementAllocMap = new Map<string, { totalAllocated: number; otherOrderAllocated: number }>();
            if (cols.size > 0 && consumedMovements.length > 0) {
                const placeholders = consumedMovements.map(() => '?').join(', ');
                const allocRows = this.db.prepare(`
                    SELECT a.inventory_movement_id,
                           ol.order_id,
                           COALESCE(SUM(a.allocated_quantity), 0) AS qty
                    FROM order_line_inventory_allocations a
                    JOIN order_lines ol ON ol.id = a.order_line_id
                    WHERE a.inventory_movement_id IN (${placeholders})
                    GROUP BY a.inventory_movement_id, ol.order_id
                `).all(...consumedMovements.map(m => m.id)) as Array<{
                    inventory_movement_id: string;
                    order_id: string;
                    qty: number;
                }>;
                for (const ar of allocRows) {
                    const prev = movementAllocMap.get(ar.inventory_movement_id) || { totalAllocated: 0, otherOrderAllocated: 0 };
                    const qty = Number(ar.qty || 0);
                    prev.totalAllocated += qty;
                    if (ar.order_id !== orderId) {
                        prev.otherOrderAllocated += qty;
                    }
                    movementAllocMap.set(ar.inventory_movement_id, prev);
                }
            }

            // Fail closed on mixed lineage when residual attribution or shared movements exist,
            // or when partial/unlinked returns exist across mixed lineage.
            const isMixedLineage = linesWithAlloc.size > 0;
            if (isMixedLineage) {
                if (returnMovements.length > 0) {
                    throw new AppError('INVENTORY_LINEAGE_REVIEW_REQUIRED', 409, {
                        orderId,
                        reason: 'mixed_lineage_with_returns_requires_review'
                    });
                }
                const unallocatedLineIds = new Set(unallocatedLines.map(u => Number(u.product_id)));
                let legacyMixedCost = 0;

                for (const m of consumedMovements) {
                    const allocInfo = movementAllocMap.get(m.id);
                    if (allocInfo && allocInfo.otherOrderAllocated > 0.0001) {
                        throw new AppError('INVENTORY_LINEAGE_REVIEW_REQUIRED', 409, {
                            orderId,
                            movementId: m.id,
                            reason: 'movement_allocated_to_other_order'
                        });
                    }
                    const consumedQty = this.requireMovementQuantity(orderId, m);
                    const alreadyAllocated = allocInfo?.totalAllocated ?? 0;
                    if (alreadyAllocated > 0.0001) {
                        // Movement was already allocated (partially or fully): never add full movement or guess residual split.
                        if (consumedQty - alreadyAllocated > 0.0001) {
                            throw new AppError('INVENTORY_LINEAGE_REVIEW_REQUIRED', 409, {
                                orderId,
                                movementId: m.id,
                                reason: 'shared_movement_partial_allocation_requires_review'
                            });
                        }
                        continue;
                    }

                    // Completely unallocated movement on this order: prove exclusive attribution to unallocated lines.
                    if (m.unit_cost === null || m.unit_cost === undefined || !Number.isFinite(Number(m.unit_cost)) || Number(m.unit_cost) < 0) {
                        throw new AppError('INVENTORY_LINEAGE_REVIEW_REQUIRED', 409, {
                            orderId,
                            movementId: m.id,
                            reason: 'missing_historical_unit_cost'
                        });
                    }
                    const mType = String(m.type || '').toUpperCase();
                    if ((mType === 'SALE' || mType === 'OUT') && (!unallocatedLineIds.has(Number(m.product_id)) || allocatedProductIds.has(Number(m.product_id)))) {
                        throw new AppError('INVENTORY_LINEAGE_REVIEW_REQUIRED', 409, {
                            orderId,
                            movementId: m.id,
                            reason: 'mixed_lineage_ambiguous_product_movement'
                        });
                    }
                    if (mType === 'RECIPE_CONSUMPTION') {
                        throw new AppError('INVENTORY_LINEAGE_REVIEW_REQUIRED', 409, {
                            orderId,
                            movementId: m.id,
                            reason: 'mixed_lineage_recipe_movement_requires_review'
                        });
                    }
                    legacyMixedCost += Number((consumedQty * Number(m.unit_cost)).toFixed(6));
                }

                if (legacyMixedCost > 0) {
                    hasLegacyFallback = true;
                    totalCost += legacyMixedCost;
                    nonRestorableCost += legacyMixedCost;
                }
            } else {
                // Fully legacy order: ensure zero foreign allocations, valid unit costs, same branch, and consistent returns.
                const consumedByProduct = new Map<number, number>();
                let legacyConsumedCost = 0;

                for (const m of consumedMovements) {
                    const allocInfo = movementAllocMap.get(m.id);
                    if (allocInfo && allocInfo.totalAllocated > 0.0001) {
                        throw new AppError('INVENTORY_LINEAGE_REVIEW_REQUIRED', 409, {
                            orderId,
                            movementId: m.id,
                            reason: 'unexpected_allocation_on_legacy_movement'
                        });
                    }
                    if (m.unit_cost === null || m.unit_cost === undefined || !Number.isFinite(Number(m.unit_cost)) || Number(m.unit_cost) < 0) {
                        throw new AppError('INVENTORY_LINEAGE_REVIEW_REQUIRED', 409, {
                            orderId,
                            movementId: m.id,
                            reason: 'missing_historical_unit_cost'
                        });
                    }
                    const consumedQty = this.requireMovementQuantity(orderId, m);
                    consumedByProduct.set(Number(m.product_id), (consumedByProduct.get(Number(m.product_id)) || 0) + consumedQty);
                    legacyConsumedCost += Number((consumedQty * Number(m.unit_cost)).toFixed(6));
                }

                let legacyReturnedCost = 0;
                for (const ret of returnMovements) {
                    if (ret.unit_cost === null || ret.unit_cost === undefined || !Number.isFinite(Number(ret.unit_cost)) || Number(ret.unit_cost) < 0) {
                        throw new AppError('INVENTORY_LINEAGE_REVIEW_REQUIRED', 409, {
                            orderId,
                            movementId: ret.id,
                            reason: 'missing_historical_return_unit_cost'
                        });
                    }
                    const retQty = this.requireMovementQuantity(orderId, ret);
                    const availableConsumed = consumedByProduct.get(Number(ret.product_id)) || 0;
                    if (retQty - availableConsumed > 0.0001) {
                        throw new AppError('INVENTORY_LINEAGE_REVIEW_REQUIRED', 409, {
                            orderId,
                            movementId: ret.id,
                            reason: 'legacy_return_exceeds_consumed_quantity'
                        });
                    }
                    consumedByProduct.set(Number(ret.product_id), availableConsumed - retQty);
                    legacyReturnedCost += Number((retQty * Number(ret.unit_cost)).toFixed(6));
                }

                const netLegacyCost = Number((legacyConsumedCost - legacyReturnedCost).toFixed(6));
                if (netLegacyCost < -0.0001) {
                    throw new AppError('INVENTORY_LINEAGE_REVIEW_REQUIRED', 409, {
                        orderId,
                        reason: 'legacy_return_cost_exceeds_consumed_cost'
                    });
                }
                if (netLegacyCost > 0) {
                    hasLegacyFallback = true;
                    totalCost += netLegacyCost;
                    nonRestorableCost += netLegacyCost;
                }
            }
        }

        return {
            totalCost: Number(totalCost.toFixed(6)),
            restorableCost: Number(restorableCost.toFixed(6)),
            nonRestorableCost: Number(nonRestorableCost.toFixed(6)),
            hasLegacyFallback
        };
    }

    processReturn(
        productId: number,
        quantity: number,
        referenceId: string,
        branchId?: number,
        userId?: number,
        unitCost?: number,
        options?: { originalOrderId?: string; orderLineId?: number }
    ) {
        const orderId = options?.originalOrderId || (referenceId.startsWith('VOID-') ? referenceId.slice(5) : undefined);
        const orderLineId = options?.orderLineId;

        if (orderLineId !== undefined && orderLineId !== null) {
            const cols = this.getAllocationColumns();
            const hasLineageMeta = cols.has('is_restorable') && cols.has('movement_type');
            if (cols.size > 0) {
                const allocRows = this.db.prepare(`
                    SELECT a.id, a.inventory_movement_id, a.allocated_quantity, a.returned_quantity, a.unit_cost,
                           ${hasLineageMeta ? 'COALESCE(a.is_restorable, 1) AS is_restorable, a.movement_type,' : '1 AS is_restorable, im.type AS movement_type,'}
                           im.product_id, im.branch_id, im.type
                    FROM order_line_inventory_allocations a
                    JOIN inventory_movements im ON im.id = a.inventory_movement_id
                    WHERE a.order_line_id = ?
                    ORDER BY a.id ASC
                `).all(orderLineId) as Array<{
                    id: number;
                    inventory_movement_id: string;
                    allocated_quantity: number;
                    returned_quantity: number;
                    unit_cost: number;
                    is_restorable: number;
                    movement_type: string;
                    product_id: number;
                    branch_id: number;
                    type: string;
                }>;

                if (allocRows.length > 0) {
                    const allDirect = allocRows.filter(row => {
                        const rowType = String(row.type || '').toUpperCase();
                        return Number(row.is_restorable ?? 1) === 1 && (rowType === 'SALE' || rowType === 'OUT');
                    });
                    if (allDirect.length === 0) {
                        return { totalCost: 0, unitCost: 0, movementId: null };
                    }
                    const directAllocs = allDirect.filter(row =>
                        Number(row.product_id) === Number(productId)
                        && (branchId === undefined || branchId === null || Number(row.branch_id) === Number(branchId))
                    );
                    if (directAllocs.length === 0) {
                        throw new AppError('INVENTORY_LINEAGE_REVIEW_REQUIRED', 409, {
                            orderId: orderId ?? null,
                            orderLineId,
                            productId,
                            reason: 'allocation_branch_or_product_mismatch'
                        });
                    }

                    const updateAllocStmt = this.db.prepare(`
                        UPDATE order_line_inventory_allocations
                        SET returned_quantity = returned_quantity + ?
                        WHERE id = ?
                    `);
                    let remainingToRestore = quantity;
                    let totalRestoredQty = 0;
                    let totalCost = 0;
                    let lastMovementId: string | null = null;

                    for (const alloc of directAllocs) {
                        if (remainingToRestore <= 0.000001) break;
                        const details = { orderId: orderId ?? null, orderLineId, allocationId: alloc.id };
                        const allocatedQty = this.requireRecordedAmount(alloc.allocated_quantity, { ...details, reason: 'invalid_allocated_quantity' });
                        const returnedQty = this.requireRecordedAmount(alloc.returned_quantity, { ...details, reason: 'invalid_returned_quantity' });
                        if (returnedQty - allocatedQty > 0.0001) {
                            throw this.lineageError({ ...details, reason: 'returned_quantity_exceeds_allocated_quantity' });
                        }
                        const allocRemaining = allocatedQty - returnedQty;
                        if (allocRemaining <= 0.000001) continue;
                        this.assertMovementsNotOverAllocated(orderId ?? String(orderLineId), [alloc.inventory_movement_id]);
                        const usedQty = Math.min(remainingToRestore, allocRemaining);
                        const allocUnitCost = this.requireRecordedAmount(alloc.unit_cost, { ...details, reason: 'invalid_historical_unit_cost' });
                        const res = this.returnStock({
                            branchId: alloc.branch_id ?? branchId ?? null,
                            productId,
                            quantity: usedQty,
                            unitCost: allocUnitCost,
                            referenceId,
                            description: `Return ${referenceId}`,
                            createdBy: userId ?? null
                        });
                        updateAllocStmt.run(usedQty, alloc.id);
                        totalRestoredQty += usedQty;
                        totalCost += usedQty * allocUnitCost;
                        lastMovementId = res.movementId;
                        remainingToRestore -= usedQty;
                    }

                    if (totalRestoredQty <= 0.000001) {
                        return { totalCost: 0, unitCost: 0, movementId: null };
                    }
                    return {
                        totalCost,
                        unitCost: totalCost / totalRestoredQty,
                        movementId: lastMovementId
                    };
                }

                const lineCols = this.db.prepare('PRAGMA table_info(order_lines)').all() as Array<{ name: string }>;
                if (lineCols.some(c => c.name === 'inventory_recognition_kind')) {
                    const lineRow = this.db.prepare(`
                        SELECT COALESCE(cost_recognition_status, 'POSTED') AS cost_recognition_status,
                               inventory_recognition_kind
                        FROM order_lines
                        WHERE id = ?
                    `).get(orderLineId) as { cost_recognition_status: string; inventory_recognition_kind: string | null } | undefined;
                    if (lineRow?.inventory_recognition_kind) {
                        if (lineRow.inventory_recognition_kind === 'RECIPE' || lineRow.inventory_recognition_kind === 'NON_STOCK') {
                            return { totalCost: 0, unitCost: 0, movementId: null };
                        }
                        if (lineRow.inventory_recognition_kind === 'DIRECT' && lineRow.cost_recognition_status === 'POSTED') {
                            throw new AppError('INVENTORY_LINEAGE_REVIEW_REQUIRED', 409, {
                                orderId: orderId ?? null,
                                orderLineId,
                                productId,
                                reason: 'missing_direct_sale_allocations'
                            });
                        }
                    }
                }
            }
        }

        if (orderId) {
            const product = this.requireProduct(productId);
            if (String(product.type || '').toUpperCase() === 'SERVICE') {
                return { totalCost: 0, unitCost: 0, movementId: null };
            }

            const branchFilter = branchId !== undefined && branchId !== null ? 'AND branch_id = ?' : '';
            const directSaleParams: any[] = [orderId, productId];
            if (branchId !== undefined && branchId !== null) directSaleParams.push(branchId);

            const directSaleStats = this.db.prepare(`
                SELECT
                    COALESCE(SUM(ABS(COALESCE(base_quantity, quantity))), 0) AS sold_qty,
                    COALESCE(SUM(CASE WHEN unit_cost IS NOT NULL THEN ABS(COALESCE(base_quantity, quantity)) ELSE 0 END), 0) AS costed_qty,
                    COALESCE(SUM(ABS(COALESCE(base_quantity, quantity)) * COALESCE(unit_cost, 0)), 0) AS total_cost
                FROM inventory_movements
                WHERE reference_id = ?
                  AND product_id = ?
                  AND type IN ('SALE', 'OUT')
                  ${branchFilter}
            `).get(...directSaleParams) as { sold_qty: number; costed_qty: number; total_cost: number } | undefined;

            const historicalSoldQty = Number(directSaleStats?.sold_qty || 0);
            if (historicalSoldQty > 0) {
                const costedQty = Number(directSaleStats?.costed_qty || 0);
                if (costedQty + 0.000001 < historicalSoldQty) {
                    throw new AppError('INVENTORY_LINEAGE_REVIEW_REQUIRED', 409, {
                        orderId,
                        orderLineId: orderLineId ?? null,
                        productId,
                        reason: 'missing_historical_unit_cost'
                    });
                }

                const returnedParams: any[] = [productId, `VOID-${orderId}`, orderId];
                let returnedBranchFilter = '';
                if (branchId !== undefined && branchId !== null) {
                    returnedBranchFilter = 'AND im.branch_id = ?';
                    returnedParams.push(branchId);
                }
                const returnedRows = this.db.prepare(`
                    SELECT COALESCE(SUM(ABS(COALESCE(im.base_quantity, im.quantity))), 0) AS ret_qty
                    FROM inventory_movements im
                    WHERE im.product_id = ?
                      AND im.type = 'RETURN'
                      AND (
                          im.reference_id = ?
                          OR im.reference_id IN (SELECT id FROM returns WHERE original_order_id = ?)
                      )
                      ${returnedBranchFilter}
                `).get(...returnedParams) as { ret_qty: number } | undefined;
                const remainingRestorable = Math.max(0, historicalSoldQty - Number(returnedRows?.ret_qty || 0));
                const restorableQty = Math.min(quantity, remainingRestorable);
                if (restorableQty <= 0.000001) {
                    return { totalCost: 0, unitCost: 0, movementId: null };
                }
                const historicalUnitCost = Number(directSaleStats!.total_cost) / historicalSoldQty;
                const result = this.returnStock({
                    branchId: branchId ?? null,
                    productId,
                    quantity: restorableQty,
                    unitCost: historicalUnitCost,
                    referenceId,
                    description: `Return ${referenceId}`,
                    createdBy: userId ?? null
                });
                return {
                    totalCost: restorableQty * historicalUnitCost,
                    unitCost: historicalUnitCost,
                    movementId: result.movementId
                };
            }

            // No direct SALE movement on the original order: either a cooked/recipe meal or split/deferred lineage.
            const hasRecipeConsumptionOnOrder = this.db.prepare(`
                SELECT 1
                FROM inventory_movements
                WHERE reference_id = ?
                  AND type = 'RECIPE_CONSUMPTION'
                LIMIT 1
            `).get(orderId);
            if (hasRecipeConsumptionOnOrder || getRecipeComponents(this.db, productId).length > 0) {
                return { totalCost: 0, unitCost: 0, movementId: null };
            }

            const orderColumns = new Set(
                (this.db.prepare('PRAGMA table_info(orders)').all() as Array<{ name: string }>).map(c => c.name)
            );
            const hasSplitMergedCols = orderColumns.has('split_from_order_id') || orderColumns.has('merged_into_order_id');
            if (hasSplitMergedCols) {
                const splitCol = orderColumns.has('split_from_order_id') ? 'split_from_order_id' : 'NULL AS split_from_order_id';
                const mergeCol = orderColumns.has('merged_into_order_id') ? 'merged_into_order_id' : 'NULL AS merged_into_order_id';
                const orderLineage = this.db.prepare(
                    `SELECT ${splitCol}, ${mergeCol} FROM orders WHERE id = ?`
                ).get(orderId) as { split_from_order_id: string | null; merged_into_order_id: string | null } | undefined;
                if (orderLineage?.split_from_order_id || orderLineage?.merged_into_order_id) {
                    const lineRecognition = orderLineId
                        ? (this.db.prepare(
                            "SELECT COALESCE(cost_recognition_status, 'POSTED') AS status FROM order_lines WHERE id = ?"
                        ).get(orderLineId) as { status: string } | undefined)
                        : undefined;
                    if (!lineRecognition || lineRecognition.status === 'POSTED') {
                        throw new AppError('INVENTORY_LINEAGE_REVIEW_REQUIRED', 409, {
                            orderId,
                            orderLineId: orderLineId ?? null,
                            productId,
                            reason: 'legacy_split_merge_lineage_unverified'
                        });
                    }
                }
            }

            return { totalCost: 0, unitCost: 0, movementId: null };
        }

        const recipeItems = getRecipeComponents(this.db, productId);
        if (recipeItems.length > 0) {
            return { totalCost: 0, unitCost: 0, movementId: null };
        }
        const returnUnitCost = unitCost ?? this.getStockLevel({ branchId: branchId ?? null, productId }).averageCost;
        const result = this.returnStock({
            branchId: branchId ?? null,
            productId,
            quantity,
            unitCost: returnUnitCost,
            referenceId,
            description: `Return ${referenceId}`,
            createdBy: userId ?? null
        });
        return {
            totalCost: quantity * returnUnitCost,
            unitCost: returnUnitCost,
            movementId: result.movementId
        };
    }

    rebuildStockSnapshot(): RebuildStockSnapshotResult {
        return this.runAtomic(() => {
            const warnings: string[] = [];
            const touchedProductIds = new Set<number>();
            clearStockSnapshot(this.db);

            for (const movement of listMovementsForRebuild(this.db)) {
                const type = this.normalizeMovementType(movement.type);
                const branchId = this.resolveBranchId(movement.branch_id);
                const productId = this.normalizeId(movement.product_id, 'productId');
                const product = this.requireProduct(productId);
                const current = getStockRow(this.db, branchId, productId);
                const currentQuantity = current?.quantity_on_hand ?? 0;
                const currentAverageCost = current?.average_cost ?? product.cost ?? 0;
                const signedMovementQuantity = movement.base_quantity ?? movement.quantity;
                const absoluteQuantity = Math.abs(signedMovementQuantity);

                if (absoluteQuantity === 0) {
                    warnings.push(`Skipped zero-quantity movement ${movement.id}`);
                    continue;
                }

                if (['IN', 'PURCHASE', 'RETURN', 'TRANSFER_IN', 'OPENING_BALANCE'].includes(type)) {
                    const unitCost = movement.unit_cost ?? currentAverageCost;
                    const nextAverageCost = this.applyCosting(currentQuantity, currentAverageCost, absoluteQuantity, unitCost);
                    upsertStockRow(this.db, branchId, productId, currentQuantity + absoluteQuantity, nextAverageCost);
                    touchedProductIds.add(productId);
                    continue;
                }

                if (['OUT', 'SALE', 'TRANSFER_OUT', 'RECIPE_CONSUMPTION'].includes(type)) {
                    upsertStockRow(this.db, branchId, productId, currentQuantity - absoluteQuantity, currentAverageCost);
                    touchedProductIds.add(productId);
                    continue;
                }

                if (type === 'ADJUST' || type === 'ADJUSTMENT') {
                    const signedQuantity = signedMovementQuantity;
                    if (signedQuantity > 0) {
                        const unitCost = movement.unit_cost ?? currentAverageCost;
                        const nextAverageCost = this.applyCosting(currentQuantity, currentAverageCost, signedQuantity, unitCost);
                        upsertStockRow(this.db, branchId, productId, currentQuantity + signedQuantity, nextAverageCost);
                    } else {
                        upsertStockRow(this.db, branchId, productId, currentQuantity + signedQuantity, currentAverageCost);
                    }
                    touchedProductIds.add(productId);
                    continue;
                }

                const message = `Unsupported movement ${movement.id} with type ${movement.type}`;
                warnings.push(message);
                throw new Error(message);
            }

            for (const productId of touchedProductIds) {
                syncLegacyProductStock(this.db, productId);
            }
            for (const productId of listProductIdsWithStock(this.db)) {
                syncLegacyProductStock(this.db, productId);
            }

            const row = this.db.prepare('SELECT COUNT(*) as count FROM inventory_stock').get() as { count: number };
            return { rebuiltRows: row.count || 0, warnings };
        });
    }
}
