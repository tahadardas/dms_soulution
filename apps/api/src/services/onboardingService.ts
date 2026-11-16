import type { Database } from 'better-sqlite3';
import bcrypt from 'bcryptjs';
import crypto from 'node:crypto';
import { InventoryService } from './inventoryService';
import { PrintingService } from './printingService';

const ONBOARDING_VERSION = 1;
const LEGACY_PASSWORD = 'admin123';

type JsonRecord = Record<string, any>;

export interface OnboardingProgressInput {
    step: number;
    data: JsonRecord;
}

export class OnboardingService {
    private readonly inventory: InventoryService;
    private readonly printing: PrintingService;

    constructor(private readonly db: Database) {
        this.inventory = new InventoryService(db);
        this.printing = new PrintingService(db);
    }

    getStatus() {
        const state = this.getState();
        const draft = this.parseJson(state.draft_json);
        const branch = state.branch_id
            ? this.db.prepare('SELECT id, name, settings FROM branches WHERE id = ?').get(state.branch_id)
            : this.db.prepare('SELECT id, name, settings FROM branches ORDER BY id LIMIT 1').get();
        const owner = state.owner_user_id
            ? this.db.prepare('SELECT id, username, settings FROM users WHERE id = ?').get(state.owner_user_id)
            : this.findConfiguredOwner();
        const settings = this.readAllSettings();

        return {
            onboardingVersion: state.onboarding_version,
            currentStep: state.current_step,
            completed: Boolean(state.completed),
            completedAt: state.completed_at,
            draft,
            snapshot: {
                business: settings.business || {},
                branch: this.normalizeBranch(branch),
                pos: settings.pos || {},
                accounting: settings.accounting || {},
                printing: settings.printing || {},
                inventory: settings.inventory || {},
                owner: owner ? this.normalizeOwner(owner) : null,
                printers: this.printing.listPrinters(),
                productCount: Number((this.db.prepare('SELECT COUNT(*) AS count FROM products WHERE COALESCE(is_active, 1) = 1').get() as { count: number }).count || 0)
            }
        };
    }

    saveProgress(input: OnboardingProgressInput) {
        const step = Math.max(1, Math.min(10, Math.trunc(input.step)));
        const data = input.data || {};
        const transaction = this.db.transaction(() => {
            const state = this.getState();
            const draft = this.parseJson(state.draft_json);
            let branchId = state.branch_id;
            let ownerUserId = state.owner_user_id;

            let persistedData = data;
            switch (step) {
                case 1:
                    this.saveBusiness(data);
                    break;
                case 2:
                    branchId = this.saveBranch(data, branchId);
                    break;
                case 3:
                    this.saveRestaurantMode(data);
                    break;
                case 4:
                    this.saveCurrency(data);
                    break;
                case 5:
                    this.saveStation(data);
                    break;
                case 6:
                    this.savePrinters(data, branchId);
                    break;
                case 7:
                    ownerUserId = this.saveOwner(data, branchId, ownerUserId);
                    break;
                case 8:
                    persistedData = {
                        ...data,
                        products: this.saveProducts(data, branchId, ownerUserId, draft.step8?.products)
                    };
                    break;
                case 9:
                    this.saveInventoryPreference(data);
                    break;
                default:
                    break;
            }

            draft[`step${step}`] = this.sanitizeDraftStep(step, persistedData);
            const nextStep = Math.max(state.current_step, Math.min(10, step + 1));
            this.db.prepare(`
                UPDATE system_onboarding
                SET onboarding_version = ?, current_step = ?, branch_id = ?, owner_user_id = ?,
                    draft_json = ?, updated_at = CURRENT_TIMESTAMP
                WHERE id = 1
            `).run(ONBOARDING_VERSION, nextStep, branchId ?? null, ownerUserId ?? null, JSON.stringify(draft));
        });

        transaction();
        return this.getStatus();
    }

