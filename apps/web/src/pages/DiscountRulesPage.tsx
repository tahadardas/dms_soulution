import React, { useEffect, useState } from 'react';
import { Button, Input, useToast } from '@dms/ui';
import { useApi } from '../hooks/useApi';
import '../styles/InventoryPage.css';

type Rule = { id: number; name: string; type: 'PERCENTAGE' | 'FIXED'; value: number; is_active: number };
type Coupon = { id: number; code: string; discount_rule_name: string; usage_limit?: number | null; used_count: number; is_active: number };

const DiscountRulesPage: React.FC = () => {
    const api = useApi();
    const toast = useToast();
    const [rules, setRules] = useState<Rule[]>([]);
    const [coupons, setCoupons] = useState<Coupon[]>([]);
    const [ruleForm, setRuleForm] = useState({ name: '', type: 'PERCENTAGE', value: '', minOrderAmount: '0', maxDiscountAmount: '' });
    const [couponForm, setCouponForm] = useState({ code: '', discountRuleId: '', usageLimit: '' });

    const load = async () => {
        const [rulesData, couponsData] = await Promise.all([
            api<{ items: Rule[] }>('/discount-rules'),
            api<{ items: Coupon[] }>('/coupons')
        ]);
        setRules(rulesData.items || []);
        setCoupons(couponsData.items || []);
    };

    useEffect(() => {
        load().catch(() => undefined);
    }, []);

    const createRule = async () => {
        try {
            await api('/discount-rules', {
                method: 'POST',
                body: JSON.stringify({
                    name: ruleForm.name,
                    type: ruleForm.type,
                    value: Number(ruleForm.value),
                    minOrderAmount: Number(ruleForm.minOrderAmount || 0),
                    maxDiscountAmount: ruleForm.maxDiscountAmount ? Number(ruleForm.maxDiscountAmount) : undefined
                })
            });
            toast.success('تم إنشاء قاعدة الخصم.');
            setRuleForm({ name: '', type: 'PERCENTAGE', value: '', minOrderAmount: '0', maxDiscountAmount: '' });
            await load();
        } catch (err: any) {
            toast.error(err?.message || 'تعذر إنشاء قاعدة الخصم.');
        }
    };

    const createCoupon = async () => {
        try {
            await api('/coupons', {
                method: 'POST',
                body: JSON.stringify({
                    code: couponForm.code,
                    discountRuleId: Number(couponForm.discountRuleId),
                    usageLimit: couponForm.usageLimit ? Number(couponForm.usageLimit) : undefined
                })
            });
            toast.success('تم إنشاء الكوبون.');
            setCouponForm({ code: '', discountRuleId: '', usageLimit: '' });
            await load();
        } catch (err: any) {
            toast.error(err?.message || 'تعذر إنشاء الكوبون.');
        }
    };

    return (
        <div className="inventory-page" dir="rtl">
            <div className="inventory-page__header">
                <div>
                    <h1>قواعد الخصم والكوبونات</h1>
                    <p>إدارة الخصومات المصرح بها وربطها برموز كوبون قابلة للتتبع.</p>
                </div>
            </div>
            <div className="inventory-page__grid">
                <section className="inventory-page__panel">
                    <h2>قاعدة خصم جديدة</h2>
                    <div className="inventory-page__filters">
                        <Input label="الاسم" value={ruleForm.name} onChange={(e) => setRuleForm(prev => ({ ...prev, name: e.target.value }))} />
                        <label>
                            النوع
                            <select value={ruleForm.type} onChange={(e) => setRuleForm(prev => ({ ...prev, type: e.target.value }))}>
                                <option value="PERCENTAGE">نسبة</option>
                                <option value="FIXED">مبلغ ثابت</option>
                            </select>
                        </label>
                        <Input label="القيمة" type="number" value={ruleForm.value} onChange={(e) => setRuleForm(prev => ({ ...prev, value: e.target.value }))} />
                        <Input label="الحد الأدنى" type="number" value={ruleForm.minOrderAmount} onChange={(e) => setRuleForm(prev => ({ ...prev, minOrderAmount: e.target.value }))} />
                    </div>
                    <Button onClick={createRule}>حفظ قاعدة الخصم</Button>
                </section>
                <section className="inventory-page__panel">
                    <h2>كوبون جديد</h2>
                    <div className="inventory-page__filters">
                        <Input label="رمز الكوبون" value={couponForm.code} onChange={(e) => setCouponForm(prev => ({ ...prev, code: e.target.value }))} />
                        <Input label="رقم قاعدة الخصم" value={couponForm.discountRuleId} onChange={(e) => setCouponForm(prev => ({ ...prev, discountRuleId: e.target.value }))} />
                        <Input label="حد الاستخدام" type="number" value={couponForm.usageLimit} onChange={(e) => setCouponForm(prev => ({ ...prev, usageLimit: e.target.value }))} />
                    </div>
                    <Button onClick={createCoupon}>حفظ الكوبون</Button>
                </section>
            </div>
            <div className="inventory-page__grid">
                <section className="inventory-page__panel">
                    <h2>قواعد الخصم</h2>
                    {rules.map(rule => <div key={rule.id} className="inventory-page__summary-item">{rule.id} - {rule.name} - {rule.value}</div>)}
                </section>
                <section className="inventory-page__panel">
                    <h2>الكوبونات</h2>
                    {coupons.map(coupon => <div key={coupon.id} className="inventory-page__summary-item">{coupon.code} - {coupon.discount_rule_name} - {coupon.used_count}/{coupon.usage_limit || 'مفتوح'}</div>)}
                </section>
            </div>
        </div>
    );
};

export default DiscountRulesPage;
