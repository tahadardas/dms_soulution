import { createContext, useContext, useEffect, useState, useCallback, useRef, ReactNode } from 'react';
import { useApi } from '../hooks/useApi';
import { useAuth } from './AuthContext';
import { OrderType } from '../types/orders';
import { CreatePOSOrderSchema } from '@dms/shared';
import { withQuery } from '../lib/query';
import { NetworkError } from '../lib/api';
import {
    clearCustomerDerivedContacts,
    contactsFromCustomer,
    type SelectedPOSCustomer
} from '../pages/pos-components/posCustomerState';
import {
    saveOrderOffline,
    saveAddItemsOffline,
    generateClientOrderUuid,
    startSyncScheduler,
    stopSyncScheduler,
    getPendingCount,
    onPendingCountChanged,
    syncPendingOrders
} from '../services/outboxSyncService';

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
    has_recipe?: boolean;
    min_stock_level?: number | null;
    pos_sort_order?: number;
}

export interface CartItem extends Product {
    lineKey: string;
    quantity: number;
    note?: string;
    addons: CartAddon[];
}

export interface ProductAddon {
    id: number;
    name: string;
    description?: string | null;
    price: number;
}

export interface CartAddon extends ProductAddon {
    quantity: number;
}

export const getCartItemUnitPrice = (item: CartItem): number => (
    Number(item.price || 0) + item.addons.reduce(
        (sum, addon) => sum + Number(addon.price || 0) * Number(addon.quantity || 0),
        0
    )
);

export interface POSSubmitOptions {
    printNow?: boolean;
    printTypes?: Array<'RECEIPT' | 'KOT'>;
    receiptIntent?: 'NONE' | 'PRINT' | 'DEFAULT';
    kitchenIntent?: 'NONE' | 'PRINT' | 'DEFAULT';
}

export interface POSSession {
    id: string;
    status: 'OPEN' | 'CLOSED';
}

export interface POSStationConflict {
    userName?: string;
    startedAt?: string;
    manageable: boolean;
}

interface POSContextType {
    session: POSSession | null;
    stationConflict: POSStationConflict | null;
    cart: CartItem[];
    activeTable: string | null;
    activeTableId: number | null;
    notes: string[];
    orderType: OrderType;
    paymentMode: 'PAY_NOW' | 'PAY_LATER';
    paymentMethod: 'CASH' | 'CARD' | 'TRANSFER' | 'CREDIT';
    customerId: number | null;
    selectedCustomer: SelectedPOSCustomer | null;
    selectCustomer: (customer: SelectedPOSCustomer | null) => void;
    deliveryInfo: {
        customerName?: string;
        customerPhone?: string;
        personName?: string; 
        phone?: string; 
        address?: string; 
        notes?: string;
        courierId?: number;
        courierOneTime?: boolean;
        commissionAmount?: number;
        commissionType?: 'NONE' | 'FIXED_PER_ORDER' | 'PERCENT_OF_ORDER' | 'MANUAL';
    };
    pickupInfo: { customerName?: string; customerPhone?: string };
    addToCart: (product: Product, addons?: CartAddon[]) => void;
    removeFromCart: (lineKey: string) => void;
    updateQuantity: (lineKey: string, delta: number) => void;
    updateItemNote: (lineKey: string, note: string) => void;
    clearCart: () => void;
    addNote: (note: string) => void;
    removeNote: (index: number) => void;
    clearNotes: () => void;
    setTable: (table: string | null, tableId?: number | null) => void;
    setOrderType: (type: OrderType) => void;
    setPaymentMode: (mode: 'PAY_NOW' | 'PAY_LATER') => void;
    setPaymentMethod: (method: 'CASH' | 'CARD' | 'TRANSFER' | 'CREDIT') => void;
    setDeliveryInfo: (info: Partial<POSContextType['deliveryInfo']>) => void;
    setPickupInfo: (info: Partial<POSContextType['pickupInfo']>) => void;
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
    submitOrder: (
        approval?: { managerUsername?: string; managerPassword?: string; discountReason?: string },
        options?: POSSubmitOptions
    ) => Promise<any>;
    lastOrder: { orderId: string; orderNumber: string; totalAmount: number } | null;
    isOnline: boolean;
    pendingSyncCount: number;
    retryFailedSync: () => Promise<void>;
    applicableDiscounts: { rules: any[]; coupons: any[] } | null;
    bestDiscount: any | null;
    clearCustomerDiscount: () => void;
    selectCustomerDiscount: (item: any, type: 'RULE' | 'COUPON') => void;
}

