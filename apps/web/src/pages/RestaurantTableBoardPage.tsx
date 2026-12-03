import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Button, Card, CardContent, CardHeader, CardTitle, Input, Modal, PageHeader, Select, StatusBadge, useToast } from '@dms/ui';
import {
    MergePOSOrdersBody,
    MergePOSOrdersResult,
    PERMISSIONS,
    POSOrderDetails,
    SplitPOSOrderBody,
    SplitPOSOrderResult
} from '@dms/shared';
import { BackButton } from '../components/BackButton';
import { useApi } from '../hooks/useApi';
import { useNavigate } from 'react-router-dom';
import { useRealtimeEvents, RealtimeEvent } from '../hooks/useRealtimeEvents';
import { useAuth } from '../context/AuthContext';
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
    requireVerifiedServerIdentity,
    resolveActiveApiBaseUrl
} from '../services/outboxSyncService';
import '../styles/InventoryPage.css';
import '../styles/RestaurantTableBoardPage.css';

type TableStatus = 'FREE' | 'OCCUPIED' | 'RESERVED' | 'CLEANING' | 'DISABLED';

type BoardTable = {
    id: number;
    table_number: string;
    display_name?: string | null;
    seats: number;
    status: TableStatus;
    session?: {
        id: string;
        order_id?: string | null;
        order_number?: string | null;
        opened_at?: string;
        total_amount?: number | null;
        payment_status?: string | null;
        order_status?: string | null;
        bills?: BoardBill[];
    } | null;
};

type BoardBill = {
    id: string;
    order_number: string;
    status: string;
    payment_status: string;
    total_amount: number;
    total_before_discount?: number | null;
    discount_amount?: number | null;
    service_charge?: number | null;
    tips_amount?: number | null;
    split_from_order_id?: string | null;
};

type BoardArea = {
    id: number;
    name: string;
    tables: BoardTable[];
};

type BoardResponse = {
    areas: BoardArea[];
    unassignedTables: BoardTable[];
};

const statusLabels: Record<TableStatus, string> = {
    FREE: 'متاحة',
    OCCUPIED: 'مشغولة',
    RESERVED: 'محجوزة',
    CLEANING: 'تنظيف',
    DISABLED: 'معطلة'
};