    complete() {
        const state = this.getState();
        const business = this.readSetting('business');
        if (!String(business?.name || '').trim()) {
            throw new Error('اسم المنشأة مطلوب قبل بدء العمل.');
        }
        const branch = state.branch_id
            ? this.db.prepare('SELECT id FROM branches WHERE id = ?').get(state.branch_id)
            : this.db.prepare('SELECT id FROM branches ORDER BY id LIMIT 1').get();
        if (!branch) throw new Error('يجب إعداد الفرع قبل بدء العمل.');

        const owner = state.owner_user_id
            ? this.db.prepare('SELECT id, password_hash, must_change_password, is_active FROM users WHERE id = ? AND role_id = ?').get(state.owner_user_id, 'admin') as any
            : this.findConfiguredOwner() as any;
        if (!owner || Number(owner.is_active ?? 1) !== 1 || Number(owner.must_change_password ?? 0) === 1 || bcrypt.compareSync(LEGACY_PASSWORD, owner.password_hash || '')) {
            throw new Error('أنشئ حساب المالك بكلمة مرور آمنة قبل بدء العمل.');
        }

        this.db.prepare(`
            UPDATE system_onboarding
            SET onboarding_version = ?, current_step = 10, completed = 1,
                completed_at = CURRENT_TIMESTAMP, owner_user_id = ?, updated_at = CURRENT_TIMESTAMP
            WHERE id = 1
        `).run(ONBOARDING_VERSION, owner.id);
        this.db.prepare(`
            INSERT INTO audit_logs (user_id, action, entity_type, entity_id, details)
            VALUES (?, 'SYSTEM.ONBOARDING_COMPLETE', 'SYSTEM', '1', ?)
        `).run(owner.id, JSON.stringify({ onboardingVersion: ONBOARDING_VERSION }));
        return this.getStatus();
    }

    reopen(userId: number) {
        const state = this.getState();
        if (!state.completed) throw new Error('لا يمكن فتح وضع التعديل قبل إكمال الإعداد الأول.');
        this.db.prepare(`
            UPDATE system_onboarding
            SET current_step = 1, updated_at = CURRENT_TIMESTAMP
            WHERE id = 1
        `).run();
        this.db.prepare(`
            INSERT INTO audit_logs (user_id, action, entity_type, entity_id, details)
            VALUES (?, 'SYSTEM.ONBOARDING_EDIT_OPEN', 'SYSTEM', '1', '{}')
        `).run(userId);
        return this.getStatus();
    }

    completeEdit(userId: number) {
        const state = this.getState();
        if (!state.completed) throw new Error('وضع التعديل متاح بعد إكمال الإعداد الأول فقط.');
        this.db.prepare(`
            UPDATE system_onboarding
            SET current_step = 10, updated_at = CURRENT_TIMESTAMP
            WHERE id = 1
        `).run();
        this.db.prepare(`
            INSERT INTO audit_logs (user_id, action, entity_type, entity_id, details)
            VALUES (?, 'SYSTEM.ONBOARDING_EDIT_COMPLETE', 'SYSTEM', '1', ?)
        `).run(userId, JSON.stringify({ onboardingVersion: ONBOARDING_VERSION }));
        return this.getStatus();
    }

    async createPrinterTest(input: JsonRecord) {
        const state = this.getState();
        this.savePrinters(input, state.branch_id);
        const target = input.target === 'KITCHEN' ? 'KITCHEN' : 'CASHIER';
        const printer = this.db.prepare(`
            SELECT * FROM printers
            WHERE device_id = ? AND target = ? AND is_active = 1
            ORDER BY id DESC LIMIT 1
        `).get(String(input.deviceKey || ''), target) as any;
        if (!printer) throw new Error('اختر طابعة صالحة أولاً.');
        const result = await this.printing.testPrinter(Number(printer.id), false) as any;
        return {
            jobId: result.job.id,
            printerName: printer.windows_printer_name || printer.name,
            paperWidth: Number(printer.paper_width || 80),
            content: result.job.content || 'اختبار طباعة\nDMS SOULUTION'
        };
    }

    async fullPathPrinterTest(input: JsonRecord) {
        const state = this.getState();
        // Stable binding first: re-saving the same names never duplicates printers.
        this.savePrinters(input, state.branch_id);
        const deviceKey = String(input.deviceKey || '').trim();
        if (!deviceKey) throw new Error('تعذر تحديد جهاز نقطة البيع.');
        const target = input.target === 'KITCHEN' ? 'KITCHEN' : 'CASHIER';
        const width = (target === 'KITCHEN' ? Number(input.kitchenPaperWidth) : Number(input.receiptPaperWidth)) === 58 ? 58 : 80;
        return this.printing.createRoutedTestPrint({
            type: target === 'KITCHEN' ? 'KOT' : 'RECEIPT',
            workstationKey: deviceKey,
            branchId: state.branch_id,
            paperWidth: width
        });
    }

