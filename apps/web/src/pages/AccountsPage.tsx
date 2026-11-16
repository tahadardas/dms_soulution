import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
    Button,
    Card,
    CardContent,
    CardHeader,
    CardTitle,
    Column,
    Input,
    Modal,
    PageHeader,
    Select,
    StatusBadge,
    Table,
    useToast,
    useConfirmDialog
} from '@dms/ui';
import { BackButton } from '../components/BackButton';
import PermissionGate from '../components/PermissionGate';
import { useApi } from '../hooks/useApi';
import { useCurrency } from '../hooks/useCurrency';
import { useNavigate } from 'react-router-dom';
import { PERMISSIONS } from '../lib/permissions';
import { Account } from '../types/accounting';
import { formatMoney, normalizeLocale } from '../utils/format';
import { useTranslation } from 'react-i18next';
import '../styles/AccountsPage.css';

const TYPE_OPTIONS: Account['type'][] = ['ASSET', 'LIABILITY', 'EQUITY', 'REVENUE', 'EXPENSE'];

const typeVariantMap: Record<string, 'success' | 'danger' | 'warning' | 'info' | 'neutral'> = {
    ASSET: 'info',
    LIABILITY: 'warning',
    EQUITY: 'neutral',
    REVENUE: 'success',
    EXPENSE: 'danger'
};

type AccountForm = {
    id?: number;
    code: string;
    name: string;
    type: Account['type'];
    parent_id: string;
    is_active: boolean;
};

const DEFAULT_FORM: AccountForm = {
    code: '',
    name: '',
    type: 'ASSET',
    parent_id: '',
    is_active: true
};

interface TreeNode extends Account {
    level: number;
    hasChildren: boolean;
    childrenCount: number;
    children: TreeNode[];
}

function suggestChildCode(parent: Account, allAccounts: Account[]): string {
    const parentCode = parent.code.trim();
    const children = allAccounts.filter((a) => a.parent_id === parent.id);

    if (children.length > 0) {
        // Pattern 1: dot format "1010.01", "1010.02" or "1110.0001"
        const dotChildren = children.filter((c) => c.code.startsWith(`${parentCode}.`));
        if (dotChildren.length > 0) {
            let maxNum = 0;
            let padLength = 2;
            for (const child of dotChildren) {
                const suffix = child.code.substring(parentCode.length + 1);
                const num = parseInt(suffix, 10);
                if (!isNaN(num)) {
                    if (num > maxNum) maxNum = num;
                    if (suffix.length > padLength) padLength = suffix.length;
                }
            }
            return `${parentCode}.${String(maxNum + 1).padStart(padLength, '0')}`;
        }

        // Pattern 2: direct numeric children starting with parentCode prefix
        const prefixChildren = children.filter((c) => /^\d+$/.test(c.code) && c.code.startsWith(parentCode));
        if (prefixChildren.length > 0) {
            let maxNum = 0;
            for (const child of prefixChildren) {
                const num = parseInt(child.code, 10);
                if (!isNaN(num) && num > maxNum) maxNum = num;
            }
            if (maxNum > 0) {
                // If existing children use steps of 10 (e.g. 1210, 1220)
                const lastDigitZeros = prefixChildren.every((c) => c.code.endsWith('0'));
                if (lastDigitZeros && maxNum + 10 < parseInt(parentCode, 10) + 100) {
                    return String(maxNum + 10);
                }
                return String(maxNum + 1);
            }
        }

        // Pattern 3: any numeric codes among children
        const numericChildren = children.map((c) => parseInt(c.code, 10)).filter((n) => !isNaN(n));
        if (numericChildren.length > 0) {
            const maxVal = Math.max(...numericChildren);
            return String(maxVal + 1);
        }
    }

    // Default heuristics if no children exist yet
    if (/^\d+$/.test(parentCode)) {
        if (parentCode.endsWith('00')) {
            const base = parentCode.slice(0, -2);
            return `${base}10`;
        }
        if (parentCode.endsWith('0')) {
            const base = parentCode.slice(0, -1);
            return `${base}1`;
        }
        return `${parentCode}.01`;
    }

    return `${parentCode}.01`;
}

