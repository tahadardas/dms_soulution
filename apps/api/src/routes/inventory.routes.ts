import { FastifyInstance } from 'fastify';
import crypto from 'crypto';
import path from 'path';
import fs from 'fs';
import { InventoryService } from '../services/inventoryService';
import { getDB } from '../database';
import { authenticate } from '../middleware/auth';
import { requireAnyPermission, requirePermission } from '../middleware/rbac';
import { auditAction } from '../middleware/audit';
import { PERMISSIONS } from '../config/permissions';
import { assertFinancialRequestIdentity, isProtectedFinancialMutationRoute } from '../db/databaseEpoch';
import { resolveUploadsDirectory } from '../config/storagePaths';
import { StocktakeService } from '../services/stocktakeService';
import { AccessScopeService } from '../services/accessScopeService';
import { PermissionService } from '../services/permissionService';
import { AppError, sendAppError } from '../errors/errorContract';
import { z } from 'zod';

type AuthenticatedUserContext = {
    userId?: number;
    branchId?: number | null;
};

const getRequestUser = (request: unknown): AuthenticatedUserContext | undefined => {
    return (request as { user?: AuthenticatedUserContext }).user;
};

const getErrorMessage = (error: unknown): string => {
    return error instanceof Error ? error.message : String(error);
};

const toOptionalString = (value: unknown): string | undefined => {
    if (value === undefined || value === null || value === '') return undefined;
    return String(value);
};

const toNullableNumber = (value: unknown, fieldName: string): number | null => {
    if (value === undefined || value === null || value === '') return null;
    const parsed = Number(value);
    if (!Number.isFinite(parsed)) throw new Error(`${fieldName} must be a valid number`);
    return parsed;
};

const toIdInput = (value: unknown, fallback: string | number | null = null): string | number | null => {
    if (value === undefined || value === null || value === '') return fallback;
    if (typeof value === 'number' || typeof value === 'string') return value;
    return String(value);
};

// `null` was emitted by desktop builds before a draft existed. Keep accepting
// it for upgrade compatibility while treating it exactly like an omitted id.
export const stocktakeStartSchema = z.object({
    branchId: z.number().int().positive(),
    reason: z.string().trim().min(1).max(300),
    notes: z.string().trim().max(1000).nullable().optional(),
    stocktakeId: z.string().uuid().nullable().optional(),
    items: z.array(z.object({
        productId: z.number().int().positive()
    }).strict()).min(1).max(200)
}).strict();

