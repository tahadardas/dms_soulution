import { createContext, useContext, useEffect, useState, useCallback, ReactNode } from 'react';
import { useApi } from '../hooks/useApi';
import { useAuth } from './AuthContext';
import { OrderType } from '../types/orders';
import { CreatePOSOrderSchema } from '@dms/shared';
import { withQuery } from '../lib/query';
import { saveOrderOffline, generateClientOrderUuid, startSyncScheduler, stopSyncScheduler, getPendingCount, onPendingCountChanged } from '../services/outboxSyncService';

export interface Product {
    id: number;
    name: string;
    price: number;
    sku: string;
    description?: string | null;
    stock_quantity?: number | null;
    stock_status?: 'IN_STOCK' | 'LOW_STOCK' | 'OUT_OF_STOCK';
    min_stock_warning?: boolean;
    category_id?: number | null;
    category_name?: string | null;
    image_url?: string | null;
    type?: string;
    min_stock_level?: number | null;
}

export interface CartItem extends Product {
    quantity: number;
    note?: string;
}

export interface POSSession {
    id: string;
    status: 'OPEN' | 'CLOSED';
}

interface POSContextType {
    session: POSSession | null;
    cart: CartItem[];
    activeTable: string | null;
    activeTableId: number | null;
    notes: string[];
    orderType: OrderType;
    paymentMode: 'PAY_NOW' | 'PAY_LATER';
    paymentMethod: 'CASH' | 'CARD' | 'TRANSFER' | 'CREDIT';
    customerId: number | null;
    setCustomerId: (id: number | null) => void;
    deliveryInfo: { 
        personName?: string; 
        phone?: string; 
        address?: string; 
        notes?: string;
        courierId?: number;
        courierOneTime?: boolean;
        commissionAmount?: number;
        commissionType?: 'NONE' | 'FIXED_PER_ORDER' | 'PERCENT_OF_ORDER' | 'MANUAL';
    };
    addToCart: (product: Product) => void;
    removeFromCart: (productId: number) => void;
    updateQuantity: (productId: number, delta: number) => void;
    updateItemNote: (productId: number, note: string) => void;
    clearCart: () => void;
    addNote: (note: string) => void;
    removeNote: (index: number) => void;
    clearNotes: () => void;
    setTable: (table: string | null, tableId?: number | null) => void;
    setOrderType: (type: OrderType) => void;
    setPaymentMode: (mode: 'PAY_NOW' | 'PAY_LATER') => void;
    setPaymentMethod: (method: 'CASH' | 'CARD' | 'TRANSFER' | 'CREDIT') => void;
    setDeliveryInfo: (info: Partial<POSContextType['deliveryInfo']>) => void;
    setDiscount: (amount: number, type?: 'PERCENTAGE' | 'FIXED') => void;
    discount: { amount: number; type: 'PERCENTAGE' | 'FIXED' };
    couponCode: string;
    setCouponCode: (code: string) => void;
    serviceCharge: number;
    setServiceCharge: (amount: number) => void;
    tipsAmount: number;
    setTipsAmount: (amount: number) => void;
    openSession: (openingCash: number) => Promise<void>;
    closeSession: (closingCash: number, options?: {
        notes?: string;
        reason?: string;
        managerUsername?: string;
        managerPassword?: string;
    }) => Promise<void>;
    submitOrder: () => Promise<any>;
    lastOrder: { orderId: string; orderNumber: string; totalAmount: number } | null;
    isOnline: boolean;
    pendingSyncCount: number;
    retryFailedSync: () => Promise<void>;
}

const POSContext = createContext<POSContextType | undefined>(undefined);

