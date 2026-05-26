import React from 'react';
import { useTranslation } from 'react-i18next';
import { usePOS } from '../../context/POSContext';
import { OrderType } from '../../types/orders';
import { Button } from '@dms/ui';

export const OrderTypeSelector: React.FC = () => {
    const { t } = useTranslation();
    const { 
        orderType, setOrderType, 
        setPaymentMode, paymentMode, 
        paymentMethod, setPaymentMethod, 
        customerId, activeTable, setTable 
    } = usePOS();
    
    const types: OrderType[] = ['DINE_IN', 'TAKEAWAY', 'DELIVERY'];
    const methods: Array<'CASH' | 'CARD' | 'TRANSFER' | 'CREDIT'> = ['CASH', 'CARD', 'TRANSFER'];
    if (customerId) methods.push('CREDIT');

    const handleTypeChange = (type: OrderType) => {
        setOrderType(type);
        if (type !== 'DELIVERY') {
            setPaymentMode('PAY_NOW');
        }
    };

    return (
        <div className="order-type-selector">
            <label className="order-type-selector__label">{t('pos.orderType.label')}</label>
            <div className="order-type-selector__options">
                {types.map((type) => (
                    <button
                        key={type}
                        type="button"
                        className={`order-type-btn ${orderType === type ? 'active' : ''}`}
                        onClick={() => handleTypeChange(type)}
                    >
                        <span className="order-type-btn__icon">
                            {type === 'DINE_IN' && '🍽️'}
                            {type === 'TAKEAWAY' && '🥡'}
                            {type === 'DELIVERY' && '🚚'}
                        </span>
                        <span className="order-type-btn__text">{t(`pos.orderType.${type}`)}</span>
                    </button>
                ))}
            </div>

            {orderType === 'DINE_IN' && (
                <div className="table-selector-section" style={{ marginTop: '1.25rem' }}>
                    <label className="table-selector-section__label" style={{ display: 'block', fontSize: '0.875rem', fontWeight: 600, color: 'var(--text-secondary)', marginBottom: '0.75rem' }}>
                        🪑 {t('pos.tables.label') || 'Select Table / اختر الطاولة'}
                    </label>
                    <div className="table-selector-grid" style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: '0.5rem', marginBottom: '0.75rem' }}>
                        {['T1', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7', 'T8', 'T9', 'T10', 'T11', 'T12'].map((tableNum) => (
                            <button
                                key={tableNum}
                                type="button"
                                className={`table-btn ${activeTable === tableNum ? 'active' : ''}`}
                                onClick={() => setTable(tableNum)}
                                style={{
                                    display: 'flex',
                                    flexDirection: 'column',
                                    alignItems: 'center',
                                    justifyContent: 'center',
                                    padding: '0.5rem',
                                    borderRadius: 'var(--radius-md)',
                                    border: activeTable === tableNum ? '2px solid var(--color-primary)' : '1px solid var(--border-default)',
                                    background: activeTable === tableNum ? 'var(--color-primary-bg)' : 'var(--bg-secondary)',
                                    color: activeTable === tableNum ? 'var(--color-primary)' : 'var(--text-main)',
                                    cursor: 'pointer',
                                    transition: 'all var(--transition-base)',
                                    fontWeight: activeTable === tableNum ? 'bold' : 'normal',
                                }}
                            >
                                <span style={{ fontSize: '1.2rem', marginBottom: '2px' }}>🪑</span>
                                <span style={{ fontSize: '0.75rem' }}>{tableNum}</span>
                            </button>
                        ))}
                    </div>
                    <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center' }}>
                        <input
                            type="text"
                            placeholder={t('pos.tables.customPlaceholder') || 'Custom Table / طاولة أخرى'}
                            value={(!['T1', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7', 'T8', 'T9', 'T10', 'T11', 'T12'].includes(activeTable || '')) ? (activeTable || '') : ''}
                            onChange={(e) => setTable(e.target.value || null)}
                            style={{
                                flex: 1,
                                height: '2.2rem',
                                padding: '0 0.75rem',
                                borderRadius: 'var(--radius-md)',
                                border: '1px solid var(--border-default)',
                                background: 'var(--bg-surface)',
                                color: 'var(--text-main)',
                                outline: 'none',
                                fontSize: '0.875rem'
                            }}
                        />
                        {activeTable && (
                            <Button
                                variant="ghost"
                                size="sm"
                                onClick={() => setTable(null)}
                                style={{ height: '2.2rem' }}
                            >
                                {t('common.clear') || 'Clear'}
                            </Button>
                        )}
                    </div>
                </div>
            )}

            {orderType === 'DELIVERY' && (
                <div className="payment-mode-selector">
                    <label className="payment-mode-selector__label">{t('pos.paymentMode.label')}</label>
                    <div className="payment-mode-selector__options">
                        <button
                            type="button"
                            className={`payment-mode-btn ${paymentMode === 'PAY_NOW' ? 'active' : ''}`}
                            onClick={() => setPaymentMode('PAY_NOW')}
                        >
                            {t('pos.paymentMode.PAY_NOW')}
                        </button>
                        <button
                            type="button"
                            className={`payment-mode-btn ${paymentMode === 'PAY_LATER' ? 'active' : ''}`}
                            onClick={() => setPaymentMode('PAY_LATER')}
                        >
                            {t('pos.paymentMode.PAY_LATER')}
                        </button>
                    </div>
                </div>
            )}

            {paymentMode === 'PAY_NOW' && (
                <div className="payment-mode-selector">
                    <label className="payment-mode-selector__label">{t('pos.paymentMethod.label')}</label>
                    <div className="payment-mode-selector__options">
                        {methods.map((method) => (
                            <button
                                key={method}
                                type="button"
                                className={`payment-mode-btn ${paymentMethod === method ? 'active' : ''}`}
                                onClick={() => setPaymentMethod(method)}
                            >
                                <span className="payment-mode-btn__icon">
                                    {method === 'CASH' && '💵'}
                                    {method === 'CARD' && '💳'}
                                    {method === 'TRANSFER' && '🏦'}
                                    {method === 'CREDIT' && '📝'}
                                </span>
                                <span className="payment-mode-btn__text">
                                    {t(`pos.paymentMethod.${method}`)}
                                </span>
                            </button>
                        ))}
                    </div>
                </div>
            )}
        </div>
    );
};
