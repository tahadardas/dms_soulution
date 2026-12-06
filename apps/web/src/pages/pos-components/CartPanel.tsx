import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { usePOS, CartItem, getCartItemUnitPrice } from '../../context/POSContext';
import { useCurrencyFormatter } from '../../hooks/useCurrencyFormatter';
import PermissionGate from '../../components/PermissionGate';
import { PERMISSIONS } from '../../lib/permissions';
import { OrderTypeSelector } from './OrderTypeSelector';
import { DeliveryPanel } from './DeliveryPanel';
import { CustomerSelector } from './CustomerSelector';
import { resolveSaveLabelKey } from './saveOrderLabel';
import { useApi } from '../../hooks/useApi';

interface CartLineActions {
    updateQuantity: (lineKey: string, delta: number) => void;
    removeFromCart: (lineKey: string) => void;
    editNote: (item: CartItem) => void;
}

/** Memoised so editing the discount, notes or one line does not repaint every other line. */
const CartLine = React.memo(({ item, actions, formatCurrency, t }: {
    item: CartItem;
    actions: CartLineActions;
    formatCurrency: (value: number) => string;
    t: TFunction;
}) => (
    <div className="pos-cart-item" role="listitem">
        <div className="pos-cart-item__info">
            <span className="pos-cart-item__name" dir="auto" title={item.name}>
                {item.name}
            </span>
            {item.addons.length > 0 && (
                <span className="pos-cart-item__addons">
                    {item.addons.map(addon => (
                        <small key={addon.id} dir="auto">+ {addon.quantity} × {addon.name} ({formatCurrency(addon.price)})</small>
                    ))}
                </span>
            )}
            {item.note && (
                <span className="pos-cart-item__notes">
                    <strong>{t('pos.lineNote')}:</strong>{' '}
                    <span dir="auto">{item.note}</span>
                </span>
            )}
            <span className="pos-cart-item__unit-price">{formatCurrency(getCartItemUnitPrice(item))}</span>
        </div>
        <div className="pos-cart-item__actions">
            <button
                type="button"
                className="pos-cart-item__qty-btn pos-cart-item__qty-btn--danger"
                aria-label={t('pos.decreaseItemQuantity', { name: item.name, defaultValue: `Decrease quantity for ${item.name}` })}
                onClick={() => actions.updateQuantity(item.lineKey, -1)}
            >
                −
            </button>
            <span className="pos-cart-item__qty-value"><bdi>{item.quantity}</bdi></span>
            <button
                type="button"
                className="pos-cart-item__qty-btn"
                aria-label={t('pos.increaseItemQuantity', { name: item.name, defaultValue: `Increase quantity for ${item.name}` })}
                onClick={() => actions.updateQuantity(item.lineKey, 1)}
            >
                +
            </button>
            <button
                type="button"
                className="pos-cart-item__note-btn"
                onClick={() => actions.editNote(item)}
                title={item.note ? t('pos.editItemNote', 'تعديل ملاحظة الصنف') : t('pos.addItemNote', 'إضافة ملاحظة للصنف')}
                aria-label={t('pos.editItemNoteNamed', { name: item.name, defaultValue: `Edit note for ${item.name}` })}
            >
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" width="16" height="16" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"/></svg>
                <span>{t('pos.noteShort', 'ملاحظة')}</span>
            </button>
            <div className="pos-cart-item__line-total" dir="ltr">
                {formatCurrency(item.quantity * getCartItemUnitPrice(item))}
            </div>
            <button
                type="button"
                className="pos-cart-item__qty-btn pos-cart-item__qty-btn--danger pos-cart-item__remove-btn"
                aria-label={t('pos.removeItemNamed', { name: item.name, defaultValue: `Remove ${item.name}` })}
                onClick={() => actions.removeFromCart(item.lineKey)}
            >
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" width="16" height="16" aria-hidden="true"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>
            </button>
        </div>
    </div>
));
CartLine.displayName = 'CartLine';

interface CartPanelProps {
    onEditItemNote: (item: CartItem) => void;
    isSubmitting: boolean;
    onSubmit?: (pendingOrderNote?: string) => void;
    saveShortcut?: string;
}

