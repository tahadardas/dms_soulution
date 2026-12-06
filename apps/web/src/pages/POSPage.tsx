import React, { useEffect, useState, useCallback, useMemo, useRef } from 'react';
import { Button, Modal, useConfirmDialog, useToast } from '@dms/ui';
import { useTranslation } from 'react-i18next';
import { useCurrencyFormatter } from '../hooks/useCurrencyFormatter';
import { useNavigate } from 'react-router-dom';
import { usePOS, CartItem, type POSSubmitOptions, type Product, type ProductAddon, type CartAddon } from '../context/POSContext';
import { useApi } from '../hooks/useApi';
import { useAuth } from '../context/AuthContext';
import { getFallbackPathForAccess } from '../routes';
import { PERMISSIONS } from '../lib/permissions';
import { useCan } from '../hooks/useCan';
import { ManagerApprovalModal } from '../components/ManagerApprovalModal';
import { useDMSHotkey } from '../shortcuts/DMSShortcutProvider';
import { normalizeShortcut } from '../shortcuts/shortcutRegistry';

import { POSTopBar } from './pos-components/POSTopBar';
import { POSSessionDrawerReportModal } from './pos-components/POSSessionDrawerReportModal';
import { POSQuickActions } from './pos-components/POSQuickActions';
import { CartPanel } from './pos-components/CartPanel';
import { SalesDrawer } from './pos-components/SalesDrawer';
import { ReturnsDrawer } from './pos-components/ReturnsDrawer';
import { PendingDeliveryDrawer } from './pos-components/PendingDeliveryDrawer';
import { POSStatusBar } from './pos-components/POSStatusBar';
import { OrderPad } from './pos-components/OrderPad';
import { LineNoteModal } from './pos-components/LineNoteModal';
import {
    POSCashMovementDialog,
    POSCloseSessionDialog,
    POSSessionStart,
    type CloseSessionPhase,
    type CloseSessionResult
} from './pos-components/POSSessionPanels';
import { POSLayoutRenderer } from '../components/pos-layout/POSLayoutRenderer';
import { usePOSLayout } from '../hooks/usePOSLayout';
import { PrinterService } from '../services/printer.service';
import { POSAddonManagementModal, ProductAddonPickerModal } from './pos-components/POSAddonModals';
import {
    pendingFinancialOperationService,
    getSubmissionRuntimeOwnerId,
    verifyOwnedActiveLease,
    isUncertainSubmissionError,
    isDefinitePreCommitRejection,
    type PendingFinancialOperation
} from '../services/pendingFinancialOperationService';
import { generateOperationUuid } from '../lib/operationUuid';
import {
    ensureServerIdentityInfo,
    requireVerifiedServerIdentity,
    resolveActiveApiBaseUrl,
    dispatchOwnedFinancialOperation
} from '../services/outboxSyncService';
import { compareServerPreviewTotal } from '../lib/posPricing';

import '../styles/POSPage.css';
import '../styles/pos/index.css';
import '../components/pos-layout/POSLayoutBuilder.css';

