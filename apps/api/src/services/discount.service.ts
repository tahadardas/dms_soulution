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
        return { items: this.db.prepare('SELECT * FROM discount_rules ORDER BY id DESC').all() };
    }

    createRule(input: DiscountRuleInput) {
        this.validateRule(input);
        const result = this.db.prepare(`
            INSERT INTO discount_rules (
                name, type, value, min_order_amount, max_discount_amount,
                requires_manager_approval, is_active, starts_at, ends_at
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
            input.name.trim(),
            input.type,
            Number(input.value),
            Number(input.minOrderAmount || 0),
            input.maxDiscountAmount ?? null,
            input.requiresManagerApproval ? 1 : 0,
            input.isActive === false ? 0 : 1,
            input.startsAt || null,
            input.endsAt || null
        );
        return this.getRule(Number(result.lastInsertRowid));
    }

    updateRule(id: number, input: Partial<DiscountRuleInput>) {
        const existing = this.getRule(id) as any;
        if (!existing) throw new Error('قاعدة الخصم غير موجودة.');
        const next = {
            name: input.name ?? existing.name,
            type: input.type ?? existing.type,
            value: input.value ?? existing.value,
            minOrderAmount: input.minOrderAmount ?? existing.min_order_amount,
            maxDiscountAmount: input.maxDiscountAmount !== undefined ? input.maxDiscountAmount : existing.max_discount_amount,
            requiresManagerApproval: input.requiresManagerApproval !== undefined ? input.requiresManagerApproval : Number(existing.requires_manager_approval) === 1,
            isActive: input.isActive !== undefined ? input.isActive : Number(existing.is_active) === 1,
            startsAt: input.startsAt !== undefined ? input.startsAt : existing.starts_at,
            endsAt: input.endsAt !== undefined ? input.endsAt : existing.ends_at
        };
        this.validateRule(next);
        this.db.prepare(`
            UPDATE discount_rules
            SET name = ?, type = ?, value = ?, min_order_amount = ?, max_discount_amount = ?,
                requires_manager_approval = ?, is_active = ?, starts_at = ?, ends_at = ?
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
                SELECT c.*, dr.name as discount_rule_name, dr.type as discount_type, dr.value as discount_value
                FROM coupons c
                JOIN discount_rules dr ON dr.id = c.discount_rule_id
                ORDER BY c.id DESC
            `).all()
        };
    }

    createCoupon(input: CouponInput) {
        this.validateCoupon(input);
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

    validateCouponForOrder(code: string, subtotal: number, customerId?: number | null) {
        const normalized = String(code || '').trim().toUpperCase();
        if (!normalized) throw new Error('رمز الكوبون مطلوب.');
        const row = this.db.prepare(`
            SELECT c.*, dr.name as rule_name, dr.type as rule_type, dr.value as rule_value,
                   dr.min_order_amount, dr.max_discount_amount, dr.requires_manager_approval,
                   dr.is_active as rule_is_active, dr.starts_at as rule_starts_at, dr.ends_at as rule_ends_at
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
        if (subtotal < Number(row.min_order_amount || 0)) throw new Error('قيمة الطلب لا تحقق الحد الأدنى للكوبون.');

        let discountAmount = row.rule_type === 'PERCENTAGE'
            ? subtotal * (Number(row.rule_value || 0) / 100)
            : Number(row.rule_value || 0);
        if (row.max_discount_amount !== null) {
            discountAmount = Math.min(discountAmount, Number(row.max_discount_amount || 0));
        }
        discountAmount = Math.min(discountAmount, subtotal);
        return {
            couponId: row.id,
            code: normalized,
            discountRuleId: row.discount_rule_id,
            discountAmount,
            requiresManagerApproval: Number(row.requires_manager_approval || 0) === 1
        };
    }

    redeemCoupon(couponId: number, orderId: string, customerId: number | null, userId: number | null) {
        this.db.prepare(`
            INSERT INTO coupon_redemptions (coupon_id, order_id, customer_id, used_by)
            VALUES (?, ?, ?, ?)
        `).run(couponId, orderId, customerId, userId);
        this.db.prepare('UPDATE coupons SET used_count = used_count + 1 WHERE id = ?').run(couponId);
    }

    private validateRule(input: DiscountRuleInput) {
        if (!String(input.name || '').trim()) throw new Error('اسم قاعدة الخصم مطلوب.');
        if (!['PERCENTAGE', 'FIXED'].includes(input.type)) throw new Error('نوع الخصم غير صحيح.');
        if (Number(input.value) < 0) throw new Error('قيمة الخصم يجب ألا تكون سالبة.');
        if (input.type === 'PERCENTAGE' && Number(input.value) > 100) throw new Error('نسبة الخصم لا يمكن أن تتجاوز 100%.');
    }

    private validateCoupon(input: CouponInput) {
        if (!String(input.code || '').trim()) throw new Error('رمز الكوبون مطلوب.');
        if (!input.discountRuleId) throw new Error('قاعدة الخصم مطلوبة.');
    }

    private getRule(id: number) {
        return this.db.prepare('SELECT * FROM discount_rules WHERE id = ?').get(id);
    }

    private getCoupon(id: number) {
        return this.db.prepare(`
            SELECT c.*, dr.name as discount_rule_name
            FROM coupons c
            JOIN discount_rules dr ON dr.id = c.discount_rule_id
            WHERE c.id = ?
        `).get(id);
    }
}