export const AccountsPage: React.FC = () => {
    const api = useApi();
    const toast = useToast();
    const navigate = useNavigate();
    const { confirm, confirmationDialog } = useConfirmDialog();
    const { t, i18n } = useTranslation();
    const locale = useMemo(() => normalizeLocale(i18n.language), [i18n.language]);
    const currency = useCurrency();
    const formatMoneyValue = useCallback((amount: number) => formatMoney(amount, currency, locale), [currency, locale]);

    const typeLabels = useMemo(() => ({
        ASSET: t('accounts.types.asset', 'أصول (موجودات)'),
        LIABILITY: t('accounts.types.liability', 'التزامات (خصوم)'),
        EQUITY: t('accounts.types.equity', 'حقوق الملكية'),
        REVENUE: t('accounts.types.revenue', 'إيرادات ومبيعات'),
        EXPENSE: t('accounts.types.expense', 'مصروفات وتكاليف')
    }), [t]);

    const [accounts, setAccounts] = useState<Account[]>([]);
    const [search, setSearch] = useState('');
    const [debouncedSearch, setDebouncedSearch] = useState('');
    const [typeFilter, setTypeFilter] = useState<string>('ALL');
    const [isLoading, setIsLoading] = useState(true);
    const [error, setError] = useState('');
    const [isModalOpen, setIsModalOpen] = useState(false);
    const [form, setForm] = useState<AccountForm>(DEFAULT_FORM);
    const [isSaving, setIsSaving] = useState(false);
    const [expandedIds, setExpandedIds] = useState<Set<number>>(new Set());
    const [parentAccountContext, setParentAccountContext] = useState<Account | null>(null);

    useEffect(() => {
        const handler = setTimeout(() => {
            const trimmed = search.trim();
            setDebouncedSearch(trimmed.length >= 2 ? trimmed : '');
        }, 250);
        return () => clearTimeout(handler);
    }, [search]);

    const loadAccounts = useCallback(async () => {
        setIsLoading(true);
        setError('');
        try {
            const params = new URLSearchParams();
            if (debouncedSearch) params.set('search', debouncedSearch);
            const data = await api<{ items: Account[] }>(`/accounting/accounts?${params.toString()}`);
            const items = data.items || [];
            setAccounts(items);

            // Auto-expand top level accounts on initial load
            setExpandedIds((prev) => {
                if (prev.size > 0) return prev;
                const initial = new Set<number>();
                items.forEach((acc) => {
                    if (!acc.parent_id || (acc.children_count || 0) > 0) {
                        initial.add(acc.id);
                    }
                });
                return initial;
            });
        } catch (err: any) {
            setError(err?.message || t('errors.accounts.loadFailed'));
        } finally {
            setIsLoading(false);
        }
    }, [api, debouncedSearch, t]);

    useEffect(() => {
        loadAccounts();
    }, [loadAccounts]);

    const toggleExpand = (id: number) => {
        setExpandedIds((prev) => {
            const next = new Set(prev);
            if (next.has(id)) {
                next.delete(id);
            } else {
                next.add(id);
            }
            return next;
        });
    };

    const expandAll = () => {
        const all = new Set<number>();
        accounts.forEach((acc) => all.add(acc.id));
        setExpandedIds(all);
    };

    const collapseAll = () => {
        setExpandedIds(new Set());
    };

    const openCreateRoot = () => {
        setParentAccountContext(null);
        setForm(DEFAULT_FORM);
        setIsModalOpen(true);
    };

    const openAddChild = (parentAccount: Account) => {
        setParentAccountContext(parentAccount);
        const suggestedCode = suggestChildCode(parentAccount, accounts);
        setForm({
            code: suggestedCode,
            name: '',
            type: parentAccount.type as Account['type'],
            parent_id: String(parentAccount.id),
            is_active: true
        });
        // Ensure parent is expanded so new child is visible immediately after creation
        setExpandedIds((prev) => new Set(prev).add(parentAccount.id));
        setIsModalOpen(true);
    };

    const openEdit = (account: Account) => {
        const parentAcc = account.parent_id ? accounts.find((a) => a.id === account.parent_id) || null : null;
        setParentAccountContext(parentAcc);
        setForm({
            id: account.id,
            code: account.code,
            name: account.name,
            type: account.type,
            parent_id: account.parent_id ? String(account.parent_id) : '',
            is_active: (account.is_active ?? 1) === 1
        });
        setIsModalOpen(true);
    };

    const handleParentChange = (newParentId: string) => {
        if (!newParentId) {
            setParentAccountContext(null);
            setForm((prev) => ({ ...prev, parent_id: '' }));
        } else {
            const parentAcc = accounts.find((a) => String(a.id) === newParentId) || null;
            setParentAccountContext(parentAcc);
            setForm((prev) => ({
                ...prev,
                parent_id: newParentId,
                type: parentAcc ? (parentAcc.type as Account['type']) : prev.type
            }));
        }
    };

    const handleSave = async () => {
        if (!form.code.trim() || !form.name.trim()) {
            toast.error(t('errors.accounts.missingFields', 'يرجى تعبئة جميع الحقول المطلوبة (الكود والاسم).'));
            return;
        }
        setIsSaving(true);
        try {
            const payload = {
                code: form.code.trim(),
                name: form.name.trim(),
                type: form.type,
                parent_id: form.parent_id ? Number(form.parent_id) : null,
                is_active: form.is_active ? 1 : 0
            };
            if (form.id) {
                await api(`/accounting/accounts/${form.id}`, {
                    method: 'PUT',
                    body: JSON.stringify(payload)
                });
                toast.success(t('toast.accounts.updated', 'تم تحديث بيانات الحساب بنجاح.'));
            } else {
                await api('/accounting/accounts', {
                    method: 'POST',
                    body: JSON.stringify(payload)
                });
                toast.success(t('toast.accounts.created', 'تم إنشاء الحساب بنجاح.'));
            }
            setIsModalOpen(false);
            loadAccounts();
        } catch (err: any) {
            toast.error(err?.message || t('errors.accounts.saveFailed'));
        } finally {
            setIsSaving(false);
        }
    };

    const handleDelete = async (account: Account) => {
        if (!account.id) return;
        if (!await confirm({
            message: t('accounts.deleteConfirm', { code: `${account.code} - ${account.name}` }),
            confirmLabel: t('common.delete'),
            cancelLabel: t('common.cancel'),
            destructive: true
        })) return;
        try {
            await api(`/accounting/accounts/${account.id}`, { method: 'DELETE' });
            toast.success(t('toast.accounts.deleted', 'تم حذف الحساب بنجاح.'));
            loadAccounts();
        } catch (err: any) {
            toast.error(err?.message || t('errors.accounts.deleteFailed'));
        }
    };

    // Build the hierarchical tree structure
    const { flatVisibleRows, parentOptions, stats } = useMemo(() => {
        const childrenMap = new Map<number, Account[]>();
        const roots: Account[] = [];
        const accountsById = new Map<number, Account>();

        const filteredAccounts = typeFilter === 'ALL'
            ? accounts
            : accounts.filter((a) => a.type === typeFilter);

        accounts.forEach((acc) => accountsById.set(acc.id, acc));

        filteredAccounts.forEach((acc) => {
            const pId = acc.parent_id;
            if (!pId || !accountsById.has(pId) || (typeFilter !== 'ALL' && accountsById.get(pId)?.type !== typeFilter)) {
                roots.push(acc);
            } else {
                if (!childrenMap.has(pId)) childrenMap.set(pId, []);
                childrenMap.get(pId)!.push(acc);
            }
        });

        const sortByCode = (a: Account, b: Account) =>
            a.code.localeCompare(b.code, undefined, { numeric: true });

        roots.sort(sortByCode);

        const buildTree = (account: Account, level: number): TreeNode => {
            const rawChildren = childrenMap.get(account.id) || [];
            rawChildren.sort(sortByCode);
            const children = rawChildren.map((c) => buildTree(c, level + 1));
            const hasChildren = children.length > 0 || (account.children_count || 0) > 0;
            return {
                ...account,
                level,
                hasChildren,
                childrenCount: children.length || account.children_count || 0,
                children
            };
        };

        const tree = roots.map((r) => buildTree(r, 0));

        // Format parent options with visual hierarchy dashes
        const options: Array<{ id: string; label: string; type: Account['type']; level: number }> = [];
        const walkOptions = (nodes: TreeNode[]) => {
            nodes.forEach((node) => {
                const indent = '　'.repeat(node.level) + (node.level > 0 ? '└── ' : '');
                options.push({
                    id: String(node.id),
                    label: `${indent}${node.code} - ${node.name}`,
                    type: node.type as Account['type'],
                    level: node.level
                });
                walkOptions(node.children);
            });
        };
        walkOptions(tree);

        // Flatten for Table rendering based on expand state
        const visible: Array<TreeNode & { isExpanded: boolean }> = [];
        const walkVisible = (nodes: TreeNode[]) => {
            nodes.forEach((node) => {
                const isExpanded = expandedIds.has(node.id) || Boolean(debouncedSearch);
                visible.push({ ...node, isExpanded });
                if ((isExpanded || Boolean(debouncedSearch)) && node.children.length > 0) {
                    walkVisible(node.children);
                }
            });
        };

        if (debouncedSearch) {
            const searchLower = debouncedSearch.toLowerCase();
            const matchesSearch = (node: TreeNode): boolean => {
                const matchSelf =
                    node.code.toLowerCase().includes(searchLower) ||
                    node.name.toLowerCase().includes(searchLower);
                const matchChildren = node.children.some(matchesSearch);
                return matchSelf || matchChildren;
            };

            const filterTree = (nodes: TreeNode[]): TreeNode[] => {
                return nodes
                    .filter(matchesSearch)
                    .map((node) => ({
                        ...node,
                        children: filterTree(node.children)
                    }));
            };

            walkVisible(filterTree(tree));
        } else {
            walkVisible(tree);
        }

        const mainCount = accounts.filter((a) => (a.children_count || 0) > 0 || !a.parent_id).length;
        const subCount = accounts.length - mainCount;

        return {
            flatVisibleRows: visible,
            parentOptions: options,
            stats: {
                total: accounts.length,
                main: mainCount,
                sub: subCount
            }
        };
    }, [accounts, expandedIds, debouncedSearch, typeFilter]);

    // Prevent selecting the account itself or any of its descendants as parent during Edit
    const filteredParentOptions = useMemo(() => {
        if (!form.id) return parentOptions;
        const descendantIds = new Set<number>();
        const findDescendants = (pId: number) => {
            descendantIds.add(pId);
            accounts.filter((a) => a.parent_id === pId).forEach((child) => findDescendants(child.id));
        };
        findDescendants(form.id);
        return parentOptions.filter((opt) => !descendantIds.has(Number(opt.id)));
    }, [parentOptions, form.id, accounts]);

    const columns: Column<TreeNode & { isExpanded: boolean }>[] = useMemo(
        () => [
            {
                header: t('accounts.table.account', 'الحساب والكود'),
                accessorKey: 'name',
                cell: (row) => {
                    const indentPx = Math.min(row.level, 6) * 26;
                    return (
                        <div
                            className={`accounts-tree-cell accounts-tree-cell--level-${Math.min(row.level, 6)}`}
                            style={{ paddingInlineStart: `${indentPx}px` }}
                        >
                            {row.hasChildren ? (
                                <button
                                    type="button"
                                    className={`accounts-tree-toggle ${row.isExpanded ? 'accounts-tree-toggle--expanded' : ''}`}
                                    onClick={(e) => {
                                        e.stopPropagation();
                                        toggleExpand(row.id);
                                    }}
                                    title={row.isExpanded ? t('accounts.actions.collapseAll', 'طي الفرع') : t('accounts.actions.expandAll', 'توسيع الفرع')}
                                >
                                    <span className="accounts-tree-toggle__icon">{row.isExpanded ? '▼' : '◀'}</span>
                                </button>
                            ) : (
                                <span className="accounts-tree-leaf-indicator">↳</span>
                            )}

                            <div className="accounts-tree-node-content">
                                <div className="accounts-tree-node-header">
                                    <span className="accounts-tree-code">{row.code}</span>
                                    <span className="accounts-tree-label">{row.name}</span>
                                </div>
                                <div className="accounts-tree-badges">
                                    {row.hasChildren ? (
                                        <span className="accounts-badge accounts-badge--parent">
                                            {t('accounts.parentAccount', 'حساب رئيسي')} ({row.childrenCount})
                                        </span>
                                    ) : (
                                        <span className="accounts-badge accounts-badge--leaf">
                                            {t('accounts.childAccount', 'فرعي/تحليلي')}
                                        </span>
                                    )}
                                    {Boolean(row.is_system) && (
                                        <span className="accounts-badge accounts-badge--system">
                                            {t('accounts.system', 'نظام')}
                                        </span>
                                    )}
                                </div>
                            </div>
                        </div>
                    );
                }
            },
            {
                header: t('common.type', 'النوع'),
                accessorKey: 'type',
                cell: (row) => (
                    <StatusBadge variant={typeVariantMap[row.type] || 'neutral'} size="sm">
                        {typeLabels[row.type as keyof typeof typeLabels] || row.type}
                    </StatusBadge>
                )
            },
            {
                header: t('accounts.table.currentBalance', 'الرصيد الحالي'),
                accessorKey: 'current_balance' as keyof (TreeNode & { isExpanded: boolean }),
                type: 'numeric',
                cell: (row) => {
                    const bal = Number(row.current_balance ?? 0);
                    return (
                        <span className={`financial-amount ${bal < 0 ? 'financial-negative' : ''}`}>
                            {formatMoneyValue(bal)}
                        </span>
                    );
                }
            },
            {
                header: t('common.status', 'الحالة'),
                accessorKey: 'is_active',
                cell: (row) => (
                    <StatusBadge variant={(row.is_active ?? 1) === 1 ? 'success' : 'neutral'} size="sm">
                        {(row.is_active ?? 1) === 1 ? t('common.active', 'نشط') : t('common.inactive', 'معطل')}
                    </StatusBadge>
                )
            },
            {
                header: t('common.actions', 'الإجراءات'),
                accessorKey: 'actions' as keyof TreeNode,
                cell: (row) => (
                    <div className="accounts-table__actions">
                        <PermissionGate perm={PERMISSIONS.ACC_EDIT_COA} tooltip={t('errors.accounts.createDenied')}>
                            <Button
                                size="sm"
                                variant="primary"
                                className="accounts-action-btn accounts-action-btn--add-child"
                                onClick={() => openAddChild(row)}
                                title={t('accounts.actions.addChild', 'إضافة حساب فرعي تابع لهذا الحساب')}
                            >
                                + فرعي
                            </Button>
                        </PermissionGate>
                        <PermissionGate perm={PERMISSIONS.ACC_EDIT_COA} tooltip={t('errors.accounts.editDenied')}>
                            <Button
                                size="sm"
                                variant="secondary"
                                className="accounts-action-btn"
                                onClick={() => openEdit(row)}
                            >
                                {t('common.edit', 'تعديل')}
                            </Button>
                        </PermissionGate>
                        <Button
                            size="sm"
                            variant="secondary"
                            className="accounts-action-btn"
                            onClick={() => navigate(`/ledger?accountId=${row.id}`)}
                            title={t('accounts.actions.viewLedger', 'عرض دفتر الأستاذ لهذا الحساب')}
                        >
                            📖 {t('reports.ledger.title', 'الأستاذ')}
                        </Button>
                        {row.is_system ? (
                            <Button size="sm" variant="ghost" disabled className="accounts-action-btn">
                                🔒
                            </Button>
                        ) : (
                            <PermissionGate perm={PERMISSIONS.ACC_EDIT_COA} tooltip={t('errors.accounts.deleteDenied')}>
                                <Button
                                    size="sm"
                                    variant="ghost"
                                    className="accounts-action-btn accounts-action-btn--delete"
                                    onClick={() => handleDelete(row)}
                                >
                                    {t('common.delete', 'حذف')}
                                </Button>
                            </PermissionGate>
                        )}
                    </div>
                )
            }
        ],
        [t, typeLabels, formatMoneyValue, navigate]
    );

    return (
        <div className="accounts-page">
            {confirmationDialog}
            <PageHeader
                title={t('accounts.title', 'دليل شجرة الحسابات')}
                subtitle={t('accounts.subtitle', 'شجرة حسابات المطاعم المتوافقة مع النظام السوري وتدعم تفرع الأبناء')}
                backButton={<BackButton />}
                actions={(
                    <div className="accounts-header-actions">
                        <Button variant="secondary" onClick={expandAll} size="sm">
                            {t('accounts.actions.expandAll', 'توسيع الكل')}
                        </Button>
                        <Button variant="secondary" onClick={collapseAll} size="sm">
                            {t('accounts.actions.collapseAll', 'طي الكل')}
                        </Button>
                        <PermissionGate
                            perm={PERMISSIONS.ACC_EDIT_COA}
                            tooltip={t('errors.accounts.createDenied')}
                        >
                            <Button variant="primary" onClick={openCreateRoot}>
                                {t('accounts.actions.newAccount', '+ حساب رئيسي جديد')}
                            </Button>
                        </PermissionGate>
                    </div>
                )}
            />

            {error && <div className="accounts-page__error">{error}</div>}

            {/* Quick Stats Summary Bar */}
            <div className="accounts-stats-bar">
                <div className="accounts-stat-card">
                    <span className="accounts-stat-label">{t('accounts.totalAccounts', 'إجمالي الحسابات')}</span>
                    <span className="accounts-stat-value">{stats.total}</span>
                </div>
                <div className="accounts-stat-card">
                    <span className="accounts-stat-label">{t('accounts.mainAccounts', 'حسابات رئيسية')}</span>
                    <span className="accounts-stat-value">{stats.main}</span>
                </div>
                <div className="accounts-stat-card">
                    <span className="accounts-stat-label">{t('accounts.subAccounts', 'حسابات فرعية')}</span>
                    <span className="accounts-stat-value">{stats.sub}</span>
                </div>
                <div className="accounts-stat-card accounts-stat-card--filter">
                    <span className="accounts-stat-label">{t('common.filter', 'فلترة النوع')}:</span>
                    <select
                        className="accounts-type-filter"
                        value={typeFilter}
                        onChange={(e) => setTypeFilter(e.target.value)}
                    >
                        <option value="ALL">جميع الأنواع</option>
                        {TYPE_OPTIONS.map((type) => (
                            <option key={type} value={type}>
                                {typeLabels[type as keyof typeof typeLabels] || type}
                            </option>
                        ))}
                    </select>
                </div>
            </div>

            <Card>
                <CardHeader>
                    <CardTitle>{t('accounts.searchLabel', 'بحث سريع بالكود أو الاسم')}</CardTitle>
                </CardHeader>
                <CardContent>
                    <Input
                        value={search}
                        onChange={(event) => setSearch(event.target.value)}
                        placeholder={t('accounts.searchPlaceholder', 'ابحث عن حساب بالكود أو الاسم العربي...')}
                    />
                    {search.trim().length > 0 && search.trim().length < 2 && (
                        <div className="accounts-page__hint">{t('common.searchMinHint', 'أدخل حرفين على الأقل للبحث')}</div>
                    )}
                </CardContent>
            </Card>

            <Card>
                <CardHeader>
                    <div className="accounts-card-header-flex">
                        <CardTitle>{t('accounts.listTitle', 'شجرة دليل الحسابات')}</CardTitle>
                        <div className="accounts-count-badge">
                            {flatVisibleRows.length} حساب معروض
                        </div>
                    </div>
                </CardHeader>
                <CardContent>
                    <Table data={flatVisibleRows} columns={columns} isLoading={isLoading} density="compact" />
                    {!isLoading && flatVisibleRows.length === 0 && (
                        <div className="accounts-page__empty">{t('accounts.empty', 'لا توجد بيانات حسابات تطابق البحث')}</div>
                    )}
                </CardContent>
            </Card>

            <Modal
                isOpen={isModalOpen}
                onClose={() => setIsModalOpen(false)}
                title={
                    form.id
                        ? `${t('accounts.editTitle', 'تعديل الحساب')} [${form.code}]`
                        : form.parent_id
                        ? `${t('accounts.addChildTitle', 'إضافة حساب فرعي تابع لـ')}: ${
                              parentAccountContext ? `${parentAccountContext.code} - ${parentAccountContext.name}` : ''
                          }`
                        : t('accounts.newTitle', 'إضافة حساب رئيسي جديد')
                }
                footer={(
                    <div className="accounts-modal__footer">
                        <Button variant="secondary" onClick={() => setIsModalOpen(false)}>
                            {t('common.cancel', 'إلغاء')}
                        </Button>
                        <PermissionGate perm={PERMISSIONS.ACC_EDIT_COA} tooltip={t('errors.accounts.saveDenied')}>
                            <Button variant="primary" onClick={handleSave} isLoading={isSaving}>
                                {t('common.save', 'حفظ الحساب')}
                            </Button>
                        </PermissionGate>
                    </div>
                )}
            >
                <div className="accounts-modal">
                    {parentAccountContext && (
                        <div className="accounts-parent-banner">
                            <span className="accounts-parent-banner__title">
                                📌 الحساب الأب: <strong>{parentAccountContext.code} - {parentAccountContext.name}</strong>
                            </span>
                            <span className="accounts-parent-banner__subtitle">
                                {t('accounts.parentTypeLocked', 'يتبع نوع الحساب الأب تلقائياً')}: ({typeLabels[parentAccountContext.type as keyof typeof typeLabels] || parentAccountContext.type})
                            </span>
                        </div>
                    )}

                    <Input
                        label={t('accounts.fields.code', 'كود الحساب')}
                        value={form.code}
                        onChange={(event) => setForm((prev) => ({ ...prev, code: event.target.value }))}
                        placeholder="مثال: 1011 أو 1010.01"
                    />

                    <Input
                        label={t('accounts.fields.name', 'اسم الحساب (باللغة العربية)')}
                        value={form.name}
                        onChange={(event) => setForm((prev) => ({ ...prev, name: event.target.value }))}
                        placeholder="مثال: صندوق الكاشير المسائي، موردو اللحوم..."
                    />

                    <Select
                        label={t('accounts.fields.parent', 'الحساب الأب')}
                        value={form.parent_id}
                        onChange={(event) => handleParentChange(event.target.value)}
                    >
                        <option value="">{t('accounts.noParent', 'بدون حساب أب (حساب رئيسي)')}</option>
                        {filteredParentOptions.map((option) => (
                            <option key={option.id} value={option.id}>
                                {option.label}
                            </option>
                        ))}
                    </Select>

                    <Select
                        label={t('accounts.fields.type', 'نوع الحساب')}
                        value={form.type}
                        disabled={Boolean(form.parent_id)}
                        onChange={(event) =>
                            setForm((prev) => ({ ...prev, type: event.target.value as Account['type'] }))
                        }
                    >
                        {TYPE_OPTIONS.map((type) => (
                            <option key={type} value={type}>
                                {typeLabels[type as keyof typeof typeLabels] || type}
                            </option>
                        ))}
                    </Select>
                    {Boolean(form.parent_id) && (
                        <span className="accounts-field-note">
                            ℹ️ تم قفل نوع الحساب لمطابقة الحساب الأب لضمان توازن القيود المحاسبية.
                        </span>
                    )}

                    <Select
                        label={t('accounts.fields.status', 'حالة الحساب')}
                        value={form.is_active ? 'active' : 'inactive'}
                        onChange={(event) =>
                            setForm((prev) => ({ ...prev, is_active: event.target.value === 'active' }))
                        }
                    >
                        <option value="active">{t('common.active', 'نشط')}</option>
                        <option value="inactive">{t('common.inactive', 'معطل')}</option>
                    </Select>
                </div>
            </Modal>
        </div>
    );
};

export default AccountsPage;
