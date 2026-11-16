import React, { useEffect, useState } from 'react';
import { Button, Input, useConfirmDialog, useToast } from '@dms/ui';
import { useApi } from '../hooks/useApi';
import '../styles/InventoryPage.css';

type Rule = {
    id: number;
    name: string;
    type: 'PERCENTAGE' | 'FIXED';
    value: number;
    is_active: number;
    min_order_amount?: number;
    max_discount_amount?: number | null;
    customer_id?: number | null;
    customer_name?: string | null;
    customer_phone?: string | null;
    requires_manager_approval?: number;
    starts_at?: string | null;
    ends_at?: string | null;
};
type Coupon = {
    id: number;
    code: string;
    discount_rule_name: string;
    discount_rule_id: number;
    usage_limit?: number | null;
    used_count: number;
    is_active: number;
    customer_id?: number | null;
    customer_name?: string | null;
    customer_phone?: string | null;
    starts_at?: string | null;
    ends_at?: string | null;
};

type Customer = { id: number; name: string; phone?: string | null };

const CustomerSearch: React.FC<{ valueId: number | null; valueName: string; onSelect: (c: Customer | null) => void; placeholder?: string }> = ({ valueId, valueName, onSelect, placeholder }) => {
    const api = useApi();
    const [query, setQuery] = useState('');
    const [suggestions, setSuggestions] = useState<Customer[]>([]);
    const [show, setShow] = useState(false);

    useEffect(() => {
        if (valueId && valueName) {
            setQuery(valueName);
        }
    }, [valueId, valueName]);

    useEffect(() => {
        if (!query || query.trim().length < 2 || (valueName && query === valueName)) {
            setSuggestions([]);
            return;
        }
        let cancelled = false;
        const t = setTimeout(async () => {
            try {
                const res = await api<{ items: Customer[] }>(`/customers?search=${encodeURIComponent(query)}&pageSize=5`);
                if (!cancelled) {
                    setSuggestions(res.items || []);
                    setShow(true);
                }
            } catch {
                if (!cancelled) setSuggestions([]);
            }
        }, 300);
        return () => { cancelled = true; clearTimeout(t); };
    }, [query, api, valueName]);

    const handleSelect = (c: Customer) => {
        setQuery(c.name);
        setSuggestions([]);
        setShow(false);
        onSelect(c);
    };

    const handleClear = () => {
        setQuery('');
        setSuggestions([]);
        onSelect(null);
    };

    return (
        <div style={{ position: 'relative' }}>
            <div style={{ display: 'flex', gap: 6 }}>
                <Input
                    label={placeholder || 'الزبون (اختياري - اتركه فارغاً للجميع)'}
                    value={query}
                    onChange={(e) => { setQuery(e.target.value); if (!e.target.value) onSelect(null); }}
                    onFocus={() => { if (suggestions.length) setShow(true); }}
                    placeholder="ابحث بالاسم أو الهاتف..."
                />
                {valueId && (
                    <Button variant="ghost" size="sm" onClick={handleClear} style={{ alignSelf: 'flex-end', height: 38 }}>مسح</Button>
                )}
            </div>
            {show && suggestions.length > 0 && (
                <div style={{
                    position: 'absolute', top: '100%', left: 0, right: 0, zIndex: 20,
                    background: 'var(--bg-surface, #fff)', border: '1px solid var(--border-default, #ddd)',
                    borderRadius: 8, boxShadow: '0 4px 12px rgba(0,0,0,0.1)', maxHeight: 180, overflowY: 'auto'
                }}>
                    {suggestions.map(c => (
                        <div
                            key={c.id}
                            onClick={() => handleSelect(c)}
                            style={{ padding: '8px 12px', cursor: 'pointer', borderBottom: '1px solid var(--border-light, #eee)', display: 'flex', justifyContent: 'space-between' }}
                            onMouseEnter={(e) => (e.currentTarget.style.background = 'var(--bg-secondary, #f5f5f5)')}
                            onMouseLeave={(e) => (e.currentTarget.style.background = 'transparent')}
                        >
                            <span>{c.name}</span>
                            <span style={{ color: 'var(--text-muted)', fontSize: 12 }}>{c.phone || ''}</span>
                        </div>
                    ))}
                </div>
            )}
            {valueId && valueName && (
                <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 4 }}>محدد: {valueName} {valueName !== query ? `(${query})` : ''}</div>
            )}
        </div>
    );
};