export const POSPage: React.FC = () => {
    const {
        session, stationConflict, cart, cartTotals, currencyPolicy, addToCart, submitOrder, openSession, closeSession, pendingSyncCount, needsAttentionCount,
        lastOrder, updateItemNote, setTable, setOrderType
    } = usePOS();
    const { formatCurrency } = useCurrencyFormatter();
    const { user, logout, permissions } = useAuth();
    const api = useApi();
    const toast = useToast();
    const { confirm, confirmationDialog } = useConfirmDialog();
    const navigate = useNavigate();
    const { t } = useTranslation();
    
    const canCloseSession = useCan(PERMISSIONS.POS_CLOSE_SESSION);
    const canPrintOrder = useCan(PERMISSIONS.POS_ORDER_PRINT);
    const canReorderProducts = useCan(PERMISSIONS.PRD_EDIT);

    const [openingCash, setOpeningCash] = useState('0');
    const [openingError, setOpeningError] = useState('');
    const [closingCash, setClosingCash] = useState('0');
    const [closingNotes, setClosingNotes] = useState('');
    const [closingReason, setClosingReason] = useState('');
    const [_closingManagerUsername, _setClosingManagerUsername] = useState('');
    const [_closingManagerPassword, _setClosingManagerPassword] = useState('');
    const [showCloseSession, setShowCloseSession] = useState(false);
    const [drawerReportOpen, setDrawerReportOpen] = useState(false);
    const [isOpening, setIsOpening] = useState(false);
    const [cartDrawerOpen, setCartDrawerOpen] = useState(false);
    const [isSubmitting, setIsSubmitting] = useState(false);
    const [whatsappManualEnabled, setWhatsappManualEnabled] = useState(false);
    const [isClosing, setIsClosing] = useState(false);
    const [lineNoteModalOpen, setLineNoteModalOpen] = useState(false);
    const [lineNoteItem, setLineNoteItem] = useState<CartItem | null>(null);
    const [showSalesDrawer, setShowSalesDrawer] = useState(false);
    const [showReturnsDrawer, setShowReturnsDrawer] = useState(false);
    const [returnRequest, setReturnRequest] = useState<{ orderNumber: string; requestKey: number } | null>(null);
    const [showPendingDrawer, setShowPendingDrawer] = useState(false);
    const [showAddonManager, setShowAddonManager] = useState(false);
    const [addonProduct, setAddonProduct] = useState<Product | null>(null);
    const [availableAddons, setAvailableAddons] = useState<ProductAddon[]>([]);
    const [cashMovementType, setCashMovementType] = useState<'CASH_IN' | 'CASH_OUT' | null>(null);
    const [cashMovementAmount, setCashMovementAmount] = useState('');
    const [cashMovementReason, setCashMovementReason] = useState('');
    const [isSavingCashMovement, setIsSavingCashMovement] = useState(false);
    const [inventoryRevision, setInventoryRevision] = useState(0);
    const [showPrintDecision, setShowPrintDecision] = useState(false);
    const [receiptAfterSale, setReceiptAfterSale] = useState<'NONE' | 'ASK' | 'AUTO'>('ASK');
    const [kitchenPrintMode, setKitchenPrintMode] = useState<'NONE' | 'AUTO'>('AUTO');
    const [posShortcuts, setPosShortcuts] = useState({
        saveOrder: 'F8',
        printReceipt: 'F9',
        printKOT: 'F10'
    });
    // KOT decision captured alongside the receipt question so the kitchen keeps
    // its own configured policy while the cashier only answers for the receipt.
    const [printDecisionKitchen, setPrintDecisionKitchen] = useState<'PRINT' | 'NONE'>('NONE');
    const [printFailure, setPrintFailure] = useState<{
        orderId: string;
        orderNumber: string;
        errors: Array<{ type: 'RECEIPT' | 'KOT'; message: string }>;
    } | null>(null);
    // Idempotency guard: order+type pairs already queued (prevents duplicates on
    // accidental double-press of manual print actions).
    const queuedPrintRef = useRef<Map<string, number>>(new Map());
    const [sessionStats, setSessionStats] = useState({
        totalSales: 0, totalReturns: 0, totalDiscounts: 0, netAmount: 0,
        expectedCash: 0, cashIn: 0, cashOut: 0
    });
    const [closePhase, setClosePhase] = useState<CloseSessionPhase>('input');
    const [closeResult, setCloseResult] = useState<CloseSessionResult | null>(null);
    const [closeError, setCloseError] = useState('');
    const [workstationKey, setWorkstationKey] = useState<string | undefined>();
    const [approvalConfig, setApprovalConfig] = useState<{
        isOpen: boolean;
        title: string;
        description: string;
        requireReason: boolean;
        onApprove: (creds: {managerUsername: string; managerPassword: string; reason?: string}) => Promise<void> | void;
        loading: boolean;
        error: string;
    } | null>(null);

    const { layout: posLayout, source: posLayoutSource } = usePOSLayout();
    // Keep the proven POS workspace as the safe default. The grid renderer is
    // used only for a station that has an explicit layout assignment.
    const useLayoutRenderer = Boolean(posLayout && session && posLayoutSource !== 'builtin_default');

    useEffect(() => {
        let mounted = true;
        PrinterService.getDeviceInfo()
            .then(info => {
                if (mounted && info?.deviceKey) setWorkstationKey(info.deviceKey);
            })
            .catch(() => undefined);
        return () => {
            mounted = false;
        };
    }, []);

    // Opened from the table board ("فتح الحساب"): preselect the table in
    // dine-in mode exactly once per navigation.
    useEffect(() => {
        const hash = window.location.hash || '';
        const queryIndex = hash.indexOf('?');
        if (queryIndex < 0) return;
        const params = new URLSearchParams(hash.slice(queryIndex + 1));
        const tableIdParam = params.get('tableId');
        const tableNumberParam = params.get('table');
        const tableId = tableIdParam ? Number(tableIdParam) : NaN;
        if (!Number.isInteger(tableId) || tableId <= 0) return;
        setOrderType('DINE_IN');
        setTable(tableNumberParam || `T${tableId}`, tableId);
        window.history.replaceState(null, '', window.location.pathname + '#/pos');
    }, [setOrderType, setTable]);

    const refreshPrintSetting = async () => {
        try {
            const settings = await api<{
                receiptAfterSale?: 'NONE' | 'ASK' | 'AUTO';
                autoPrintReceipt?: boolean;
                kitchenPrintMode?: 'NONE' | 'AUTO';
                autoPrintKOT?: boolean;
            }>('/settings/printing');
            const receipt = settings?.receiptAfterSale || (settings?.autoPrintReceipt ? 'AUTO' : 'ASK');
            const kitchen = settings?.kitchenPrintMode || (settings?.autoPrintKOT ? 'AUTO' : 'NONE');
            setReceiptAfterSale(receipt);
            setKitchenPrintMode(kitchen);
            return { receipt, kitchen };
        } catch {
            return { receipt: receiptAfterSale, kitchen: kitchenPrintMode };
        }
    };

    useEffect(() => {
        let mounted = true;
        api<{
            receiptAfterSale?: 'NONE' | 'ASK' | 'AUTO';
            autoPrintReceipt?: boolean;
            kitchenPrintMode?: 'NONE' | 'AUTO';
            autoPrintKOT?: boolean;
        }>('/settings/printing')
            .then(settings => {
                if (!mounted) return;
                setReceiptAfterSale(settings?.receiptAfterSale || (settings?.autoPrintReceipt ? 'AUTO' : 'ASK'));
                setKitchenPrintMode(settings?.kitchenPrintMode || (settings?.autoPrintKOT ? 'AUTO' : 'NONE'));
            })
            .catch(() => undefined);
        const handleVisibility = () => {
            if (!document.hidden) void refreshPrintSetting();
        };
        const handleSettingsUpdated = () => void refreshPrintSetting();
        document.addEventListener('visibilitychange', handleVisibility);
        window.addEventListener('focus', handleVisibility);
        window.addEventListener('dms:settings-updated', handleSettingsUpdated as EventListener);
        return () => {
            mounted = false;
            document.removeEventListener('visibilitychange', handleVisibility);
            window.removeEventListener('focus', handleVisibility);
            window.removeEventListener('dms:settings-updated', handleSettingsUpdated as EventListener);
        };
    }, [api]);

    useEffect(() => {
        let mounted = true;
        const loadShortcuts = () => api<{ shortcuts?: Partial<typeof posShortcuts>; whatsappManualEnabled?: boolean }>('/settings/pos')
            .then(settings => {
                if (!mounted) return;
                if (settings?.shortcuts) setPosShortcuts(current => ({ ...current, ...settings.shortcuts }));
                setWhatsappManualEnabled(settings?.whatsappManualEnabled === true);
            })
            .catch(() => undefined);
        void loadShortcuts();
        const handleSettingsUpdated = () => void loadShortcuts();
        window.addEventListener('dms:settings-updated', handleSettingsUpdated as EventListener);
        return () => {
            mounted = false;
            window.removeEventListener('dms:settings-updated', handleSettingsUpdated as EventListener);
        };
    }, [api]);

    const loadStats = useCallback(async () => {
        if (!session?.id) return;
        try {
            const stats = await api<any>(`/pos/sessions/${session.id}/stats`);
            setSessionStats(stats);
        } catch (err) {
            console.error('Failed to load session stats:', err);
        }
    }, [api, session?.id]);

    const refreshInventory = useCallback(() => {
        setInventoryRevision(current => current + 1);
    }, []);

    const handleWhatsAppConfirmation = useCallback(async () => {
        if (!lastOrder?.orderId || String(lastOrder.orderId).startsWith('offline-')) return;
        try {
            const result = await api<{ url: string; deliveryState: 'NOT_SENT' }>(
                `/notifications/whatsapp/manual-link/${encodeURIComponent(lastOrder.orderId)}`
            );
            if (window.electronAPI?.openWhatsApp) {
                await window.electronAPI.openWhatsApp(result.url);
            } else {
                const opened = window.open(result.url, '_blank', 'noopener,noreferrer');
                if (!opened) throw new Error(t('errors.api.codes.popupBlocked'));
            }
            toast.info(t('toast.pos.whatsappOpenedNotSent'));
        } catch (error: any) {
            toast.error(error?.message || t('errors.api.codes.generic'));
        }
    }, [api, lastOrder, t, toast]);

    const handleInventoryOperationCompleted = useCallback(() => {
        void loadStats();
        refreshInventory();
    }, [loadStats, refreshInventory]);

    useEffect(() => {
        loadStats();
        const interval = setInterval(loadStats, 30000);
        return () => clearInterval(interval);
    }, [loadStats]);

    const handleEditItemNote = (item: CartItem) => {
        setLineNoteItem(item);
        setLineNoteModalOpen(true);
    };

    const handleSaveItemNote = (note: string) => {
        if (lineNoteItem) {
            updateItemNote(lineNoteItem.lineKey, note);
        }
    };

    const cartProductIds = useMemo(() => new Set(cart.map((item) => item.id)), [cart]);
    const openSessionInFlightRef = useRef(false);
    const submitLockRef = useRef(false);

    const handleOpenSession = async () => {
        if (openSessionInFlightRef.current || isOpening || stationConflict) return;
        const amount = Number(openingCash);
        if (!Number.isFinite(amount) || amount < 0) {
            setOpeningError(t('errors.api.codes.openingCashInvalid'));
            return;
        }
        openSessionInFlightRef.current = true;
        setIsOpening(true);
        setOpeningError('');
        try {
            await openSession(amount);
            toast.success(t('toast.pos.sessionOpened'));
        } catch (err: any) {
            // Keep a single actionable message beside the field. Repeating the
            // same business error as stacked toasts made recovery harder.
            setOpeningError(err?.message || t('errors.pos.openFailed'));
        } finally {
            openSessionInFlightRef.current = false;
            setIsOpening(false);
        }
    };

    const recordQueuedPrintJobs = (orderId: string | undefined, jobs: Array<{ id: string; type: string }> | undefined) => {
        if (!orderId || !Array.isArray(jobs)) return;
        const now = Date.now();
        for (const job of jobs) {
            queuedPrintRef.current.set(`${orderId}:${job.type}`, now);
        }
    };

    const printErrorMessage = (type: 'RECEIPT' | 'KOT', message: string) => type === 'KOT'
        ? t('toast.pos.kitchenPrintFailedWithReason', `تم حفظ الطلب لكن طباعة المطبخ لم تنجح: ${message}`)
        : t('toast.pos.receiptPrintFailedWithReason', `تم حفظ الطلب لكن طباعة الإيصال لم تنجح: ${message}`);

    const handleSubmitOrder = async (
        approval?: { managerUsername: string; managerPassword: string; discountReason?: string },
        options?: POSSubmitOptions
    ) => {
        if (submitLockRef.current) return undefined;
        submitLockRef.current = true;
        setIsSubmitting(true);
        const localPreviewTotal = cartTotals.finalTotal;
        try {
            const result = await submitOrder(approval, options);
            const requestedPrint = Boolean(
                options?.receiptIntent === 'PRINT' || options?.kitchenIntent === 'PRINT'
                || (options?.printNow === true && Boolean(options.printTypes?.length))
            );
            if (result?.offline) {
                toast.warning(t('toast.pos.orderSavedOfflinePending', 'تم حفظ الطلب محليًا، بانتظار المزامنة.'));
            } else if (requestedPrint && Array.isArray(result?.printJobs) && result.printJobs.length > 0) {
                recordQueuedPrintJobs(result.orderId, result.printJobs);
                toast.success(t('toast.pos.orderSavedAndPrintQueued', { orderNumber: result.orderNumber }));
            } else if (requestedPrint && result?.orderId) {
                toast.warning(t('toast.pos.orderSavedPrintNotQueued', { orderNumber: result.orderNumber }));
            } else if (result?.orderNumber) {
                toast.success(t('toast.pos.orderSubmitted', { orderNumber: result.orderNumber }));
            } else if (result?.orderId || Array.isArray(result?.addedLineIds)) {
                toast.success(t('toast.pos.orderSubmittedGeneric'));
            }
            if (!result?.offline && !Array.isArray(result?.addedLineIds) && result?.totalAmount !== undefined) {
                const comparison = compareServerPreviewTotal(localPreviewTotal, result.totalAmount, currencyPolicy);
                if (comparison.status === 'UNVERIFIABLE') {
                    toast.info(t('toast.pos.serverTotalUnverified', 'تعذر التحقق من مطابقة الإجمالي مع الخادم؛ راجع الإيصال.'));
                } else if (comparison.mismatched) {
                    toast.warning(
                        t(
                            'toast.pos.serverTotalAdjusted',
                            `تم اعتماد الإجمالي النهائي من الخادم (${formatCurrency(comparison.serverTotal)}) بدلاً من المعاينة (${formatCurrency(comparison.previewTotal)}).`
                        )
                    );
                }
            }
            setCartDrawerOpen(false);
            // Per-type print failures never cancel the committed sale: surface each
            // failed paper with its own reason and keep a retry entry point.
            if (Array.isArray(result?.printErrors) && result.printErrors.length > 0 && result?.orderId) {
                for (const printError of result.printErrors) {
                    toast.error(printErrorMessage(printError.type, printError.message));
                }
                setPrintFailure({
                    orderId: String(result.orderId),
                    orderNumber: String(result.orderNumber || result.orderId),
                    errors: result.printErrors
                });
            }
            handleInventoryOperationCompleted();
            return result;
        } catch (err: any) {
            const msg = err?.message || '';
            const isManagerRequired = err?.code === 'MANAGER_APPROVAL_REQUIRED'
                || err?.data?.code === 'MANAGER_APPROVAL_REQUIRED'
                || err?.code === 'DISCOUNT_LIMIT_EXCEEDED'
                || err?.code === 'CASH_DIFFERENCE_MANAGER_REQUIRED'
                || err?.code === 'PENDING_DELIVERY_MANAGER_REQUIRED'
                || msg.includes('تتطلب موافقة مدير')
                || msg.includes('يتطلب موافقة مدير')
                || msg.includes('موافقة مدير')
                || msg.includes('manager approval')
                || msg.includes('Manager approval');
            if (isManagerRequired) {
                setApprovalConfig({
                    isOpen: true,
                    title: t('pos.discountApproval', 'Discount Approval'),
                    description: msg,
                    requireReason: true,
                    onApprove: (creds) => handleSubmitOrder({
                        managerUsername: creds.managerUsername,
                        managerPassword: creds.managerPassword,
                        discountReason: creds.reason || ''
                    }, options),
                    loading: false,
                    error: ''
                });
            } else if (isUncertainSubmissionError(err)) {
                toast.uncertain(t('toast.pos.operationUncertain', 'نتيجة العملية غير مؤكدة. يمكن متابعة حالتها من مركز العمليات المعلقة.'));
            } else {
                toast.error(msg || t('errors.pos.submitFailed'));
            }
        } finally {
            submitLockRef.current = false;
            setIsSubmitting(false);
        }
    };

    const pendingOrderNoteRef = useRef<string | undefined>(undefined);
    const printDecisionOpenRef = useRef(false);
    const cartDrawerRef = useRef<HTMLDivElement>(null);
    const mobileCartBtnRef = useRef<HTMLButtonElement>(null);
    const prevCartDrawerOpenRef = useRef(false);
    const topbarSectionRef = useRef<HTMLDivElement>(null);
    const actionsSectionRef = useRef<HTMLDivElement>(null);
    const productsSectionRef = useRef<HTMLDivElement>(null);

    useEffect(() => {
        const bgElements = [topbarSectionRef.current, actionsSectionRef.current, productsSectionRef.current];
        for (const el of bgElements) {
            if (!el) continue;
            if (cartDrawerOpen) {
                el.setAttribute('inert', '');
            } else {
                el.removeAttribute('inert');
            }
        }

        if (!cartDrawerOpen) {
            if (prevCartDrawerOpenRef.current) {
                prevCartDrawerOpenRef.current = false;
                requestAnimationFrame(() => mobileCartBtnRef.current?.focus());
            }
            return;
        }
        prevCartDrawerOpenRef.current = true;

        const drawer = cartDrawerRef.current;
        if (!drawer) return;

        const focusFirst = () => {
            const firstFocusable = drawer.querySelector<HTMLElement>(
                'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
            );
            firstFocusable?.focus();
        };
        const rafId = requestAnimationFrame(focusFirst);

        const handleKeyDown = (event: KeyboardEvent) => {
            if (event.key === 'Escape' && !isSubmitting) {
                event.preventDefault();
                setCartDrawerOpen(false);
                return;
            }
            if (event.key !== 'Tab') return;
            const focusables = Array.from(
                drawer.querySelectorAll<HTMLElement>(
                    'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
                )
            ).filter(el => el.offsetParent !== null);
            if (focusables.length === 0) return;
            const first = focusables[0];
            const last = focusables[focusables.length - 1];
            const active = document.activeElement as HTMLElement | null;
            if (event.shiftKey) {
                if (!active || active === first || !drawer.contains(active)) {
                    event.preventDefault();
                    last.focus();
                }
            } else if (!active || active === last || !drawer.contains(active)) {
                event.preventDefault();
                first.focus();
            }
        };

        document.addEventListener('keydown', handleKeyDown);
        return () => {
            cancelAnimationFrame(rafId);
            document.removeEventListener('keydown', handleKeyDown);
        };
    }, [cartDrawerOpen, isSubmitting]);

    const cancelPrintDecision = () => {
        if (isSubmitting) return;
        printDecisionOpenRef.current = false;
        submitLockRef.current = false;
        pendingOrderNoteRef.current = undefined;
        setShowPrintDecision(false);
    };

    const handleSaveOrder = async (pendingOrderNote?: string) => {
        if (submitLockRef.current || printDecisionOpenRef.current || isSubmitting || showPrintDecision || cart.length === 0) return;
        submitLockRef.current = true;
        let freshReceipt: 'AUTO' | 'ASK' | 'NONE' = 'ASK';
        let kitchenIntent: 'PRINT' | 'NONE' = 'NONE';
        let openedDecisionModal = false;
        try {
            if (pendingOrderNote?.trim()) pendingOrderNoteRef.current = pendingOrderNote.trim();
            const fresh = await refreshPrintSetting();
            freshReceipt = fresh.receipt;
            // The receipt question only ever covers the receipt. KOT keeps its own
            // configured policy and is never asked about here.
            kitchenIntent = fresh.kitchen === 'AUTO' ? 'PRINT' : 'NONE';
            if (fresh.receipt === 'ASK') {
                openedDecisionModal = true;
                printDecisionOpenRef.current = true;
                setPrintDecisionKitchen(kitchenIntent);
                setShowPrintDecision(true);
                return;
            }
        } finally {
            if (!openedDecisionModal) {
                submitLockRef.current = false;
            }
        }

        await handleSubmitOrder(undefined, {
            receiptIntent: freshReceipt === 'AUTO' ? 'PRINT' : 'NONE',
            kitchenIntent,
            pendingOrderNote: pendingOrderNoteRef.current
        });
        pendingOrderNoteRef.current = undefined;
    };

    const handlePrintDecision = async (shouldPrintReceipt: boolean) => {
        // The open-decision ref is the synchronous token for this dialog: the first click consumes it,
        // so a second click (state not re-rendered yet) can never release the lock and submit again.
        if (!printDecisionOpenRef.current || isSubmitting) return;
        printDecisionOpenRef.current = false;
        submitLockRef.current = false;
        setShowPrintDecision(false);
        await handleSubmitOrder(undefined, {
            receiptIntent: shouldPrintReceipt ? 'PRINT' : 'NONE',
            kitchenIntent: printDecisionKitchen,
            pendingOrderNote: pendingOrderNoteRef.current
        });
        pendingOrderNoteRef.current = undefined;
    };

    const queueOrderPrint = async (
        orderId: string,
        types: Array<'RECEIPT' | 'KOT'>,
        successMessage: string,
        failureMessage: string
    ): Promise<boolean> => {
        if (!canPrintOrder) {
            toast.error(t('errors.pos.noPrintPermission'));
            return false;
        }
        if (!session || orderId.startsWith('offline-')) {
            toast.error(t('errors.pos.noLastOrderToPrint'));
            return false;
        }
        // Idempotency: skip re-queueing the same order+types queued moments ago
        // (accidental double-press), while still allowing deliberate reprints later.
        const now = Date.now();
        const alreadyQueued = types.every(type => {
            const queuedAt = queuedPrintRef.current.get(`${orderId}:${type}`);
            return queuedAt !== undefined && now - queuedAt < 10000;
        });
        if (alreadyQueued) {
            toast.info(t('toast.pos.printAlreadyQueued', 'تم إرسال مهمة الطباعة مسبقاً لهذا الطلب.'));
            return true;
        }
        setIsSubmitting(true);
        try {
            const queued = await api<{ jobs?: Array<{ id: string; type: string }> }>(`/pos/orders/${orderId}/print`, {
                method: 'POST',
                body: JSON.stringify({
                    types,
                    processNow: !PrinterService.isAvailable(),
                    workstationKey
                })
            });
            recordQueuedPrintJobs(orderId, queued?.jobs);
            toast.success(successMessage);
            return true;
        } catch (err: any) {
            toast.error(err?.message || failureMessage);
            return false;
        } finally {
            setIsSubmitting(false);
        }
    };

    const queueLastOrderPrint = async (
        types: Array<'RECEIPT' | 'KOT'>,
        successMessage: string,
        failureMessage: string
    ) => {
        if (!lastOrder) {
            toast.error(t('errors.pos.noLastOrderToPrint'));
            return false;
        }
        return queueOrderPrint(lastOrder.orderId, types, successMessage, failureMessage);
    };

    const handlePrintLast = () => {
        if (!canPrintOrder) {
            toast.error(t('errors.pos.noPrintPermission'));
            return Promise.resolve(false);
        }
        if (cart.length > 0) {
            // Explicit receipt-only intent: never drags KOT along, never auto-prints.
            return handleSubmitOrder(undefined, { receiptIntent: 'PRINT', kitchenIntent: 'NONE' });
        }
        return queueLastOrderPrint(
            ['RECEIPT'],
            t('toast.pos.printJobQueued'),
            t('errors.pos.printFailed')
        );
    };

    const handleSendKitchen = () => {
        if (!canPrintOrder) {
            toast.error(t('errors.pos.noPrintPermission'));
            return Promise.resolve(false);
        }
        if (cart.length > 0) {
            // Explicit kitchen-only intent: never drags the receipt along.
            return handleSubmitOrder(undefined, { receiptIntent: 'NONE', kitchenIntent: 'PRINT' });
        }
        return queueLastOrderPrint(
            ['KOT'],
            t('toast.pos.kitchenJobQueued'),
            t('errors.pos.kitchenPrintFailed')
        );
    };

    const handleCloseSession = async (managerCreds?: { managerUsername: string; managerPassword: string }): Promise<void> => {
        if (!canCloseSession) {
            toast.error(t('errors.pos.noClosePermission'));
            return;
        }
        const enteredCash = parseFloat(closingCash);
        if (isNaN(enteredCash)) {
            toast.error(t('errors.pos.invalidCash'));
            return;
        }
        setIsClosing(true);
        setCloseError('');
        try {
            const result = await closeSession(enteredCash, {
                notes: closingNotes,
                reason: closingReason,
                managerUsername: managerCreds?.managerUsername,
                managerPassword: managerCreds?.managerPassword
            }) as any;
            setCloseResult({
                totalSales: sessionStats.totalSales,
                expectedCash: (result as any)?.expectedCash,
                actualCash: enteredCash,
                cashDifference: (result as any)?.cashDifference
            });
            setClosePhase('summary');
            toast.success(t('toast.pos.sessionClosed'));
            if (Array.isArray(result?.printErrors) && result.printErrors.length > 0) {
                toast.warning(t('toast.pos.sessionClosedPrintFailed', {
                    reason: result.printErrors[0]?.message || t('errors.pos.receiptPrintFailed')
                }));
            }
        } catch (err: any) {
            const msg = err?.message || '';
            const isManagerRequired = err?.code === 'MANAGER_APPROVAL_REQUIRED'
                || err?.data?.code === 'MANAGER_APPROVAL_REQUIRED'
                || err?.code === 'CASH_DIFFERENCE_MANAGER_REQUIRED'
                || err?.code === 'PENDING_DELIVERY_MANAGER_REQUIRED'
                || msg.includes('يتطلب موافقة مدير')
                || msg.includes('تتطلب موافقة مدير')
                || msg.includes('موافقة مدير')
                || msg.includes('manager approval')
                || msg.includes('Manager approval');
            if (isManagerRequired) {
                setApprovalConfig({
                    isOpen: true,
                    title: t('pos.closeSessionTitle'),
                    description: msg,
                    requireReason: !closingReason.trim(),
                    onApprove: (creds) => handleCloseSession({
                        managerUsername: creds.managerUsername,
                        managerPassword: creds.managerPassword
                    }),
                    loading: false,
                    error: ''
                });
            } else if (msg.includes('سبب') || msg.includes('reason') || msg.includes('فرق')) {
                setCloseError(msg);
                setClosePhase('reason');
            } else {
                toast.error(msg || t('errors.pos.closeFailed'));
            }
        } finally {
            setIsClosing(false);
        }
    };

    const requestCloseSession = async () => {
        if (!canCloseSession) {
            toast.error(t('errors.pos.noClosePermission'));
            return;
        }
        const enteredCash = Number(closingCash);
        if (!Number.isFinite(enteredCash) || enteredCash < 0) {
            toast.error(t('errors.pos.invalidCash'));
            return;
        }
        const difference = enteredCash - Number(sessionStats.expectedCash || 0);
        const unsyncedCount = Number(pendingSyncCount || 0) + Number(needsAttentionCount || 0);
        const details: Array<{ label: string; value: string; tone?: 'danger' | 'success' | 'warning' }> = [
            { label: t('pos.sessionSales', 'مبيعات الوردية'), value: formatCurrency(sessionStats.totalSales) },
            { label: t('pos.expectedTotal'), value: formatCurrency(sessionStats.expectedCash) },
            { label: t('pos.closingCash'), value: formatCurrency(enteredCash) },
            { label: t('pos.cashDifference'), value: formatCurrency(difference), tone: Math.abs(difference) > 0.001 ? 'danger' : 'success' }
        ];
        if (unsyncedCount > 0) {
            details.push({
                label: t('pos.unsyncedOrdersWarningLabel', 'طلبات غير متزامنة'),
                value: t('pos.unsyncedOrdersWarningCount', { count: unsyncedCount, defaultValue: `${unsyncedCount} طلبات بانتظار المزامنة` }),
                tone: 'danger'
            });
        }
        const accepted = await confirm({
            title: t('pos.closeSessionConfirmTitle', 'تأكيد إغلاق الوردية'),
            message: unsyncedCount > 0
                ? t('pos.closeSessionOfflineWarning', 'تحذير: توجد طلبات محفوظة محلياً لم تتم مزامنتها بعد. يُنصح بمزامنتها قبل إغلاق الوردية.')
                : t('pos.closeSessionConfirmMessage', 'راجع ملخص الوردية. سيؤدي التأكيد إلى إغلاقها ومنع مزيد من العمليات عليها.'),
            confirmLabel: t('pos.closeSession'),
            cancelLabel: t('common.cancel'),
            destructive: true,
            critical: true,
            details: details as any
        });
        if (accepted) await handleCloseSession();
    };

    useDMSHotkey('pos.saveOrder', () => { if (!isSubmitting) void handleSaveOrder(); }, {
        enabled: !isSubmitting,
        overrideKeys: normalizeShortcut(posShortcuts.saveOrder, 'f8')
    }, [cart.length, isSubmitting, receiptAfterSale, kitchenPrintMode, posShortcuts.saveOrder]);
    useDMSHotkey('pos.printReceipt', () => { if (!isSubmitting) void handlePrintLast(); }, {
        enabled: !isSubmitting,
        overrideKeys: normalizeShortcut(posShortcuts.printReceipt, 'f9')
    }, [cart.length, isSubmitting, lastOrder, posShortcuts.printReceipt]);
    useDMSHotkey('pos.printKitchen', () => { if (!isSubmitting) void handleSendKitchen(); }, {
        enabled: !isSubmitting,
        overrideKeys: normalizeShortcut(posShortcuts.printKOT, 'f10')
    }, [cart.length, isSubmitting, lastOrder, posShortcuts.printKOT]);

    const [activeCashMovementOp, setActiveCashMovementOp] = useState<PendingFinancialOperation | null>(null);
    const cashMovementLockRef = useRef<boolean>(false);

    const openCashMovement = useCallback((type: 'CASH_IN' | 'CASH_OUT') => {
        setCashMovementType(type);
        setCashMovementAmount('');
        setCashMovementReason('');
        setActiveCashMovementOp(null);
        if (!session || !user) return;
        const operationType = type === 'CASH_IN' ? 'POS_CASH_IN' : 'POS_CASH_OUT';
        void ensureServerIdentityInfo(resolveActiveApiBaseUrl()).then((identity) => {
            if (!identity?.installationId || !identity.databaseEpoch) return;
            return pendingFinancialOperationService.findActiveForContext({
                operationType,
                installationId: identity.installationId,
                databaseEpoch: identity.databaseEpoch,
                userId: user.id,
                branchId: session.branchId,
                stationId: session.stationId ?? undefined,
                sessionId: session.id
            });
        }).then((existing) => {
            if (!existing) return;
            setActiveCashMovementOp(existing);
            if (existing.payload?.amount !== undefined) {
                setCashMovementAmount(String(existing.payload.amount));
            }
            if (existing.payload?.reason !== undefined) {
                setCashMovementReason(String(existing.payload.reason));
            }
        });
    }, [session, user]);

    const openReturns = useCallback(() => {
        setReturnRequest(null);
        setShowReturnsDrawer(true);
    }, []);

    const initiateReturn = useCallback((orderNumber: string) => {
        setShowSalesDrawer(false);
        setReturnRequest({ orderNumber, requestKey: Date.now() });
        setShowReturnsDrawer(true);
    }, []);

    const resetCloseSession = useCallback(() => {
        setShowCloseSession(false);
        setClosePhase('input');
        setCloseResult(null);
        setCloseError('');
        setClosingReason('');
    }, []);

    const handleSaveCashMovement = async (managerCreds?: { managerUsername: string; managerPassword: string }) => {
        if (cashMovementLockRef.current || !session || !user || !cashMovementType || isSavingCashMovement) return;
        const amount = Number(cashMovementAmount);
        if (!Number.isFinite(amount) || amount <= 0) {
            toast.error(t('errors.pos.invalidCashMovementAmount'));
            return;
        }
        const trimmedReason = cashMovementReason.trim();
        if (!trimmedReason) {
            toast.error(t('errors.pos.cashMovementReasonRequired'));
            return;
        }

        const operationType = cashMovementType === 'CASH_IN' ? 'POS_CASH_IN' : 'POS_CASH_OUT';
        cashMovementLockRef.current = true;
        setIsSavingCashMovement(true);
        let operationId = activeCashMovementOp?.operationId;
        let cashLease: { ownerId: string; attemptId: string } | undefined;
        try {
            const baseUrl = resolveActiveApiBaseUrl();
            const identity = await requireVerifiedServerIdentity(baseUrl, { requireLiveIdentity: true });
            const rawPayload = {
                sessionId: session.id,
                amount,
                reason: trimmedReason,
                method: 'CASH'
            };

            const { operation, blockedByUnresolved } = await pendingFinancialOperationService.prepareOperation({
                operationType,
                installationId: identity.installationId,
                databaseEpoch: identity.databaseEpoch,
                userId: user.id,
                branchId: session.branchId,
                stationId: session.stationId ?? undefined,
                sessionId: session.id,
                payload: rawPayload,
                requiresApproval: Boolean(managerCreds?.managerUsername || managerCreds?.managerPassword),
                existingOperationId: activeCashMovementOp?.operationId
            });
            operationId = operation.operationId;
            setActiveCashMovementOp(operation);

            if (blockedByUnresolved) {
                toast.uncertain(t('errors.api.codes.operationUncertain', 'لم يتم تأكيد نتيجة العملية. سيتم التحقق منها قبل إعادة التنفيذ.'));
                return;
            }

            if (operation.status === 'UNCERTAIN') {
                try {
                    const lookup = await api<{ status?: string; errorCode?: string }>(
                        `/operations/${operationType}/${encodeURIComponent(operation.operationId)}`
                    );
                    if (lookup?.status === 'COMMITTED') {
                        await pendingFinancialOperationService.applyServerLookup(operation.operationId, lookup);
                        setActiveCashMovementOp(null);
                        toast.success(cashMovementType === 'CASH_IN' ? t('toast.pos.cashInSaved') : t('toast.pos.cashOutSaved'));
                        setCashMovementType(null);
                        setCashMovementAmount('');
                        setCashMovementReason('');
                        loadStats();
                        return;
                    }
                    if (lookup?.status === 'REJECTED') {
                        await pendingFinancialOperationService.applyServerLookup(operation.operationId, lookup);
                        setActiveCashMovementOp(null);
                        toast.error(lookup.errorCode || t('errors.pos.cashMovementFailed'));
                        return;
                    }
                } catch {
                    // Lookup error never disproves prior execution -> retry with exact same UUID & snapshot
                }
            }

            const stablePayload = operation.status === 'UNCERTAIN' ? operation.payload : rawPayload;
            cashLease = { ownerId: getSubmissionRuntimeOwnerId(), attemptId: generateOperationUuid() };
            const leasedOp = await pendingFinancialOperationService.markSubmitting(operation.operationId, cashLease);
            if (!verifyOwnedActiveLease(leasedOp, cashLease.ownerId, cashLease.attemptId)) {
                throw new Error('SUBMISSION_LEASE_MISMATCH');
            }

            await dispatchOwnedFinancialOperation({
                operationId: operation.operationId,
                lease: cashLease,
                path: cashMovementType === 'CASH_IN' ? '/pos/cash-in' : '/pos/cash-out',
                body: {
                    ...stablePayload,
                    clientOperationUuid: operation.operationId,
                    managerUsername: managerCreds?.managerUsername,
                    managerPassword: managerCreds?.managerPassword
                }
            });
            setActiveCashMovementOp(null);
            toast.success(cashMovementType === 'CASH_IN' ? t('toast.pos.cashInSaved') : t('toast.pos.cashOutSaved'));
            setCashMovementType(null);
            setCashMovementAmount('');
            setCashMovementReason('');
            loadStats();
        } catch (err: any) {
            const msg = err?.message || '';
            const isManagerRequired = err?.code === 'MANAGER_APPROVAL_REQUIRED'
                || err?.data?.code === 'MANAGER_APPROVAL_REQUIRED'
                || msg.includes('يتطلب موافقة مدير')
                || msg.includes('تتطلب موافقة مدير')
                || msg.includes('موافقة مدير')
                || msg.includes('manager approval')
                || msg.includes('Manager approval');
            if (cashMovementType === 'CASH_OUT' && isManagerRequired) {
                if (operationId) {
                    const updated = await pendingFinancialOperationService.markUncertain(operationId, 'MANAGER_APPROVAL_REQUIRED', true, cashLease);
                    if (updated) setActiveCashMovementOp(updated);
                }
                setApprovalConfig({
                    isOpen: true,
                    title: t('pos.cashOutTitle'),
                    description: msg,
                    requireReason: false,
                    onApprove: (creds) => handleSaveCashMovement({
                        managerUsername: creds.managerUsername,
                        managerPassword: creds.managerPassword
                    }),
                    loading: false,
                    error: ''
                });
            } else if (isUncertainSubmissionError(err)) {
                if (operationId) {
                    const updated = await pendingFinancialOperationService.markUncertain(operationId, err?.code || 'OPERATION_UNCERTAIN', undefined, cashLease);
                    if (updated) setActiveCashMovementOp(updated);
                }
                toast.uncertain(t('errors.api.codes.operationUncertain', 'لم يتم تأكيد نتيجة العملية. سيتم التحقق منها قبل إعادة التنفيذ.'));
            } else {
                if (operationId && isDefinitePreCommitRejection(err)) {
                    await pendingFinancialOperationService.markRejected(operationId, err?.code, { serverConfirmedRejection: true, ...cashLease });
                    setActiveCashMovementOp(null);
                } else if (operationId && (err?.code === 'DATABASE_EPOCH_MISMATCH' || err?.code === 'DATABASE_EPOCH_UNVERIFIED')) {
                    const updated = await pendingFinancialOperationService.markNeedsAttention(operationId, err.code, cashLease);
                    if (updated) setActiveCashMovementOp(updated);
                }
                toast.error(msg || t('errors.pos.cashMovementFailed'));
            }
        } finally {
            cashMovementLockRef.current = false;
            setIsSavingCashMovement(false);
        }
    };

    const fallbackPath = getFallbackPathForAccess(permissions, user?.role);
    const showExit = fallbackPath !== '/pos';

    const productOnAdd = useCallback(async (product: Product) => {
        try {
            const result = await api<{ items: ProductAddon[] }>(`/pos/products/${product.id}/addons`);
            if (result.items?.length) {
                setAddonProduct(product);
                setAvailableAddons(result.items);
                return;
            }
        } catch (error: any) {
            toast.error(error?.message || 'تعذر تحميل إضافات المنتج.');
            return;
        }
        addToCart(product);
    }, [addToCart, api, toast]);

    const confirmProductAddons = useCallback((addons: CartAddon[]) => {
        if (!addonProduct) return;
        addToCart(addonProduct, addons);
        setAddonProduct(null);
        setAvailableAddons([]);
    }, [addToCart, addonProduct]);

    const widgetCtx = {
        onSaveOrder: handleSaveOrder,
        onOpenSales: () => setShowSalesDrawer(true),
        onOpenReturns: openReturns,
        onOpenPending: () => setShowPendingDrawer(true),
        onOpenAddons: () => setShowAddonManager(true),
        onPrintLast: handlePrintLast,
        onSendKitchen: handleSendKitchen,
        onCashIn: () => openCashMovement('CASH_IN'),
        onCashOut: () => openCashMovement('CASH_OUT'),
        onEditItemNote: handleEditItemNote,
        onAddProduct: productOnAdd,
        onCloseSession: () => setShowCloseSession(true),
        canCloseSession,
        isSubmitting,
        lastOrder,
        hasPendingCart: cart.length > 0,
        showExit,
        onLogout: logout,
        onExit: () => navigate(fallbackPath),
        session,
        formatCurrency,
        sessionStats,
        cartTotals,
        cartProductIds,
        inventoryRevision,
        canReorderProducts
    };

    if (!session) {
        return (
            <div className="pos-workspace pos-workspace--session-start">
                <div className="pos-workspace__topbar">
                    <POSTopBar
                        session={null}
                        onLogout={logout}
                        onExit={() => navigate(fallbackPath)}
                        showExit={showExit}
                        onCloseSession={() => undefined}
                        onOpenDrawerReport={() => setDrawerReportOpen(true)}
                        canCloseSession={false}
                    />
                </div>
                <POSSessionStart
                    openingCash={openingCash}
                    onOpeningCashChange={(value) => {
                        setOpeningCash(value);
                        if (openingError) setOpeningError('');
                    }}
                    onOpen={handleOpenSession}
                    isOpening={isOpening}
                    stationConflict={stationConflict}
                    error={openingError}
                    sessionContext={{
                        cashierName: user?.username,
                        stationName: workstationKey || undefined
                    }}
                />
            </div>
        );
    }

    return (
        <div className="pos-workspace">
            {useLayoutRenderer ? (
                <POSLayoutRenderer
                    layout={posLayout!}
                    widgetCtx={widgetCtx}
                />
            ) : (
                <>
            <div ref={topbarSectionRef} className="pos-workspace__topbar" aria-hidden={cartDrawerOpen || undefined}>
                <POSTopBar
                    session={session}
                    onLogout={logout}
                    onExit={() => navigate(fallbackPath)}
                    showExit={showExit}
                    onCloseSession={() => setShowCloseSession(true)}
                    onOpenDrawerReport={() => setDrawerReportOpen(true)}
                    canCloseSession={canCloseSession}
                />
            </div>

            {printFailure && (
                <div className="pos-print-failure" role="alert" style={{
                    margin: '8px 12px 0', padding: '10px 12px', borderRadius: 8,
                    border: '1px solid var(--color-danger, #dc2626)',
                    background: 'var(--color-danger-bg, #fef2f2)',
                    display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center', fontSize: 13
                }}>
                    <strong>
                        {t('pos.printFailure.title', `تعذر إكمال طباعة الطلب ${printFailure.orderNumber}:`)}
                    </strong>
                    {printFailure.errors.map(error => (
                        <span key={error.type}>
                            {error.type === 'KOT'
                                ? t('pos.printFailure.kitchen', `المطبخ: ${error.message}`)
                                : t('pos.printFailure.receipt', `الإيصال: ${error.message}`)}
                        </span>
                    ))}
                    <span style={{ marginInlineStart: 'auto', display: 'flex', gap: 8 }}>
                        <Button
                            type="button"
                            variant="secondary"
                            size="sm"
                            disabled={isSubmitting}
                            onClick={() => void (async () => {
                                const retried = await queueOrderPrint(
                                    printFailure.orderId,
                                    printFailure.errors.map(error => error.type),
                                    t('toast.pos.printJobQueued'),
                                    t('errors.pos.printFailed')
                                );
                                if (retried) setPrintFailure(null);
                            })()}
                        >
                            {t('pos.printFailure.retry', 'إعادة المحاولة')}
                        </Button>
                        <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            onClick={() => navigate('/printers/jobs')}
                        >
                            {t('pos.printFailure.openJobs', 'مهام الطباعة')}
                        </Button>
                        <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            onClick={() => setPrintFailure(null)}
                        >
                            {t('common.dismiss', 'إغلاق')}
                        </Button>
                    </span>
                </div>
            )}

            <div ref={actionsSectionRef} className="pos-workspace__actions" aria-hidden={cartDrawerOpen || undefined}>
                <POSQuickActions 
                    onOpenSales={() => setShowSalesDrawer(true)}
                    onOpenReturns={openReturns}
                    onOpenPending={() => setShowPendingDrawer(true)}
                    onOpenAddons={() => setShowAddonManager(true)}
                    onPrintLast={handlePrintLast}
                    onSendKitchen={handleSendKitchen}
                    onCashIn={() => openCashMovement('CASH_IN')}
                    onCashOut={() => openCashMovement('CASH_OUT')}
                    onWhatsApp={handleWhatsAppConfirmation}
                    whatsappEnabled={whatsappManualEnabled}
                    isSubmitting={isSubmitting}
                    lastOrder={lastOrder}
                    hasPendingCart={cart.length > 0}
                    printReceiptShortcut={posShortcuts.printReceipt}
                    printKitchenShortcut={posShortcuts.printKOT}
                />
            </div>

            <div ref={productsSectionRef} className="pos-workspace__products" aria-hidden={cartDrawerOpen || undefined}>
                <OrderPad
                    onAdd={productOnAdd}
                    formatCurrency={formatCurrency}
                    cartProductIds={cartProductIds}
                    inventoryRevision={inventoryRevision}
                    canReorderProducts={canReorderProducts}
                />
            </div>

            {cartDrawerOpen && (
                <div
                    className="pos-cart-drawer-backdrop"
                    aria-hidden="true"
                    onClick={() => setCartDrawerOpen(false)}
                />
            )}
            <div
                ref={cartDrawerRef}
                role={cartDrawerOpen ? 'dialog' : undefined}
                aria-modal={cartDrawerOpen ? true : undefined}
                aria-label={cartDrawerOpen ? t('pos.currentOrder', 'الطلب الحالي') : undefined}
                className={`pos-workspace__cart ${cartDrawerOpen ? 'pos-workspace__cart--open' : ''}`}
            >
                <div className="pos-cart-drawer-close">
                    <span>{t('pos.currentOrder', 'الطلب الحالي')}</span>
                    <button
                        type="button"
                        className="pos-cart-drawer-close__btn"
                        onClick={() => setCartDrawerOpen(false)}
                    >
                        {t('common.close', 'إغلاق')} ✕
                    </button>
                </div>
                <CartPanel
                    onEditItemNote={handleEditItemNote}
                    isSubmitting={isSubmitting}
                    onSubmit={handleSaveOrder}
                    saveShortcut={posShortcuts.saveOrder}
                />
            </div>

            <div className="pos-mobile-cart-bar">
                <div className="pos-mobile-cart-bar__summary">
                    <span className="pos-mobile-cart-bar__count">
                        {cartTotals.itemCount}
                    </span>
                    <span className="pos-mobile-cart-bar__total">
                        <bdi dir="ltr">{formatCurrency(cartTotals.finalTotal)}</bdi>
                    </span>
                </div>
                <button
                    ref={mobileCartBtnRef}
                    type="button"
                    className="pos-mobile-cart-bar__btn"
                    onClick={() => setCartDrawerOpen(prev => !prev)}
                    aria-expanded={cartDrawerOpen}
                >
                    {cartDrawerOpen ? t('common.close') : t('pos.openCart', 'السلة والدفع')}
                </button>
            </div>

            <div className="pos-workspace__status">
                <POSStatusBar stats={sessionStats} />
            </div>
            </>)}

            <LineNoteModal
                isOpen={lineNoteModalOpen}
                onClose={() => setLineNoteModalOpen(false)}
                item={lineNoteItem}
                onSave={handleSaveItemNote}
            />
            <SalesDrawer
                isOpen={showSalesDrawer}
                onClose={() => setShowSalesDrawer(false)}
                onInitiateReturn={initiateReturn}
                sessionId={session.id}
                onOrderChanged={handleInventoryOperationCompleted}
            />
            <ReturnsDrawer
                isOpen={showReturnsDrawer}
                onClose={() => setShowReturnsDrawer(false)}
                initialRequest={returnRequest}
                onCompleted={handleInventoryOperationCompleted}
            />
            <PendingDeliveryDrawer
                isOpen={showPendingDrawer}
                onClose={() => setShowPendingDrawer(false)}
                onCompleted={handleInventoryOperationCompleted}
            />
            <ProductAddonPickerModal
                isOpen={Boolean(addonProduct)}
                product={addonProduct}
                addons={availableAddons}
                onClose={() => {
                    setAddonProduct(null);
                    setAvailableAddons([]);
                }}
                onConfirm={confirmProductAddons}
            />
            <POSAddonManagementModal
                isOpen={showAddonManager}
                onClose={() => setShowAddonManager(false)}
            />
            <Modal
                isOpen={showPrintDecision}
                onClose={cancelPrintDecision}
                title={t('pos.printPrompt.title')}
                size="sm"
                closeOnOverlayClick={false}
                closeOnEscape={!isSubmitting}
                preventClose={isSubmitting}
                closeLabel={t('pos.printPrompt.cancelAndReturn', 'إلغاء والعودة إلى الطلب')}
                className="pos-print-confirm"
                footer={(
                    <div className="pos-print-confirm__actions">
                        <Button
                            type="button"
                            variant="ghost"
                            disabled={isSubmitting}
                            onClick={cancelPrintDecision}
                        >
                            {t('pos.printPrompt.cancelAndReturn', 'إلغاء والعودة إلى الطلب')}
                        </Button>
                        <Button
                            type="button"
                            variant="secondary"
                            disabled={isSubmitting}
                            onClick={() => void handlePrintDecision(false)}
                        >
                            {t('pos.printPrompt.no')}
                        </Button>
                        <Button
                            type="button"
                            variant="primary"
                            isLoading={isSubmitting}
                            disabled={!canPrintOrder}
                            onClick={() => void handlePrintDecision(true)}
                        >
                            {t('pos.printPrompt.yes')}
                        </Button>
                    </div>
                )}
            >
                <div className="pos-print-confirm__body">
                    <strong>{t('pos.printPrompt.question')}</strong>
                    <p>{t('pos.printPrompt.routingHint')}</p>
                    <p className="pos-print-confirm__kitchen-note">
                        {printDecisionKitchen === 'PRINT'
                            ? t('pos.printPrompt.kitchenAutoNote', 'ستُرسل ورقة المطبخ تلقائياً حسب إعداد المطبخ، وهذا السؤال يخص الإيصال فقط.')
                            : t('pos.printPrompt.kitchenOffNote', 'لن تُرسل ورقة مطبخ لهذا الطلب (إعداد المطبخ: عدم الطباعة).')}
                    </p>
                    {!canPrintOrder && <p className="pos-print-confirm__warning">{t('errors.pos.noPrintPermission')}</p>}
                </div>
            </Modal>
            <POSCashMovementDialog
                type={cashMovementType}
                amount={cashMovementAmount}
                reason={cashMovementReason}
                isSaving={isSavingCashMovement}
                onAmountChange={(val) => {
                    if (activeCashMovementOp?.status === 'UNCERTAIN') return;
                    setCashMovementAmount(val);
                }}
                onReasonChange={(val) => {
                    if (activeCashMovementOp?.status === 'UNCERTAIN') return;
                    setCashMovementReason(val);
                }}
                onClose={() => {
                    setCashMovementType(null);
                }}
                onSave={() => void handleSaveCashMovement()}
            />
            <POSCloseSessionDialog
                isOpen={showCloseSession}
                phase={closePhase}
                result={closeResult}
                closingCash={closingCash}
                notes={closingNotes}
                reason={closingReason}
                error={closeError}
                isClosing={isClosing}
                totalSales={sessionStats.totalSales}
                formatCurrency={formatCurrency}
                onClosingCashChange={setClosingCash}
                onNotesChange={setClosingNotes}
                onReasonChange={setClosingReason}
                onClose={resetCloseSession}
                onSubmit={() => void requestCloseSession()}
            />
            <ManagerApprovalModal
                isOpen={approvalConfig?.isOpen || false}
                onClose={() => {
                    setApprovalConfig(null);
                }}
                onApprove={async (creds) => {
                    if (approvalConfig) {
                        setApprovalConfig({ ...approvalConfig, loading: true, error: '' });
                        try {
                            await approvalConfig.onApprove(creds);
                            setApprovalConfig(null);
                        } catch (err: any) {
                            setApprovalConfig(prev => prev ? { ...prev, loading: false, error: err?.message || '' } : null);
                        }
                    }
                }}
                title={approvalConfig?.title}
                description={approvalConfig?.description}
                requireReason={approvalConfig?.requireReason}
                loading={approvalConfig?.loading}
                error={approvalConfig?.error}
            />
            <POSSessionDrawerReportModal
                isOpen={drawerReportOpen}
                onClose={() => setDrawerReportOpen(false)}
                sessionId={session?.id || null}
            />
            {confirmationDialog}
        </div>
    );
};

export default POSPage;