    completePrinterTest(input: { jobId: string; deviceKey: string; success: boolean; errorMessage?: string }) {
        const job = this.printing.lockLocalJob({ jobId: input.jobId, deviceKey: input.deviceKey });
        if (input.success) {
            this.printing.completeLocalJob({ jobId: input.jobId, deviceKey: input.deviceKey });
        } else {
            this.printing.failLocalJob({
                jobId: input.jobId,
                deviceKey: input.deviceKey,
                errorMessage: input.errorMessage || 'تعذر تنفيذ اختبار الطباعة.'
            });
        }
        return { success: input.success, job };
    }

    private getState(): any {
        const row = this.db.prepare('SELECT * FROM system_onboarding WHERE id = 1').get();
        if (!row) throw new Error('Onboarding state is not initialized.');
        return row;
    }

    private saveBusiness(data: JsonRecord) {
        const name = String(data.name || '').trim();
        if (!name) throw new Error('اسم المنشأة مطلوب.');
        const business = {
            name,
            shortName: String(data.shortName || '').trim(),
            phone: String(data.phone || '').trim(),
            address: String(data.address || '').trim(),
            receiptHeader: String(data.receiptHeader || '').trim(),
            receiptFooter: String(data.receiptFooter || 'شكراً لزيارتكم').trim()
        };
        this.upsertSetting('business', business);
        this.mergeSetting('printing', {
            businessName: business.name,
            receiptHeader: business.receiptHeader,
            receiptPhone: business.phone,
            receiptAddress: business.address,
            receiptFooter: business.receiptFooter
        });
    }

    private saveBranch(data: JsonRecord, storedBranchId?: number | null): number {
        const name = String(data.name || 'الفرع الرئيسي').trim() || 'الفرع الرئيسي';
        const code = String(data.code || 'MAIN').trim().toUpperCase();
        const address = String(data.address || '').trim();
        const existing = storedBranchId
            ? this.db.prepare('SELECT id, settings FROM branches WHERE id = ?').get(storedBranchId) as any
            : this.db.prepare('SELECT id, settings FROM branches ORDER BY id LIMIT 1').get() as any;
        const branchSettings = { ...this.parseJson(existing?.settings), code, address };
        if (existing) {
            this.db.prepare('UPDATE branches SET name = ?, settings = ? WHERE id = ?')
                .run(name, JSON.stringify(branchSettings), existing.id);
            return Number(existing.id);
        }
        const info = this.db.prepare('INSERT INTO branches (name, settings) VALUES (?, ?)')
            .run(name, JSON.stringify(branchSettings));
        return Number(info.lastInsertRowid);
    }

    private saveRestaurantMode(data: JsonRecord) {
        const restaurantMode = data.restaurantMode === 'TABLE_SERVICE' ? 'TABLE_SERVICE' : 'COUNTER';
        this.mergeSetting('pos', {
            restaurantMode,
            tablesEnabled: restaurantMode === 'TABLE_SERVICE',
            defaultDineInPaymentMode: restaurantMode === 'TABLE_SERVICE' ? 'PAY_LATER' : 'PAY_NOW'
        });
    }

    private saveCurrency(data: JsonRecord) {
        // Robust handling: extract ISO code from possible display strings like "SYP — الليرة السورية" and normalize case
        let rawCode = String(data.currencyCode || 'SYP').trim();
        // If code contains separator (e.g. "SYP — الليرة السورية"), take first token
        if (rawCode.includes('—')) rawCode = rawCode.split('—')[0].trim();
        if (rawCode.includes('-')) rawCode = rawCode.split('-')[0].trim();
        rawCode = rawCode.split(/\s+/)[0].trim();
        const code = rawCode.toUpperCase();
        if (!/^[A-Z]{3}$/.test(code)) throw new Error('رمز العملة يجب أن يكون من ثلاثة أحرف مثل SYP.');
        let symbol = String(data.currencySymbol || (code === 'SYP' ? 'ل.س' : code)).trim();
        // Symbol can be any 1-12 chars, but if user entered 3-letter code in symbol field by mistake, keep it; otherwise normalize empty
        if (!symbol) symbol = code === 'SYP' ? 'ل.س' : code;
        this.mergeSetting('accounting', {
            currencyCode: code,
            baseCurrencyCode: code,
            currencySymbol: symbol,
            exchangeRate: 1
        });
        this.mergeSetting('printing', { currencyCode: code });
        this.db.prepare(`
            INSERT INTO currencies (code, name, symbol, decimal_places, is_active)
            VALUES (?, ?, ?, 2, 1)
            ON CONFLICT(code) DO UPDATE SET symbol = excluded.symbol, is_active = 1
        `).run(code, code === 'SYP' ? 'Syrian Pound' : code, symbol);
    }