export async function inventoryRoutes(fastify: FastifyInstance) {
    const db = getDB();
    const inventoryService = new InventoryService(db);
    const stocktakeService = new StocktakeService(db);
    const accessScope = new AccessScopeService(db);
    const sendScopedError = (reply: any, error: unknown) => {
        if (error instanceof AppError) return sendAppError(reply, error);
        return reply.code(400).send({ error: getErrorMessage(error) });
    };

    fastify.addHook('onRequest', async (request, reply) => {
        if (isProtectedFinancialMutationRoute(request.method, request.url) && !(request as any).__dmsEpochVerified) {
            try {
                assertFinancialRequestIdentity(request.headers, db);
                (request as any).__dmsEpochVerified = true;
            } catch (err) {
                return sendScopedError(reply, err);
            }
        }
    });

    // Strict numerics: z.number() rejects numeric strings, NaN and Infinity —
    // nothing coerces silently to 0, and actual counts can never be negative.
    const stocktakeSchema = z.object({
        branchId: z.number().int().positive(),
        reason: z.string().trim().min(1).max(300),
        notes: z.string().trim().max(1000).nullable().optional(),
        countedAt: z.string().optional(),
        items: z.array(z.object({
            productId: z.number().int().positive(),
            actualQuantity: z.number().finite().min(0, 'الكمية الفعلية لا يمكن أن تكون سالبة.')
        }).strict()).min(1)
    }).strict();

    const stocktakeSubmitSchema = z.object({
        lines: z.array(z.object({
            productId: z.number().int().positive(),
            actualQuantity: z.number().finite().min(0, 'الكمية الفعلية لا يمكن أن تكون سالبة.')
        }).strict()).min(1).max(200),
        reconcile: z.boolean().optional()
    }).strict();

    fastify.get('/inventory/stocktakes/candidates', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.INV_ADJUST)]
    }, async (request, reply) => {
        try {
            const query = request.query as { branchId?: string; search?: string };
            const branchId = accessScope.resolveRequiredBranch(request.user!.userId, query.branchId);
            return stocktakeService.listCandidates(branchId, query.search || '');
        } catch (error: any) {
            return sendScopedError(reply, error);
        }
    });

    fastify.get('/inventory/stocktakes', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.INV_ADJUST)]
    }, async (request, reply) => {
        try {
            const query = request.query as { branchId?: string; limit?: string };
            const branchId = accessScope.resolveBranch(request.user!.userId, query.branchId);
            return stocktakeService.list(branchId, Math.min(200, Math.max(1, Number(query.limit || 50))));
        } catch (error: any) {
            return sendScopedError(reply, error);
        }
    });

    fastify.get('/inventory/stocktakes/:id', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.INV_ADJUST)]
    }, async (request, reply) => {
        try {
            const result = stocktakeService.get((request.params as { id: string }).id) as any;
            if (!result) return reply.code(404).send({ error: 'عملية الجرد غير موجودة.' });
            accessScope.assertBranchAccess(request.user!.userId, result.branch_id);
            return result;
        } catch (error: any) {
            return sendScopedError(reply, error);
        }
    });

    fastify.post('/inventory/stocktakes', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.INV_ADJUST), auditAction('Inventory.Stocktake')]
    }, async (request, reply) => {
        try {
            const body = stocktakeSchema.parse(request.body);
            const branchId = accessScope.resolveRequiredBranch(request.user!.userId, body.branchId);
            return stocktakeService.create({ ...body, branchId, createdBy: request.user?.userId ?? null });
        } catch (error: any) {
            return sendScopedError(reply, error);
        }
    });

    fastify.post('/inventory/stocktakes/start', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.INV_ADJUST), auditAction('Inventory.StocktakeStart')]
    }, async (request, reply) => {
        try {
            const body = stocktakeStartSchema.parse(request.body);
            const branchId = accessScope.resolveRequiredBranch(request.user!.userId, body.branchId);
            return stocktakeService.startCount({ ...body, branchId, createdBy: request.user?.userId ?? null });
        } catch (error: any) {
            return sendScopedError(reply, error);
        }
    });

    fastify.post('/inventory/stocktakes/:id/submit', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.INV_ADJUST), auditAction('Inventory.StocktakeSubmit')]
    }, async (request, reply) => {
        try {
            const id = (request.params as { id: string }).id;
            const existing = stocktakeService.get(id) as any;
            if (!existing) return reply.code(404).send({ error: 'عملية الجرد غير موجودة.' });
            accessScope.assertBranchAccess(request.user!.userId, existing.branch_id);
            const body = stocktakeSubmitSchema.parse(request.body);
            return stocktakeService.submit(id, {
                ...body,
                userId: request.user?.userId ?? null
            });
        } catch (error: any) {
            return sendScopedError(reply, error);
        }
    });

    fastify.post('/inventory/stocktakes/:id/cancel', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.INV_ADJUST), auditAction('Inventory.StocktakeCancel')]
    }, async (request, reply) => {
        try {
            const id = (request.params as { id: string }).id;
            const existing = stocktakeService.get(id) as any;
            if (!existing) return reply.code(404).send({ error: 'عملية الجرد غير موجودة.' });
            accessScope.assertBranchAccess(request.user!.userId, existing.branch_id);
            return stocktakeService.cancel(id);
        } catch (error: any) {
            return sendScopedError(reply, error);
        }
    });

    fastify.get('/inventory/products', {
        preHandler: [authenticate, requireAnyPermission([PERMISSIONS.PRD_VIEW, PERMISSIONS.INV_PURCHASE, PERMISSIONS.INV_SALES_INV])]
    }, async (request) => {
        const query = request.query as any;
        const isActive = query.isActive === undefined ? undefined : ['true', '1', 'yes'].includes(String(query.isActive).toLowerCase());
        return inventoryService.getProducts({
            search: query.search || '',
            categoryId: query.categoryId ? Number(query.categoryId) : undefined,
            type: query.type ? String(query.type).toUpperCase() : undefined,
            isActive,
            page: query.page ? Number(query.page) : 1,
            pageSize: query.pageSize ? Number(query.pageSize) : 20
        });
    });

    fastify.get('/inventory/products/match', {
        preHandler: [authenticate, requireAnyPermission([PERMISSIONS.PRD_VIEW, PERMISSIONS.INV_PURCHASE, PERMISSIONS.INV_SALES_INV])]
    }, async (request, reply) => {
        const query = request.query as Record<string, unknown>;
        const reference = typeof query.query === 'string' ? query.query.trim() : '';
        if (!reference || reference.length > 200) {
            reply.status(422).send({ code: 'VALIDATION_ERROR', error: 'query is required.' });
            return;
        }
        return inventoryService.matchProductExact(reference, {
            type: query.type ? String(query.type).toUpperCase() : undefined
        });
    });

    fastify.get('/inventory/items', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.INV_VIEW)]
    }, async (request, reply) => {
        try {
            const query = request.query as any;
            const isActive = query.isActive === undefined ? undefined : ['true', '1', 'yes'].includes(String(query.isActive).toLowerCase());
            const branchId = accessScope.resolveBranch(request.user!.userId, query.branchId);
            return inventoryService.listInventoryItems({
                search: query.search || '',
                categoryId: query.categoryId ? Number(query.categoryId) : undefined,
                isActive,
                branchId,
                page: query.page ? Number(query.page) : 1,
                pageSize: query.pageSize ? Number(query.pageSize) : 20
            });
        } catch (error: unknown) {
            return sendScopedError(reply, error);
        }
    });

    fastify.get('/inventory/stock', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.INV_VIEW)]
    }, async (request, reply) => {
        try {
            const query = request.query as Record<string, unknown>;
            const productId = query.productId ?? query.product_id;
            if (!productId) {
                reply.status(400).send({ error: 'productId is required.' });
                return;
            }
            const branchId = accessScope.resolveRequiredBranch(request.user!.userId, query.branchId ?? query.branch_id);
            return inventoryService.getStockLevel({
                branchId,
                productId: Number(productId)
            });
        } catch (error: unknown) {
            return sendScopedError(reply, error);
        }
    });

    fastify.get('/inventory/products/:id', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.PRD_VIEW)]
    }, async (request, reply) => {
        const { id } = request.params as { id: string };
        const product = inventoryService.getProductById(Number(id));
        if (!product) {
            reply.status(404).send({ error: 'Product not found' });
            return;
        }
        return product;
    });

    fastify.post('/inventory/products', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.PRD_CREATE), auditAction('Inventory.CreateProduct')]
    }, async (request, reply) => {
        const user = request.user;
        const body = request.body as any;
        try {
            return inventoryService.createProduct({
                name: body.name,
                type: body.type,
                price: toNullableNumber(body.price, 'price') ?? 0,
                description: body.description,
                min_stock_level: toNullableNumber(body.min_stock_level, 'min_stock_level'),
                category_id: toNullableNumber(body.category_id, 'category_id'),
                unit_id: toNullableNumber(body.unit_id, 'unit_id'),
                base_unit_id: toNullableNumber(body.base_unit_id ?? body.unit_id, 'base_unit_id'),
                is_active: body.is_active !== undefined ? body.is_active : 1
            }, user?.userId);
        } catch (error: any) {
            reply.status(400).send({ error: error.message });
        }
    });

    fastify.put('/inventory/products/:id', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.PRD_EDIT), auditAction('Inventory.UpdateProduct')]
    }, async (request, reply) => {
        const { id } = request.params as { id: string };
        const user = request.user;
        const body = request.body as any;
        try {
            return inventoryService.updateProduct(Number(id), {
                name: body.name,
                type: body.type,
                price: toNullableNumber(body.price, 'price') ?? 0,
                description: body.description,
                min_stock_level: toNullableNumber(body.min_stock_level, 'min_stock_level'),
                category_id: toNullableNumber(body.category_id, 'category_id'),
                unit_id: toNullableNumber(body.unit_id, 'unit_id'),
                base_unit_id: toNullableNumber(body.base_unit_id ?? body.unit_id, 'base_unit_id'),
                is_active: body.is_active !== undefined ? body.is_active : 1
            }, user?.userId);
        } catch (error: any) {
            reply.status(400).send({ error: error.message });
        }
    });

    fastify.delete('/inventory/products/:id', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.PRD_EDIT), auditAction('Inventory.ArchiveProduct')]
    }, async (request) => {
        const { id } = request.params as { id: string };
        const user = request.user;
        return inventoryService.archiveProduct(Number(id), user?.userId);
    });

    fastify.get('/inventory/products/:id/recipe', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.PRD_VIEW)]
    }, async (request) => {
        const { id } = request.params as { id: string };
        return inventoryService.getRecipe(Number(id));
    });

    fastify.put('/inventory/products/:id/recipe', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.PRD_EDIT), auditAction('Inventory.UpdateRecipe')]
    }, async (request, reply) => {
        const { id } = request.params as { id: string };
        const user = request.user;
        const body = request.body as any;
        try {
            return inventoryService.replaceRecipe(Number(id), Array.isArray(body.items) ? body.items : [], user?.userId);
        } catch (error: any) {
            reply.status(400).send({ error: error.message });
        }
    });

    fastify.get('/inventory/products/:id/note-presets', {
        preHandler: [authenticate, requireAnyPermission([PERMISSIONS.PRD_VIEW, PERMISSIONS.POS_SALE])]
    }, async (request) => {
        const { id } = request.params as { id: string };
        return inventoryService.getProductNotePresets(Number(id));
    });

    fastify.put('/inventory/products/:id/note-presets', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.PRD_EDIT), auditAction('Inventory.UpdateProductNotePresets')]
    }, async (request, reply) => {
        const { id } = request.params as { id: string };
        const user = request.user;
        const body = request.body as any;
        try {
            const items = Array.isArray(body.items) ? body.items : Array.isArray(body.presets) ? body.presets : [];
            // Support both {items:[{label}]} and plain array of strings
            const normalized = items.map((item: any) => {
                if (typeof item === 'string') return { label: item };
                return { label: item.label ?? item.text ?? '' };
            });
            return inventoryService.replaceProductNotePresets(Number(id), normalized, user?.userId);
        } catch (error: any) {
            reply.status(400).send({ error: error.message });
        }
    });

    const ALLOWED_IMAGE_TYPES = ['image/png', 'image/jpg', 'image/jpeg', 'image/webp'];
    const ALLOWED_EXTENSIONS = ['.png', '.jpg', '.jpeg', '.webp'];
    const PRODUCT_IMAGES_DIR = path.resolve(resolveUploadsDirectory(), 'products');

    const ensureUploadDir = () => {
        if (!fs.existsSync(PRODUCT_IMAGES_DIR)) {
            fs.mkdirSync(PRODUCT_IMAGES_DIR, { recursive: true });
        }
    };

    const removeOldImage = (imageUrl: string | null | undefined) => {
        if (!imageUrl) return;
        const baseName = path.basename(String(imageUrl).trim());
        if (!baseName || baseName === '.' || baseName === '..') return;
        const oldPath = path.resolve(PRODUCT_IMAGES_DIR, baseName);
        if (!oldPath.startsWith(PRODUCT_IMAGES_DIR + path.sep)) {
            throw new Error('Invalid product image path');
        }
        if (fs.existsSync(oldPath)) {
            fs.unlinkSync(oldPath);
        }
    };

    const handleImageUpload = async (request: any, reply: any, productId: number, replaceExisting: boolean) => {
        if (!Number.isInteger(productId) || productId <= 0) {
            reply.status(400).send({ error: 'Invalid product id' });
            return;
        }
        const product = inventoryService.getProductById(productId);
        if (!product) {
            reply.status(404).send({ error: 'Product not found' });
            return;
        }
        let newFilePath: string | null = null;
        try {
            const data = await request.file();
            if (!data) {
                reply.status(404).send({ error: 'No file uploaded' });
                return;
            }
            const mimeType = data.mimetype || data.type || '';
            if (!ALLOWED_IMAGE_TYPES.includes(mimeType)) {
                reply.status(400).send({ error: `Unsupported file type: ${mimeType}. Allowed: png, jpg, jpeg, webp` });
                return;
            }
            const originalExt = path.extname(data.filename || '.jpg').toLowerCase();
            const ext = ALLOWED_EXTENSIONS.includes(originalExt) ? originalExt : '.jpg';
            const buffer = await data.toBuffer();
            ensureUploadDir();
            const secureName = `${crypto.randomUUID()}${ext}`;
            const filePath = path.join(PRODUCT_IMAGES_DIR, secureName);
            fs.writeFileSync(filePath, buffer);
            newFilePath = filePath;
            const imageUrl = `/uploads/products/${secureName}`;
            const updated = inventoryService.updateProductImage(productId, imageUrl, filePath, imageUrl);
            if (replaceExisting) {
                const current = product as Record<string, unknown>;
                try {
                    removeOldImage(current.image_url as string | null);
                } catch (cleanupError) {
                    request.log.warn({ cleanupError, productId }, 'Failed to remove replaced product image');
                }
            }
            newFilePath = null;
            reply.status(replaceExisting ? 200 : 201).send(updated);
        } catch (error: any) {
            if (newFilePath && fs.existsSync(newFilePath)) {
                try {
                    fs.unlinkSync(newFilePath);
                } catch (cleanupError) {
                    request.log.warn({ cleanupError, productId }, 'Failed to clean up product image after upload error');
                }
            }
            reply.status(400).send({ error: error.message });
        }
    };

    fastify.post('/inventory/products/:id/image', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.PRD_EDIT), auditAction('Inventory.UploadProductImage')]
    }, async (request, reply) => {
        const { id } = request.params as { id: string };
        await handleImageUpload(request, reply, Number(id), false);
    });

    fastify.put('/inventory/products/:id/image', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.PRD_EDIT), auditAction('Inventory.ReplaceProductImage')]
    }, async (request, reply) => {
        const { id } = request.params as { id: string };
        await handleImageUpload(request, reply, Number(id), true);
    });

    fastify.delete('/inventory/products/:id/image', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.PRD_EDIT), auditAction('Inventory.DeleteProductImage')]
    }, async (request, reply) => {
        const { id } = request.params as { id: string };
        const productId = Number(id);
        if (!Number.isInteger(productId) || productId <= 0) {
            reply.status(400).send({ error: 'Invalid product id' });
            return;
        }
        const product = inventoryService.getProductById(productId) as Record<string, unknown> | undefined;
        if (!product) {
            reply.status(404).send({ error: 'Product not found' });
            return;
        }
        try {
            const updated = inventoryService.updateProductImage(productId, null);
            try {
                removeOldImage(product.image_url as string | undefined);
            } catch (cleanupError) {
                request.log.warn({ cleanupError, productId }, 'Failed to remove deleted product image');
            }
            return updated;
        } catch (error: any) {
            reply.status(400).send({ error: error.message });
        }
    });

    fastify.get('/inventory/categories', {
        preHandler: [authenticate, requireAnyPermission([PERMISSIONS.PRD_VIEW, PERMISSIONS.POS_SALE])]
    }, async () => {
        return { items: inventoryService.listCategories() };
    });

    fastify.post('/inventory/categories', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.PRD_EDIT), auditAction('Inventory.CreateCategory')]
    }, async (request, reply) => {
        const user = request.user;
        const body = request.body as any;
        try {
            return inventoryService.createCategory({
                name: body.name,
                description: body.description,
                color: body.color,
                kitchen_station_id: toNullableNumber(body.kitchen_station_id, 'kitchen_station_id')
            }, user?.userId);
        } catch (error: any) {
            reply.status(400).send({ error: error.message });
        }
    });

    fastify.put('/inventory/categories/:id', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.PRD_EDIT), auditAction('Inventory.UpdateCategory')]
    }, async (request, reply) => {
        const { id } = request.params as { id: string };
        const user = request.user;
        const body = request.body as any;
        try {
            return inventoryService.updateCategory(Number(id), {
                name: body.name,
                description: body.description,
                color: body.color,
                kitchen_station_id: body.kitchen_station_id === undefined
                    ? undefined
                    : toNullableNumber(body.kitchen_station_id, 'kitchen_station_id'),
                is_active: body.is_active
            }, user?.userId);
        } catch (error: any) {
            reply.status(400).send({ error: error.message });
        }
    });

    fastify.put('/inventory/categories/:id/products', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.PRD_EDIT), auditAction('Inventory.AssignCategoryProducts')]
    }, async (request, reply) => {
        const { id } = request.params as { id: string };
        const user = request.user;
        const body = request.body as any;
        if (!Array.isArray(body?.productIds)) {
            reply.status(400).send({ error: 'قائمة الأصناف مطلوبة.' });
            return;
        }
        try {
            return inventoryService.assignProductsToCategory(Number(id), body.productIds, user?.userId);
        } catch (error: any) {
            reply.status(400).send({ error: error.message });
        }
    });

    fastify.delete('/inventory/categories/:id', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.PRD_EDIT), auditAction('Inventory.ArchiveCategory')]
    }, async (request) => {
        const { id } = request.params as { id: string };
        const user = request.user;
        return inventoryService.archiveCategory(Number(id), user?.userId);
    });

    fastify.get('/inventory/units', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.PRD_VIEW)]
    }, async () => {
        return { items: inventoryService.listUnits() };
    });

    fastify.post('/inventory/units', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.PRD_EDIT), auditAction('Inventory.CreateUnit')]
    }, async (request, reply) => {
        const user = request.user;
        const body = request.body as any;
        try {
            return inventoryService.createUnit({ name: body.name, abbreviation: body.abbreviation }, user?.userId);
        } catch (error: any) {
            reply.status(400).send({ error: error.message });
        }
    });

    fastify.put('/inventory/units/:id', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.PRD_EDIT), auditAction('Inventory.UpdateUnit')]
    }, async (request, reply) => {
        const { id } = request.params as { id: string };
        const user = request.user;
        const body = request.body as any;
        try {
            return inventoryService.updateUnit(Number(id), {
                name: body.name,
                abbreviation: body.abbreviation,
                is_active: body.is_active
            }, user?.userId);
        } catch (error: any) {
            reply.status(400).send({ error: error.message });
        }
    });

    fastify.delete('/inventory/units/:id', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.PRD_EDIT), auditAction('Inventory.ArchiveUnit')]
    }, async (request) => {
        const { id } = request.params as { id: string };
        const user = request.user;
        return inventoryService.archiveUnit(Number(id), user?.userId);
    });

    fastify.get('/inventory/units/conversions', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.PRD_VIEW)]
    }, async () => {
        return { items: inventoryService.listUnitConversions() };
    });

    fastify.post('/inventory/units/conversions', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.PRD_EDIT), auditAction('Inventory.UpsertUnitConversion')]
    }, async (request, reply) => {
        const user = request.user;
        const body = request.body as any;
        try {
            return inventoryService.upsertUnitConversion({
                from_unit_id: Number(body.from_unit_id),
                to_unit_id: Number(body.to_unit_id),
                multiplier: Number(body.multiplier)
            }, user?.userId);
        } catch (error: any) {
            reply.status(400).send({ error: error.message });
        }
    });

    fastify.delete('/inventory/units/conversions/:id', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.PRD_EDIT), auditAction('Inventory.DeleteUnitConversion')]
    }, async (request) => {
        const { id } = request.params as { id: string };
        return inventoryService.deleteUnitConversion(Number(id));
    });

    fastify.post('/inventory/movements', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.INV_ADJUST), auditAction('Inventory.Adjust')]
    }, async (request, reply) => {
        try {
            const user = request.user;
            const body = request.body as any;
            const type = String(body.type || '').toUpperCase();
            if (!['IN', 'OUT', 'ADJUST'].includes(type)) {
                reply.status(400).send({ error: 'Unsupported movement type. Use IN, OUT, or ADJUST.' });
                return;
            }
            if (type === 'ADJUST' && !body.reason) {
                reply.status(400).send({ error: 'Reason is required for adjustments.' });
                return;
            }
            const quantity = Number(body.quantity || 0);
            if (!quantity) {
                reply.status(400).send({ error: 'Quantity must be greater than zero.' });
                return;
            }
            const branchId = accessScope.resolveRequiredBranch(user!.userId, body.branch_id);
            return inventoryService.createMovement({
                date: body.date || new Date().toISOString(),
                type: type as 'IN' | 'OUT' | 'ADJUST',
                product_id: Number(body.product_id),
                quantity: type === 'ADJUST' ? quantity : Math.abs(quantity),
                unit_cost: body.unit_cost !== undefined && body.unit_cost !== null ? Number(body.unit_cost) : undefined,
                reference_id: body.reference_id,
                source_type: body.source_type,
                entered_unit_id: body.entered_unit_id ? Number(body.entered_unit_id) : undefined,
                entered_quantity: body.entered_quantity !== undefined ? Number(body.entered_quantity) : undefined,
                description: body.description,
                reason: body.reason,
                branch_id: branchId,
                created_by: user?.userId ?? null,
                clientOperationUuid: toOptionalString(body.clientOperationUuid ?? body.client_operation_uuid)
            });
        } catch (error: any) {
            return sendScopedError(reply, error);
        }
    });

    fastify.post('/inventory/adjustments', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.INV_ADJUST), auditAction('Inventory.Adjust')]
    }, async (request, reply) => {
        try {
            const user = getRequestUser(request);
            const body = request.body as Record<string, unknown>;
            const quantityDelta = Number(body.quantityDelta ?? body.quantity_delta ?? 0);
            if (!quantityDelta) {
                reply.status(400).send({ error: 'quantityDelta must be non-zero.' });
                return;
            }
            if (!body.reason) {
                reply.status(400).send({ error: 'Reason is required for adjustments.' });
                return;
            }
            const reasonText = String(body.reason);
            const branchId = accessScope.resolveRequiredBranch(user!.userId!, body.branchId ?? body.branch_id);
            return inventoryService.adjustStock({
                branchId,
                productId: Number(body.productId ?? body.product_id),
                quantityDelta,
                unitCost: body.unitCost !== undefined && body.unitCost !== null
                    ? Number(body.unitCost)
                    : body.unit_cost !== undefined && body.unit_cost !== null
                        ? Number(body.unit_cost)
                        : null,
                reason: reasonText,
                referenceId: toOptionalString(body.referenceId ?? body.reference_id),
                sourceType: toOptionalString(body.sourceType ?? body.source_type),
                enteredUnitId: body.enteredUnitId !== undefined ? Number(body.enteredUnitId) : body.entered_unit_id !== undefined ? Number(body.entered_unit_id) : undefined,
                enteredQuantity: body.enteredQuantity !== undefined ? Number(body.enteredQuantity) : body.entered_quantity !== undefined ? Number(body.entered_quantity) : undefined,
                description: toOptionalString(body.description),
                createdBy: user?.userId ?? null,
                clientOperationUuid: toOptionalString(body.clientOperationUuid ?? body.client_operation_uuid)
            });
        } catch (error: unknown) {
            return sendScopedError(reply, error);
        }
    });

    fastify.get('/inventory/movements', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.INV_VIEW)]
    }, async (request, reply) => {
        try {
            const query = request.query as any;
            const branchId = accessScope.resolveBranch(request.user!.userId, query.branchId);
            return inventoryService.listMovements({
                startDate: query.startDate || query.from,
                endDate: query.endDate || query.to,
                type: query.type ? String(query.type).toUpperCase() : undefined,
                branchId,
                productId: query.productId ? Number(query.productId) : undefined,
                page: query.page ? Number(query.page) : 1,
                pageSize: query.pageSize ? Number(query.pageSize) : 50,
                sortBy: query.sortBy ? String(query.sortBy) : undefined,
                sortDir: query.sortDir ? String(query.sortDir) : undefined
            });
        } catch (error: unknown) {
            return sendScopedError(reply, error);
        }
    });

    fastify.post('/inventory/transfers', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.INV_TRANSFER), auditAction('Inventory.Transfer')]
    }, async (request, reply) => {
        try {
            const user = getRequestUser(request);
            const body = request.body as Record<string, unknown>;
            const reason = body.reason || body.notes || body.description;
            if (!reason) {
                reply.status(400).send({ error: 'Reason is required for transfers.' });
                return;
            }
            const fromBranchId = body.fromBranchId ?? body.from_branch_id;
            const toBranchId = body.toBranchId ?? body.to_branch_id;
            if (!fromBranchId || !toBranchId || Number(fromBranchId) === Number(toBranchId)) {
                reply.status(400).send({ error: 'Transfer requires different source and destination branches.' });
                return;
            }
            const rawItems: Record<string, unknown>[] = Array.isArray(body.items)
                ? body.items.map(item => item as Record<string, unknown>)
                : [{ productId: body.productId ?? body.product_id, quantity: body.quantity }];
            const items = rawItems.map(item => ({
                productId: Number(item.productId ?? item.product_id),
                quantity: Number(item.quantity)
            }));
            const scopedFromBranchId = accessScope.resolveRequiredBranch(user!.userId!, fromBranchId);
            const destinationBranchId = Number(toBranchId);
            const actorScope = accessScope.resolveUserScope(user!.userId!);
            if (!actorScope.isAdmin) {
                const hasCrossBranchTransferPerm = new PermissionService(db).hasPermission(
                    actorScope.userId,
                    actorScope.roleId,
                    PERMISSIONS.INV_TRANSFER_CROSS_BRANCH
                );
                if (!hasCrossBranchTransferPerm) {
                    throw new AppError('BRANCH_ACCESS_DENIED', 403, {
                        reason: 'cross_branch_transfer_requires_admin_or_cross_branch_permission',
                        userBranchId: actorScope.branchId,
                        toBranchId: destinationBranchId
                    });
                }
            }
            return inventoryService.transferStock({
                fromBranchId: scopedFromBranchId,
                toBranchId: destinationBranchId,
                items,
                reason: String(reason),
                referenceId: toOptionalString(body.referenceId ?? body.reference_id),
                description: toOptionalString(body.description ?? body.notes),
                date: toOptionalString(body.date),
                createdBy: user?.userId ?? null,
                clientOperationUuid: toOptionalString(body.clientOperationUuid ?? body.client_operation_uuid)
            });
        } catch (error: unknown) {
            return sendScopedError(reply, error);
        }
    });

    fastify.post('/inventory/rebuild-snapshot', {
        preHandler: [
            authenticate,
            requirePermission(PERMISSIONS.SET_MANAGE_SETTINGS),
            auditAction('Inventory.RebuildSnapshot')
        ]
    }, async (request, reply) => {
        try {
            const user = getRequestUser(request);
            const actorScope = accessScope.resolveUserScope(user!.userId!);
            if (!actorScope.isAdmin) {
                throw new AppError('FORBIDDEN', 403, { reason: 'admin_only_rebuild_snapshot' });
            }
            return inventoryService.rebuildStockSnapshot();
        } catch (error: unknown) {
            return sendScopedError(reply, error);
        }
    });

    fastify.post('/inventory/settle', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.INV_ADJUST), auditAction('Inventory.SettleStock')]
    }, async (request, reply) => {
        try {
            const user = getRequestUser(request);
            const body = request.body as Record<string, unknown>;
            const rawActualQuantity = body.actualQuantity ?? body.actual_quantity;
            if (rawActualQuantity === null || rawActualQuantity === undefined || String(rawActualQuantity).trim() === '') {
                reply.status(422).send({ code: 'VALIDATION_FAILED', requestId: request.id, details: [{ field: 'actualQuantity', code: 'required' }] });
                return;
            }
            const actualQuantity = Number(rawActualQuantity);
            if (!Number.isFinite(actualQuantity) || actualQuantity < 0) {
                reply.status(422).send({ code: 'VALIDATION_FAILED', requestId: request.id, details: [{ field: 'actualQuantity', code: 'invalid_number' }] });
                return;
            }
            if (!body.reason) {
                reply.status(400).send({ error: 'Reason is required for stock settlement' });
                return;
            }
            const branchId = accessScope.resolveRequiredBranch(user!.userId!, body.branchId ?? body.branch_id);
            return inventoryService.settleStock({
                productId: Number(body.product_id ?? body.productId),
                branchId,
                actualQuantity,
                reason: String(body.reason),
                date: toOptionalString(body.date),
                createdBy: user?.userId ?? null,
                clientOperationUuid: toOptionalString(body.clientOperationUuid)
            });
        } catch (error: unknown) {
            return sendScopedError(reply, error);
        }
    });

    fastify.get('/inventory/alerts/low-stock', {
        preHandler: [authenticate, requirePermission(PERMISSIONS.INV_VIEW)]
    }, async (request, reply) => {
        try {
            const query = request.query as any;
            const branchId = accessScope.resolveBranch(request.user!.userId, query.branchId);
            const threshold = query.threshold ? Number(query.threshold) : undefined;
            return inventoryService.getLowStockAlerts(branchId, threshold);
        } catch (error: unknown) {
            return sendScopedError(reply, error);
        }
    });
}
