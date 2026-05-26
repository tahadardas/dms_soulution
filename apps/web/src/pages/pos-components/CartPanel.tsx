import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { usePOS, CartItem } from '../../context/POSContext';
import { useCurrencyFormatter } from '../../hooks/useCurrencyFormatter';
import PermissionGate from '../../components/PermissionGate';
import { PERMISSIONS } from '../../lib/permissions';
import { OrderTypeSelector } from './OrderTypeSelector';
import { DeliveryPanel } from './DeliveryPanel';
import { CustomerSelector } from './CustomerSelector';
import { useApi } from '../../hooks/useApi';

interface CartPanelProps {
    onEditItemNote: (item: CartItem) => void;
    isSubmitting: boolean;
    onSubmit?: () => void;
}

export const CartPanel: React.FC<CartPanelProps> = ({
    onEditItemNote: _onEditItemNote,
    isSubmitting,
    onSubmit
}) => {
    const { t } = useTranslation();
    const { 
        cart, notes, removeFromCart, updateQuantity, addNote, removeNote, 
        activeTable, setTable, orderType, submitOrder,
        discount, setDiscount, serviceCharge, setServiceCharge, tipsAmount, setTipsAmount,
        paymentMethod, setPaymentMethod, customerId
    } = usePOS();
    const { formatCurrency } = useCurrencyFormatter();
    const [noteInput, setNoteInput] = useState('');
    const [pricingExpanded, setPricingExpanded] = useState(false);
    const [posSettings, setPosSettings] = useState<any>({});
    const api = useApi();

    React.useEffect(() => {
        let mounted = true;
        api<any>('/settings/pos')
            .then(data => { if (mounted && data) setPosSettings(data); })
            .catch(() => {});
        return () => { mounted = false; };
    }, [api]);

    const totalItems = cart.reduce((sum: number, item: CartItem) => sum + item.quantity * item.price, 0);
    
    let actualDiscount = 0;
    if (discount.amount) {
        actualDiscount = discount.type === 'PERCENTAGE' ? totalItems * (discount.amount / 100) : discount.amount;
        if (actualDiscount > totalItems) actualDiscount = totalItems;
    }
    const finalTotal = totalItems - actualDiscount + (serviceCharge || 0) + (tipsAmount || 0);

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
                <div className="pos-cart__header-right">
                    <CustomerSelector />
                </div>
            </div>

            <div className="pos-cart__body">
                {cart.length === 0 ? (
                    <div className="pos-cart__empty">
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><circle cx="9" cy="21" r="1"/><circle cx="20" cy="21" r="1"/><path d="M1 1h4l2.68 13.39a2 2 0 0 0 2 1.61h9.72a2 2 0 0 0 2-1.61L23 6H6"/></svg>
                        <span className="pos-cart__empty-title">{t('pos.selectItems')}</span>
                        <span className="pos-cart__empty-text">{t('pos.selectItemsHint', 'Click on products to add them')}</span>
                    </div>
                ) : (
                    cart.map((item: CartItem) => (
                        <div key={item.id} className="pos-cart-item">
                            <div className="pos-cart-item__info">
                                <span className="pos-cart-item__name">{item.name}</span>
                                {item.note && <span className="pos-cart-item__notes">📝 {item.note}</span>}
                                <span className="pos-cart-item__unit-price">{formatCurrency(item.price)}</span>
                            </div>
                            <div className="pos-cart-item__actions">
                                <button
                                    className="pos-cart-item__qty-btn pos-cart-item__qty-btn--danger"
                                    onClick={() => updateQuantity(item.id, -1)}
                                >
                                    −
                                </button>
                                <span className="pos-cart-item__qty-value">{item.quantity}</span>
                                <button
                                    className="pos-cart-item__qty-btn"
                                    onClick={() => updateQuantity(item.id, 1)}
                                >
                                    +
                                </button>
                                <div className="pos-cart-item__line-total">
                                    {formatCurrency(item.quantity * item.price)}
                                </div>
                                <button
                                    className="pos-cart-item__qty-btn pos-cart-item__qty-btn--danger"
                                    onClick={() => removeFromCart(item.id)}
                                >
                                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" width="16" height="16"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>
                                </button>
                            </div>
                        </div>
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

                        {(posSettings.tablesEnabled || orderType === 'DINE_IN') && (
                            <div className="pos-cart__section">
                                <div className="pos-cart__section-header">
                                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M4 8h16M4 16h16"/></svg>
                                    {t('pos.tableTicket') || 'Table'}
                                </div>
                                <div className="pos-cart__section-body" style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                                    <input
                                        className="pos-cart__notes-input"
                                        placeholder={t('pos.tables.customPlaceholder') || 'Table number'}
                                        value={activeTable || ''}
                                        onChange={(e) => setTable(e.target.value || null)}
                                        style={{ flex: 1 }}
                                    />
                                    {activeTable && (
                                        <button className="pos-cart__section-btn" onClick={() => setTable(null)}>
                                            {t('common.clear', 'Clear')}
                                        </button>
                                    )}
                                </div>
                            </div>
                        )}

                        <div className="pos-cart__section">
                            <div className="pos-cart__section-header">
                                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"/></svg>
                                {t('pos.orderNotes')}
                            </div>
                            <div className="pos-cart__section-body">
                                <div style={{ display: 'flex', gap: 6 }}>
                                    <input
                                        className="pos-cart__notes-input"
                                        placeholder={t('pos.orderNotesPlaceholder')}
                                        value={noteInput}
                                        onChange={(e) => setNoteInput(e.target.value)}
                                        onKeyDown={(e) => { if (e.key === 'Enter') handleAddNote(); }}
                                        style={{ flex: 1 }}
                                    />
                                    <button className="pos-cart__section-btn" onClick={handleAddNote} disabled={!noteInput.trim()}>
                                        {t('pos.addNote')}
                                    </button>
                                </div>
                                {notes.length > 0 && (
                                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: 6 }}>
                                        {notes.map((note: string, index: number) => (
                                            <span key={`${note}-${index}`} className="pos-cart__note-chip">
                                                {note}
                                                <button onClick={() => removeNote(index)} className="pos-cart__note-chip-remove">×</button>
                                            </span>
                                        ))}
                                    </div>
                                )}
                            </div>
                        </div>

                        {allowDiscount && (
                            <div className="pos-cart__section">
                                <button
                                    className="pos-cart__section-header pos-cart__section-header--clickable"
                                    onClick={() => setPricingExpanded(!pricingExpanded)}
                                >
                                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><line x1="12" y1="1" x2="12" y2="23"/><path d="M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6"/></svg>
                                    {t('pos.pricing', 'Pricing')}
                                    <svg
                                        width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"
                                        style={{ marginLeft: 'auto', transform: pricingExpanded ? 'rotate(180deg)' : 'none', transition: 'transform 0.2s' }}
                                    ><polyline points="6 9 12 15 18 9"/></svg>
                                </button>
                                {pricingExpanded && (
                                    <div className="pos-cart__section-body" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                                        <div className="pos-cart__pricing-row">
                                            <span className="pos-cart__pricing-label">{t('pos.discount')}</span>
                                            <div className="pos-cart__pricing-input-group">
                                                <input
                                                    className="pos-cart__notes-input"
                                                    type="number"
                                                    min={0}
                                                    max={discount.type === 'PERCENTAGE' && posSettings.maxDiscountPercentage ? posSettings.maxDiscountPercentage : undefined}
                                                    value={discount.amount || ''}
                                                    onChange={(e) => handleDiscountChange(e.target.value)}
                                                    placeholder="0"
                                                    style={{ width: 80, textAlign: 'center' }}
                                                />
                                                <button
                                                    className={`pos-cart__pricing-toggle ${discount.type === 'PERCENTAGE' ? 'active' : ''}`}
                                                    onClick={() => setDiscount(discount.amount, 'PERCENTAGE')}
                                                >
                                                    %
                                                </button>
                                                <button
                                                    className={`pos-cart__pricing-toggle ${discount.type === 'FIXED' ? 'active' : ''}`}
                                                    onClick={() => setDiscount(discount.amount, 'FIXED')}
                                                >
                                                    $
                                                </button>
                                            </div>
                                        </div>
                                        {posSettings.serviceChargePercentage !== undefined && (
                                            <div className="pos-cart__pricing-row">
                                                <span className="pos-cart__pricing-label">{t('pos.serviceCharge') || 'Service'}</span>
                                                <input
                                                    className="pos-cart__notes-input"
                                                    type="number"
                                                    min={0}
                                                    value={serviceCharge || ''}
                                                    onChange={(e) => setServiceCharge(parseFloat(e.target.value) || 0)}
                                                    placeholder="0"
                                                    style={{ width: 120, textAlign: 'center' }}
                                                />
                                            </div>
                                        )}
                                        {posSettings.tipsEnabled && (
                                            <div className="pos-cart__pricing-row">
                                                <span className="pos-cart__pricing-label">{t('pos.tips') || 'Tips'}</span>
                                                <input
                                                    className="pos-cart__notes-input"
                                                    type="number"
                                                    min={0}
                                                    value={tipsAmount || ''}
                                                    onChange={(e) => setTipsAmount(parseFloat(e.target.value) || 0)}
                                                    placeholder="0"
                                                    style={{ width: 120, textAlign: 'center' }}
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
                <div className="pos-cart__payment-method">
                    {methods.map((method) => (
                        <button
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

                <div className="pos-cart__summary">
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
                    {serviceCharge > 0 && (
                        <div className="pos-cart__summary-row">
                            <span>{t('pos.serviceCharge') || 'Service'}</span>
                            <span>{formatCurrency(serviceCharge)}</span>
                        </div>
                    )}
                    {tipsAmount > 0 && (
                        <div className="pos-cart__summary-row">
                            <span>{t('pos.tips') || 'Tips'}</span>
                            <span>{formatCurrency(tipsAmount)}</span>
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
                        className={`pos-cart__submit ${cart.length === 0 ? 'pos-cart__submit--disabled' : ''}`}
                        disabled={cart.length === 0 || isSubmitting}
                        onClick={onSubmit || submitOrder}
                    >
                        {isSubmitting ? (
                            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" style={{ animation: 'pos-spin 0.8s linear infinite', width: 18, height: 18 }}>
                                <circle cx="12" cy="12" r="10" strokeDasharray="30 70"/>
                            </svg>
                        ) : (
                            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"><polyline points="20 6 9 17 4 12"/></svg>
                        )}
                        {paymentMethod === 'CREDIT'
                            ? t('pos.submitCreditOrder')
                            : orderType === 'DELIVERY'
                                ? t('pos.toolbar.saveDelivery')
                                : t('pos.submitOrder')}
                        <span className="pos-cart__submit-shortcut">F8</span>
                    </button>
                </PermissionGate>
            </div>
        </div>
    );
};