export const RestaurantTableBoardPage: React.FC = () => {
    const api = useApi();
    const navigate = useNavigate();
    const toast = useToast();
    const { hasPermission, user } = useAuth();
    const [board, setBoard] = useState<BoardResponse>({ areas: [], unassignedTables: [] });
    const [isLoading, setIsLoading] = useState(true);
    const [error, setError] = useState('');
    const [busyAction, setBusyAction] = useState<string | null>(null);
    const [settleTable, setSettleTable] = useState<BoardTable | null>(null);
    const [settleOrderId, setSettleOrderId] = useState('');
    const [settleMethod, setSettleMethod] = useState<'CASH' | 'CARD' | 'TRANSFER' | 'CREDIT'>('CASH');
    const [settleCustomerId, setSettleCustomerId] = useState<number | null>(null);
    const [settleCustomerName, setSettleCustomerName] = useState<string>('');
    const [settleCustomerQuery, setSettleCustomerQuery] = useState('');
    const [settleCustomers, setSettleCustomers] = useState<Array<{ id: number; name: string; phone?: string | null }>>([]);
    const [pendingSettleOp, setPendingSettleOp] = useState<PendingFinancialOperation | null>(null);
    const settleLockRef = useRef<boolean>(false);
    const [transferTable, setTransferTable] = useState<BoardTable | null>(null);
    const [transferTargetId, setTransferTargetId] = useState('');
    const [splitTable, setSplitTable] = useState<BoardTable | null>(null);
    const [splitOrderId, setSplitOrderId] = useState('');
    const [splitOrder, setSplitOrder] = useState<POSOrderDetails | null>(null);
    const [splitQuantities, setSplitQuantities] = useState<Record<number, string>>({});
    const [splitReason, setSplitReason] = useState('');
    const [splitLoading, setSplitLoading] = useState(false);
    const [mergeTable, setMergeTable] = useState<BoardTable | null>(null);
    const [mergeSourceOrderIds, setMergeSourceOrderIds] = useState<string[]>([]);
    const [mergeReason, setMergeReason] = useState('');

    const runAction = async (key: string, action: () => Promise<void>, successMessage?: string): Promise<boolean> => {
        if (busyAction) return false;
        setBusyAction(key);
        setError('');
        try {
            await action();
            if (successMessage) toast.success(successMessage);
            await loadBoard();
            return true;
        } catch (err: any) {
            const message = err?.message || 'تعذر تنفيذ العملية.';
            setError(message);
            toast.error(message);
            return false;
        } finally {
            setBusyAction(null);
        }
    };

    const loadBoard = useCallback(async () => {
        setIsLoading(true);
        setError('');
        try {
            const data = await api<BoardResponse>('/restaurant/tables/board');
            setBoard({ areas: data.areas || [], unassignedTables: data.unassignedTables || [] });
        } catch (err: any) {
            setError(err?.message || 'تعذر تحميل لوحة الطاولات.');
        } finally {
            setIsLoading(false);
        }
    }, [api]);

    useEffect(() => {
        loadBoard();
    }, [loadBoard]);

    const handleRealtimeEvent = useCallback((event: RealtimeEvent) => {
        if (event.type === 'table.status.changed' || event.type === 'order.updated' || event.type === 'order.voided') {
            loadBoard();
        }
    }, [loadBoard]);

    const tableEventTypes = useMemo(() => ['table.status.changed', 'order.updated', 'order.voided'], []);
    useRealtimeEvents('/events', tableEventTypes, handleRealtimeEvent);

    const allTables = useMemo(
        () => [...board.areas.flatMap(area => area.tables), ...board.unassignedTables],
        [board]
    );

    const summary = useMemo(() => ({
        free: allTables.filter(table => table.status === 'FREE').length,
        occupied: allTables.filter(table => table.status === 'OCCUPIED').length,
        reserved: allTables.filter(table => table.status === 'RESERVED').length
    }), [allTables]);

    const isSettled = (table: BoardTable) => {
        if (!table.session?.order_id) return true;
        if (table.session.order_status === 'VOID') return true;
        return table.session.payment_status === 'PAID';
    };

    const getUnpaidBills = (table: BoardTable): BoardBill[] => {
        const bills = table.session?.bills || [];
        if (bills.length > 0) {
            return bills.filter(bill => bill.status === 'OPEN_CHECK' && bill.payment_status === 'UNPAID');
        }
        if (!table.session?.order_id || isSettled(table)) return [];
        return [{
            id: table.session.order_id,
            order_number: table.session.order_number || table.session.order_id,
            status: table.session.order_status || 'OPEN_CHECK',
            payment_status: table.session.payment_status || 'UNPAID',
            total_amount: Number(table.session.total_amount || 0)
        }];
    };

    const formatMoney = (value: number) => Number(value || 0).toLocaleString('en-US', {
        maximumFractionDigits: 3
    });

    const formatOpenDuration = (openedAt?: string) => {
        if (!openedAt) return '—';
        const elapsedMinutes = Math.max(0, Math.floor((Date.now() - new Date(openedAt).getTime()) / 60_000));
        if (elapsedMinutes < 60) return `${elapsedMinutes} د`;
        const hours = Math.floor(elapsedMinutes / 60);
        const minutes = elapsedMinutes % 60;
        return `${hours} س ${minutes} د`;
    };

    const openSettlement = (table: BoardTable, preferredOrderId?: string) => {
        const bills = getUnpaidBills(table);
        if (bills.length === 0) return;
        setSettleMethod('CASH');
        setSettleOrderId(preferredOrderId && bills.some(bill => bill.id === preferredOrderId)
            ? preferredOrderId
            : bills[0].id);
        setSettleTable(table);
    };

    const loadSplitOrder = async (orderId: string) => {
        if (!orderId) return;
        setSplitLoading(true);
        setSplitOrder(null);
        setSplitQuantities({});
        try {
            const detail = await api<POSOrderDetails>(`/pos/orders/${orderId}`);
            setSplitOrder(detail);
        } catch (err: any) {
            const message = err?.message || 'تعذر تحميل تفاصيل الفاتورة.';
            setError(message);
            toast.error(message);
        } finally {
            setSplitLoading(false);
        }
    };

    const openSplit = (table: BoardTable) => {
        const bills = getUnpaidBills(table);
        if (bills.length === 0) return;
        const orderId = bills[0].id;
        setSplitTable(table);
        setSplitOrderId(orderId);
        setSplitReason('');
        void loadSplitOrder(orderId);
    };

    const closeSplit = () => {
        setSplitTable(null);
        setSplitOrderId('');
        setSplitOrder(null);
        setSplitQuantities({});
        setSplitReason('');
    };

    const splitPreview = useMemo(() => {
        if (!splitOrder) return { selectedQuantity: 0, selectedSubtotal: 0, allocated: 0, remaining: 0 };
        const selected = splitOrder.lines.reduce((summary, line) => {
            const requested = Number(splitQuantities[line.id] || 0);
            const quantity = Number.isFinite(requested) ? Math.min(Math.max(requested, 0), Number(line.quantity)) : 0;
            summary.selectedQuantity += quantity;
            summary.selectedSubtotal += quantity * Number(line.unit_price || 0);
            return summary;
        }, { selectedQuantity: 0, selectedSubtotal: 0 });
        const subtotal = Number(splitOrder.total_before_discount || splitOrder.lines.reduce(
            (sum, line) => sum + Number(line.total || 0), 0
        ));
        const totalQuantity = splitOrder.lines.reduce((sum, line) => sum + Number(line.quantity || 0), 0);
        const ratio = subtotal > 0
            ? selected.selectedSubtotal / subtotal
            : (totalQuantity > 0 ? selected.selectedQuantity / totalQuantity : 0);
        const allocated = Number(splitOrder.total_amount || 0) * ratio;
        return {
            ...selected,
            allocated,
            remaining: Number(splitOrder.total_amount || 0) - allocated
        };
    }, [splitOrder, splitQuantities]);

    const splitValidation = useMemo(() => {
        if (!splitOrder) return { valid: false, message: '' };
        let selected = 0;
        let total = 0;
        for (const line of splitOrder.lines) {
            const quantity = Number(splitQuantities[line.id] || 0);
            total += Number(line.quantity || 0);
            if (!Number.isFinite(quantity) || quantity < 0 || quantity > Number(line.quantity)) {
                return { valid: false, message: `الكمية المحددة للصنف «${line.product_name}» غير صالحة.` };
            }
            selected += quantity;
        }
        if (selected <= 0) return { valid: false, message: 'حدد كمية من صنف واحد على الأقل.' };
        if (selected >= total - 0.000001) return { valid: false, message: 'اترك صنفاً أو كمية في الفاتورة الأصلية.' };
        return { valid: true, message: '' };
    }, [splitOrder, splitQuantities]);

    const confirmSplit = async () => {
        if (!splitOrder || !splitTable) return;
        const body: SplitPOSOrderBody = {
            lines: splitOrder.lines
                .map(line => ({ orderLineId: line.id, quantity: Number(splitQuantities[line.id] || 0) }))
                .filter(line => Number.isFinite(line.quantity) && line.quantity > 0),
            reason: splitReason.trim() || undefined
        };
        const succeeded = await runAction(`split-${splitOrder.id}`, async () => {
            const result = await api<SplitPOSOrderResult>(`/pos/orders/${splitOrder.id}/split`, {
                method: 'POST',
                body: JSON.stringify(body)
            });
            toast.success(
                `تم إنشاء الفاتورة ${result.orderNumber} بقيمة ${formatMoney(result.created.total)}، والمتبقي ${formatMoney(result.original.total)}.`
            );
        });
        if (succeeded) closeSplit();
    };

    const openMerge = (table: BoardTable) => {
        setMergeTable(table);
        setMergeSourceOrderIds([]);
        setMergeReason('');
    };

    const closeMerge = () => {
        setMergeTable(null);
        setMergeSourceOrderIds([]);
        setMergeReason('');
    };

    const toggleMergeSource = (orderId: string) => {
        setMergeSourceOrderIds(current => current.includes(orderId)
            ? current.filter(id => id !== orderId)
            : [...current, orderId]);
    };

    const openTable = async (table: BoardTable) => {
        if (table.status === 'OCCUPIED' || table.status === 'DISABLED') return;
        await runAction(`open-${table.id}`, async () => {
            await api(`/restaurant/tables/${table.id}/open`, { method: 'POST', body: JSON.stringify({}) });
        }, 'تم فتح الجلسة.');
    };

    const closeTable = async (table: BoardTable) => {
        if (!table.session?.id) return;
        await runAction(`close-${table.id}`, async () => {
            await api(`/restaurant/table-sessions/${table.session!.id}/close`, {
                method: 'POST',
                body: JSON.stringify({ notes: 'إغلاق من لوحة الطاولات' })
            });
        }, 'تم إغلاق الجلسة.');
    };

    const openBill = (table: BoardTable) => {
        navigate(`/pos?tableId=${table.id}`);
    };

    useEffect(() => {
        if (!settleTable || !settleOrderId) {
            setSettleCustomerId(null);
            setSettleCustomerName('');
            setSettleCustomerQuery('');
            setSettleCustomers([]);
            setPendingSettleOp(null);
            return;
        }
        let cancelled = false;
        void api<{ customer_id?: number | null; customer_name_snapshot?: string | null }>(`/pos/orders/${settleOrderId}`)
            .then((detail) => {
                if (cancelled) return;
                const cid = detail?.customer_id ?? null;
                setSettleCustomerId(cid);
                setSettleCustomerName(detail?.customer_name_snapshot || '');
                setSettleCustomerQuery(detail?.customer_name_snapshot || '');
            })
            .catch(() => undefined);
        return () => { cancelled = true; };
    }, [api, settleOrderId, settleTable]);

    useEffect(() => {
        if (!settleTable || settleMethod !== 'CREDIT') return;
        let cancelled = false;
        const q = settleCustomerQuery.trim();
        const timer = setTimeout(() => {
            void api<{ items: Array<{ id: number; name: string; phone?: string | null }> }>(
                `/customers?search=${encodeURIComponent(q)}&pageSize=20`
            ).then((res) => {
                if (!cancelled) setSettleCustomers(res.items || []);
            }).catch(() => {
                if (!cancelled) setSettleCustomers([]);
            });
        }, 180);
        return () => {
            cancelled = true;
            clearTimeout(timer);
        };
    }, [api, settleCustomerQuery, settleMethod, settleTable]);

    const confirmSettle = async () => {
        if (settleLockRef.current || !settleTable || !settleOrderId || !user) return;
        const selectedBill = getUnpaidBills(settleTable).find(bill => bill.id === settleOrderId);
        if (!selectedBill) return;
        if (settleMethod === 'CREDIT' && !settleCustomerId) {
            const msg = 'اختيار العميل مطلوب عند التحصيل الآجل.';
            setError(msg);
            toast.error(msg);
            return;
        }
        settleLockRef.current = true;
        let activeOpId = pendingSettleOp?.operationId;
        try {
            const succeeded = await runAction(`settle-${settleOrderId}`, async () => {
                const stationId = (typeof localStorage !== 'undefined' ? localStorage.getItem('pos_station_id') : null) || undefined;
                const sessionQuery = stationId ? `?stationId=${encodeURIComponent(stationId)}&strictStation=true` : '';
                const activeSession = await api<{ id: string; branch_id: number; station_id?: string | null; status: string } | null>(
                    `/pos/sessions/active${sessionQuery}`
                );
                if (!activeSession || activeSession.status !== 'OPEN') {
                    throw new Error('لا توجد جلسة صندوق مفتوحة على هذه المحطة؛ افتح جلسة صندوق أولاً.');
                }

                const identity = await requireVerifiedServerIdentity(resolveActiveApiBaseUrl(), { requireLiveIdentity: true });
                const rawPayload = {
                    orderId: settleOrderId,
                    sessionId: activeSession.id,
                    paymentMethod: settleMethod,
                    amount: Number(selectedBill.total_amount || 0),
                    customerId: settleCustomerId ?? undefined
                };

                const { operation, blockedByUnresolved } = await pendingFinancialOperationService.prepareOperation({
                    operationType: 'POS_TABLE_SETTLEMENT',
                    installationId: identity.installationId,
                    databaseEpoch: identity.databaseEpoch,
                    userId: Number(user.id),
                    branchId: Number(activeSession.branch_id ?? user.branch_id ?? 1),
                    stationId: activeSession.station_id ?? stationId,
                    sessionId: activeSession.id,
                    resourceId: settleOrderId,
                    payload: rawPayload,
                    existingOperationId: pendingSettleOp?.operationId
                });
                activeOpId = operation.operationId;
                setPendingSettleOp(operation);

                if (blockedByUnresolved) {
                    throw new Error('OPERATION_UNCERTAIN');
                }

                if (operation.status === 'UNCERTAIN') {
                    try {
                        const lookup = await api<{ status?: string; errorCode?: string; result?: any }>(
                            `/operations/POS_TABLE_SETTLEMENT/${encodeURIComponent(operation.operationId)}`
                        );
                        if (lookup?.status === 'COMMITTED') {
                            await pendingFinancialOperationService.markCommitted(operation.operationId, lookup.result || lookup, { reconciliationVerified: true });
                            setPendingSettleOp(null);
                            return;
                        }
                        if (lookup?.status === 'REJECTED') {
                            await pendingFinancialOperationService.markRejected(operation.operationId, lookup.errorCode, { serverConfirmedRejection: true });
                            setPendingSettleOp(null);
                            throw new Error(lookup.errorCode || 'تم رفض العملية على الخادم.');
                        }
                    } catch (lookupErr) {
                        if (lookupErr instanceof Error && lookupErr.message && lookupErr.message !== 'OPERATION_UNCERTAIN') {
                            throw lookupErr;
                        }
                    }
                }

                const sendPayload = operation.status === 'UNCERTAIN' ? operation.payload : rawPayload;
                const settleLease = { ownerId: getSubmissionRuntimeOwnerId(), attemptId: generateOperationUuid() };
                const leasedOp = await pendingFinancialOperationService.markSubmitting(operation.operationId, settleLease);
                if (!verifyOwnedActiveLease(leasedOp, settleLease.ownerId, settleLease.attemptId)) {
                    throw new Error('SUBMISSION_LEASE_MISMATCH');
                }

                try {
                    const res = await api(`/pos/orders/${settleOrderId}/settle`, {
                        method: 'POST',
                        headers: {
                            'Content-Type': 'application/json',
                            'X-DMS-Database-Epoch': operation.databaseEpoch,
                            'X-DMS-Installation-Id': operation.installationId
                        },
                        body: JSON.stringify({
                            paymentMethod: sendPayload.paymentMethod,
                            amount: sendPayload.amount,
                            sessionId: operation.sessionId,
                            customerId: sendPayload.customerId,
                            clientOperationUuid: operation.operationId
                        })
                    });
                    await pendingFinancialOperationService.markCommitted(operation.operationId, res, settleLease);
                    setPendingSettleOp(null);
                } catch (err: any) {
                    if (activeOpId && isUncertainSubmissionError(err)) {
                        const updated = await pendingFinancialOperationService.markUncertain(activeOpId, err?.code || 'OPERATION_UNCERTAIN', undefined, settleLease);
                        if (updated) setPendingSettleOp(updated);
                    } else if (activeOpId && isDefinitePreCommitRejection(err)) {
                        await pendingFinancialOperationService.markRejected(activeOpId, err?.code, { serverConfirmedRejection: true, ...settleLease });
                        setPendingSettleOp(null);
                    } else if (activeOpId && (err?.code === 'DATABASE_EPOCH_MISMATCH' || err?.code === 'DATABASE_EPOCH_UNVERIFIED')) {
                        const updated = await pendingFinancialOperationService.markNeedsAttention(activeOpId, err.code, settleLease);
                        if (updated) setPendingSettleOp(updated);
                    }
                    throw err;
                }
            }, 'تم تحصيل الفاتورة المحددة بالكامل.');
            if (succeeded) {
                setSettleTable(null);
                setSettleOrderId('');
                setSettleCustomerId(null);
                setPendingSettleOp(null);
            }
        } finally {
            settleLockRef.current = false;
        }
    };

    const confirmTransfer = async () => {
        if (!transferTable?.session?.id || !transferTargetId) return;
        const sessionId = transferTable.session.id;
        const targetId = Number(transferTargetId);
        const succeeded = await runAction(`transfer-${transferTable.id}`, async () => {
            await api(`/restaurant/table-sessions/${sessionId}/transfer`, {
                method: 'POST',
                body: JSON.stringify({ newTableId: targetId, notes: 'نقل من لوحة الطاولات' })
            });
        }, 'تم نقل الجلسة.');
        if (succeeded) {
            setTransferTable(null);
            setTransferTargetId('');
        }
    };

    const freeTables = useMemo(
        () => [...board.areas.flatMap(area => area.tables), ...board.unassignedTables]
            .filter(table => table.status === 'FREE'),
        [board]
    );

    const mergeCandidates = useMemo(() => {
        if (!mergeTable) return [];
        return allTables
            .filter(table => table.id !== mergeTable.id && table.status === 'OCCUPIED')
            .map(table => ({ table, bills: getUnpaidBills(table) }))
            .filter(candidate => candidate.bills.length === 1);
    }, [allTables, mergeTable]);

    const mergePreview = useMemo(() => {
        if (!mergeTable) return { target: 0, sources: 0, result: 0 };
        const target = getUnpaidBills(mergeTable).reduce((sum, bill) => sum + Number(bill.total_amount || 0), 0);
        const sources = mergeCandidates.reduce((sum, candidate) => (
            mergeSourceOrderIds.includes(candidate.bills[0].id)
                ? sum + Number(candidate.bills[0].total_amount || 0)
                : sum
        ), 0);
        return { target, sources, result: target + sources };
    }, [mergeCandidates, mergeSourceOrderIds, mergeTable]);

    const confirmMerge = async () => {
        if (!mergeTable || mergeSourceOrderIds.length === 0) return;
        const targetBills = getUnpaidBills(mergeTable);
        if (targetBills.length !== 1) {
            toast.error('حصّل الفواتير المقسمة داخل الطاولة قبل دمجها مع طاولة أخرى.');
            return;
        }
        const body: MergePOSOrdersBody = {
            targetOrderId: targetBills[0].id,
            sourceOrderIds: mergeSourceOrderIds,
            reason: mergeReason.trim() || undefined
        };
        const succeeded = await runAction(`merge-${mergeTable.id}`, async () => {
            const result = await api<MergePOSOrdersResult>('/pos/orders/merge', {
                method: 'POST',
                body: JSON.stringify(body)
            });
            toast.success(`تم الدمج بقيمة ${formatMoney(result.totals.total)} دون إعادة خصم المخزون أو إرسال المطبخ.`);
        });
        if (succeeded) closeMerge();
    };

    const selectedSettlementBill = settleTable
        ? getUnpaidBills(settleTable).find(bill => bill.id === settleOrderId)
        : undefined;

    const renderTable = (table: BoardTable) => {
        const settled = isSettled(table);
        const unpaidBills = getUnpaidBills(table);
        const balance = table.session?.order_id && !settled
            ? Number(table.session.total_amount || 0)
            : 0;
        const operationalStatus = (() => {
            if (table.status === 'FREE') return { label: statusLabels.FREE, variant: 'success' as const };
            if (table.status === 'OCCUPIED') {
                if (table.session?.order_id && !settled) {
                    return { label: 'بانتظار التحصيل', variant: 'warning' as const };
                }
                return { label: statusLabels.OCCUPIED, variant: 'danger' as const };
            }
            if (table.status === 'RESERVED' || table.status === 'CLEANING') {
                return { label: `${statusLabels[table.status]} · تحتاج مراجعة`, variant: 'warning' as const };
            }
            return { label: statusLabels[table.status], variant: 'info' as const };
        })();
        return (
        <div key={table.id} className={`table-board-tile table-board-tile--${table.status.toLowerCase()}`}>
            <div className="table-board-tile__header">
                <div>
                    <div className="table-board-tile__number">{table.display_name || table.table_number}</div>
                    <div className="table-board-tile__meta">
                        <bdi dir="ltr">{table.seats}</bdi> مقاعد
                        {table.session?.opened_at ? <> • مفتوحة منذ <bdi dir="ltr">{formatOpenDuration(table.session.opened_at)}</bdi></> : null}
                    </div>
                </div>
                <StatusBadge variant={operationalStatus.variant} size="sm">
                    {operationalStatus.label}
                </StatusBadge>
            </div>
            {table.session?.order_number && (
                <div className="table-board-tile__order">
                    الطلب: {table.session.order_number}
                    {unpaidBills.length > 1 && <span className="table-board-tile__bill-count">{unpaidBills.length} فواتير</span>}
                </div>
            )}
            {table.session?.order_id && !settled && (
                <div className="table-board-tile__balance">
                    الرصيد غير المدفوع: <bdi dir="ltr">{formatMoney(balance)}</bdi>
                </div>
            )}
            <div className="table-board-tile__actions">
                {table.status === 'FREE' || table.status === 'RESERVED' || table.status === 'CLEANING' ? (
                    hasPermission(PERMISSIONS.REST_TABLE_OPEN) ? (
                        <Button variant="primary" size="sm" isLoading={busyAction === `open-${table.id}`} onClick={() => openTable(table)}>
                            فتح جلسة
                        </Button>
                    ) : <span className="table-board-tile__disabled">للعرض فقط</span>
                ) : table.status === 'OCCUPIED' && table.session?.id ? (
                    <>
                        {hasPermission(PERMISSIONS.POS_SALE) && (
                            <Button variant="primary" size="sm" onClick={() => openBill(table)}>
                                فتح الحساب
                            </Button>
                        )}
                        {!settled && hasPermission(PERMISSIONS.POS_SALE) && (
                            <Button variant="secondary" size="sm" isLoading={Boolean(busyAction?.startsWith('settle-'))} onClick={() => openSettlement(table)}>
                                تحصيل الحساب
                            </Button>
                        )}
                        {!settled && hasPermission(PERMISSIONS.POS_ORDER_SPLIT) && (
                            <Button variant="ghost" size="sm" onClick={() => openSplit(table)}>
                                تقسيم
                            </Button>
                        )}
                        {!settled && hasPermission(PERMISSIONS.POS_ORDER_MERGE) && unpaidBills.length === 1 && (
                            <Button variant="ghost" size="sm" onClick={() => openMerge(table)}>
                                دمج
                            </Button>
                        )}
                        {hasPermission(PERMISSIONS.REST_TABLE_TRANSFER) && (
                            <Button variant="ghost" size="sm" onClick={() => { setTransferTargetId(''); setTransferTable(table); }}>
                                نقل الطاولة
                            </Button>
                        )}
                        {hasPermission(PERMISSIONS.REST_TABLE_CLOSE) && (
                            <Button
                                variant="secondary"
                                size="sm"
                                isLoading={busyAction === `close-${table.id}`}
                                disabled={!settled}
                                title={settled ? undefined : 'لا يمكن الإغلاق قبل تسوية جميع الفواتير غير المدفوعة'}
                                onClick={() => closeTable(table)}
                            >
                                إغلاق الجلسة
                            </Button>
                        )}
                    </>
                ) : (
                    <span className="table-board-tile__disabled">غير متاح</span>
                )}
            </div>
        </div>
        );
    };

    return (
        <div className="inventory-page table-board-page">
            <PageHeader
                title="لوحة طاولات المطعم"
                subtitle="متابعة حالة الصالة وفتح أو إغلاق جلسات الطاولات"
                backButton={<BackButton />}
                actions={<Button variant="secondary" onClick={loadBoard}>تحديث</Button>}
            />

            {error && <div className="inventory-page__error">{error}</div>}

            <div className="inventory-page__summary table-board-summary">
                <div className="inventory-page__summary-item">
                    <span className="inventory-page__summary-label">متاحة</span>
                    <span className="inventory-page__summary-value">{summary.free}</span>
                    <span className="inventory-page__summary-hint">جاهزة لاستقبال طلب جديد</span>
                </div>
                <div className="inventory-page__summary-item">
                    <span className="inventory-page__summary-label">مشغولة</span>
                    <span className="inventory-page__summary-value">{summary.occupied}</span>
                    <span className="inventory-page__summary-hint">لديها جلسة مفتوحة</span>
                </div>
                <div className="inventory-page__summary-item">
                    <span className="inventory-page__summary-label">محجوزة</span>
                    <span className="inventory-page__summary-value">{summary.reserved}</span>
                    <span className="inventory-page__summary-hint">تحتاج قرار تشغيل</span>
                </div>
            </div>

            {isLoading ? (
                <div className="inventory-page__loading">جاري تحميل لوحة الطاولات...</div>
            ) : allTables.length === 0 ? (
                <Card>
                    <CardContent>
                        <div className="inventory-page__empty">
                            <div className="inventory-page__empty-title">لا توجد طاولات معرفة</div>
                            <div className="inventory-page__empty-description">أضف الطاولات من صفحة إدارة الطاولات قبل تشغيل اللوحة.</div>
                        </div>
                    </CardContent>
                </Card>
            ) : (
                <>
                    {board.areas.map(area => (
                        <Card key={area.id}>
                            <CardHeader>
                                <CardTitle>{area.name}</CardTitle>
                            </CardHeader>
                            <CardContent>
                                <div className="table-board-grid">
                                    {area.tables.map(renderTable)}
                                </div>
                            </CardContent>
                        </Card>
                    ))}
                    {board.unassignedTables.length > 0 && (
                        <Card>
                            <CardHeader>
                                <CardTitle>بدون منطقة</CardTitle>
                            </CardHeader>
                            <CardContent>
                                <div className="table-board-grid">
                                    {board.unassignedTables.map(renderTable)}
                                </div>
                            </CardContent>
                        </Card>
                    )}
                </>
            )}

            <Modal
                isOpen={Boolean(settleTable)}
                onClose={() => {
                    if (busyAction?.startsWith('settle-')) return;
                    setSettleTable(null);
                    setSettleOrderId('');
                }}
                title="تحصيل فاتورة الطاولة"
                closeLabel="إلغاء"
                critical
                preventClose={Boolean(busyAction?.startsWith('settle-'))}
                closeOnOverlayClick={false}
                closeOnEscape={!busyAction?.startsWith('settle-')}
                footer={(
                    <div className="printer-jobs-page__modal-actions">
                        <Button
                            variant="secondary"
                            disabled={Boolean(busyAction?.startsWith('settle-'))}
                            onClick={() => { setSettleTable(null); setSettleOrderId(''); }}
                        >
                            إلغاء
                        </Button>
                        <Button disabled={!selectedSettlementBill || Boolean(busyAction?.startsWith('settle-'))} isLoading={busyAction === `settle-${settleOrderId}`} onClick={() => void confirmSettle()}>
                            تأكيد التحصيل الكامل
                        </Button>
                    </div>
                )}
            >
                <div>
                    {(settleTable ? getUnpaidBills(settleTable) : []).length > 1 && (
                        <Select
                            label="الفاتورة المراد تحصيلها"
                            value={settleOrderId}
                            disabled={Boolean(busyAction?.startsWith('settle-'))}
                            onChange={(event) => setSettleOrderId(event.target.value)}
                        >
                            {(settleTable ? getUnpaidBills(settleTable) : []).map(bill => (
                                <option key={bill.id} value={bill.id}>
                                    {bill.order_number} — {formatMoney(bill.total_amount)}
                                </option>
                            ))}
                        </Select>
                    )}
                    <div className="table-board-operation-summary">
                        <span>الفاتورة</span>
                        <strong>{selectedSettlementBill?.order_number || '—'}</strong>
                        <span>المبلغ المطلوب</span>
                        <strong dir="ltr">{formatMoney(Number(selectedSettlementBill?.total_amount || 0))}</strong>
                    </div>
                    <Select
                        label="وسيلة الدفع (واحدة فقط — لا يدعم النظام التقسيط هنا)"
                        value={settleMethod}
                        onChange={(event) => setSettleMethod(event.target.value as typeof settleMethod)}
                    >
                        <option value="CASH">نقدي</option>
                        <option value="CARD">بطاقة</option>
                        <option value="TRANSFER">تحويل</option>
                        <option value="CREDIT">آجل (يتطلب عميل الحساب)</option>
                    </Select>
                    {settleMethod === 'CREDIT' && (
                        <div style={{ marginTop: '0.75rem', display: 'grid', gap: '0.5rem' }}>
                            <Input
                                label="بحث واختيار العميل للتحصيل الآجل"
                                placeholder="اكتب اسم العميل أو رقم هاتفه..."
                                value={settleCustomerQuery}
                                onChange={(e) => {
                                    setSettleCustomerQuery(e.target.value);
                                    if (!e.target.value.trim()) {
                                        setSettleCustomerId(null);
                                        setSettleCustomerName('');
                                    }
                                }}
                            />
                            {settleCustomerId && settleCustomerName && (
                                <div style={{ fontSize: '0.85rem', color: 'var(--color-success-600, #16a34a)' }}>
                                    العميل المحدد: <strong>{settleCustomerName}</strong>
                                </div>
                            )}
                            {settleCustomers.length > 0 && (
                                <Select
                                    label="قائمة العملاء"
                                    value={settleCustomerId ? String(settleCustomerId) : ''}
                                    onChange={(event) => {
                                        const pickedId = Number(event.target.value);
                                        const picked = settleCustomers.find(c => Number(c.id) === pickedId);
                                        if (picked) {
                                            setSettleCustomerId(picked.id);
                                            setSettleCustomerName(picked.name);
                                            setSettleCustomerQuery(picked.name);
                                        } else {
                                            setSettleCustomerId(null);
                                            setSettleCustomerName('');
                                        }
                                    }}
                                >
                                    <option value="">— اختر العميل —</option>
                                    {settleCustomers.map(c => (
                                        <option key={c.id} value={String(c.id)}>
                                            {c.name}{c.phone ? ` (${c.phone})` : ''}
                                        </option>
                                    ))}
                                </Select>
                            )}
                        </div>
                    )}
                </div>
            </Modal>

            <Modal
                isOpen={Boolean(splitTable)}
                onClose={() => { if (busyAction !== `split-${splitOrder?.id}`) closeSplit(); }}
                title="تقسيم فاتورة الطاولة"
                subtitle="حدد الكمية التي ستُنقل إلى فاتورة جديدة. لا يعاد خصم المخزون ولا إرسال الأصناف للمطبخ."
                size="xl"
                closeLabel="إلغاء"
                critical
                preventClose={busyAction === `split-${splitOrder?.id}`}
                closeOnOverlayClick={false}
                closeOnEscape={busyAction !== `split-${splitOrder?.id}`}
                bodyClassName="table-board-operation-modal"
                footer={(
                    <div className="printer-jobs-page__modal-actions">
                        <Button variant="secondary" disabled={busyAction === `split-${splitOrder?.id}`} onClick={closeSplit}>إلغاء</Button>
                        <Button
                            disabled={!splitValidation.valid || splitLoading || busyAction === `split-${splitOrder?.id}`}
                            isLoading={busyAction === `split-${splitOrder?.id}`}
                            onClick={() => void confirmSplit()}
                        >
                            إنشاء الفاتورة الجديدة
                        </Button>
                    </div>
                )}
            >
                <div className="table-board-split-layout">
                    <section className="table-board-operation-panel">
                        <Select
                            label="الفاتورة الأصلية"
                            value={splitOrderId}
                            disabled={splitLoading || busyAction === `split-${splitOrder?.id}`}
                            onChange={(event) => {
                                const orderId = event.target.value;
                                setSplitOrderId(orderId);
                                void loadSplitOrder(orderId);
                            }}
                        >
                            {(splitTable ? getUnpaidBills(splitTable) : []).map(bill => (
                                <option key={bill.id} value={bill.id}>{bill.order_number} — {formatMoney(bill.total_amount)}</option>
                            ))}
                        </Select>
                        {splitLoading ? (
                            <div className="inventory-page__loading">جاري تحميل الأصناف...</div>
                        ) : splitOrder ? (
                            <div className="table-board-line-list">
                                {splitOrder.lines.map(line => (
                                    <div className="table-board-line-row" key={line.id}>
                                        <div className="table-board-line-row__description">
                                            <strong>{line.product_name}</strong>
                                            <span>
                                                المتاح {line.quantity} × <bdi dir="ltr">{formatMoney(line.unit_price)}</bdi>
                                            </span>
                                            {line.notes && <small>{line.notes}</small>}
                                        </div>
                                        <Input
                                            label="الكمية المنقولة"
                                            type="number"
                                            min="0"
                                            max={line.quantity}
                                            step="any"
                                            inputMode="decimal"
                                            value={splitQuantities[line.id] || ''}
                                            onChange={(event) => setSplitQuantities(current => ({
                                                ...current,
                                                [line.id]: event.target.value
                                            }))}
                                        />
                                    </div>
                                ))}
                            </div>
                        ) : null}
                    </section>
                    <aside className="table-board-operation-panel table-board-operation-panel--summary">
                        <h4>معاينة التوزيع</h4>
                        <dl className="table-board-totals">
                            <div><dt>إجمالي الأصل</dt><dd dir="ltr">{formatMoney(Number(splitOrder?.total_amount || 0))}</dd></div>
                            <div><dt>المخصص للجديدة</dt><dd dir="ltr">{formatMoney(splitPreview.allocated)}</dd></div>
                            <div><dt>المتبقي في الأصل</dt><dd dir="ltr">{formatMoney(splitPreview.remaining)}</dd></div>
                            <div><dt>الخصم الموزع تلقائيًا</dt><dd dir="ltr">{formatMoney(Number(splitOrder?.discount_amount || 0))}</dd></div>
                            <div><dt>الخدمة والإكرامية</dt><dd dir="ltr">{formatMoney(Number(splitOrder?.service_charge || 0) + Number(splitOrder?.tips_amount || 0))}</dd></div>
                            <div><dt>المدفوع سابقًا</dt><dd dir="ltr">0</dd></div>
                        </dl>
                        {splitValidation.message && <div className="table-board-operation-warning">{splitValidation.message}</div>}
                        <Input
                            label="سبب التقسيم (اختياري)"
                            multiline
                            rows={3}
                            maxLength={500}
                            value={splitReason}
                            onChange={(event) => setSplitReason(event.target.value)}
                        />
                    </aside>
                </div>
            </Modal>

            <Modal
                isOpen={Boolean(mergeTable)}
                onClose={() => { if (busyAction !== `merge-${mergeTable?.id}`) closeMerge(); }}
                title="دمج فواتير الطاولات"
                subtitle="اختر الطاولات التي ستُنقل فواتيرها إلى الطاولة الحالية. لا تُقبل الفواتير المدفوعة أو المقسمة إلى عدة فواتير."
                size="lg"
                closeLabel="إلغاء"
                critical
                preventClose={busyAction === `merge-${mergeTable?.id}`}
                closeOnOverlayClick={false}
                closeOnEscape={busyAction !== `merge-${mergeTable?.id}`}
                bodyClassName="table-board-operation-modal"
                footer={(
                    <div className="printer-jobs-page__modal-actions">
                        <Button variant="secondary" disabled={busyAction === `merge-${mergeTable?.id}`} onClick={closeMerge}>إلغاء</Button>
                        <Button
                            disabled={mergeSourceOrderIds.length === 0 || busyAction === `merge-${mergeTable?.id}`}
                            isLoading={busyAction === `merge-${mergeTable?.id}`}
                            onClick={() => void confirmMerge()}
                        >
                            تأكيد الدمج
                        </Button>
                    </div>
                )}
            >
                <div className="table-board-merge-list">
                    {mergeCandidates.length === 0 ? (
                        <div className="inventory-page__empty-description">لا توجد طاولة أخرى تحمل فاتورة واحدة مفتوحة قابلة للدمج.</div>
                    ) : mergeCandidates.map(({ table, bills }) => {
                        const bill = bills[0];
                        const checked = mergeSourceOrderIds.includes(bill.id);
                        return (
                            <label className={`table-board-merge-option ${checked ? 'is-selected' : ''}`} key={table.id}>
                                <input type="checkbox" checked={checked} onChange={() => toggleMergeSource(bill.id)} />
                                <span>
                                    <strong>{table.display_name || table.table_number}</strong>
                                    <small>{bill.order_number}</small>
                                </span>
                                <bdi dir="ltr">{formatMoney(bill.total_amount)}</bdi>
                            </label>
                        );
                    })}
                </div>
                <div className="table-board-operation-summary table-board-operation-summary--merge">
                    <span>الفاتورة الرئيسية</span><strong dir="ltr">{formatMoney(mergePreview.target)}</strong>
                    <span>الفواتير المحددة</span><strong dir="ltr">{formatMoney(mergePreview.sources)}</strong>
                    <span>الناتج بعد الدمج</span><strong dir="ltr">{formatMoney(mergePreview.result)}</strong>
                    <span>المدفوع سابقًا</span><strong dir="ltr">0</strong>
                </div>
                <Input
                    label="سبب الدمج (اختياري)"
                    multiline
                    rows={3}
                    maxLength={500}
                    value={mergeReason}
                    onChange={(event) => setMergeReason(event.target.value)}
                />
            </Modal>

            <Modal
                isOpen={Boolean(transferTable)}
                onClose={() => {
                    if (busyAction === `transfer-${transferTable?.id}`) return;
                    setTransferTable(null);
                    setTransferTargetId('');
                }}
                title="نقل الطاولة"
                closeLabel="إلغاء"
                critical
                preventClose={busyAction === `transfer-${transferTable?.id}`}
                closeOnOverlayClick={false}
                closeOnEscape={busyAction !== `transfer-${transferTable?.id}`}
                footer={(
                    <div className="printer-jobs-page__modal-actions">
                        <Button
                            variant="secondary"
                            disabled={busyAction === `transfer-${transferTable?.id}`}
                            onClick={() => { setTransferTable(null); setTransferTargetId(''); }}
                        >
                            إلغاء
                        </Button>
                        <Button
                            disabled={!transferTargetId || busyAction === `transfer-${transferTable?.id}`}
                            isLoading={busyAction === `transfer-${transferTable?.id}`}
                            onClick={() => void confirmTransfer()}
                        >
                            تأكيد النقل
                        </Button>
                    </div>
                )}
            >
                <Select
                    label="الطاولة الهدف (المتاحة فقط)"
                    value={transferTargetId}
                    onChange={(event) => setTransferTargetId(event.target.value)}
                >
                    <option value="">اختر طاولة</option>
                    {freeTables.filter(table => table.id !== transferTable?.id).map(table => (
                        <option key={table.id} value={table.id}>
                            {table.display_name || table.table_number}
                        </option>
                    ))}
                </Select>
            </Modal>
        </div>
    );
};

export default RestaurantTableBoardPage;