    private saveStation(data: JsonRecord) {
        const stationId = String(data.stationId || data.deviceKey || 'MAIN-POS').trim() || 'MAIN-POS';
        const stationName = String(data.stationName || 'نقطة البيع الرئيسية').trim() || 'نقطة البيع الرئيسية';
        this.mergeSetting('pos', { stationId, stationName });
    }

    private savePrinters(data: JsonRecord, branchId?: number | null) {
        const deviceKey = String(data.deviceKey || '').trim();
        if (!deviceKey) {
            if (data.receiptPrinterName || data.kitchenPrinterName) throw new Error('تعذر تحديد جهاز نقطة البيع.');
            return;
        }
        this.printing.upsertDeviceBinding({
            deviceKey,
            workstationName: String(data.workstationName || 'نقطة البيع الرئيسية').trim(),
            branchId: branchId ?? null,
            receiptPrinterName: data.receiptPrinterName ? String(data.receiptPrinterName) : null,
            receiptPaperWidth: Number(data.receiptPaperWidth) === 58 ? 58 : 80,
            kitchenPrinterName: data.kitchenPrinterName ? String(data.kitchenPrinterName) : null,
            kitchenPaperWidth: Number(data.kitchenPaperWidth) === 58 ? 58 : 80
        });
    }

    private saveOwner(data: JsonRecord, branchId?: number | null, storedOwnerId?: number | null): number {
        const username = String(data.username || '').trim();
        const password = String(data.password || '');
        const displayName = String(data.displayName || username).trim();
        if (!username) throw new Error('اسم المستخدم مطلوب.');

        const existing = storedOwnerId
            ? this.db.prepare('SELECT * FROM users WHERE id = ?').get(storedOwnerId) as any
            : this.db.prepare('SELECT * FROM users WHERE username = ?').get(username) as any;
        if (!existing && password.length < 8) throw new Error('كلمة المرور يجب أن تكون 8 أحرف على الأقل.');
        if (password && password.length < 8) throw new Error('كلمة المرور يجب أن تكون 8 أحرف على الأقل.');
        if (password === LEGACY_PASSWORD) throw new Error('لا يمكن استخدام كلمة المرور الافتراضية.');

        const settings = { ...this.parseJson(existing?.settings), displayName };
        let ownerId: number;
        if (existing) {
            const hash = password ? bcrypt.hashSync(password, 12) : existing.password_hash;
            if (!password && (Number(existing.must_change_password || 0) === 1 || bcrypt.compareSync(LEGACY_PASSWORD, hash))) {
                throw new Error('أدخل كلمة مرور آمنة لحساب المالك.');
            }
            this.db.prepare(`
                UPDATE users
                SET username = ?, password_hash = ?, role_id = 'admin', branch_id = ?, settings = ?,
                    is_active = 1, must_change_password = 0,
                    token_version = COALESCE(token_version, 0) + 1,
                    password_changed_at = CASE WHEN ? THEN datetime('now') ELSE password_changed_at END,
                    last_password_change_at = CASE WHEN ? THEN datetime('now') ELSE last_password_change_at END
                WHERE id = ?
            `).run(username, hash, branchId ?? null, JSON.stringify(settings), password ? 1 : 0, password ? 1 : 0, existing.id);
            ownerId = Number(existing.id);
        } else {
            const info = this.db.prepare(`
                INSERT INTO users (
                    username, password_hash, role_id, branch_id, settings, is_active,
                    must_change_password, token_version, password_changed_at, last_password_change_at
                ) VALUES (?, ?, 'admin', ?, ?, 1, 0, 0, datetime('now'), datetime('now'))
            `).run(username, bcrypt.hashSync(password, 12), branchId ?? null, JSON.stringify(settings));
            ownerId = Number(info.lastInsertRowid);
        }

        const bootstrapAdmin = this.db.prepare("SELECT id, password_hash FROM users WHERE username = 'admin' AND id <> ?").get(ownerId) as any;
        if (bootstrapAdmin && bcrypt.compareSync(LEGACY_PASSWORD, bootstrapAdmin.password_hash || '')) {
            this.db.prepare('UPDATE users SET is_active = 0, token_version = COALESCE(token_version, 0) + 1 WHERE id = ?')
                .run(bootstrapAdmin.id);
        }
        return ownerId;
    }