const DiscountRulesPage: React.FC = () => {
    const api = useApi();
    const toast = useToast();
    const { confirm, confirmationDialog } = useConfirmDialog();
    const [rules, setRules] = useState<Rule[]>([]);
    const [coupons, setCoupons] = useState<Coupon[]>([]);
    const [ruleForm, setRuleForm] = useState({ name: '', type: 'PERCENTAGE' as 'PERCENTAGE' | 'FIXED', value: '', minOrderAmount: '0', maxDiscountAmount: '', requiresManagerApproval: false, startsAt: '', endsAt: '' });
    const [ruleCustomer, setRuleCustomer] = useState<Customer | null>(null);
    const [couponForm, setCouponForm] = useState({ code: '', discountRuleId: '', usageLimit: '', startsAt: '', endsAt: '' });
    const [couponCustomer, setCouponCustomer] = useState<Customer | null>(null);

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
                    maxDiscountAmount: ruleForm.maxDiscountAmount ? Number(ruleForm.maxDiscountAmount) : undefined,
                    requiresManagerApproval: ruleForm.requiresManagerApproval,
                    startsAt: ruleForm.startsAt ? new Date(`${ruleForm.startsAt}T00:00:00`).toISOString() : null,
                    endsAt: ruleForm.endsAt ? new Date(`${ruleForm.endsAt}T23:59:59`).toISOString() : null,
                    customerId: ruleCustomer?.id ?? null
                })
            });
            toast.success('تم إنشاء قاعدة الخصم.');
            setRuleForm({ name: '', type: 'PERCENTAGE', value: '', minOrderAmount: '0', maxDiscountAmount: '', requiresManagerApproval: false, startsAt: '', endsAt: '' });
            setRuleCustomer(null);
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
                    usageLimit: couponForm.usageLimit ? Number(couponForm.usageLimit) : undefined,
                    startsAt: couponForm.startsAt ? new Date(`${couponForm.startsAt}T00:00:00`).toISOString() : null,
                    endsAt: couponForm.endsAt ? new Date(`${couponForm.endsAt}T23:59:59`).toISOString() : null,
                    customerId: couponCustomer?.id ?? null
                })
            });
            toast.success('تم إنشاء الكوبون.');
            setCouponForm({ code: '', discountRuleId: '', usageLimit: '', startsAt: '', endsAt: '' });
            setCouponCustomer(null);
            await load();
        } catch (err: any) {
            toast.error(err?.message || 'تعذر إنشاء الكوبون.');
        }
    };

    const deleteRule = async (id: number) => {
        if (!await confirm({
            title: 'أرشفة قاعدة الخصم',
            message: 'ستتوقف القاعدة عن التطبيق على الطلبات الجديدة مع الاحتفاظ بسجلها. هل تريد المتابعة؟',
            confirmLabel: 'أرشفة',
            destructive: true
        })) return;
        try {
            await api(`/discount-rules/${id}`, { method: 'DELETE' });
            toast.success('تمت أرشفة القاعدة.');
            await load();
        } catch (err: any) {
            toast.error(err?.message || 'تعذر الأرشفة.');
        }
    };

    const archiveCoupon = async (id: number) => {
        if (!await confirm({
            title: 'تعطيل الكوبون',
            message: 'لن يقبل النظام هذا الكوبون للطلبات الجديدة، وسيحتفظ بسجل استخدامه. هل تريد المتابعة؟',
            confirmLabel: 'تعطيل',
            destructive: true
        })) return;
        try {
            await api(`/coupons/${id}`, { method: 'DELETE' });
            toast.success('تم تعطيل الكوبون مع الاحتفاظ بسجل استخدامه.');
            await load();
        } catch (err: any) {
            toast.error(err?.message || 'تعذر تعطيل الكوبون.');
        }
    };

    return (
        <div className="inventory-page" dir="rtl">
            <div className="inventory-page__header">
                <div>
                    <h1>قواعد الخصم والكوبونات</h1>
                    <p>إدارة الخصومات المصرح بها وربطها برموز كوبون وزبائن محددين. عند اختيار زبون في نقطة البيع سيُطبق الخصم تلقائياً.</p>
                </div>
            </div>
            <div className="inventory-page__grid">
                <section className="inventory-page__panel">
                    <h2>قاعدة خصم جديدة</h2>
                    <div className="inventory-page__filters" style={{ gridTemplateColumns: '1fr 1fr' }}>
                        <Input label="الاسم *" value={ruleForm.name} onChange={(e) => setRuleForm(prev => ({ ...prev, name: e.target.value }))} placeholder="مثال: خصم ولاء 10%" />
                        <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13 }}>
                            النوع *
                            <select value={ruleForm.type} onChange={(e) => setRuleForm(prev => ({ ...prev, type: e.target.value as any }))} style={{ height: 38, borderRadius: 6, border: '1px solid var(--border-default)', padding: '0 8px' }}>
                                <option value="PERCENTAGE">نسبة %</option>
                                <option value="FIXED">مبلغ ثابت</option>
                            </select>
                        </label>
                        <Input label={ruleForm.type === 'PERCENTAGE' ? 'النسبة % *' : 'المبلغ *'} type="number" value={ruleForm.value} onChange={(e) => setRuleForm(prev => ({ ...prev, value: e.target.value }))} placeholder={ruleForm.type === 'PERCENTAGE' ? '10' : '5000'} />
                        <Input label="الحد الأدنى للطلب" type="number" value={ruleForm.minOrderAmount} onChange={(e) => setRuleForm(prev => ({ ...prev, minOrderAmount: e.target.value }))} placeholder="0" />
                        <Input label="الحد الأقصى للخصم (اختياري)" type="number" value={ruleForm.maxDiscountAmount} onChange={(e) => setRuleForm(prev => ({ ...prev, maxDiscountAmount: e.target.value }))} placeholder="فارغ = بلا حد" />
                        <Input label="يبدأ بتاريخ (اختياري)" type="date" value={ruleForm.startsAt} onChange={(e) => setRuleForm(prev => ({ ...prev, startsAt: e.target.value }))} />
                        <Input label="ينتهي بتاريخ (اختياري)" type="date" value={ruleForm.endsAt} onChange={(e) => setRuleForm(prev => ({ ...prev, endsAt: e.target.value }))} />
                        <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, marginTop: 8 }}>
                            <input type="checkbox" checked={ruleForm.requiresManagerApproval} onChange={(e) => setRuleForm(prev => ({ ...prev, requiresManagerApproval: e.target.checked }))} />
                            يتطلب موافقة مدير
                        </label>
                    </div>
                    <div style={{ marginTop: 12 }}>
                        <CustomerSearch valueId={ruleCustomer?.id ?? null} valueName={ruleCustomer?.name || ''} onSelect={setRuleCustomer} placeholder="الزبون المخصص (اختياري)" />
                        <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 4 }}>اتركه فارغاً ليكون الخصم عاماً للجميع، أو اختر زبوناً ليُطبق تلقائياً عند اختياره في نقطة البيع.</div>
                    </div>
                    <Button onClick={createRule} style={{ marginTop: 12 }}>حفظ قاعدة الخصم</Button>
                </section>
                <section className="inventory-page__panel">
                    <h2>كوبون جديد</h2>
                    <div className="inventory-page__filters" style={{ gridTemplateColumns: '1fr 1fr' }}>
                        <Input label="رمز الكوبون *" value={couponForm.code} onChange={(e) => setCouponForm(prev => ({ ...prev, code: e.target.value.toUpperCase() }))} placeholder="مثال: VIP10" style={{ textTransform: 'uppercase' }} />
                        <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13 }}>
                            قاعدة الخصم *
                            <select value={couponForm.discountRuleId} onChange={(e) => setCouponForm(prev => ({ ...prev, discountRuleId: e.target.value }))} style={{ height: 38, borderRadius: 6, border: '1px solid var(--border-default)', padding: '0 8px' }}>
                                <option value="">اختر القاعدة</option>
                                {rules.filter(r => r.is_active).map(r => (
                                    <option key={r.id} value={r.id}>{r.id} - {r.name} ({r.type === 'PERCENTAGE' ? r.value + '%' : r.value}) {r.customer_name ? ` - خاص: ${r.customer_name}` : ''}</option>
                                ))}
                            </select>
                        </label>
                        <Input label="حد الاستخدام (اختياري)" type="number" value={couponForm.usageLimit} onChange={(e) => setCouponForm(prev => ({ ...prev, usageLimit: e.target.value }))} placeholder="فارغ = بلا حد" />
                        <Input label="يبدأ بتاريخ (اختياري)" type="date" value={couponForm.startsAt} onChange={(e) => setCouponForm(prev => ({ ...prev, startsAt: e.target.value }))} />
                        <Input label="ينتهي بتاريخ (اختياري)" type="date" value={couponForm.endsAt} onChange={(e) => setCouponForm(prev => ({ ...prev, endsAt: e.target.value }))} />
                    </div>
                    <div style={{ marginTop: 12 }}>
                        <CustomerSearch valueId={couponCustomer?.id ?? null} valueName={couponCustomer?.name || ''} onSelect={setCouponCustomer} placeholder="الزبون المخصص للكوبون (اختياري)" />
                        <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 4 }}>إذا حددت زبوناً، سيُطبق الكوبون تلقائياً عند اختيار هذا الزبون في نقطة البيع، وإلا يبقى عاماً.</div>
                    </div>
                    <Button onClick={createCoupon} style={{ marginTop: 12 }}>حفظ الكوبون</Button>
                </section>
            </div>
            <div className="inventory-page__grid">
                <section className="inventory-page__panel">
                    <h2>قواعد الخصم ({rules.length})</h2>
                    {rules.length === 0 ? <div style={{ color: 'var(--text-muted)', fontSize: 13 }}>لا توجد قواعد.</div> : (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 8, maxHeight: 400, overflowY: 'auto' }}>
                            {rules.map(rule => (
                                <div key={rule.id} className="inventory-page__summary-item" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '10px 12px', border: '1px solid var(--border-light)', borderRadius: 8, background: rule.is_active ? 'var(--bg-surface)' : 'var(--bg-secondary)', opacity: rule.is_active ? 1 : 0.6 }}>
                                    <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                                        <div style={{ fontWeight: 600, fontSize: 13 }}>{rule.id} - {rule.name} <span style={{ color: 'var(--pos-accent)', fontWeight: 700 }}>{rule.type === 'PERCENTAGE' ? rule.value + '%' : rule.value + ' '}</span> {rule.customer_name && <span style={{ background: 'var(--pos-accent-light)', color: 'var(--pos-accent)', padding: '2px 6px', borderRadius: 10, fontSize: 11 }}>👤 {rule.customer_name}</span>} {rule.is_active ? '' : ' (مؤرشف)'}</div>
                                        <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>الحد الأدنى: {rule.min_order_amount || 0} {rule.max_discount_amount ? `| الحد الأقصى: ${rule.max_discount_amount}` : ''} {rule.requires_manager_approval ? ' | يتطلب مدير' : ''}</div>
                                    </div>
                                    <Button variant="ghost" size="sm" onClick={() => deleteRule(rule.id)} disabled={rule.is_active === 0}>أرشفة</Button>
                                </div>
                            ))}
                        </div>
                    )}
                </section>
                <section className="inventory-page__panel">
                    <h2>الكوبونات ({coupons.length})</h2>
                    {coupons.length === 0 ? <div style={{ color: 'var(--text-muted)', fontSize: 13 }}>لا توجد كوبونات.</div> : (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 8, maxHeight: 400, overflowY: 'auto' }}>
                            {coupons.map(coupon => (
                                <div key={coupon.id} className="inventory-page__summary-item" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '10px 12px', border: '1px solid var(--border-light)', borderRadius: 8, background: coupon.is_active ? 'var(--bg-surface)' : 'var(--bg-secondary)', opacity: coupon.is_active ? 1 : 0.6 }}>
                                    <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                                        <div style={{ fontWeight: 700, fontSize: 13, letterSpacing: 0.5 }}>{coupon.code} <span style={{ fontWeight: 400, color: 'var(--text-muted)', fontSize: 12 }}>→ {coupon.discount_rule_name}</span> {coupon.customer_name && <span style={{ background: 'var(--color-info-bg, #e0f2fe)', color: 'var(--color-info-text, #0369a1)', padding: '2px 6px', borderRadius: 10, fontSize: 11 }}>👤 {coupon.customer_name}</span>}</div>
                                        <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>استخدام: {coupon.used_count}/{coupon.usage_limit || 'مفتوح'} {coupon.is_active ? '' : '(معطل)'}</div>
                                    </div>
                                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                                        <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>{coupon.customer_phone || ''}</div>
                                        <Button variant="ghost" size="sm" onClick={() => archiveCoupon(coupon.id)} disabled={coupon.is_active === 0}>تعطيل</Button>
                                    </div>
                                </div>
                            ))}
                        </div>
                    )}
                </section>
            </div>
            {confirmationDialog}
        </div>
    );
};

export default DiscountRulesPage;