export const POSProvider = ({ children }: { children: ReactNode }) => {
    const [session, setSession] = useState<POSSession | null>(null);
    const [cart, setCart] = useState<CartItem[]>([]);
    const [activeTable, setActiveTable] = useState<string | null>(null);
    const [activeTableId, setActiveTableId] = useState<number | null>(null);
    const [notes, setNotes] = useState<string[]>([]);
    const [orderType, setOrderType] = useState<OrderType>('DINE_IN');
    const [paymentMode, setPaymentMode] = useState<'PAY_NOW' | 'PAY_LATER'>('PAY_NOW');
    const [paymentMethod, setPaymentMethod] = useState<'CASH' | 'CARD' | 'TRANSFER' | 'CREDIT'>('CASH');
    const [customerId, setCustomerId] = useState<number | null>(null);
    const [deliveryInfo, setDeliveryInfoState] = useState<POSContextType['deliveryInfo']>({});
    const [discount, setDiscountState] = useState<{ amount: number; type: 'PERCENTAGE' | 'FIXED' }>({ amount: 0, type: 'PERCENTAGE' });
    const [couponCode, setCouponCode] = useState('');
    const [serviceCharge, setServiceCharge] = useState<number>(0);
    const [tipsAmount, setTipsAmount] = useState<number>(0);
    const [lastOrder, setLastOrder] = useState<POSContextType['lastOrder']>(null);
    const [posSettings, setPosSettings] = useState<{ tablesEnabled?: boolean }>({});
    const [stationId] = useState(() => {
        let sid = localStorage.getItem('pos_station_id');
        if (!sid) {
            sid = Math.random().toString(36).substring(2, 15);
            localStorage.setItem('pos_station_id', sid);
        }
        return sid;
    });
    const api = useApi();
    const { user } = useAuth();
    const [isOnline, setIsOnline] = useState(navigator.onLine);
    const [pendingSyncCount, setPendingSyncCount] = useState(0);

    useEffect(() => {
        const handleOnline = () => setIsOnline(true);
        const handleOffline = () => setIsOnline(false);
        window.addEventListener('online', handleOnline);
        window.addEventListener('offline', handleOffline);
        startSyncScheduler();
        getPendingCount().then(setPendingSyncCount);
        const unsub = onPendingCountChanged((count) => {
            setPendingSyncCount(count);
            if (count > 0) {
                localStorage.setItem('dms_pending_sync', String(count));
            } else {
                localStorage.removeItem('dms_pending_sync');
            }
        });
        const stored = localStorage.getItem('dms_pending_sync');
        if (stored) setPendingSyncCount(Number(stored));
        return () => {
            window.removeEventListener('online', handleOnline);
            window.removeEventListener('offline', handleOffline);
            stopSyncScheduler();
            unsub();
        };
    }, []);

    const retryFailedSync = useCallback(async () => {
        const { syncPendingOrders } = await import('../services/outboxSyncService');
        await syncPendingOrders();
    }, []);

    useEffect(() => {
        let mounted = true;
        if (!user || user.mustChangePassword) return;
        api<{ tablesEnabled?: boolean }>('/settings/pos')
            .then((data) => {
                if (mounted && data) setPosSettings(data);
            })
            .catch(() => {
                if (mounted) setPosSettings({});
            });
        return () => {
            mounted = false;
        };
    }, [api, user]);

    useEffect(() => {
        let mounted = true;
        if (!user || user.mustChangePassword) {
            setSession(null);
            return;
        }
        api<{ id: string; status: POSSession['status'] } | null>(withQuery('/pos/sessions/active', { stationId }))
            .then((data) => {
                if (mounted && data?.id) {
                    setSession({ id: data.id, status: data.status || 'OPEN' });
                }
            })
            .catch(() => {
                // ignore for now
            });
        return () => {
            mounted = false;
        };
    }, [api, user]);

    const addToCart = (product: Product) => {
        setCart((prev: CartItem[]) => {
            const existing = prev.find((i: CartItem) => i.id === product.id);
            if (existing) {
                return prev.map((i: CartItem) => i.id === product.id ? { ...i, quantity: i.quantity + 1 } : i);
            }
            return [...prev, { ...product, quantity: 1 }];
        });
    };

    const removeFromCart = (productId: number) => {
        setCart((prev: CartItem[]) => prev.filter((i: CartItem) => i.id !== productId));
    };

    const clearCart = () => setCart([]);

    const updateQuantity = (productId: number, delta: number) => {
        setCart((prev: CartItem[]) => {
            return prev
                .map((i: CartItem) => i.id === productId ? { ...i, quantity: Math.max(0, i.quantity + delta) } : i)
                .filter((i: CartItem) => i.quantity > 0);
        });
    };

    const updateItemNote = (productId: number, note: string) => {
        setCart((prev: CartItem[]) =>
            prev.map((i: CartItem) =>
                i.id === productId ? { ...i, note: note || undefined } : i
            )
        );
    };

    const setTable = (table: string | null, tableId: number | null = null) => {
        setActiveTable(table);
        setActiveTableId(table ? tableId : null);
    };

    const clearNotes = () => setNotes([]);

    const openSession = async (openingCash: number) => {
        try {
            const data = await api<{ id: string; status: POSSession['status'] }>('/pos/sessions/open', {
                method: 'POST',
                body: JSON.stringify({
                    openingCash,
                    branchId: user?.branch_id || 1,
                    stationId
                })
            });
            if (data?.id) {
                setSession({ id: data.id, status: 'OPEN' });
            }
        } catch (err: any) {
            if (String(err?.message || '').includes('open session')) {
                const active = await api<{ id: string; status: POSSession['status'] } | null>(withQuery('/pos/sessions/active', { stationId }));
                if (active?.id) {
                    setSession({ id: active.id, status: active.status || 'OPEN' });
                    return;
                }
            }
            throw err;
        }
    };

    const closeSession = async (closingCash: number, options: {
        notes?: string;
        reason?: string;
        managerUsername?: string;
        managerPassword?: string;
    } = {}) => {
        if (!session) return;
        await api('/pos/sessions/close', {
            method: 'POST',
            body: JSON.stringify({
                sessionId: session.id,
                closingCash,
                notes: options.notes,
                reason: options.reason,
                managerUsername: options.managerUsername,
                managerPassword: options.managerPassword
            })
        });
        setSession(null);
        clearCart();
        clearNotes();
    };

    const resetOrderState = () => {
        clearCart();
        setTable(null);
        clearNotes();
        setOrderType('DINE_IN');
        setPaymentMode('PAY_NOW');
        setPaymentMethod('CASH');
        setCustomerId(null);
        setDeliveryInfoState({});
        setDiscountState({ amount: 0, type: 'PERCENTAGE' });
        setCouponCode('');
        setServiceCharge(0);
        setTipsAmount(0);
    };

    const setDiscount = (amount: number, type: 'PERCENTAGE' | 'FIXED' = 'PERCENTAGE') => {
        setDiscountState({ amount, type });
    };

    const submitOrder = async () => {
        if (!session || cart.length === 0) return;
        if (orderType === 'DINE_IN' && posSettings.tablesEnabled !== false && !activeTableId && !activeTable?.trim()) {
            throw new Error('اختيار الطاولة مطلوب لطلبات الصالة.');
        }

        const clientOrderUuid = generateClientOrderUuid();
        const clientSubmittedAt = new Date().toISOString();

        const orderData = {
            sessionId: session.id,
            items: cart.map(i => ({ productId: i.id, quantity: i.quantity, note: i.note })),
            tableId: activeTableId || undefined,
            tableNumber: activeTable,
            notes,
            orderType,
            paymentMode,
            paymentMethod,
            deliveryPersonName: deliveryInfo.personName,
            deliveryPhone: deliveryInfo.phone,
            deliveryAddress: deliveryInfo.address,
            deliveryNotes: deliveryInfo.notes,
            deliveryCourierId: deliveryInfo.courierId,
            deliveryCourierOneTime: deliveryInfo.courierOneTime,
            deliveryCommissionAmount: deliveryInfo.commissionAmount,
            deliveryCommissionType: deliveryInfo.commissionType,
            discountAmount: discount.amount,
            discountType: discount.type,
            couponCode: couponCode.trim() || undefined,
            serviceCharge,
            tipsAmount,
            customerId,
            clientOrderUuid,
            clientSubmittedAt
        };

        const validation = CreatePOSOrderSchema.safeParse(orderData);
        if (!validation.success) {
            console.error('POS Validation failed:', validation.error.format());
            throw new Error(validation.error.issues[0].message);
        }

        if (!isOnline) {
            await saveOrderOffline(validation.data as Record<string, unknown>, clientOrderUuid);
            setLastOrder({
                orderId: `offline-${clientOrderUuid}`,
                orderNumber: `OFFLINE-${clientOrderUuid.slice(0, 8)}`,
                totalAmount: 0
            });
            resetOrderState();
            return { offline: true, clientOrderUuid };
        }

        try {
            const data = await api<any>('/pos/orders', {
                method: 'POST',
                body: JSON.stringify(validation.data)
            });

            if (data?.orderId) {
                setLastOrder({
                    orderId: data.orderId,
                    orderNumber: data.orderNumber,
                    totalAmount: data.totalAmount
                });
                resetOrderState();
            }
            return data;
        } catch (err) {
            const isNetworkError = err && typeof err === 'object' && 'name' in err && (err as any).name === 'NetworkError';
            if (isNetworkError) {
                await saveOrderOffline(validation.data as Record<string, unknown>, clientOrderUuid);
                setLastOrder({
                    orderId: `offline-${clientOrderUuid}`,
                    orderNumber: `OFFLINE-${clientOrderUuid.slice(0, 8)}`,
                    totalAmount: 0
                });
                resetOrderState();
                return { offline: true, clientOrderUuid };
            }
            console.error('Order submission failed:', err);
            throw err;
        }
    };

    return (
        <POSContext.Provider value={{
            session,
            cart,
            activeTable,
            activeTableId,
            notes,
            orderType,
            paymentMode,
            paymentMethod,
            deliveryInfo,
            addToCart,
            removeFromCart,
            updateQuantity,
            updateItemNote,
            clearCart,
            addNote: (note: string) => setNotes(prev => [...prev, note]),
            removeNote: (index: number) => setNotes(prev => prev.filter((_, idx) => idx !== index)),
            clearNotes,
            setTable,
            setOrderType,
            setPaymentMode,
            setPaymentMethod,
            setDeliveryInfo: (info) => setDeliveryInfoState(prev => ({ ...prev, ...info })),
            setDiscount,
            discount,
            couponCode,
            setCouponCode,
            serviceCharge,
            setServiceCharge,
            tipsAmount,
            setTipsAmount,
            customerId,
            setCustomerId,
            openSession,
            closeSession,
            submitOrder,
            lastOrder,
            isOnline,
            pendingSyncCount,
            retryFailedSync
        }}>
            {children}
        </POSContext.Provider>
    );
};

export const usePOS = () => {
    const context = useContext(POSContext);
    if (!context) throw new Error('usePOS must be used within a POSProvider');
    return context;
};