    private saveProducts(
        data: JsonRecord,
        branchId?: number | null,
        ownerUserId?: number | null,
        previousProducts?: JsonRecord[]
    ): JsonRecord[] {
        if (!branchId) throw new Error('يجب إعداد الفرع قبل إضافة المنتجات.');
        const products = Array.isArray(data.products) ? data.products : [];
        const previousByClientKey = new Map<string, JsonRecord>();
        for (const previous of Array.isArray(previousProducts) ? previousProducts : []) {
            const clientKey = String(previous?.clientKey || '').trim();
            if (clientKey) previousByClientKey.set(clientKey, previous);
        }
        const saved: JsonRecord[] = [];
        for (const [inputIndex, input] of products.entries()) {
            const name = String(input?.name || '').trim();
            if (!name) continue;
            const price = Math.max(0, Number(input.price || 0));
            const cost = Math.max(0, Number(input.cost || 0));
            const opening = Number(input.openingStock || 0);
            if (![price, cost, opening].every(Number.isFinite) || opening < 0) {
                throw new Error(`قيم الصنف «${name}» غير صالحة. الرصيد الافتتاحي لا يمكن أن يكون سالبًا.`);
            }
            const clientKey = String(input.clientKey || '').trim();
            const priorId = Number(
                previousByClientKey.get(clientKey)?.id
                || (!clientKey && Array.isArray(previousProducts) ? previousProducts[inputIndex]?.id : 0)
                || 0
            );
            const requestedId = Number(input.id || priorId || 0);
            let product = requestedId > 0
                ? this.db.prepare('SELECT id FROM products WHERE id = ?').get(requestedId) as { id: number } | undefined
                : undefined;
            if (requestedId > 0 && !product) throw new Error(`الصنف رقم ${requestedId} لم يعد موجودًا.`);
            const categoryId = this.ensureCategory(String(input.category || 'عام').trim() || 'عام', ownerUserId);
            const unitId = this.ensureUnit(String(input.unit || 'قطعة').trim() || 'قطعة', ownerUserId);
            if (!product) {
                const created = this.inventory.createProduct({
                    name,
                    type: 'FINISHED_GOOD',
                    price,
                    category_id: categoryId,
                    unit_id: unitId,
                    base_unit_id: unitId,
                    is_active: 1
                }, ownerUserId ?? undefined) as { id: number };
                product = { id: created.id };
            } else {
                this.inventory.updateProduct(product.id, {
                    name,
                    type: 'FINISHED_GOOD',
                    price,
                    category_id: categoryId,
                    unit_id: unitId,
                    base_unit_id: unitId,
                    is_active: 1
                }, ownerUserId ?? undefined);
            }
            this.db.prepare('UPDATE products SET cost = ?, updated_by = ?, updated_at = datetime(\'now\') WHERE id = ?')
                .run(cost, ownerUserId ?? null, product.id);

            const referencePrefix = `ONBOARDING-OPENING-${product.id}`;
            const applied = Number((this.db.prepare(`
                SELECT COALESCE(SUM(quantity), 0) AS quantity
                FROM inventory_movements
                WHERE reference_id = ? OR reference_id LIKE ?
            `).get(referencePrefix, `${referencePrefix}-%`) as { quantity: number }).quantity || 0);
            const delta = opening - applied;
            if (Math.abs(delta) > 0.000001) {
                this.inventory.adjustStock({
                    branchId,
                    productId: product.id,
                    quantityDelta: delta,
                    unitCost: cost,
                    reason: applied === 0 ? 'الرصيد الافتتاحي من معالج الإعداد' : 'تسوية تعديل الرصيد الافتتاحي من معالج الإعداد',
                    referenceId: `${referencePrefix}-${crypto.randomUUID()}`,
                    sourceType: 'OPENING_BALANCE',
                    createdBy: ownerUserId ?? null,
                    allowNegativeStock: true
                });
            }
            saved.push({
                id: product.id,
                clientKey: clientKey || `product-${product.id}`,
                name,
                category: String(input.category || 'عام').trim() || 'عام',
                price,
                unit: String(input.unit || 'قطعة').trim() || 'قطعة',
                cost,
                openingStock: opening,
                appliedOpeningStock: opening
            });
        }
        return saved;
    }