export const CartPanel: React.FC<CartPanelProps> = ({
    onEditItemNote,
    isSubmitting,
    onSubmit,
    saveShortcut = 'F8'
}) => {
    const { t } = useTranslation();
    const { 
        cart, cartTotals, notes, removeFromCart, updateQuantity, addNote, removeNote, 
        orderType, submitOrder, paymentMode,
        discount, setDiscount, serviceCharge, setServiceCharge, tipsAmount, setTipsAmount,
        paymentMethod, setPaymentMethod, customerId, couponCode, setCouponCode,
        applicableDiscounts, bestDiscount, clearCustomerDiscount, selectCustomerDiscount
    } = usePOS();
    const lineHandlersRef = React.useRef({ updateQuantity, removeFromCart, onEditItemNote });
    lineHandlersRef.current = { updateQuantity, removeFromCart, onEditItemNote };
    const lineActions = React.useMemo<CartLineActions>(() => ({
        updateQuantity: (lineKey, delta) => lineHandlersRef.current.updateQuantity(lineKey, delta),
        removeFromCart: (lineKey) => lineHandlersRef.current.removeFromCart(lineKey),
        editNote: (item) => lineHandlersRef.current.onEditItemNote(item)
    }), []);
    const { formatCurrency } = useCurrencyFormatter();
    const [noteInput, setNoteInput] = useState('');
    const [pricingExpanded, setPricingExpanded] = useState(false);
    const [posSettings, setPosSettings] = useState<any>({});
    const [quickPresets, setQuickPresets] = useState<string[]>([]);
    const presetCacheRef = React.useRef<Map<number, string[]>>(new Map());
    const api = useApi();

    React.useEffect(() => {
        let mounted = true;
        api<any>('/settings/pos')
            .then(data => { if (mounted && data) setPosSettings(data); })
            .catch(() => {});
        return () => { mounted = false; };
    }, [api]);

    const cartProductIdKey = React.useMemo(() => {
        if (cart.length === 0) return '';
        return Array.from(new Set(cart.map((c: CartItem) => c.id))).sort((a, b) => a - b).join(',');
    }, [cart]);

    React.useEffect(() => {
        if (!cartProductIdKey) {
            setQuickPresets([]);
            setNoteInput('');
            return;
        }
        let cancelled = false;
        const uniqueIds = cartProductIdKey.split(',').map(Number);
        const missingIds = uniqueIds.filter(id => !presetCacheRef.current.has(id));

        const buildMerged = () => {
            const merged: string[] = [];
            const seen = new Set<string>();
            for (const id of uniqueIds) {
                const labels = presetCacheRef.current.get(id) || [];
                for (const label of labels) {
                    const key = label.toLowerCase();
                    if (seen.has(key)) continue;
                    seen.add(key);
                    merged.push(label);
                }
            }
            return merged;
        };

        if (missingIds.length === 0) {
            setQuickPresets(buildMerged());
            return;
        }

        Promise.all(
            missingIds.map((id) =>
                api<any>(`/inventory/products/${id}/note-presets`)
                    .then((data: any) => {
                        const arr = Array.isArray(data) ? data : data?.items || [];
                        return [id, arr.map((p: any) => String(p.label || '').trim()).filter(Boolean)] as const;
                    })
                    .catch(() => [id, []] as const)
            )
        )
            .then((entries) => {
                if (cancelled) return;
                for (const [id, labels] of entries) {
                    presetCacheRef.current.set(id, labels);
                }
                setQuickPresets(buildMerged());
            })
            .catch(() => {
                if (!cancelled) setQuickPresets(buildMerged());
            });
        return () => {
            cancelled = true;
        };
    }, [api, cartProductIdKey]);

    const {
        subtotal: totalItems,
        discountAmount: actualDiscount,
        serviceCharge: normalizedServiceCharge,
        tipsAmount: normalizedTipsAmount,
        finalTotal
    } = cartTotals;

    const handleAddNote = () => {
        if (!noteInput.trim()) return;
        addNote(noteInput.trim());
        setNoteInput('');
    };

    const handleDiscountChange = (value: string) => {
        const amount = parseFloat(value) || 0;
        let finalAmount = amount;
        if (posSettings.allowDiscounts) {
            if (discount.type === 'PERCENTAGE' && posSettings.maxDiscountPercentage) {
                if (finalAmount > posSettings.maxDiscountPercentage) {
                    finalAmount = posSettings.maxDiscountPercentage;
                }
            }
            setDiscount(finalAmount, discount.type);
        }
    };

    const methods: Array<'CASH' | 'CARD' | 'TRANSFER' | 'CREDIT'> = ['CASH', 'CARD', 'TRANSFER'];
    // Delivery saved for later and phone pick-up are collected later: no payment method applies yet.
    const paymentDeferred = orderType === 'PHONE_PICKUP' || (orderType === 'DELIVERY' && paymentMode === 'PAY_LATER');
    if (customerId) methods.push('CREDIT');

    const allowDiscount = posSettings.allowDiscounts !== false;

    return (
        <div className="pos-cart">
            <div className="pos-cart__header">
                <div className="pos-cart__header-left">
                    <span className="pos-cart__items-count">{t('pos.currentOrder')}</span>
                    <span className="pos-cart__order-subtitle">
                        {t('pos.itemsCount', { count: cart.length })}
                    </span>
                </div>
                {(orderType !== 'DELIVERY' || cart.length === 0) && (
                    <div className="pos-cart__header-right">
                        <CustomerSelector />
                    </div>
                )}
            </div>

            <div
                className="pos-cart__body"
                data-tour="pos-cart-items"
                role={cart.length > 0 ? 'list' : undefined}
                aria-label={cart.length > 0 ? t('pos.currentOrder') : undefined}
            >
                {cart.length === 0 ? (
                    <div className="pos-cart__empty">
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><circle cx="9" cy="21" r="1"/><circle cx="20" cy="21" r="1"/><path d="M1 1h4l2.68 13.39a2 2 0 0 0 2 1.61h9.72a2 2 0 0 0 2-1.61L23 6H6"/></svg>
                        <span className="pos-cart__empty-title">{t('pos.selectItems')}</span>
                        <span className="pos-cart__empty-text">{t('pos.selectItemsHint', 'اختر الأصناف لإضافتها إلى السلة')}</span>
                    </div>
                ) : (
                    cart.map((item: CartItem) => (
                        <CartLine key={item.lineKey} item={item} actions={lineActions} formatCurrency={formatCurrency} t={t} />
                    ))
                )}

                {cart.length > 0 && (
                    <div className="pos-cart__sections">
                        <div className="pos-cart__section">
                            <div className="pos-cart__section-header">
                                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/></svg>
                                {t('pos.orderType.label')}
                            </div>
                            <div className="pos-cart__section-body">
                                <OrderTypeSelector />
                                {orderType === 'DELIVERY' && <DeliveryPanel />}
                            </div>
                        </div>

                        <div className="pos-cart__section">
                            <div className="pos-cart__section-header">
                                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"/></svg>
                                {t('pos.orderNotes', 'ملاحظات الطلب بالكامل')}
                            </div>
                            <div className="pos-cart__section-body">
                                <p className="pos-cart__notes-help">
                                    {t('pos.orderNotesHelp', 'هذه الملاحظة تخص الطلب كله. لإضافة مثل «بدون ثوم» لصنف محدد استخدم زر ملاحظة الصنف بجانبه.')}
                                </p>
                                <div className="pos-cart__notes-wrap">
                                    <input
                                        className="pos-cart__notes-input"
                                        placeholder={t('pos.orderNotesPlaceholder')}
                                        value={noteInput}
                                        onChange={(e) => setNoteInput(e.target.value)}
                                        onKeyDown={(e) => { if (e.key === 'Enter') handleAddNote(); }}
                                    />
                                    <button type="button" className="pos-cart__section-btn" onClick={handleAddNote} disabled={!noteInput.trim()}>
                                        {t('pos.addNote')}
                                    </button>
                                </div>
                                {quickPresets.length > 0 && (
                                    <div className="pos-cart__chips-wrap pos-cart__chips-wrap--presets">
                                        {quickPresets.map((preset) => (
                                            <button
                                                key={preset}
                                                type="button"
                                                className="pos-chip pos-chip--preset"
                                                onClick={() => addNote(preset)}
                                                title={preset}
                                            >
                                                {preset}
                                            </button>
                                        ))}
                                    </div>
                                )}
                                {notes.length > 0 && (
                                    <div className="pos-cart__chips-wrap">
                                        {notes.map((note: string, index: number) => (
                                            <span key={`${note}-${index}`} className="pos-cart__note-chip">
                                                {note}
                                                <button type="button" onClick={() => removeNote(index)} className="pos-cart__note-chip-remove" aria-label={t('common.remove', 'إزالة')}>×</button>
                                            </span>
                                        ))}
                                    </div>
                                )}
                            </div>
                        </div>

                        {customerId && applicableDiscounts && (applicableDiscounts.rules.length > 0 || applicableDiscounts.coupons.length > 0) && (
                            <div className="pos-cart__section">
                                <div className="pos-cart__section-header">
                                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="12" cy="8" r="6"/><path d="M15.477 12.89 17 22l-5-3-5 3 1.523-9.11"/><path d="M9 8a3 3 0 0 0 6 0"/></svg>
                                    خصومات الزبون المتاحة
                                    {bestDiscount && <span style={{ marginInlineStart: 'auto', background: 'var(--pos-accent)', color: '#fff', padding: '2px 6px', borderRadius: 10, fontSize: 10 }}>تم التطبيق تلقائياً ✓</span>}
                                </div>
                                <div className="pos-cart__section-body" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                                    {bestDiscount && (
                                        <div style={{ fontSize: 11, color: 'var(--pos-accent)', background: 'var(--pos-accent-light)', padding: '6px 8px', borderRadius: 6, border: '1px solid var(--pos-accent)' }}>
                                            ✓ تم تطبيق: {bestDiscount.type === 'COUPON' ? `${bestDiscount.code} - ${bestDiscount.name}` : bestDiscount.name} ({bestDiscount.ruleType === 'PERCENTAGE' ? `${bestDiscount.ruleValue}%` : formatCurrency(bestDiscount.amount)}) للزبون الحالي
                                            <button type="button" onClick={() => clearCustomerDiscount()} style={{ marginInlineStart: 8, fontSize: 12, color: 'var(--pos-danger)', background: 'none', border: 'none', cursor: 'pointer', textDecoration: 'underline' }}>إلغاء</button>
                                        </div>
                                    )}
                                    <div className="pos-cart__chips-wrap">
                                        {applicableDiscounts.rules.map((r: any) => (
                                            <button
                                                key={`rule-${r.id}`}
                                                type="button"
                                                className={`pos-chip ${bestDiscount?.type === 'RULE' && bestDiscount?.id === r.id ? 'pos-chip--active' : ''}`}
                                                onClick={() => selectCustomerDiscount(r, 'RULE')}
                                                title={`${r.name} - ${r.type === 'PERCENTAGE' ? r.value + '%' : formatCurrency(r.value)}`}
                                                style={bestDiscount?.type === 'RULE' && bestDiscount?.id === r.id ? { background: 'var(--pos-accent)', color: '#fff', borderColor: 'var(--pos-accent)' } : {}}
                                            >
                                                {r.name} {r.type === 'PERCENTAGE' ? `${r.value}%` : ''} {r.customer_name ? `(${r.customer_name})` : ''}
                                            </button>
                                        ))}
                                        {applicableDiscounts.coupons.map((c: any) => (
                                            <button
                                                key={`coupon-${c.id}`}
                                                type="button"
                                                className={`pos-chip ${bestDiscount?.type === 'COUPON' && bestDiscount?.id === c.id ? 'pos-chip--active' : ''}`}
                                                onClick={() => selectCustomerDiscount(c, 'COUPON')}
                                                title={`${c.code} - ${c.rule_name}`}
                                                style={bestDiscount?.type === 'COUPON' && bestDiscount?.id === c.id ? { background: 'var(--pos-accent)', color: '#fff', borderColor: 'var(--pos-accent)' } : {}}
                                            >
                                                {c.code} {c.rule_type === 'PERCENTAGE' ? `${c.rule_value}%` : ''} {c.customer_name ? `(${c.customer_name})` : ''}
                                            </button>
                                        ))}
                                    </div>
                                    <div style={{ fontSize: 10, color: 'var(--pos-text-tertiary)' }}>اختر خصماً لتطبيقه، أو سيتم تطبيق أفضل خصم تلقائياً عند اختيار الزبون.</div>
                                </div>
                            </div>
                        )}

                        {allowDiscount && (
                            <div className="pos-cart__section">
                                <button
                                    type="button"
                                    className="pos-cart__section-header pos-cart__section-header--clickable"
                                    onClick={() => setPricingExpanded(!pricingExpanded)}
                                >
                                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><line x1="12" y1="1" x2="12" y2="23"/><path d="M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6"/></svg>
                                    {t('pos.pricing', 'التسعير')}
                                    <svg
                                        width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"
                                        className={`pos-cart__pricing-chevron ${pricingExpanded ? 'pos-cart__pricing-chevron--open' : ''}`}
                                    ><polyline points="6 9 12 15 18 9"/></svg>
                                </button>
                                {pricingExpanded && (
                                    <div className="pos-cart__section-body pos-cart__section-body--col">
                                        <div className="pos-cart__pricing-row">
                                            <span className="pos-cart__pricing-label">{t('pos.discount')}</span>
                                            <div className="pos-cart__pricing-input-group">
                                                <input
                                                    type="number"
                                                    min={0}
                                                    max={discount.type === 'PERCENTAGE' && posSettings.maxDiscountPercentage ? posSettings.maxDiscountPercentage : undefined}
                                                    value={discount.amount || ''}
                                                    onChange={(e) => handleDiscountChange(e.target.value)}
                                                    placeholder="0"
                                                    className="pos-cart__notes-input pos-cart__pricing-input"
                                                />
                                                <button
                                                    type="button"
                                                    className={`pos-cart__pricing-toggle ${discount.type === 'PERCENTAGE' ? 'active' : ''}`}
                                                    onClick={() => setDiscount(discount.amount, 'PERCENTAGE')}
                                                >
                                                    %
                                                </button>
                                                <button
                                                    type="button"
                                                    className={`pos-cart__pricing-toggle ${discount.type === 'FIXED' ? 'active' : ''}`}
                                                    onClick={() => setDiscount(discount.amount, 'FIXED')}
                                                >
                                                    $
                                                </button>
                                            </div>
                                        </div>
                                        <div className="pos-cart__pricing-row">
                                            <span className="pos-cart__pricing-label">كوبون</span>
                                            <input
                                                value={couponCode}
                                                onChange={(e) => setCouponCode(e.target.value)}
                                                placeholder="رمز الكوبون"
                                                className="pos-cart__notes-input pos-cart__pricing-input--wide"
                                            />
                                        </div>
                                        {posSettings.serviceChargePercentage !== undefined && (
                                            <div className="pos-cart__pricing-row">
                                                <span className="pos-cart__pricing-label">{t('pos.serviceCharge', 'رسم الخدمة')}</span>
                                                <input
                                                    type="number"
                                                    min={0}
                                                    value={serviceCharge || ''}
                                                    onChange={(e) => setServiceCharge(parseFloat(e.target.value) || 0)}
                                                    placeholder="0"
                                                    className="pos-cart__notes-input pos-cart__pricing-input--wide"
                                                />
                                            </div>
                                        )}
                                        {posSettings.tipsEnabled && (
                                            <div className="pos-cart__pricing-row">
                                                <span className="pos-cart__pricing-label">{t('pos.tips', 'الإكرامية')}</span>
                                                <input
                                                    type="number"
                                                    min={0}
                                                    value={tipsAmount || ''}
                                                    onChange={(e) => setTipsAmount(parseFloat(e.target.value) || 0)}
                                                    placeholder="0"
                                                    className="pos-cart__notes-input pos-cart__pricing-input--wide"
                                                />
                                            </div>
                                        )}
                                    </div>
                                )}
                            </div>
                        )}
                    </div>
                )}
            </div>

            <div className="pos-cart__footer">
                {paymentDeferred && (
                    <div className="pos-cart__payment-deferred" role="note">
                        {t('pos.paymentDeferredHint', 'لا يُسجَّل أي قبض الآن. تُحدَّد وسيلة الدفع عند التحصيل.')}
                    </div>
                )}
                {!paymentDeferred && (
                <div className="pos-cart__payment-method">
                    {methods.map((method) => (
                        <button
                            type="button"
                            key={method}
                            className={`pos-cart__payment-btn ${paymentMethod === method ? 'pos-cart__payment-btn--active' : ''}`}
                            onClick={() => setPaymentMethod(method)}
                        >
                            {method === 'CASH' && <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><line x1="12" y1="1" x2="12" y2="23"/><path d="M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6"/></svg>}
                            {method === 'CARD' && <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><rect x="1" y="4" width="22" height="16" rx="2"/><line x1="1" y1="10" x2="23" y2="10"/></svg>}
                            {method === 'TRANSFER' && <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><polyline points="17 1 21 5 17 9"/><path d="M3 11V9a4 4 0 0 1 4-4h14"/><polyline points="7 23 3 19 7 15"/><path d="M21 13v2a4 4 0 0 1-4 4H3"/></svg>}
                            {method === 'CREDIT' && <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><rect x="1" y="4" width="22" height="16" rx="2"/><line x1="1" y1="10" x2="23" y2="10"/></svg>}
                            {t(`pos.paymentMethod.${method}`)}
                        </button>
                    ))}
                </div>
                )}

                <div className="pos-cart__summary" data-tour="pos-cart-summary">
                    <div className="pos-cart__summary-row">
                        <span>{t('pos.subtotal')}</span>
                        <span>{formatCurrency(totalItems)}</span>
                    </div>
                    {(actualDiscount > 0 || (discount.amount > 0 && discount.type === 'PERCENTAGE')) && (
                        <div className="pos-cart__summary-row pos-cart__summary-row--discount">
                            <span>{t('pos.discount')} {discount.amount > 0 && discount.type === 'PERCENTAGE' ? `(${discount.amount}%)` : ''}</span>
                            <span>-{formatCurrency(actualDiscount)}</span>
                        </div>
                    )}
                    {normalizedServiceCharge > 0 && (
                        <div className="pos-cart__summary-row">
                            <span>{t('pos.serviceCharge', 'رسم الخدمة')}</span>
                            <span>{formatCurrency(normalizedServiceCharge)}</span>
                        </div>
                    )}
                    {normalizedTipsAmount > 0 && (
                        <div className="pos-cart__summary-row">
                            <span>{t('pos.tips', 'الإكرامية')}</span>
                            <span>{formatCurrency(normalizedTipsAmount)}</span>
                        </div>
                    )}
                    <div className="pos-cart__summary-divider" />
                    <div className="pos-cart__summary-row pos-cart__summary-row--total">
                        <span>{t('common.total')}</span>
                        <span className="pos-cart__total-amount">{formatCurrency(finalTotal)}</span>
                    </div>
                </div>

                <PermissionGate
                    perm={PERMISSIONS.POS_SALE}
                    tooltip={t('errors.pos.noSubmitPermission')}
                >
                    <button
                        type="button"
                        className={`pos-cart__submit ${cart.length === 0 ? 'pos-cart__submit--disabled' : ''}`}
                        data-tour="pos-submit"
                        disabled={cart.length === 0 || isSubmitting}
                        onClick={() => {
                            const pendingOrderNote = noteInput.trim() || undefined;
                            if (onSubmit) onSubmit(pendingOrderNote);
                            else void submitOrder(undefined, { pendingOrderNote });
                        }}
                    >
                        {isSubmitting ? (
                            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" className="pos-cart__submit-spinner">
                                <circle cx="12" cy="12" r="10" strokeDasharray="30 70"/>
                            </svg>
                        ) : (
                            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"><polyline points="20 6 9 17 4 12"/></svg>
                        )}
                        {t(resolveSaveLabelKey({ orderType, paymentMode, paymentMethod }))}
                        <span className="pos-cart__submit-shortcut">{saveShortcut}</span>
                    </button>
                </PermissionGate>
            </div>
        </div>
    );
};