const POSContext = createContext<POSContextType | undefined>(undefined);

export const POSProvider = ({ children }: { children: ReactNode }) => {
    const [session, setSession] = useState<POSSession | null>(null);
    const [stationConflict, setStationConflict] = useState<POSStationConflict | null>(null);
    const [cart, setCart] = useState<CartItem[]>([]);
    const [activeTable, setActiveTable] = useState<string | null>(null);
    const [activeTableId, setActiveTableId] = useState<number | null>(null);
    const [notes, setNotes] = useState<string[]>([]);
    const [orderType, setOrderType] = useState<OrderType>('TAKEAWAY');
    const [paymentMode, setPaymentMode] = useState<'PAY_NOW' | 'PAY_LATER'>('PAY_NOW');
    const [paymentMethod, setPaymentMethod] = useState<'CASH' | 'CARD' | 'TRANSFER' | 'CREDIT'>('CASH');
    const [customerId, setCustomerId] = useState<number | null>(null);
    const [selectedCustomer, setSelectedCustomer] = useState<SelectedPOSCustomer | null>(null);
    const selectedCustomerRef = useRef<SelectedPOSCustomer | null>(null);
    const [deliveryInfo, setDeliveryInfoState] = useState<POSContextType['deliveryInfo']>({});
    const [pickupInfo, setPickupInfoState] = useState<POSContextType['pickupInfo']>({});
    const [discount, setDiscountState] = useState<{ amount: number; type: 'PERCENTAGE' | 'FIXED' }>({ amount: 0, type: 'PERCENTAGE' });
    const [couponCode, setCouponCode] = useState('');
    const [serviceCharge, setServiceCharge] = useState<number>(0);
    const [tipsAmount, setTipsAmount] = useState<number>(0);
    const [lastOrder, setLastOrder] = useState<POSContextType['lastOrder']>(null);
    const [posSettings, setPosSettings] = useState<{ tablesEnabled?: boolean; restaurantMode?: 'COUNTER' | 'TABLE_SERVICE'; defaultDineInPaymentMode?: 'PAY_NOW' | 'PAY_LATER' }>({});
    const [stationId, setStationId] = useState(() => {
        let sid = localStorage.getItem('pos_station_id');
        if (!sid) {
            sid = Math.random().toString(36).substring(2, 15);
            localStorage.setItem('pos_station_id', sid);
        }
        return sid;
    });
    const api = useApi();
    const { user } = useAuth();
    // The desktop application talks to an API on 127.0.0.1. navigator.onLine
    // describes internet/LAN connectivity and can therefore be false while the
    // local POS server is healthy. Treat the API request itself as the source
    // of truth instead.
    const [isOnline, setIsOnline] = useState(true);
    const [pendingSyncCount, setPendingSyncCount] = useState(0);
    const autoAppliedRef = useRef<{ customerId: number | null; type: 'RULE' | 'COUPON'; id: number; code?: string } | null>(null);
    const discountRef = useRef(discount);
    const couponRef = useRef(couponCode);
    useEffect(() => { discountRef.current = discount; }, [discount]);
    useEffect(() => { couponRef.current = couponCode; }, [couponCode]);
    const [applicableDiscounts, setApplicableDiscounts] = useState<{ rules: any[]; coupons: any[] } | null>(null);
    const [bestDiscount, setBestDiscount] = useState<any | null>(null);
    const autoApplyDisabledRef = useRef(false);
    const prevCustomerIdRef = useRef<number | null>(null);

    const selectCustomer = useCallback((customer: SelectedPOSCustomer | null) => {
        const previousCustomer = selectedCustomerRef.current;
        if (!customer && previousCustomer) {
            setDeliveryInfoState(previous => clearCustomerDerivedContacts(previous, previousCustomer));
            setPickupInfoState(previous => {
                const cleared = clearCustomerDerivedContacts(previous, previousCustomer);
                return { customerName: cleared.customerName, customerPhone: cleared.customerPhone };
            });
        }
        selectedCustomerRef.current = customer;
        setSelectedCustomer(customer);
        setCustomerId(customer?.id ?? null);
        if (customer) {
            const contacts = contactsFromCustomer(customer);
            setDeliveryInfoState(previous => ({ ...previous, ...contacts }));
            setPickupInfoState(previous => ({
                ...previous,
                customerName: contacts.customerName,
                customerPhone: contacts.customerPhone
            }));
        }
    }, []);

    useEffect(() => {
        let mounted = true;
        window.electronAPI?.getDeviceInfo?.()
            .then(info => {
                if (!mounted || !info?.deviceKey) return;
                localStorage.setItem('pos_station_id', info.deviceKey);
                setStationId(info.deviceKey);
            })
            .catch(() => undefined);
        return () => {
            mounted = false;
        };
    }, []);

    useEffect(() => {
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
            stopSyncScheduler();
            unsub();
        };
    }, []);

    useEffect(() => {
        if (!user || user.mustChangePassword) return;
        // The provider is mounted before login, so retry immediately once an
        // authenticated token exists instead of waiting for the 30s timer.
        void syncPendingOrders();
    }, [user]);

    const retryFailedSync = useCallback(async () => {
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
        api<any>(withQuery('/pos/sessions/station-status', { stationId }))
            .then((data) => {
                if (!mounted) return;
                if (data?.state === 'OWN_SESSION' && data.session?.id) {
                    setSession({ id: data.session.id, status: 'OPEN' });
                    setStationConflict(null);
                } else if (data?.state === 'OCCUPIED_BY_OTHER') {
                    setSession(null);
                    setStationConflict({
                        userName: data.occupiedBy?.userName,
                        startedAt: data.occupiedBy?.startedAt,
                        manageable: Boolean(data.manageable)
                    });
                } else {
                    setStationConflict(null);
                }
            })
            .catch(() => {
                // ignore for now
            });
        return () => {
            mounted = false;
        };
    }, [api, stationId, user]);

    // Auto-apply customer-specific discount when customer or cart changes
    useEffect(() => {
        // Track customer change to reset auto-apply disabled flag
        if (prevCustomerIdRef.current !== customerId) {
            prevCustomerIdRef.current = customerId;
            if (customerId) autoApplyDisabledRef.current = false;
        }

        if (!customerId) {
            setApplicableDiscounts(null);
            setBestDiscount(null);
            if (autoAppliedRef.current) {
                const wasCoupon = autoAppliedRef.current.type === 'COUPON';
                const wasRule = autoAppliedRef.current.type === 'RULE';
                if (wasCoupon && couponRef.current === autoAppliedRef.current.code) {
                    setCouponCode('');
                }
                if (wasRule && discountRef.current.amount !== 0) {
                    setDiscountState({ amount: 0, type: 'PERCENTAGE' });
                }
                autoAppliedRef.current = null;
            }
            return;
        }

        const subtotal = cart.reduce((sum, item) => sum + getCartItemUnitPrice(item) * item.quantity, 0);
        if (subtotal <= 0) {
            // Still fetch applicable for display even with 0 subtotal (for min amount 0 rules)
        }

        let cancelled = false;
        const timer = setTimeout(async () => {
            try {
                const data = await api<any>(withQuery('/pos/discounts/applicable', { customerId, subtotal }));
                if (cancelled) return;
                const applicable = { rules: data?.rules || [], coupons: data?.coupons || [] };
                setApplicableDiscounts(applicable);

                const candidates: any[] = [];
                for (const r of applicable.rules) candidates.push({ type: 'RULE', id: r.id, name: r.name, amount: r.computedAmount, ruleType: r.type, ruleValue: Number(r.value), requiresManagerApproval: Number(r.requires_manager_approval) === 1 });
                for (const c of applicable.coupons) candidates.push({ type: 'COUPON', id: c.id, code: c.code, name: c.rule_name || c.code, amount: c.computedAmount, ruleType: c.rule_type, ruleValue: Number(c.rule_value), requiresManagerApproval: Number(c.requires_manager_approval) === 1 });
                candidates.sort((a, b) => b.amount - a.amount);
                const best = candidates[0] || null;
                setBestDiscount(best);
                if (!best) {
                    if (autoAppliedRef.current) {
                        if (autoAppliedRef.current.type === 'COUPON' && couponRef.current === autoAppliedRef.current.code) setCouponCode('');
                        if (autoAppliedRef.current.type === 'RULE') setDiscountState({ amount: 0, type: 'PERCENTAGE' });
                        autoAppliedRef.current = null;
                    }
                    return;
                }

                if (autoApplyDisabledRef.current) return;

                const currentCoupon = couponRef.current;
                const currentDiscount = discountRef.current;

                if (best.type === 'COUPON' && (best as any).code) {
                    if (currentCoupon !== (best as any).code || discountRef.current.amount !== (best.ruleType === 'PERCENTAGE' ? best.ruleValue : best.amount)) {
                        setCouponCode((best as any).code);
                        if (best.ruleType === 'PERCENTAGE') {
                            setDiscountState({ amount: best.ruleValue, type: 'PERCENTAGE' });
                        } else {
                            setDiscountState({ amount: best.amount, type: 'FIXED' });
                        }
                        autoAppliedRef.current = { customerId, type: 'COUPON', id: best.id, code: (best as any).code };
                    }
                } else if (best.type === 'RULE') {
                    const ruleType = (best as any).ruleType || 'PERCENTAGE';
                    const ruleValue = (best as any).ruleValue ?? best.amount;
                    if (autoAppliedRef.current?.type !== 'RULE' || autoAppliedRef.current.id !== best.id || currentDiscount.amount !== ruleValue || currentDiscount.type !== ruleType) {
                        setCouponCode('');
                        setDiscountState({ amount: ruleValue, type: ruleType as any });
                        autoAppliedRef.current = { customerId, type: 'RULE', id: best.id };
                    }
                }
            } catch {
                if (!cancelled) {
                    setApplicableDiscounts(null);
                    setBestDiscount(null);
                }
            }
        }, 400);

        return () => {
            cancelled = true;
            clearTimeout(timer);
        };
    }, [customerId, cart, api]);

    const addToCart = (product: Product, addons: CartAddon[] = []) => {
        const addonSignature = addons
            .filter(addon => addon.quantity > 0)
            .map(addon => `${addon.id}:${addon.quantity}`)
            .sort()
            .join('|');
        const lineKey = `${product.id}::${addonSignature || 'base'}`;
        setCart((prev: CartItem[]) => {
            const existing = prev.find((i: CartItem) => i.lineKey === lineKey);
            if (existing) {
                return prev.map((i: CartItem) => i.lineKey === lineKey ? { ...i, quantity: i.quantity + 1 } : i);
            }
            return [...prev, {
                ...product,
                lineKey,
                quantity: 1,
                addons: addons.filter(addon => addon.quantity > 0)
            }];
        });
    };

    const removeFromCart = (lineKey: string) => {
        setCart((prev: CartItem[]) => prev.filter((i: CartItem) => i.lineKey !== lineKey));
    };

    const clearCart = () => setCart([]);

    const updateQuantity = (lineKey: string, delta: number) => {
        setCart((prev: CartItem[]) => {
            return prev
                .map((i: CartItem) => i.lineKey === lineKey ? { ...i, quantity: Math.max(0, i.quantity + delta) } : i)
                .filter((i: CartItem) => i.quantity > 0);
        });
    };

    const updateItemNote = (lineKey: string, note: string) => {
        setCart((prev: CartItem[]) =>
            prev.map((i: CartItem) =>
                i.lineKey === lineKey ? { ...i, note: note || undefined } : i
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
                setStationConflict(null);
            }
        } catch (err: any) {
            // The API now answers with a code (the free-text message is not exposed).
            if (err?.code === 'SESSION_ALREADY_OPEN' || String(err?.message || '').includes('open session')) {
                const status = await api<any>(withQuery('/pos/sessions/station-status', { stationId }));
                if (status?.state === 'OWN_SESSION' && status.session?.id) {
                    setSession({ id: status.session.id, status: 'OPEN' });
                    setStationConflict(null);
                    return;
                }
                if (status?.state === 'OCCUPIED_BY_OTHER') {
                    setStationConflict({
                        userName: status.occupiedBy?.userName,
                        startedAt: status.occupiedBy?.startedAt,
                        manageable: Boolean(status.manageable)
                    });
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
    } = {}): Promise<any> => {
        if (!session) return Promise.resolve(undefined);
        const result = await api<any>('/pos/sessions/close', {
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
        return result;
    };

    const resetOrderState = () => {
        clearCart();
        setTable(null);
        clearNotes();
        setOrderType('TAKEAWAY');
        setPaymentMode('PAY_NOW');
        setPaymentMethod('CASH');
        setCustomerId(null);
        selectedCustomerRef.current = null;
        setSelectedCustomer(null);
        setDeliveryInfoState({});
        setPickupInfoState({});
        setDiscountState({ amount: 0, type: 'PERCENTAGE' });
        setCouponCode('');
        setServiceCharge(0);
        setTipsAmount(0);
        setApplicableDiscounts(null);
        setBestDiscount(null);
        autoAppliedRef.current = null;
        autoApplyDisabledRef.current = false;
        prevCustomerIdRef.current = null;
    };

    const setDiscount = (amount: number, type: 'PERCENTAGE' | 'FIXED' = 'PERCENTAGE') => {
        autoApplyDisabledRef.current = true;
        autoAppliedRef.current = null;
        setCouponCode('');
        setDiscountState({ amount, type });
    };

    const clearCustomerDiscount = () => {
        autoApplyDisabledRef.current = true;
        setDiscountState({ amount: 0, type: 'PERCENTAGE' });
        setCouponCode('');
        autoAppliedRef.current = null;
        setBestDiscount(null);
    };

    const selectCustomerDiscount = (item: any, type: 'RULE' | 'COUPON') => {
        autoApplyDisabledRef.current = false;
        if (type === 'RULE') {
            setCouponCode('');
            setDiscountState({ amount: Number(item.value), type: item.type as any });
            autoAppliedRef.current = { customerId, type: 'RULE', id: item.id };
        } else {
            setCouponCode(item.code);
            if (item.rule_type === 'PERCENTAGE') {
                setDiscountState({ amount: Number(item.rule_value), type: 'PERCENTAGE' });
            } else {
                setDiscountState({ amount: Number(item.computedAmount || item.rule_value), type: 'FIXED' });
            }
            autoAppliedRef.current = { customerId, type: 'COUPON', id: item.id, code: item.code };
        }
    };

    const queueOfflineOrder = async (orderData: Record<string, unknown>, clientOrderUuid: string) => {
        await saveOrderOffline(orderData, clientOrderUuid);
        setLastOrder({
            orderId: `offline-${clientOrderUuid}`,
            orderNumber: `OFFLINE-${clientOrderUuid.slice(0, 8)}`,
            totalAmount: 0
        });
        resetOrderState();
        return { offline: true as const, clientOrderUuid };
    };

    // Known open checks per table (orderId) so later additions join the same
    // account instead of opening a second one, including while offline.
    const openCheckCacheRef = useRef<Map<number, string>>(new Map());

    const submitAddItems = async (
        orderId: string,
        _approval?: { managerUsername?: string; managerPassword?: string; discountReason?: string },
        options?: POSSubmitOptions
    ) => {
        const clientOperationUuid = generateClientOrderUuid();
        const payload = {
            items: cart.map(i => ({
                productId: i.id,
                quantity: i.quantity,
                note: i.note,
                addons: i.addons.map(addon => ({ addonId: addon.id, quantity: addon.quantity }))
            })),
            clientOperationUuid
        };
        try {
            const data = await api<any>(`/pos/orders/${orderId}/add-items`, {
                method: 'POST',
                body: JSON.stringify(payload)
            });
            setIsOnline(true);
            setLastOrder({
                orderId: data.orderId,
                orderNumber: data.orderNumber,
                totalAmount: data.totalAmount
            });
            if (options?.kitchenIntent === 'PRINT' || options?.receiptIntent === 'PRINT') {
                const printTypes: Array<'RECEIPT' | 'KOT'> = [];
                if (options?.receiptIntent === 'PRINT') printTypes.push('RECEIPT');
                if (options?.kitchenIntent === 'PRINT') printTypes.push('KOT');
                await api<any>(`/pos/orders/${orderId}/print`, {
                    method: 'POST',
                    body: JSON.stringify({
                        types: printTypes,
                        onlyLineIds: data.addedLineIds,
                        workstationKey: stationId
                    })
                }).catch(() => undefined);
            }
            clearCart();
            clearNotes();
            return data;
        } catch (err) {
            const isNetworkError = err instanceof NetworkError
                || (err && typeof err === 'object' && 'name' in err && (err as any).name === 'NetworkError');
            if (isNetworkError) {
                setIsOnline(false);
                await saveAddItemsOffline(orderId, payload as Record<string, unknown>, clientOperationUuid);
                setLastOrder({ orderId, orderNumber: orderId.slice(0, 8), totalAmount: 0 });
                clearCart();
                clearNotes();
                return { offline: true as const, orderId, clientOperationUuid };
            }
            throw err;
        }
    };

    const submitOrder = async (
        approval?: { managerUsername?: string; managerPassword?: string; discountReason?: string },
        options?: POSSubmitOptions
    ) => {
        if (!session || cart.length === 0) return;
        if (orderType === 'DINE_IN' && posSettings.tablesEnabled !== false && !activeTableId && !activeTable?.trim()) {
            throw new Error('اختيار الطاولة مطلوب لطلبات الصالة.');
        }

        // Dine-in on a table with an open unpaid check joins that account;
        // it must never open a second one by accident.
        if (orderType === 'DINE_IN' && activeTableId) {
            try {
                const check = await api<{ order?: { id: string } | null }>(`/restaurant/tables/${activeTableId}/open-check`);
                if (check?.order?.id) {
                    openCheckCacheRef.current.set(activeTableId, check.order.id);
                    return submitAddItems(check.order.id, approval, options);
                }
                openCheckCacheRef.current.delete(activeTableId);
            } catch (err) {
                const isNetworkError = err instanceof NetworkError
                    || (err && typeof err === 'object' && 'name' in err && (err as any).name === 'NetworkError');
                if (isNetworkError) {
                    const cachedOrderId = openCheckCacheRef.current.get(activeTableId);
                    if (cachedOrderId) {
                        return submitAddItems(cachedOrderId, approval, options);
                    }
                }
                throw err;
            }
        }

        const clientOrderUuid = generateClientOrderUuid();
        const clientSubmittedAt = new Date().toISOString();

        const orderData = {
            sessionId: session.id,
            items: cart.map(i => ({
                productId: i.id,
                quantity: i.quantity,
                note: i.note,
                addons: i.addons.map(addon => ({ addonId: addon.id, quantity: addon.quantity }))
            })),
            tableId: activeTableId || undefined,
            tableNumber: activeTable,
            notes,
            orderType,
            paymentMode,
            paymentMethod,
            customerName: orderType === 'DELIVERY'
                ? deliveryInfo.customerName
                : orderType === 'PHONE_PICKUP'
                    ? pickupInfo.customerName
                    : selectedCustomer?.name,
            customerPhone: orderType === 'DELIVERY'
                ? deliveryInfo.customerPhone
                : orderType === 'PHONE_PICKUP'
                    ? pickupInfo.customerPhone
                    : selectedCustomer?.phone || undefined,
            deliveryPersonName: deliveryInfo.personName,
            deliveryPhone: deliveryInfo.customerPhone,
            deliveryAddress: deliveryInfo.address,
            deliveryNotes: deliveryInfo.notes,
            deliveryCourierId: deliveryInfo.courierId,
            deliveryCourierOneTime: deliveryInfo.courierOneTime,
            deliveryCommissionAmount: deliveryInfo.commissionAmount,
            deliveryCommissionType: deliveryInfo.commissionType,
            discountAmount: discount.amount,
            discountType: discount.type,
            discountRuleId: autoAppliedRef.current?.type === 'RULE' ? autoAppliedRef.current.id : undefined,
            couponCode: couponCode.trim() || undefined,
            serviceCharge,
            tipsAmount,
            customerId,
            clientOrderUuid,
            clientSubmittedAt,
            // Independent print intent per paper type. The legacy printNow/printTypes
            // pair is still forwarded for backward compatibility but the server no
            // longer uses it as a global lock across both printers.
            managerUsername: approval?.managerUsername,
            managerPassword: approval?.managerPassword,
            discountReason: approval?.discountReason,
            printNow: options?.printNow,
            printTypes: options?.printTypes,
            receiptIntent: options?.receiptIntent,
            kitchenIntent: options?.kitchenIntent
        };

        const validation = CreatePOSOrderSchema.safeParse(orderData);
        if (!validation.success) {
            console.error('POS Validation failed:', validation.error.format());
            throw new Error(validation.error.issues[0].message);
        }

        try {
            const data = await api<any>('/pos/orders', {
                method: 'POST',
                body: JSON.stringify(validation.data)
            });

            setIsOnline(true);

            if (data?.orderId) {
                setLastOrder({
                    orderId: data.orderId,
                    orderNumber: data.orderNumber,
                    totalAmount: data.totalAmount
                });
                if (orderType === 'DINE_IN' && activeTableId) {
                    openCheckCacheRef.current.set(activeTableId, data.orderId);
                }
                resetOrderState();
            }
            return data;
        } catch (err) {
            const isNetworkError = err instanceof NetworkError
                || (err && typeof err === 'object' && 'name' in err && (err as any).name === 'NetworkError');
            if (isNetworkError) {
                setIsOnline(false);
                return queueOfflineOrder(validation.data as Record<string, unknown>, clientOrderUuid);
            }
            console.error('Order submission failed:', err);
            throw err;
        }
    };

    return (
        <POSContext.Provider value={{
            session,
            stationConflict,
            cart,
            activeTable,
            activeTableId,
            notes,
            orderType,
            paymentMode,
            paymentMethod,
            deliveryInfo,
            pickupInfo,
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
            setPickupInfo: (info) => setPickupInfoState(prev => ({ ...prev, ...info })),
            setDiscount,
            discount,
            couponCode,
            setCouponCode,
            serviceCharge,
            setServiceCharge,
            tipsAmount,
            setTipsAmount,
            customerId,
            selectedCustomer,
            selectCustomer,
            openSession,
            closeSession,
            submitOrder,
            lastOrder,
            isOnline,
            pendingSyncCount,
            retryFailedSync,
            applicableDiscounts,
            bestDiscount,
            clearCustomerDiscount,
            selectCustomerDiscount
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
