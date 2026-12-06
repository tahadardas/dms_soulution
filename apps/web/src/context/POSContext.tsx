import { createContext, useContext, useEffect, useMemo, useState, useCallback, useRef, ReactNode } from 'react';
import { useApi } from '../hooks/useApi';
import { useAuth } from './AuthContext';
import { OrderType } from '../types/orders';
import { CreatePOSOrderSchema } from '@dms/shared';
import { withQuery } from '../lib/query';
import { NetworkError } from '../lib/api';
import { generateOperationUuid } from '../lib/operationUuid';
import {
    calculateCartTotals,
    getCartItemUnitPrice as getSharedCartItemUnitPrice,
    type CartTotalsResult
} from '../lib/posPricing';
import {
    clearCustomerDerivedContacts,
    contactsFromCustomer,
    type SelectedPOSCustomer
} from '../pages/pos-components/posCustomerState';
import {
    saveOrderOffline,
    saveAddItemsOffline,
    startSyncScheduler,
    stopSyncScheduler,
    getPendingCount,
    getNeedsAttentionCount,
    onPendingCountChanged,
    onOutboxCountsChanged,
    syncPendingOrders,
    setOutboxRuntimeScopeProvider,
    ensureServerIdentityInfo,
    requireVerifiedServerIdentity,
    resolveActiveApiBaseUrl,
    dispatchOwnedFinancialOperation
} from '../services/outboxSyncService';
import type { OutboxScope } from '../services/outboxStore';
import { resolveCurrencyPolicy, type CurrencyPolicy } from '@dms/shared';
import { closeSharedOutboxDB } from '../services/outboxStore';
import {
    pendingFinancialOperationService,
    getSubmissionRuntimeOwnerId,
    verifyOwnedActiveLease,
    isUncertainSubmissionError,
    isDefinitePreCommitRejection,
    type PendingFinancialOperation
} from '../services/pendingFinancialOperationService';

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

export const getCartItemUnitPrice = getSharedCartItemUnitPrice;

export interface POSSubmitOptions {
    printNow?: boolean;
    printTypes?: Array<'RECEIPT' | 'KOT'>;
    receiptIntent?: 'NONE' | 'PRINT' | 'DEFAULT';
    kitchenIntent?: 'NONE' | 'PRINT' | 'DEFAULT';
    /** Uncommitted text still visible in the order-note input when Send is pressed. */
    pendingOrderNote?: string;
}

export interface POSSession {
    id: string;
    status: 'OPEN' | 'CLOSED';
    branchId: number;
    userId: number;
    stationId: string | null;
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
    cartTotals: CartTotalsResult;
    currencyPolicy?: CurrencyPolicy;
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
    needsAttentionCount: number;
    retryFailedSync: () => Promise<void>;
    applicableDiscounts: { rules: any[]; coupons: any[] } | null;
    bestDiscount: any | null;
    clearCustomerDiscount: () => void;
    selectCustomerDiscount: (item: any, type: 'RULE' | 'COUPON') => void;
}

/** The durable queue refused to store a new request; callers must keep the cart. */
const offlineQueueBlockedError = (outcome: { status: string; reason?: string }) =>
    Object.assign(
        new Error(`تعذر حفظ العملية محلياً (${outcome.reason || outcome.status}). لم تُمسح السلة؛ راجع العمليات المعلقة.`),
        { code: 'OFFLINE_QUEUE_BLOCKED' }
    );

const POSContext = createContext<POSContextType | undefined>(undefined);

/** Delivery and phone pick-up are collected later; counter and dine-in sales are paid at once. */
export const defaultPaymentModeFor = (type: OrderType): 'PAY_NOW' | 'PAY_LATER' => (
    type === 'DELIVERY' || type === 'PHONE_PICKUP' ? 'PAY_LATER' : 'PAY_NOW'
);

