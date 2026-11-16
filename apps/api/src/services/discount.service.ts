import type { Database } from 'better-sqlite3';

type DiscountRuleInput = {
    name: string;
    type: 'PERCENTAGE' | 'FIXED';
    value: number;
    minOrderAmount?: number;
    maxDiscountAmount?: number | null;
    requiresManagerApproval?: boolean;
    isActive?: boolean;
    startsAt?: string | null;
    endsAt?: string | null;
    customerId?: number | null;
};

type CouponInput = {
    code: string;
    discountRuleId: number;
    usageLimit?: number | null;
    customerId?: number | null;
    isActive?: boolean;
    startsAt?: string | null;
    endsAt?: string | null;
};

export class DiscountService {
    constructor(private db: Database) {}

    listRules() {
        return { items: this.db.prepare(`
            SELECT dr.*, c.name as customer_name, c.phone as customer_phone
            FROM discount_rules dr
            LEFT JOIN customers c ON c.id = dr.customer_id
            ORDER BY dr.id DESC
        `).all() };
    }

    createRule(input: DiscountRuleInput) {
        this.validateRule(input);
        if (input.customerId) {
            const cust = this.db.prepare('SELECT id, name FROM customers WHERE id = ?').get(input.customerId) as any;
            if (!cust) throw new Error('الزبون غير موجود.');
        }
        const result = this.db.prepare(`
            INSERT INTO discount_rules (
                name, type, value, min_order_amount, max_discount_amount,
                requires_manager_approval, is_active, starts_at, ends_at, customer_id
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
            input.name.trim(),
            input.type,
            Number(input.value),
            Number(input.minOrderAmount || 0),
            input.maxDiscountAmount ?? null,
            input.requiresManagerApproval ? 1 : 0,
            input.isActive === false ? 0 : 1,
            input.startsAt || null,
            input.endsAt || null,
            input.customerId ?? null
        );
        return this.getRule(Number(result.lastInsertRowid));
    }

    updateRule(id: number, input: Partial<DiscountRuleInput>) {
        const existing = this.getRule(id) as any;
        if (!existing) throw new Error('قاعدة الخصم غير موجودة.');
        if (input.customerId !== undefined && input.customerId !== null) {
            const cust = this.db.prepare('SELECT id FROM customers WHERE id = ?').get(input.customerId) as any;
            if (!cust) throw new Error('الزبون غير موجود.');
        }
        const next = {
            name: input.name ?? existing.name,
            type: input.type ?? existing.type,
            value: input.value ?? existing.value,
            minOrderAmount: input.minOrderAmount ?? existing.min_order_amount,
            maxDiscountAmount: input.maxDiscountAmount !== undefined ? input.maxDiscountAmount : existing.max_discount_amount,
            requiresManagerApproval: input.requiresManagerApproval !== undefined ? input.requiresManagerApproval : Number(existing.requires_manager_approval) === 1,
            isActive: input.isActive !== undefined ? input.isActive : Number(existing.is_active) === 1,
            startsAt: input.startsAt !== undefined ? input.startsAt : existing.starts_at,
            endsAt: input.endsAt !== undefined ? input.endsAt : existing.ends_at,
            customerId: input.customerId !== undefined ? input.customerId : existing.customer_id
        };
        this.validateRule(next);
        this.db.prepare(`
            UPDATE discount_rules
            SET name = ?, type = ?, value = ?, min_order_amount = ?, max_discount_amount = ?,
                requires_manager_approval = ?, is_active = ?, starts_at = ?, ends_at = ?, customer_id = ?
            WHERE id = ?
        `).run(
            next.name.trim(),
            next.type,
            Number(next.value),
            Number(next.minOrderAmount || 0),
            next.maxDiscountAmount ?? null,
            next.requiresManagerApproval ? 1 : 0,
            next.isActive ? 1 : 0,
            next.startsAt || null,
            next.endsAt || null,
            next.customerId ?? null,
            id
        );
        return this.getRule(id);
    }

    archiveRule(id: number) {
        this.db.prepare('UPDATE discount_rules SET is_active = 0 WHERE id = ?').run(id);
        return { success: true };
    }

    listCoupons() {
        return {
            items: this.db.prepare(`
                SELECT c.*, dr.name as discount_rule_name, dr.type as discount_type, dr.value as discount_value,
                       cust.name as customer_name, cust.phone as customer_phone
                FROM coupons c
                JOIN discount_rules dr ON dr.id = c.discount_rule_id
                LEFT JOIN customers cust ON cust.id = c.customer_id
                ORDER BY c.id DESC
            `).all()
        };
    }

    createCoupon(input: CouponInput) {
        this.validateCoupon(input);
        this.assertCouponReferences(input);
        const result = this.db.prepare(`
            INSERT INTO coupons (
                code, discount_rule_id, usage_limit, customer_id, is_active, starts_at, ends_at
            )
            VALUES (?, ?, ?, ?, ?, ?, ?)
        `).run(
            input.code.trim().toUpperCase(),
            input.discountRuleId,
            input.usageLimit ?? null,
            input.customerId ?? null,
            input.isActive === false ? 0 : 1,
            input.startsAt || null,
            input.endsAt || null
        );
        return this.getCoupon(Number(result.lastInsertRowid));
    }

    updateCoupon(id: number, input: Partial<CouponInput>) {
        const existing = this.getCoupon(id) as any;
        if (!existing) throw new Error('الكوبون غير موجود.');
        const next: CouponInput = {
            code: input.code ?? existing.code,
            discountRuleId: input.discountRuleId ?? existing.discount_rule_id,
            usageLimit: input.usageLimit !== undefined ? input.usageLimit : existing.usage_limit,
            customerId: input.customerId !== undefined ? input.customerId : existing.customer_id,
            isActive: input.isActive !== undefined ? input.isActive : Number(existing.is_active) === 1,
            startsAt: input.startsAt !== undefined ? input.startsAt : existing.starts_at,
            endsAt: input.endsAt !== undefined ? input.endsAt : existing.ends_at
        };
        this.validateCoupon(next);
        this.assertCouponReferences(next);
        this.db.prepare(`
            UPDATE coupons
            SET code = ?, discount_rule_id = ?, usage_limit = ?, customer_id = ?,
                is_active = ?, starts_at = ?, ends_at = ?
            WHERE id = ?
        `).run(
            next.code.trim().toUpperCase(), next.discountRuleId, next.usageLimit ?? null,
            next.customerId ?? null, next.isActive === false ? 0 : 1,
            next.startsAt || null, next.endsAt || null, id
        );
        return this.getCoupon(id);
    }

    archiveCoupon(id: number) {
        const result = this.db.prepare('UPDATE coupons SET is_active = 0 WHERE id = ?').run(id);
        if (result.changes !== 1) throw new Error('الكوبون غير موجود.');
        return { success: true };
    }

    validateRuleForOrder(ruleId: number, subtotal: number, customerId?: number | null) {
        const row = this.getRule(ruleId) as any;
        if (!row) throw new Error('قاعدة الخصم غير موجودة.');
        const now = new Date();
        if (Number(row.is_active) !== 1) throw new Error('قاعدة الخصم غير فعالة.');
        if (row.starts_at && new Date(row.starts_at) > now) throw new Error('قاعدة الخصم لم تبدأ بعد.');
        if (row.ends_at && new Date(row.ends_at) < now) throw new Error('قاعدة الخصم منتهية.');
        if (row.customer_id && Number(row.customer_id) !== Number(customerId || 0)) {
            throw new Error('قاعدة الخصم مخصصة لعميل آخر.');
        }
        if (!Number.isFinite(subtotal) || subtotal < Number(row.min_order_amount || 0)) {
            throw new Error('قيمة الطلب لا تحقق الحد الأدنى لقاعدة الخصم.');
        }
        return {
            discountRuleId: Number(row.id),
            discountAmount: this.calculateDiscount(row.type, row.value, subtotal, row.max_discount_amount),
            requiresManagerApproval: Number(row.requires_manager_approval || 0) === 1
        };
    }

    validateCouponForOrder(code: string, subtotal: number, customerId?: number | null) {
        const normalized = String(code || '').trim().toUpperCase();
        if (!normalized) throw new Error('رمز الكوبون مطلوب.');
        const row = this.db.prepare(`
            SELECT c.*, dr.name as rule_name, dr.type as rule_type, dr.value as rule_value,
                   dr.min_order_amount, dr.max_discount_amount, dr.requires_manager_approval,
                   dr.is_active as rule_is_active, dr.starts_at as rule_starts_at, dr.ends_at as rule_ends_at,
                   dr.customer_id as rule_customer_id
            FROM coupons c
            JOIN discount_rules dr ON dr.id = c.discount_rule_id
            WHERE c.code = ?
        `).get(normalized) as any;
        if (!row) throw new Error('الكوبون غير موجود.');
        const now = new Date();
        if (Number(row.is_active) !== 1 || Number(row.rule_is_active) !== 1) throw new Error('الكوبون غير فعال.');
        if (row.starts_at && new Date(row.starts_at) > now) throw new Error('الكوبون لم يبدأ بعد.');
        if (row.ends_at && new Date(row.ends_at) < now) throw new Error('الكوبون منتهي.');
        if (row.rule_starts_at && new Date(row.rule_starts_at) > now) throw new Error('قاعدة الخصم لم تبدأ بعد.');
        if (row.rule_ends_at && new Date(row.rule_ends_at) < now) throw new Error('قاعدة الخصم منتهية.');
        if (row.usage_limit !== null && Number(row.used_count || 0) >= Number(row.usage_limit)) throw new Error('تم استهلاك حد استخدام الكوبون.');
        if (row.customer_id && Number(row.customer_id) !== Number(customerId || 0)) throw new Error('هذا الكوبون مخصص لعميل آخر.');
        if (row.rule_customer_id && Number(row.rule_customer_id) !== Number(customerId || 0)) throw new Error('قاعدة الخصم لهذا الكوبون مخصصة لعميل آخر.');
        if (subtotal < Number(row.min_order_amount || 0)) throw new Error('قيمة الطلب لا تحقق الحد الأدنى للكوبون.');

        const discountAmount = this.calculateDiscount(row.rule_type, row.rule_value, subtotal, row.max_discount_amount);
        return {
            couponId: row.id,
            code: normalized,
            discountRuleId: row.discount_rule_id,
            discountAmount,
            requiresManagerApproval: Number(row.requires_manager_approval || 0) === 1
        };
    }

    redeemCoupon(couponId: number, orderId: string, customerId: number | null, userId: number | null) {
        const updated = this.db.prepare(`
            UPDATE coupons
            SET used_count = used_count + 1
            WHERE id = ? AND is_active = 1
              AND (usage_limit IS NULL OR used_count < usage_limit)
        `).run(couponId);
        if (updated.changes !== 1) {
            throw new Error('تعذر استخدام الكوبون؛ قد يكون معطلاً أو وصل إلى حد الاستخدام.');
        }
        this.db.prepare(`
            INSERT INTO coupon_redemptions (coupon_id, order_id, customer_id, used_by)
            VALUES (?, ?, ?, ?)
        `).run(couponId, orderId, customerId, userId);
    }

    getApplicableDiscounts(customerId: number | null, subtotal: number) {
        const nowIso = new Date().toISOString();
        const applicableRules: any[] = [];
        const applicableCoupons: any[] = [];

        // General rules and customer-bound rules are both candidates after a customer is selected.
        const rules = this.db.prepare(`
            SELECT dr.*, c.name as customer_name
            FROM discount_rules dr
            LEFT JOIN customers c ON c.id = dr.customer_id
            WHERE dr.is_active = 1
              AND (dr.customer_id IS NULL OR dr.customer_id = ?)
              AND (dr.starts_at IS NULL OR dr.starts_at <= ?)
              AND (dr.ends_at IS NULL OR dr.ends_at >= ?)
              AND COALESCE(dr.min_order_amount, 0) <= ?
            ORDER BY dr.value DESC
        `).all(customerId, nowIso, nowIso, subtotal) as any[];
        for (const r of rules) {
            const amount = this.calculateDiscount(r.type, r.value, subtotal, r.max_discount_amount);
            if (amount > 0) applicableRules.push({ ...r, computedAmount: amount });
        }

        // Coupons bound to customer (or global) that are still valid - also respect rule's customer binding
        const couponRows = this.db.prepare(`
            SELECT c.*, dr.name as rule_name, dr.type as rule_type, dr.value as rule_value,
                   dr.min_order_amount, dr.max_discount_amount, dr.requires_manager_approval,
                   c.customer_id as coupon_customer_id, cust.name as customer_name,
                   dr.customer_id as rule_customer_id
            FROM coupons c
            JOIN discount_rules dr ON dr.id = c.discount_rule_id
            LEFT JOIN customers cust ON cust.id = c.customer_id
            WHERE c.is_active = 1 AND dr.is_active = 1
              AND (c.starts_at IS NULL OR c.starts_at <= ?)
              AND (c.ends_at IS NULL OR c.ends_at >= ?)
              AND (dr.starts_at IS NULL OR dr.starts_at <= ?)
              AND (dr.ends_at IS NULL OR dr.ends_at >= ?)
              AND (c.usage_limit IS NULL OR c.used_count < c.usage_limit)
              AND (c.customer_id IS NULL OR c.customer_id = ?)
              AND (dr.customer_id IS NULL OR dr.customer_id = ?)
              AND COALESCE(dr.min_order_amount, 0) <= ?
            ORDER BY c.id DESC
        `).all(nowIso, nowIso, nowIso, nowIso, customerId, customerId, subtotal) as any[];
        for (const row of couponRows) {
            const amount = this.calculateDiscount(row.rule_type, row.rule_value, subtotal, row.max_discount_amount);
            if (amount > 0) applicableCoupons.push({ ...row, computedAmount: amount });
        }

        // Sort coupons by best discount first
        applicableCoupons.sort((a, b) => b.computedAmount - a.computedAmount);

        return { rules: applicableRules, coupons: applicableCoupons };
    }

    getBestDiscountForCustomer(customerId: number | null, subtotal: number) {
        const { rules, coupons } = this.getApplicableDiscounts(customerId, subtotal);
        const candidates: { type: 'RULE' | 'COUPON'; id: number; code?: string; name: string; amount: number; ruleId: number; requiresManagerApproval?: boolean; ruleType?: string; ruleValue?: number }[] = [];
        for (const r of rules) {
            candidates.push({ type: 'RULE', id: r.id, name: r.name, amount: r.computedAmount, ruleId: r.id, requiresManagerApproval: Number(r.requires_manager_approval) === 1, ruleType: r.type, ruleValue: Number(r.value) });
        }
        for (const c of coupons) {
            candidates.push({ type: 'COUPON', id: c.id, code: c.code, name: c.rule_name || c.code, amount: c.computedAmount, ruleId: c.discount_rule_id, requiresManagerApproval: Number(c.requires_manager_approval) === 1, ruleType: c.rule_type, ruleValue: Number(c.rule_value) });
        }
        if (candidates.length === 0) return null;
        candidates.sort((a, b) => b.amount - a.amount);
        return candidates[0];
    }

    private validateRule(input: DiscountRuleInput) {
        if (!String(input.name || '').trim()) throw new Error('اسم قاعدة الخصم مطلوب.');
        if (!['PERCENTAGE', 'FIXED'].includes(input.type)) throw new Error('نوع الخصم غير صحيح.');
        if (!Number.isFinite(Number(input.value)) || Number(input.value) <= 0) throw new Error('قيمة الخصم يجب أن تكون أكبر من صفر.');
        if (input.type === 'PERCENTAGE' && Number(input.value) > 100) throw new Error('نسبة الخصم لا يمكن أن تتجاوز 100%.');
        if (Number(input.minOrderAmount || 0) < 0) throw new Error('الحد الأدنى للطلب لا يمكن أن يكون سالباً.');
        if (input.maxDiscountAmount !== null && input.maxDiscountAmount !== undefined && Number(input.maxDiscountAmount) <= 0) {
            throw new Error('الحد الأقصى للخصم يجب أن يكون أكبر من صفر.');
        }
        this.validateDateRange(input.startsAt, input.endsAt);
    }

    private validateCoupon(input: CouponInput) {
        const code = String(input.code || '').trim();
        if (!code) throw new Error('رمز الكوبون مطلوب.');
        if (!/^[\p{L}\p{N}_-]{3,40}$/u.test(code)) {
            throw new Error('رمز الكوبون يجب أن يكون من 3 إلى 40 حرفاً أو رقماً ويمكن استخدام - و _.');
        }
        if (!input.discountRuleId) throw new Error('قاعدة الخصم مطلوبة.');
        if (input.usageLimit !== null && input.usageLimit !== undefined && (!Number.isInteger(Number(input.usageLimit)) || Number(input.usageLimit) <= 0)) {
            throw new Error('حد استخدام الكوبون يجب أن يكون عدداً صحيحاً أكبر من صفر.');
        }
        this.validateDateRange(input.startsAt, input.endsAt);
    }

    private assertCouponReferences(input: CouponInput) {
        const rule = this.db.prepare('SELECT id, is_active FROM discount_rules WHERE id = ?').get(input.discountRuleId) as any;
        if (!rule) throw new Error('قاعدة الخصم غير موجودة.');
        if (Number(rule.is_active) !== 1 && input.isActive !== false) throw new Error('لا يمكن تفعيل كوبون مرتبط بقاعدة خصم مؤرشفة.');
        if (input.customerId) {
            const customer = this.db.prepare('SELECT id FROM customers WHERE id = ?').get(input.customerId);
            if (!customer) throw new Error('الزبون غير موجود.');
        }
    }

    private validateDateRange(startsAt?: string | null, endsAt?: string | null) {
        const start = startsAt ? new Date(startsAt) : null;
        const end = endsAt ? new Date(endsAt) : null;
        if (start && Number.isNaN(start.getTime())) throw new Error('تاريخ بدء الخصم غير صحيح.');
        if (end && Number.isNaN(end.getTime())) throw new Error('تاريخ انتهاء الخصم غير صحيح.');
        if (start && end && start >= end) throw new Error('تاريخ انتهاء الخصم يجب أن يكون بعد تاريخ البدء.');
    }

    private calculateDiscount(type: string, value: number, subtotal: number, maximum?: number | null) {
        let amount = type === 'PERCENTAGE'
            ? subtotal * (Number(value || 0) / 100)
            : Number(value || 0);
        if (maximum !== null && maximum !== undefined) amount = Math.min(amount, Number(maximum));
        return Math.max(0, Math.min(amount, subtotal));
    }

    private getRule(id: number) {
        return this.db.prepare(`
            SELECT dr.*, c.name as customer_name, c.phone as customer_phone
            FROM discount_rules dr
            LEFT JOIN customers c ON c.id = dr.customer_id
            WHERE dr.id = ?
        `).get(id);
    }

    private getCoupon(id: number) {
        return this.db.prepare(`
            SELECT c.*, dr.name as discount_rule_name, cust.name as customer_name, cust.phone as customer_phone
            FROM coupons c
            JOIN discount_rules dr ON dr.id = c.discount_rule_id
            LEFT JOIN customers cust ON cust.id = c.customer_id
            WHERE c.id = ?
        `).get(id);
    }
}