    private saveInventoryPreference(data: JsonRecord) {
        this.mergeSetting('inventory', { recipesEnabled: data.recipesEnabled === true });
    }

    private ensureCategory(name: string, userId?: number | null): number {
        const existing = this.db.prepare('SELECT id FROM categories WHERE lower(name) = lower(?) LIMIT 1').get(name) as { id: number } | undefined;
        if (existing) return Number(existing.id);
        return Number(this.db.prepare('INSERT INTO categories (name, is_active, created_by) VALUES (?, 1, ?)').run(name, userId ?? null).lastInsertRowid);
    }

    private ensureUnit(name: string, userId?: number | null): number {
        const existing = this.db.prepare('SELECT id FROM units WHERE lower(name) = lower(?) LIMIT 1').get(name) as { id: number } | undefined;
        if (existing) return Number(existing.id);
        const abbreviation = name.length <= 6 ? name : name.slice(0, 4);
        return Number(this.db.prepare('INSERT INTO units (name, abbreviation, is_active, created_by) VALUES (?, ?, 1, ?)').run(name, abbreviation, userId ?? null).lastInsertRowid);
    }

    private upsertSetting(key: string, value: JsonRecord) {
        const current = this.db.prepare('SELECT value, version FROM settings WHERE key = ?').get(key) as { value: string; version: number } | undefined;
        const version = Number(current?.version || 0) + 1;
        const json = JSON.stringify(value);
        this.db.prepare(`
            INSERT INTO settings (key, value, version, updated_at)
            VALUES (?, ?, ?, CURRENT_TIMESTAMP)
            ON CONFLICT(key) DO UPDATE SET value = excluded.value, version = excluded.version, updated_at = CURRENT_TIMESTAMP
        `).run(key, json, version);
        this.db.prepare('INSERT INTO settings_history (key, value, version, changed_by) VALUES (?, ?, ?, NULL)')
            .run(key, json, version);
    }

    private mergeSetting(key: string, patch: JsonRecord) {
        this.upsertSetting(key, { ...(this.readSetting(key) || {}), ...patch });
    }

    private readSetting(key: string): JsonRecord | null {
        const row = this.db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined;
        return row ? this.parseJson(row.value) : null;
    }

    private readAllSettings(): JsonRecord {
        const result: JsonRecord = {};
        const rows = this.db.prepare('SELECT key, value FROM settings').all() as Array<{ key: string; value: string }>;
        for (const row of rows) result[row.key] = this.parseJson(row.value);
        return result;
    }

    private findConfiguredOwner() {
        const rows = this.db.prepare(`
            SELECT id, username, password_hash, must_change_password, is_active, settings
            FROM users WHERE role_id = 'admin' AND COALESCE(is_active, 1) = 1
            ORDER BY id
        `).all() as any[];
        return rows.find(row => Number(row.must_change_password || 0) === 0 && !bcrypt.compareSync(LEGACY_PASSWORD, row.password_hash || '')) || null;
    }

    private sanitizeDraftStep(step: number, data: JsonRecord): JsonRecord {
        if (step !== 7) return data;
        const { password: _password, confirmPassword: _confirmPassword, ...safe } = data;
        return safe;
    }

    private parseJson(value: unknown): JsonRecord {
        if (!value) return {};
        if (typeof value === 'object') return value as JsonRecord;
        try {
            const parsed = JSON.parse(String(value));
            return parsed && typeof parsed === 'object' ? parsed : {};
        } catch {
            return {};
        }
    }

    private normalizeBranch(branch: any) {
        if (!branch) return null;
        return { id: branch.id, name: branch.name, ...this.parseJson(branch.settings) };
    }

    private normalizeOwner(owner: any) {
        return { id: owner.id, username: owner.username, displayName: this.parseJson(owner.settings).displayName || '' };
    }
}
