import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Button, Card, CardContent, CardHeader, CardTitle, Column, Input, PageHeader, Select, Table, useToast } from '@dms/ui';
import { BackButton } from '../components/BackButton';
import PermissionGate from '../components/PermissionGate';
import { useApi } from '../hooks/useApi';
import { PERMISSIONS } from '../lib/permissions';
import { Branch, InventoryItem, InventoryMovement } from '../types/inventory';
import { useTranslation } from 'react-i18next';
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
    ensureServerIdentityInfo,
    requireVerifiedServerIdentity,
    resolveActiveApiBaseUrl
} from '../services/outboxSyncService';
import '../styles/InventoryAdjustPage.css';

type AdjustmentType = 'IN' | 'OUT' | 'ADJUST';

export const InventoryAdjustPage: React.FC = () => {
    const api = useApi();
    const toast = useToast();
    const { user } = useAuth();
    const { t, i18n } = useTranslation();
    const [items, setItems] = useState<InventoryItem[]>([]);
    const [branches, setBranches] = useState<Branch[]>([]);
    const [recent, setRecent] = useState<InventoryMovement[]>([]);
    const [type, setType] = useState<AdjustmentType>('IN');
    const [direction, setDirection] = useState<'INCREASE' | 'DECREASE'>('INCREASE');
    const [productId, setProductId] = useState('');
    const [branchId, setBranchId] = useState('');
    const [quantity, setQuantity] = useState('1');
    const [unitCost, setUnitCost] = useState('');
    const [reason, setReason] = useState('');
    const [reference, setReference] = useState('');
    const [description, setDescription] = useState('');
    const [isSaving, setIsSaving] = useState(false);
    const [error, setError] = useState('');
    const [pendingOp, setPendingOp] = useState<PendingFinancialOperation | null>(null);
    const submitLockRef = useRef(false);

    const loadItems = useCallback(async () => {
        try {
            const data = await api<{ items: InventoryItem[] }>('/inventory/items?pageSize=200&isActive=true');
            setItems(data.items || []);
        } catch {
            setItems([]);
        }
    }, [api]);

    const loadBranches = useCallback(async () => {
        try {
            const data = await api<{ items: Branch[] }>('/branches');
            setBranches(data.items || []);
        } catch {
            setBranches([]);
        }
    }, [api]);

    const loadRecent = useCallback(async () => {
        try {
            const data = await api<{ items: InventoryMovement[] }>('/inventory/movements?type=ADJUST&pageSize=10');
            setRecent(data.items || []);
        } catch {
            setRecent([]);
        }
    }, [api]);

    useEffect(() => {
        loadItems();
        loadBranches();
        loadRecent();
    }, [loadBranches, loadItems, loadRecent]);

    useEffect(() => {
        if (!user) return;
        let cancelled = false;
        void (async () => {
            await pendingFinancialOperationService.recoverInterruptedOnStartup();
            const identity = await ensureServerIdentityInfo(resolveActiveApiBaseUrl());
            if (!identity?.installationId || !identity.databaseEpoch) return;
            const existing = await pendingFinancialOperationService.findActiveForContext({
                operationType: 'INVENTORY_ADJUST',
                installationId: identity.installationId,
                databaseEpoch: identity.databaseEpoch,
                userId: user.id,
                branchId: Number(branchId || user.branch_id || 1)
            });
            if (!cancelled && existing) {
                setPendingOp(existing);
            }
        })();
        return () => {
            cancelled = true;
        };
    }, [branchId, user]);

    useEffect(() => {
        if (type !== 'IN') {
            setUnitCost('');
        }
    }, [type]);

    const selectedItem = useMemo(
        () => items.find((item) => String(item.id) === productId),
        [items, productId]
    );

    const effectiveQuantity = useMemo(() => {
        const qty = Number(quantity || 0);
        if (!qty) return 0;
        if (type !== 'ADJUST') return qty;
        return direction === 'INCREASE' ? qty : -qty;
    }, [direction, quantity, type]);

    const handleCheckPendingOperation = async () => {
        if (!pendingOp) return;
        setIsSaving(true);
        setError('');
        try {
            const lookup = await api<{ status?: string; errorCode?: string }>(
                `/operations/INVENTORY_ADJUST/${encodeURIComponent(pendingOp.operationId)}`
            );
            if (lookup?.status === 'COMMITTED') {
                await pendingFinancialOperationService.markCommitted(pendingOp.operationId, lookup, { reconciliationVerified: true });
                setPendingOp(null);
                toast.success(t('toast.inventory.adjustSaved'));
                loadRecent();
            } else if (lookup?.status === 'REJECTED') {
                await pendingFinancialOperationService.markRejected(pendingOp.operationId, lookup.errorCode, { serverConfirmedRejection: true });
                setPendingOp(null);
                setError(t('errors.api.codes.operationUncertain', 'تم رفض العملية السابقة على الخادم، يمكنك البدء بعملية جديدة.'));
            } else {
                setError(t('errors.api.codes.operationUncertain', 'لم يتم تأكيد نتيجة العملية. سيتم التحقق منها قبل إعادة التنفيذ.'));
            }
        } catch {
            setError(t('errors.api.codes.operationUncertain', 'لم يتم تأكيد نتيجة العملية. سيتم التحقق منها قبل إعادة التنفيذ.'));
        } finally {
            setIsSaving(false);
        }
    };

    const handleSubmit = async () => {
        if (submitLockRef.current || isSaving) return;
        setError('');
        if (!productId) {
            setError(t('errors.inventory.adjustSelectProduct'));
            return;
        }
        if (!effectiveQuantity) {
            setError(t('errors.inventory.adjustQuantityRequired'));
            return;
        }
        if (type === 'ADJUST' && !reason.trim()) {
            setError(t('errors.inventory.adjustReasonRequired'));
            return;
        }
        const effectiveBranch = Number(branchId || user?.branch_id || 1);
        const payload = {
            type,
            product_id: Number(productId),
            quantity: effectiveQuantity,
            unit_cost: unitCost ? Number(unitCost) : undefined,
            reason: reason.trim() || undefined,
            reference_id: reference.trim() || undefined,
            description: description.trim() || undefined,
            branch_id: branchId ? Number(branchId) : undefined
        };

        submitLockRef.current = true;
        setIsSaving(true);
        let activeOpId = pendingOp?.operationId;
        let adjustLease: { ownerId: string; attemptId: string } | undefined;
        try {
            const baseUrl = resolveActiveApiBaseUrl();
            const identity = await requireVerifiedServerIdentity(baseUrl, { requireLiveIdentity: true });
            const { operation, blockedByUnresolved } = await pendingFinancialOperationService.prepareOperation({
                operationType: 'INVENTORY_ADJUST',
                installationId: identity.installationId,
                databaseEpoch: identity.databaseEpoch,
                userId: Number(user?.id || 0),
                branchId: effectiveBranch,
                payload,
                existingOperationId: pendingOp?.operationId
            });
            activeOpId = operation.operationId;
            if (blockedByUnresolved) {
                setPendingOp(operation);
                setError(t('errors.api.codes.operationUncertain', 'لم يتم تأكيد نتيجة العملية. سيتم التحقق منها قبل إعادة التنفيذ.'));
                return;
            }
            setPendingOp(operation);
            const sendPayload = operation.status === 'UNCERTAIN' ? operation.payload : payload;
            adjustLease = { ownerId: getSubmissionRuntimeOwnerId(), attemptId: generateOperationUuid() };
            const leasedOp = await pendingFinancialOperationService.markSubmitting(operation.operationId, adjustLease);
            if (!verifyOwnedActiveLease(leasedOp, adjustLease.ownerId, adjustLease.attemptId)) {
                throw new Error('SUBMISSION_LEASE_MISMATCH');
            }

            const res = await api('/inventory/movements', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'X-DMS-Database-Epoch': operation.databaseEpoch,
                    'X-DMS-Installation-Id': operation.installationId
                },
                body: JSON.stringify({
                    ...sendPayload,
                    clientOperationUuid: operation.operationId
                })
            });
            await pendingFinancialOperationService.markCommitted(operation.operationId, res, adjustLease);
            setPendingOp(null);
            toast.success(t('toast.inventory.adjustSaved'));
            setQuantity('1');
            setUnitCost('');
            setReason('');
            setReference('');
            setDescription('');
            loadRecent();
        } catch (err: any) {
            if (activeOpId && isUncertainSubmissionError(err)) {
                const updated = await pendingFinancialOperationService.markUncertain(activeOpId, err?.code || 'OPERATION_UNCERTAIN', undefined, adjustLease);
                if (updated) setPendingOp(updated);
                const message = t('errors.api.codes.operationUncertain', 'لم يتم تأكيد نتيجة العملية. سيتم التحقق منها قبل إعادة التنفيذ.');
                setError(message);
                toast.error(message);
            } else {
                const code = err?.code;
                if (activeOpId && isDefinitePreCommitRejection(err)) {
                    await pendingFinancialOperationService.markRejected(activeOpId, code, { serverConfirmedRejection: true, ...adjustLease });
                    setPendingOp(null);
                } else if (activeOpId && (code === 'DATABASE_EPOCH_MISMATCH' || code === 'DATABASE_EPOCH_UNVERIFIED')) {
                    const updated = await pendingFinancialOperationService.markNeedsAttention(activeOpId, code, adjustLease);
                    if (updated) setPendingOp(updated);
                }
                const message = err?.message || t('errors.inventory.adjustSaveFailed');
                setError(message);
                toast.error(message);
            }
        } finally {
            submitLockRef.current = false;
            setIsSaving(false);
        }
    };

    const locale = i18n.language === 'ar' ? 'ar' : 'en-US';

    const columns: Column<any>[] = useMemo(
        () => [
            {
                header: t('inventory.adjust.table.date'),
                accessorKey: 'date',
                cell: (row: InventoryMovement) => new Intl.DateTimeFormat(locale, {
                    month: 'short',
                    day: 'numeric',
                    hour: 'numeric',
                    minute: '2-digit'
                }).format(new Date(row.date))
            },
            { header: t('inventory.adjust.table.item'), accessorKey: 'product_name' },
            { header: t('inventory.adjust.table.quantity'), accessorKey: 'quantity' },
            { header: t('inventory.adjust.table.reason'), accessorKey: 'reason' }
        ],
        [locale, t]
    );

    return (
        <div className="inventory-adjust-page">
            <PageHeader
                title={t('inventory.adjust.title')}
                subtitle={t('inventory.adjust.subtitle')}
                backButton={<BackButton />}
                actions={(
                    <PermissionGate
                        perm={PERMISSIONS.INV_ADJUST}
                        tooltip={t('errors.inventory.adjustDenied')}
                    >
                        <Button variant="primary" onClick={handleSubmit} isLoading={isSaving}>
                            {t('inventory.adjust.actions.save')}
                        </Button>
                    </PermissionGate>
                )}
            />

            {error && <div className="inventory-adjust-page__error">{error}</div>}
            {pendingOp?.status === 'UNCERTAIN' && (
                <div className="inventory-adjust-page__error" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
                    <span>{t('errors.api.codes.operationUncertain', 'لم يتم تأكيد نتيجة العملية. سيتم التحقق منها قبل إعادة التنفيذ.')}</span>
                    <Button variant="secondary" size="sm" onClick={() => void handleCheckPendingOperation()} disabled={isSaving}>
                        {t('inventory.adjust.actions.checkPreviousOperation', 'التحقق من حالة العملية السابقة')}
                    </Button>
                </div>
            )}

            <Card>
                <CardHeader>
                    <CardTitle>{t('inventory.adjust.newMovement')}</CardTitle>
                </CardHeader>
                <CardContent>
                    <div className="inventory-adjust-form">
                        <Select label={t('inventory.adjust.fields.type')} value={type} onChange={(event) => setType(event.target.value as AdjustmentType)}>
                            <option value="IN">{t('inventory.adjust.types.in')}</option>
                            <option value="OUT">{t('inventory.adjust.types.out')}</option>
                            <option value="ADJUST">{t('inventory.adjust.types.adjust')}</option>
                        </Select>
                        {type === 'ADJUST' && (
                            <Select
                                label={t('inventory.adjust.fields.direction')}
                                value={direction}
                                onChange={(event) => setDirection(event.target.value as 'INCREASE' | 'DECREASE')}
                            >
                                <option value="INCREASE">{t('inventory.adjust.direction.increase')}</option>
                                <option value="DECREASE">{t('inventory.adjust.direction.decrease')}</option>
                            </Select>
                        )}
                        <Select
                            label={t('inventory.adjust.fields.product')}
                            value={productId}
                            onChange={(event) => setProductId(event.target.value)}
                        >
                            <option value="">{t('inventory.adjust.selectProduct')}</option>
                            {items.map((item) => (
                                <option key={item.id} value={item.id}>
                                    {t('inventory.adjust.productOption', { name: item.name, onHand: item.on_hand ?? 0 })}
                                </option>
                            ))}
                        </Select>
                        <Input
                            label={t('inventory.adjust.fields.quantity')}
                            type="number"
                            value={quantity}
                            onChange={(event) => setQuantity(event.target.value)}
                        />
                        <Input
                            label={t('inventory.adjust.fields.unitCost')}
                            type="number"
                            value={unitCost}
                            onChange={(event) => setUnitCost(event.target.value)}
                            disabled={type !== 'IN'}
                        />
                        <Select
                            label={t('inventory.adjust.fields.branch')}
                            value={branchId}
                            onChange={(event) => setBranchId(event.target.value)}
                        >
                            <option value="">{t('inventory.adjust.defaultBranch')}</option>
                            {branches.map((branch) => (
                                <option key={branch.id} value={branch.id}>{branch.name}</option>
                            ))}
                        </Select>
                        <Input
                            label={t('inventory.adjust.fields.reason')}
                            value={reason}
                            onChange={(event) => setReason(event.target.value)}
                            placeholder={t('inventory.adjust.reasonPlaceholder')}
                        />
                        <Input
                            label={t('inventory.adjust.fields.reference')}
                            value={reference}
                            onChange={(event) => setReference(event.target.value)}
                        />
                        <Input
                            label={t('inventory.adjust.fields.description')}
                            value={description}
                            onChange={(event) => setDescription(event.target.value)}
                        />
                        {selectedItem && (
                            <div className="inventory-adjust-form__hint">
                                {t('inventory.adjust.currentOnHand', {
                                    quantity: selectedItem.on_hand ?? 0,
                                    unit: selectedItem.unit_abbr || ''
                                })}
                            </div>
                        )}
                    </div>
                </CardContent>
            </Card>

            <Card>
                <CardHeader>
                    <CardTitle>{t('inventory.adjust.recentTitle')}</CardTitle>
                </CardHeader>
                <CardContent>
                    {recent.length === 0 ? (
                        <div className="inventory-adjust-page__empty">{t('inventory.adjust.emptyRecent')}</div>
                    ) : (
                        <Table data={recent} columns={columns} />
                    )}
                </CardContent>
            </Card>
        </div>
    );
};

export default InventoryAdjustPage;
