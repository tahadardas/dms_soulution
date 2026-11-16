import React, { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@dms/ui';
import { usePOS } from '../../context/POSContext';
import { OrderType } from '../../types/orders';
import { useApi } from '../../hooks/useApi';

type TableStatus = 'FREE' | 'OCCUPIED' | 'RESERVED' | 'CLEANING' | 'DISABLED';

type BoardTable = {
    id: number;
    table_number: string;
    display_name?: string | null;
    seats: number;
    status: TableStatus;
    session?: { id: string; order_number?: string | null } | null;
};

type BoardArea = {
    id: number;
    name: string;
    tables: BoardTable[];
};

const tableStatusLabels: Record<TableStatus, string> = {
    FREE: 'متاحة',
    OCCUPIED: 'مشغولة',
    RESERVED: 'محجوزة',
    CLEANING: 'تنظيف',
    DISABLED: 'معطلة'
};

const tableStatusColors: Record<TableStatus, { border: string; background: string; text: string }> = {
    FREE: { border: '#16a34a', background: 'rgba(22, 163, 74, 0.10)', text: '#166534' },
    OCCUPIED: { border: '#dc2626', background: 'rgba(220, 38, 38, 0.10)', text: '#991b1b' },
    RESERVED: { border: '#d97706', background: 'rgba(217, 119, 6, 0.10)', text: '#92400e' },
    CLEANING: { border: '#0891b2', background: 'rgba(8, 145, 178, 0.10)', text: '#155e75' },
    DISABLED: { border: '#64748b', background: 'rgba(100, 116, 139, 0.10)', text: '#475569' }
};

const defaultTables = ['T1', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7', 'T8', 'T9', 'T10', 'T11', 'T12'];

export const OrderTypeSelector: React.FC = () => {
    const { t } = useTranslation();
    const api = useApi();
    const {
        orderType, setOrderType,
        setPaymentMode, paymentMode,
        activeTable, activeTableId, setTable,
        pickupInfo, setPickupInfo
    } = usePOS();
    const [boardAreas, setBoardAreas] = useState<BoardArea[]>([]);
    const [unassignedTables, setUnassignedTables] = useState<BoardTable[]>([]);
    const [boardError, setBoardError] = useState<string | null>(null);

    const types: OrderType[] = ['DINE_IN', 'TAKEAWAY', 'DELIVERY', 'PHONE_PICKUP'];

    useEffect(() => {
        let mounted = true;
        if (orderType !== 'DINE_IN') return;
        api<{ areas: BoardArea[]; unassignedTables: BoardTable[] }>('/restaurant/tables/board')
            .then(data => {
                if (!mounted) return;
                setBoardAreas(data.areas || []);
                setUnassignedTables(data.unassignedTables || []);
                setBoardError(null);
            })
            .catch(() => {
                if (!mounted) return;
                setBoardAreas([]);
                setUnassignedTables([]);
                setBoardError('تعذر تحميل لوحة الطاولات، يمكن إدخال رقم الطاولة يدوياً.');
            });
        return () => {
            mounted = false;
        };
    }, [api, orderType]);

    const managedTables = useMemo(
        () => [...boardAreas.flatMap(area => area.tables), ...unassignedTables],
        [boardAreas, unassignedTables]
    );

    const handleTypeChange = (type: OrderType) => {
        setOrderType(type);
        if (type === 'PHONE_PICKUP') {
            setPaymentMode('PAY_LATER');
        } else if (type !== 'DELIVERY') {
            setPaymentMode('PAY_NOW');
        }
        if (type !== 'DINE_IN') {
            setTable(null);
        }
    };

    const canSelectManagedTable = (table: BoardTable) => table.status === 'FREE' || table.status === 'RESERVED';
    const isTableActive = (table: BoardTable) => activeTableId === table.id || (!activeTableId && activeTable === table.table_number);

    const renderManagedTableButton = (table: BoardTable) => {
        const disabled = !canSelectManagedTable(table);
        const selected = isTableActive(table);
        const colors = tableStatusColors[table.status];
        const title = table.session?.order_number
            ? `طلب مفتوح: ${table.session.order_number}`
            : tableStatusLabels[table.status];

        return (
            <button
                key={table.id}
                type="button"
                className={`table-btn ${selected ? 'active' : ''}`}
                onClick={() => !disabled && setTable(table.table_number, table.id)}
                disabled={disabled}
                title={title}
                style={{
                    minHeight: '4.2rem',
                    padding: '0.5rem',
                    borderRadius: 'var(--radius-md)',
                    border: selected ? '2px solid var(--color-primary)' : `1px solid ${colors.border}`,
                    background: selected ? 'var(--color-primary-bg)' : colors.background,
                    color: disabled ? 'var(--text-muted)' : colors.text,
                    cursor: disabled ? 'not-allowed' : 'pointer',
                    opacity: disabled ? 0.62 : 1
                }}
            >
                <span style={{ display: 'block', fontWeight: 700 }}>{table.display_name || table.table_number}</span>
                <span style={{ display: 'block', fontSize: '0.72rem', marginTop: 4 }}>{tableStatusLabels[table.status]}</span>
                {table.session?.order_number && (
                    <span style={{ display: 'block', fontSize: '0.68rem', marginTop: 4 }}>{table.session.order_number}</span>
                )}
            </button>
        );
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
                        <span className="order-type-btn__text">{t(`pos.orderType.${type}`)}</span>
                    </button>
                ))}
            </div>

            {orderType === 'DINE_IN' && (
                <div className="table-selector-section" style={{ marginTop: '1.25rem' }}>
                    <label className="table-selector-section__label" style={{ display: 'block', fontSize: '0.875rem', fontWeight: 600, color: 'var(--text-secondary)', marginBottom: '0.75rem' }}>
                        {t('pos.tables.label', 'اختيار الطاولة')}
                    </label>

                    {boardError && (
                        <div style={{ color: 'var(--color-warning)', fontSize: '0.78rem', marginBottom: '0.75rem' }}>
                            {boardError}
                        </div>
                    )}

                    {managedTables.length > 0 ? (
                        <>
                            {boardAreas.map(area => area.tables.length > 0 && (
                                <div key={area.id} style={{ marginBottom: '0.75rem' }}>
                                    <div style={{ fontSize: '0.78rem', fontWeight: 700, marginBottom: '0.4rem', color: 'var(--text-secondary)' }}>{area.name}</div>
                                    <div className="table-selector-grid" style={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: '0.5rem' }}>
                                        {area.tables.map(renderManagedTableButton)}
                                    </div>
                                </div>
                            ))}
                            {unassignedTables.length > 0 && (
                                <div style={{ marginBottom: '0.75rem' }}>
                                    <div style={{ fontSize: '0.78rem', fontWeight: 700, marginBottom: '0.4rem', color: 'var(--text-secondary)' }}>بدون منطقة</div>
                                    <div className="table-selector-grid" style={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: '0.5rem' }}>
                                        {unassignedTables.map(renderManagedTableButton)}
                                    </div>
                                </div>
                            )}
                        </>
                    ) : (
                        <div className="table-selector-grid" style={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: '0.5rem', marginBottom: '0.75rem' }}>
                            {defaultTables.map((tableNum) => (
                                <button
                                    key={tableNum}
                                    type="button"
                                    className={`table-btn ${activeTable === tableNum ? 'active' : ''}`}
                                    onClick={() => setTable(tableNum)}
                                    style={{
                                        padding: '0.5rem',
                                        borderRadius: 'var(--radius-md)',
                                        border: activeTable === tableNum ? '2px solid var(--color-primary)' : '1px solid var(--border-default)',
                                        background: activeTable === tableNum ? 'var(--color-primary-bg)' : 'var(--bg-secondary)'
                                    }}
                                >
                                    {tableNum}
                                </button>
                            ))}
                        </div>
                    )}

                    <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center' }}>
                        <input
                            type="text"
                            placeholder={t('pos.tables.customPlaceholder', 'رقم طاولة يدوي')}
                            value={(!defaultTables.includes(activeTable || '') && !managedTables.some(table => table.id === activeTableId || table.table_number === activeTable)) ? (activeTable || '') : ''}
                            onChange={(event) => setTable(event.target.value || null)}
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
                            <Button variant="ghost" size="sm" onClick={() => setTable(null)} style={{ height: '2.2rem' }}>
                                {t('common.clear', 'مسح')}
                            </Button>
                        )}
                    </div>
                </div>
            )}

            {orderType === 'DELIVERY' && (
                <div className="payment-mode-selector">
                    <label className="payment-mode-selector__label">{t('pos.paymentMode.label')}</label>
                    <div className="payment-mode-selector__options">
                        <button type="button" className={`payment-mode-btn ${paymentMode === 'PAY_NOW' ? 'active' : ''}`} onClick={() => setPaymentMode('PAY_NOW')}>
                            {t('pos.paymentMode.PAY_NOW')}
                        </button>
                        <button type="button" className={`payment-mode-btn ${paymentMode === 'PAY_LATER' ? 'active' : ''}`} onClick={() => setPaymentMode('PAY_LATER')}>
                            {t('pos.paymentMode.PAY_LATER')}
                        </button>
                    </div>
                </div>
            )}

            {orderType === 'PHONE_PICKUP' && (
                <div className="phone-pickup-panel">
                    <div className="phone-pickup-panel__notice">
                        {t('pos.phonePickup.pendingNotice', 'سيُحفظ الطلب ضمن الطلبات المعلقة ويُحصّل عند حضور الزبون.')}
                    </div>
                    <label>
                        <span>{t('pos.phonePickup.customerName', 'اسم الزبون')}</span>
                        <input
                            type="text"
                            value={pickupInfo.customerName || ''}
                            onChange={(event) => setPickupInfo({ customerName: event.target.value })}
                            placeholder={t('pos.phonePickup.customerNamePlaceholder', 'مثال: أحمد محمد')}
                            autoComplete="name"
                        />
                    </label>
                    <label>
                        <span>{t('pos.phonePickup.customerPhone', 'رقم الهاتف')}</span>
                        <input
                            type="tel"
                            value={pickupInfo.customerPhone || ''}
                            onChange={(event) => setPickupInfo({ customerPhone: event.target.value })}
                            placeholder="09xxxxxxxx"
                            autoComplete="tel"
                            dir="ltr"
                        />
                    </label>
                </div>
            )}
        </div>
    );
};