export const POSProvider = ({ children }: { children: ReactNode }) => {
    const [session, setSession] = useState<POSSession | null>(null);
    const [stationConflict, setStationConflict] = useState<POSStationConflict | null>(null);
    const [cart, setCart] = useState<CartItem[]>([]);
    const [activeTable, setActiveTable] = useState<string | null>(null);
    const [activeTableId, setActiveTableId] = useState<number | null>(null);
    const [notes, setNotes] = useState<string[]>([]);
    const [orderType, setOrderTypeState] = useState<OrderType>('TAKEAWAY');
    const orderTypeRef = useRef<OrderType>('TAKEAWAY');
    const [paymentMode, setPaymentModeState] = useState<'PAY_NOW' | 'PAY_LATER'>('PAY_NOW');
    const setPaymentMode = useCallback((mode: 'PAY_NOW' | 'PAY_LATER') => {
        setPaymentModeState(mode);
        // Pay later means no money is booked now, so a payment method chosen for "pay now" (card,
        // transfer, credit) must not travel with it; the method is chosen at collection.
        if (mode === 'PAY_LATER') setPaymentMethod('CASH');
    }, []);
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
    const [needsAttentionCount, setNeedsAttentionCount] = useState(0);
    const autoAppliedRef = useRef<{ customerId: number | null; type: 'RULE' | 'COUPON'; id: number; code?: string } | null>(null);
    const discountRef = useRef(discount);
    const couponRef = useRef(couponCode);
    useEffect(() => { discountRef.current = discount; }, [discount]);
    useEffect(() => { couponRef.current = couponCode; }, [couponCode]);
    const [applicableDiscounts, setApplicableDiscounts] = useState<{ rules: any[]; coupons: any[] } | null>(null);
    const [bestDiscount, setBestDiscount] = useState<any | null>(null);
    const autoApplyDisabledRef = useRef(false);
    const prevCustomerIdRef = useRef<number | null>(null);
    const openSessionRequestRef = useRef<Promise<void> | null>(null);
    const pendingOrderSubmissionRef = useRef<{
        uuid: string;
        intentId: string;
        fingerprint: string;
        submittedAt: string;
        uncertain: boolean;
    } | null>(null);
    const pendingAddItemsSubmissionRef = useRef<{ uuid: string; orderId: string; fingerprint: string } | null>(null);
    const orderIntentIdRef = useRef<string>(generateOperationUuid());
    const submissionInFlightRef = useRef<boolean>(false);

    useEffect(() => {
        void pendingFinancialOperationService.recoverInterruptedOnStartup();
    }, []);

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
        getNeedsAttentionCount().then(setNeedsAttentionCount);
        const unsub = onPendingCountChanged((count) => {
            setPendingSyncCount(count);
            if (count > 0) {
                localStorage.setItem('dms_pending_sync', String(count));
            } else {
                localStorage.removeItem('dms_pending_sync');
            }
        });
        const unsubCounts = onOutboxCountsChanged((counts) => {
            setPendingSyncCount(counts.pending);
            setNeedsAttentionCount(counts.needsAttention);
        });
        const stored = localStorage.getItem('dms_pending_sync');
        if (stored) setPendingSyncCount(Number(stored));
        return () => {
            stopSyncScheduler();
            unsub();
            unsubCounts();
        };
    }, []);

    useEffect(() => {
        const handleAuthLogout = () => {
            pendingOrderSubmissionRef.current = null;
            pendingAddItemsSubmissionRef.current = null;
            orderIntentIdRef.current = generateOperationUuid();
            stopSyncScheduler();
            closeSharedOutboxDB();
        };
        window.addEventListener('dms:auth-logout', handleAuthLogout);
        return () => {
            window.removeEventListener('dms:auth-logout', handleAuthLogout);
        };
    }, []);

    useEffect(() => {
        if (!user) {
            setOutboxRuntimeScopeProvider(null);
            return;
        }
        setOutboxRuntimeScopeProvider(() => ({
            branchId: session?.branchId ?? null,
            userId: user.id,
            stationId,
            sessionId: session?.id ?? null
        }));
        void ensureServerIdentityInfo();
    }, [user, stationId, session?.id, session?.branchId]);

    useEffect(() => {
        if (!user || user.mustChangePassword) return;
        // The provider is mounted before login, so retry immediately once an
        // authenticated token exists instead of waiting for the 30s timer.
        void syncPendingOrders();
    }, [user]);

    const retryFailedSync = useCallback(async () => {
        await syncPendingOrders();
    }, []);

    /** Order currency policy from the server; undefined until it has actually been confirmed. */
    const [currencyPolicy, setCurrencyPolicy] = useState<CurrencyPolicy | undefined>(undefined);

    useEffect(() => {
        let mounted = true;
        setCurrencyPolicy(undefined);
        if (!user || user.mustChangePassword) return;
        api<{ currencyCode?: string }>('/pos/currency')
            .then((data) => {
                if (mounted && data?.currencyCode) setCurrencyPolicy(resolveCurrencyPolicy(data.currencyCode));
            })
            .catch((error) => console.warn('[pos] order currency could not be confirmed', error));
        return () => {
            mounted = false;
        };
    }, [api, user]);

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
        const verifyStationStatus = () => {
            api<any>(withQuery('/pos/sessions/station-status', { stationId }))
                .then((data) => {
                    if (!mounted) return;
                    if (data?.state === 'OWN_SESSION' && data.session?.id && Number(data.session.user_id) === Number(user.id)) {
                        setSession({
                            id: data.session.id,
                            status: 'OPEN',
                            branchId: Number(data.session.branch_id),
                            userId: Number(data.session.user_id),
                            stationId: data.session.station_id ?? stationId
                        });
                        setStationConflict(null);
                    } else if (data?.state === 'OCCUPIED_BY_OTHER') {
                        setSession(null);
                        setStationConflict({
                            userName: data.occupiedBy?.userName,
                            startedAt: data.occupiedBy?.startedAt,
                            manageable: Boolean(data.manageable)
                        });
                    } else {
                        setSession(prev => (prev ? null : prev));
                        setStationConflict(null);
                    }
                })
                .catch(() => {
                    // Keep active local session state when offline.
                });
        };
        verifyStationStatus();
        const interval = window.setInterval(verifyStationStatus, 30000);
        window.addEventListener('focus', verifyStationStatus);
        return () => {
            mounted = false;
            window.clearInterval(interval);
            window.removeEventListener('focus', verifyStationStatus);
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

        const subtotal = calculateCartTotals({ items: cart, currencyPolicy }).subtotal;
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
    }, [customerId, cart, api, currencyPolicy]);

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

    // The single place an order type changes. A real change resets what only made sense for the
    // previous type (payment mode, payment method, table); picking the type already selected does
    // nothing, so a cashier's explicit choice (e.g. delivery paid now) survives re-renders and re-clicks.
    const setOrderType = useCallback((type: OrderType) => {
        if (orderTypeRef.current === type) return;
        orderTypeRef.current = type;
        setOrderTypeState(type);
        setPaymentMode(defaultPaymentModeFor(type));
        setPaymentMethod('CASH');
        if (type !== 'DINE_IN') {
            setActiveTable(null);
            setActiveTableId(null);
        }
    }, []);

    const clearNotes = () => setNotes([]);

    const openSession = (openingCash: number): Promise<void> => {
        if (openSessionRequestRef.current) return openSessionRequestRef.current;

        const request = (async () => {
            try {
                const data = await api<{ id: string; status: POSSession['status']; branchId?: number }>('/pos/sessions/open', {
                    method: 'POST',
                    body: JSON.stringify({
                        openingCash,
                        branchId: user?.branch_id ?? undefined,
                        stationId
                    })
                });
                if (data?.id) {
                    setSession({
                        id: data.id,
                        status: 'OPEN',
                        branchId: Number(data.branchId ?? user?.branch_id ?? 1),
                        userId: Number(user?.id ?? 0),
                        stationId
                    });
                    setStationConflict(null);
                }
            } catch (err: any) {
                if (err?.code === 'SESSION_OCCUPIED_BY_OTHER_USER') {
                    setSession(null);
                    setStationConflict({
                        userName: err?.details?.userName,
                        startedAt: err?.details?.startedAt,
                        manageable: Boolean(user?.role === 'admin')
                    });
                    throw err;
                }
                if (err?.code === 'SESSION_ALREADY_OPEN') {
                    const status = await api<any>(withQuery('/pos/sessions/station-status', { stationId }));
                    if (status?.state === 'OWN_SESSION' && Number(status.session?.user_id) === Number(user?.id) && status.session?.id) {
                        setSession({
                            id: status.session.id,
                            status: 'OPEN',
                            branchId: Number(status.session.branch_id),
                            userId: Number(status.session.user_id),
                            stationId: status.session.station_id ?? stationId
                        });
                        setStationConflict(null);
                        return;
                    }
                    if (status?.state === 'OCCUPIED_BY_OTHER') {
                        setSession(null);
                        setStationConflict({
                            userName: status.occupiedBy?.userName,
                            startedAt: status.occupiedBy?.startedAt,
                            manageable: Boolean(status.manageable)
                        });
                    }
                }
                throw err;
            }
        })();
        const trackedRequest = request.finally(() => {
            if (openSessionRequestRef.current === trackedRequest) {
                openSessionRequestRef.current = null;
            }
        });
        openSessionRequestRef.current = trackedRequest;
        return trackedRequest;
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
        pendingOrderSubmissionRef.current = null;
        pendingAddItemsSubmissionRef.current = null;
        orderIntentIdRef.current = generateOperationUuid();
        clearCart();
        setTable(null);
        clearNotes();
        orderTypeRef.current = 'TAKEAWAY';
        setOrderTypeState('TAKEAWAY');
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

    const buildImmutableOperationScope = async (
        operation: PendingFinancialOperation,
        requireSessionId: boolean,
        lease?: { ownerId: string; attemptId: string }
    ): Promise<OutboxScope> => {
        const station = typeof operation.stationId === 'string' ? operation.stationId.trim() : '';
        const opSessionId = typeof operation.sessionId === 'string' ? operation.sessionId.trim() : '';
        const hasBaseScope = Boolean(
            operation.installationId?.trim()
            && operation.databaseEpoch?.trim()
            && operation.databaseEpoch !== 'unknown'
            && Number.isInteger(Number(operation.userId)) && Number(operation.userId) > 0
            && Number.isInteger(Number(operation.branchId)) && Number(operation.branchId) > 0
            && station.length > 0
            && (!requireSessionId || opSessionId.length > 0)
        );
        if (!hasBaseScope) {
            await pendingFinancialOperationService.markNeedsAttention(
                operation.operationId,
                'OUTBOX_SCOPE_UNVERIFIED',
                lease
            ).catch(() => undefined);
            throw new Error('OUTBOX_SCOPE_UNVERIFIED');
        }
        return {
            installationId: operation.installationId,
            databaseEpoch: operation.databaseEpoch,
            branchId: operation.branchId,
            userId: operation.userId,
            stationId: station,
            sessionId: opSessionId || null
        };
    };

    const queueOfflineOrder = async (
        orderData: Record<string, unknown>,
        operation: PendingFinancialOperation,
        lease?: { ownerId: string; attemptId: string }
    ) => {
        const hadApprovalCreds = Boolean(orderData.managerUsername || orderData.managerPassword || operation.requiresApproval);
        const scope = await buildImmutableOperationScope(operation, true, lease);
        const clientOrderUuid = operation.operationId;
        const outcome = await saveOrderOffline(orderData, clientOrderUuid, scope, {
            initialStatus: hadApprovalCreds ? 'needs-attention' : 'pending',
            requiresApproval: hadApprovalCreds,
            intentId: operation.intentId,
            atomicWithOperation: true,
            errorCode: hadApprovalCreds ? 'MANAGER_APPROVAL_REQUIRED' : 'OPERATION_UNCERTAIN',
            error: hadApprovalCreds
                ? 'تم حفظ العملية دون بيانات المدير؛ سيتم التحقق من حالتها أو طلب موافقة جديدة عند عودة الاتصال.'
                : 'لم يتم تأكيد نتيجة العملية. سيتم التحقق منها قبل إعادة التنفيذ.',
            lease
        });
        if (outcome.status === 'ALREADY_COMMITTED') {
            const committed = (outcome.result || {}) as { orderId?: string; orderNumber?: string; totalAmount?: number };
            pendingOrderSubmissionRef.current = null;
            setLastOrder({
                orderId: committed.orderId ?? clientOrderUuid,
                orderNumber: committed.orderNumber ?? clientOrderUuid.slice(0, 8),
                totalAmount: committed.totalAmount ?? 0
            });
            resetOrderState();
            return committed;
        }
        if (outcome.status !== 'QUEUED') {
            // Not stored as a new local request: the cart must survive.
            throw offlineQueueBlockedError(outcome);
        }
        if (typeof indexedDB === 'undefined') {
            await pendingFinancialOperationService.markUncertain(
                clientOrderUuid,
                hadApprovalCreds ? 'MANAGER_APPROVAL_REQUIRED' : 'OPERATION_UNCERTAIN',
                hadApprovalCreds,
                lease
            );
        }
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

    const executeAddItems = async (
        orderId: string,
        _approval?: { managerUsername?: string; managerPassword?: string; discountReason?: string },
        options?: POSSubmitOptions
    ) => {
        if (!session || !user) return;
        const pendingOrderNote = String(options?.pendingOrderNote || '').trim();
        const orderNotes = [...notes, ...(pendingOrderNote ? [pendingOrderNote] : [])]
            .filter((note, index, all) => all.indexOf(note) === index);
        const itemsPayload = cart.map(i => ({
            productId: i.id,
            quantity: i.quantity,
            note: i.note,
            addons: i.addons.map(addon => ({ addonId: addon.id, quantity: addon.quantity }))
        }));

        const identity = await requireVerifiedServerIdentity(resolveActiveApiBaseUrl(), { preferCached: true });
        const existingForOrder = pendingAddItemsSubmissionRef.current?.orderId === orderId
            ? pendingAddItemsSubmissionRef.current.uuid
            : undefined;
        const prepared = await pendingFinancialOperationService.prepareOperation({
            operationType: 'POS_ADD_ITEMS',
            installationId: identity.installationId,
            databaseEpoch: identity.databaseEpoch,
            userId: Number(user.id),
            branchId: Number(session.branchId),
            stationId,
            sessionId: session.id,
            resourceId: orderId,
            payload: {
                orderId,
                sessionId: session.id,
                items: itemsPayload,
                notes: orderNotes.length > 0 ? orderNotes : undefined
            },
            existingOperationId: existingForOrder
        });
        if (prepared.blockedByUnresolved) {
            throw new Error('OPERATION_UNCERTAIN');
        }
        const operation = prepared.operation;
        const clientOperationUuid = operation.operationId;
        pendingAddItemsSubmissionRef.current = {
            uuid: clientOperationUuid,
            orderId,
            fingerprint: operation.payloadFingerprint
        };

        const body = {
            items: operation.payload.items,
            notes: operation.payload.notes,
            sessionId: operation.sessionId,
            clientOperationUuid: operation.operationId
        };

        const addLease = { ownerId: getSubmissionRuntimeOwnerId(), attemptId: generateOperationUuid() };
        let markedSubmitting = false;
        try {
            const leasedOp = await pendingFinancialOperationService.markSubmitting(clientOperationUuid, addLease);
            if (!verifyOwnedActiveLease(leasedOp, addLease.ownerId, addLease.attemptId)) {
                throw new Error('SUBMISSION_LEASE_MISMATCH');
            }
            markedSubmitting = true;
            const { result: data } = await dispatchOwnedFinancialOperation<any>({
                operationId: operation.operationId,
                lease: addLease,
                path: `/pos/orders/${orderId}/add-items`,
                body: body
            });
            pendingAddItemsSubmissionRef.current = null;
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
                const scope = await buildImmutableOperationScope(operation, true, addLease);
                const outcome = await saveAddItemsOffline(orderId, body as Record<string, unknown>, clientOperationUuid, scope, {
                    atomicWithOperation: true,
                    errorCode: 'OPERATION_UNCERTAIN',
                    lease: addLease
                });
                if (outcome.status === 'ALREADY_COMMITTED') {
                    pendingAddItemsSubmissionRef.current = null;
                    clearCart();
                    clearNotes();
                    return outcome.result;
                }
                if (outcome.status !== 'QUEUED') {
                    throw offlineQueueBlockedError(outcome);
                }
                if (markedSubmitting && typeof indexedDB === 'undefined') {
                    await pendingFinancialOperationService.markUncertain(clientOperationUuid, 'OPERATION_UNCERTAIN', undefined, addLease);
                }
                pendingAddItemsSubmissionRef.current = null;
                setLastOrder({ orderId, orderNumber: orderId.slice(0, 8), totalAmount: 0 });
                clearCart();
                clearNotes();
                return { offline: true as const, orderId, clientOperationUuid };
            }
            if (isUncertainSubmissionError(err)) {
                await pendingFinancialOperationService.markUncertain(
                    clientOperationUuid,
                    (err as any)?.code || 'OPERATION_UNCERTAIN',
                    undefined,
                    addLease
                );
            } else if ((err as any)?.code === 'DATABASE_EPOCH_MISMATCH' || (err as any)?.code === 'DATABASE_EPOCH_UNVERIFIED') {
                await pendingFinancialOperationService.markNeedsAttention(clientOperationUuid, (err as any).code, addLease);
            } else if (isDefinitePreCommitRejection(err) && !operation.hasUncertainAttempt) {
                await pendingFinancialOperationService.markRejected(
                    clientOperationUuid,
                    (err as any)?.code,
                    { serverConfirmedRejection: true, ...addLease }
                );
                pendingAddItemsSubmissionRef.current = null;
            }
            if ((err as any)?.code === 'SESSION_CLOSED') {
                setSession(null);
            }
            throw err;
        }
    };

    const submitOrder = async (
        approval?: { managerUsername?: string; managerPassword?: string; discountReason?: string },
        options?: POSSubmitOptions
    ) => {
        if (!session || !user || cart.length === 0) return;
        if (submissionInFlightRef.current) {
            throw new Error('OPERATION_ALREADY_SUBMITTING');
        }
        if (orderType === 'DINE_IN' && posSettings.tablesEnabled !== false && !activeTableId && !activeTable?.trim()) {
            throw new Error('اختيار الطاولة مطلوب لطلبات الصالة.');
        }

        submissionInFlightRef.current = true;
        let activeOperationId: string | null = null;
        let orderLease: { ownerId: string; attemptId: string } | undefined;
        let hadUncertainAttemptBefore = false;
        const deviceOffline = typeof navigator !== 'undefined' && navigator.onLine === false;
        try {
            // Dine-in on a table with an open unpaid check joins that account;
            // it must never open a second one by accident.
            if (orderType === 'DINE_IN' && activeTableId) {
                if (deviceOffline) {
                    const cachedOrderId = openCheckCacheRef.current.get(activeTableId);
                    if (cachedOrderId) {
                        return await executeAddItems(cachedOrderId, approval, options);
                    }
                } else {
                    try {
                        const check = await api<{ order?: { id: string } | null }>(`/restaurant/tables/${activeTableId}/open-check`);
                        if (check?.order?.id) {
                            openCheckCacheRef.current.set(activeTableId, check.order.id);
                            return await executeAddItems(check.order.id, approval, options);
                        }
                        openCheckCacheRef.current.delete(activeTableId);
                    } catch (err) {
                        const isNetworkError = err instanceof NetworkError
                            || (err && typeof err === 'object' && 'name' in err && (err as any).name === 'NetworkError');
                        if (isNetworkError) {
                            const cachedOrderId = openCheckCacheRef.current.get(activeTableId);
                            if (cachedOrderId) {
                                return await executeAddItems(cachedOrderId, approval, options);
                            }
                        }
                        throw err;
                    }
                }
            }

            const pendingOrderNote = String(options?.pendingOrderNote || '').trim();
            const orderNotes = [...notes, ...(pendingOrderNote ? [pendingOrderNote] : [])]
                .filter((note, index, all) => all.indexOf(note) === index);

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
                notes: orderNotes,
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
                deliveryPersonName: orderType === 'DELIVERY' ? deliveryInfo.personName : undefined,
                deliveryPhone: orderType === 'DELIVERY' ? deliveryInfo.customerPhone : undefined,
                deliveryCourierPhone: orderType === 'DELIVERY' ? deliveryInfo.phone : undefined,
                deliveryAddress: orderType === 'DELIVERY' ? deliveryInfo.address : undefined,
                deliveryNotes: orderType === 'DELIVERY' ? deliveryInfo.notes : undefined,
                deliveryCourierId: orderType === 'DELIVERY' ? deliveryInfo.courierId : undefined,
                deliveryCourierOneTime: orderType === 'DELIVERY' ? deliveryInfo.courierOneTime : undefined,
                deliveryCommissionAmount: orderType === 'DELIVERY' ? deliveryInfo.commissionAmount : undefined,
                deliveryCommissionType: orderType === 'DELIVERY' ? deliveryInfo.commissionType : undefined,
                discountAmount: discount.amount,
                discountType: discount.type,
                discountRuleId: autoAppliedRef.current?.type === 'RULE' ? autoAppliedRef.current.id : undefined,
                couponCode: couponCode.trim() || undefined,
                discountReason: approval?.discountReason,
                serviceCharge,
                tipsAmount,
                customerId,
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

            const identity = await requireVerifiedServerIdentity(resolveActiveApiBaseUrl(), { preferCached: true });
            const matchingExistingId = pendingOrderSubmissionRef.current?.intentId === orderIntentIdRef.current
                ? pendingOrderSubmissionRef.current.uuid
                : undefined;
            const prepared = await pendingFinancialOperationService.prepareOperation({
                operationType: 'POS_ORDER',
                installationId: identity.installationId,
                databaseEpoch: identity.databaseEpoch,
                userId: Number(user.id),
                branchId: Number(session.branchId),
                stationId,
                sessionId: session.id,
                intentId: orderIntentIdRef.current,
                payload: validation.data as Record<string, unknown>,
                requiresApproval: Boolean(approval?.managerUsername || approval?.managerPassword),
                existingOperationId: matchingExistingId
            });

            if (prepared.blockedByUnresolved) {
                throw new Error('OPERATION_UNCERTAIN');
            }

            const operation = prepared.operation;
            const clientOrderUuid = operation.operationId;
            activeOperationId = clientOrderUuid;

            pendingOrderSubmissionRef.current = {
                uuid: clientOrderUuid,
                intentId: operation.intentId || orderIntentIdRef.current,
                fingerprint: operation.payloadFingerprint,
                submittedAt: operation.createdAt,
                uncertain: operation.status === 'UNCERTAIN'
            };

            const payloadToSend: Record<string, unknown> = {
                ...operation.payload,
                clientOrderUuid,
                clientSubmittedAt: operation.createdAt,
                managerUsername: approval?.managerUsername,
                managerPassword: approval?.managerPassword,
                discountReason: approval?.discountReason ?? (operation.payload.discountReason as string | undefined)
            };

            hadUncertainAttemptBefore = Boolean(operation.hasUncertainAttempt || operation.status === 'UNCERTAIN');
            orderLease = { ownerId: getSubmissionRuntimeOwnerId(), attemptId: generateOperationUuid() };
            const leasedOp = await pendingFinancialOperationService.markSubmitting(clientOrderUuid, orderLease);
            if (!verifyOwnedActiveLease(leasedOp, orderLease.ownerId, orderLease.attemptId)) {
                throw new Error('SUBMISSION_LEASE_MISMATCH');
            }
            if (deviceOffline) {
                setIsOnline(false);
                return await queueOfflineOrder(payloadToSend, operation, orderLease);
            }
            const { result: data } = await dispatchOwnedFinancialOperation<any>({
                operationId: operation.operationId,
                lease: orderLease,
                path: '/pos/orders',
                body: payloadToSend
            });

            setIsOnline(true);

            if (data?.orderId) {
                pendingOrderSubmissionRef.current = null;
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
            if (activeOperationId) {
                if (isUncertainSubmissionError(err)) {
                    if (pendingOrderSubmissionRef.current) {
                        pendingOrderSubmissionRef.current.uncertain = true;
                    }
                    const isNetworkError = err instanceof NetworkError
                        || (err && typeof err === 'object' && 'name' in err && (err as any).name === 'NetworkError');
                    if (isNetworkError) {
                        setIsOnline(false);
                        const op = await pendingFinancialOperationService.getById(activeOperationId);
                        if (op) {
                            return queueOfflineOrder({
                                ...op.payload,
                                clientOrderUuid: op.operationId,
                                clientSubmittedAt: op.createdAt,
                                ...(approval?.managerUsername || approval?.managerPassword ? { managerUsername: 'present' } : {})
                            }, op, orderLease);
                        }
                    }
                    await pendingFinancialOperationService.markUncertain(
                        activeOperationId,
                        (err as any)?.code || 'OPERATION_UNCERTAIN',
                        Boolean(approval?.managerUsername || approval?.managerPassword),
                        orderLease
                    );
                    throw err;
                }
                if ((err as any)?.code === 'MANAGER_APPROVAL_REQUIRED') {
                    await pendingFinancialOperationService.markUncertain(activeOperationId, 'MANAGER_APPROVAL_REQUIRED', true, orderLease);
                } else if ((err as any)?.code === 'DATABASE_EPOCH_MISMATCH' || (err as any)?.code === 'DATABASE_EPOCH_UNVERIFIED') {
                    await pendingFinancialOperationService.markNeedsAttention(activeOperationId, (err as any).code, orderLease);
                } else if (isDefinitePreCommitRejection(err)) {
                    const currentOp = await pendingFinancialOperationService.getById(activeOperationId);
                    if (!hadUncertainAttemptBefore && currentOp && !currentOp.hasUncertainAttempt && currentOp.status !== 'UNCERTAIN') {
                        await pendingFinancialOperationService.markRejected(
                            activeOperationId,
                            (err as any)?.code,
                            { serverConfirmedRejection: true, ...orderLease }
                        );
                        pendingOrderSubmissionRef.current = null;
                    } else {
                        await pendingFinancialOperationService.markNeedsAttention(
                            activeOperationId,
                            (err as any)?.code || 'OPERATION_UNCERTAIN',
                            orderLease
                        );
                    }
                }
            }
            if ((err as any)?.code === 'SESSION_CLOSED') {
                setSession(null);
            }
            console.error('Order submission failed:', err);
            throw err;
        } finally {
            submissionInFlightRef.current = false;
        }
    };

    const cartTotals = useMemo(
        () => calculateCartTotals({
            items: cart,
            discount,
            serviceCharge,
            tipsAmount,
            currencyPolicy
        }),
        [cart, discount, serviceCharge, tipsAmount, currencyPolicy]
    );

    return (
        <POSContext.Provider value={{
            session,
            stationConflict,
            cart,
            cartTotals,
            currencyPolicy,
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
            needsAttentionCount,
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
