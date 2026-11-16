import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Button, Input, Modal, PageHeader, Select, Table, useConfirmDialog, useToast, Column } from '@dms/ui';
import { BackButton } from '../components/BackButton';
import { useApi } from '../hooks/useApi';
import { useCan } from '../hooks/useCan';
import { PERMISSIONS } from '../lib/permissions';
import '../styles/DepartmentsPage.css';

interface Department {
    id: number;
    name: string;
    description?: string | null;
    color?: string | null;
    kitchen_station_id?: number | null;
    kitchen_station_name?: string | null;
    product_count?: number;
    is_active?: number | boolean;
}

interface Printer {
    id: number;
    name: string;
    type: string;
    target: string;
    branch_name?: string | null;
    paper_width?: number | null;
    is_active?: number | boolean;
}

interface KitchenStation {
    id: number;
    name: string;
    code?: string | null;
    is_active?: number | boolean;
}

interface PrinterRoute {
    id: number;
    scope_type: string;
    scope_value?: string | null;
    job_type: string;
    branch_id?: number | null;
    printer_id: number;
    template_id?: number | null;
    is_active?: number | boolean;
}

interface Product {
    id: number;
    name: string;
    sku: string;
    type: string;
    price: number;
    category_id?: number | null;
    category_name?: string | null;
}

interface DepartmentDraft {
    id: number | null;
    name: string;
    description: string;
    color: string;
    kitchenStationId: string;
    printerId: string;
    isActive: boolean;
}

const EMPTY_DRAFT: DepartmentDraft = {
    id: null,
    name: '',
    description: '',
    color: '#3b82f6',
    kitchenStationId: '',
    printerId: '',
    isActive: true
};

const isActiveRecord = (record: { is_active?: number | boolean }) => Number(record.is_active ?? 1) === 1;

const TARGET_LABELS: Record<string, string> = {
    KITCHEN: 'مطبخ',
    BAR: 'بار',
    CASHIER: 'كاشير',
    LABEL: 'ملصقات',
    HANDOVER: 'استلام'
};
const TARGET_ORDER = ['KITCHEN', 'BAR', 'LABEL', 'HANDOVER', 'CASHIER'];
const targetLabel = (printer: Printer) => TARGET_LABELS[String(printer.target).toUpperCase()] || String(printer.target || '');

const printerMeta = (printer: Printer) => {
    const parts = [targetLabel(printer)];
    if (printer.type) parts.push(String(printer.type));
    if (printer.branch_name) parts.push(printer.branch_name);
    parts.push(`${Number(printer.paper_width) === 58 ? 58 : 80} مم`);
    return parts.join(' — ');
};

type ProductFilter = 'ALL' | 'SELECTED' | 'UNASSIGNED' | 'OTHER';

const DepartmentsPage: React.FC = () => {
    const api = useApi();
    const toast = useToast();
    const { confirm, confirmationDialog } = useConfirmDialog();
    const canEdit = useCan(PERMISSIONS.PRD_EDIT);
    const canManagePrinting = useCan(PERMISSIONS.SET_MANAGE_PRINTERS);
    const canViewStations = useCan(PERMISSIONS.KDS_VIEW);
    const canTestPrinters = useCan(PERMISSIONS.PRINTER_TEST);

    const [departments, setDepartments] = useState<Department[]>([]);
    const [printers, setPrinters] = useState<Printer[]>([]);
    const [stations, setStations] = useState<KitchenStation[]>([]);
    const [routes, setRoutes] = useState<PrinterRoute[]>([]);
    const [isLoading, setIsLoading] = useState(true);
    const [error, setError] = useState('');
    const [assetWarning, setAssetWarning] = useState('');
    const [search, setSearch] = useState('');

    const [draft, setDraft] = useState<DepartmentDraft | null>(null);
    const [isSaving, setIsSaving] = useState(false);

    const [testDepartment, setTestDepartment] = useState<Department | null>(null);
    const [isTestingPrinter, setIsTestingPrinter] = useState(false);
    const [testResult, setTestResult] = useState<{
        jobId?: string;
        error?: string;
        stages: Array<{ stage: string; status: string; detail: string }>;
    } | null>(null);

    const [productDepartment, setProductDepartment] = useState<Department | null>(null);
    const [allProducts, setAllProducts] = useState<Product[]>([]);
    const [selectedProductIds, setSelectedProductIds] = useState<Set<number>>(new Set());
    const [isLoadingProducts, setIsLoadingProducts] = useState(false);
    const [isSavingProducts, setIsSavingProducts] = useState(false);
    const [productQuery, setProductQuery] = useState('');
    const [productFilter, setProductFilter] = useState<ProductFilter>('ALL');

    const load = useCallback(async () => {
        setIsLoading(true);
        setError('');
        setAssetWarning('');
        const [departmentsResult, printersResult, routesResult, stationsResult] = await Promise.allSettled([
            api<{ items: Department[] }>('/inventory/categories'),
            canManagePrinting ? api<{ items: Printer[] }>('/printing/printers') : Promise.resolve({ items: [] }),
            canManagePrinting ? api<{ items: PrinterRoute[] }>('/printing/routes') : Promise.resolve({ items: [] }),
            canViewStations ? api<{ items: KitchenStation[] }>('/kds/stations?includeInactive=true') : Promise.resolve({ items: [] })
        ]);

        if (departmentsResult.status === 'fulfilled') {
            setDepartments(departmentsResult.value.items || []);
        } else {
            setDepartments([]);
            setError((departmentsResult.reason as Error)?.message || 'تعذر تحميل الأقسام.');
        }
        if (printersResult.status === 'fulfilled') {
            setPrinters(printersResult.value.items || []);
        } else {
            setPrinters([]);
            setAssetWarning('تعذر تحميل الطابعات، ويمكنك إدارة بيانات القسم دون تغيير الطابعة.');
        }
        if (routesResult.status === 'fulfilled') {
            setRoutes(routesResult.value.items || []);
        } else {
            setRoutes([]);
        }
        if (stationsResult.status === 'fulfilled') {
            setStations(stationsResult.value.items || []);
        } else {
            setStations([]);
        }
        setIsLoading(false);
    }, [api, canManagePrinting, canViewStations]);

    useEffect(() => {
        void load();
    }, [load]);

    // Any active printer can serve a department: shawarma, broasted, bar, label...
    const departmentPrinters = useMemo(
        () => printers.filter(printer => isActiveRecord(printer)),
        [printers]
    );
    const printerGroups = useMemo(() => {
        const groups = new Map<string, Printer[]>();
        for (const printer of departmentPrinters) {
            const key = String(printer.target || '').toUpperCase();
            const list = groups.get(key) || [];
            list.push(printer);
            groups.set(key, list);
        }
        return Array.from(groups.entries()).sort(
            ([left], [right]) => (TARGET_ORDER.indexOf(left) + 1 || 99) - (TARGET_ORDER.indexOf(right) + 1 || 99)
        );
    }, [departmentPrinters]);

    const availableStations = useMemo(
        () => stations.filter(station => isActiveRecord(station)),
        [stations]
    );

    const routeByCategory = useMemo(() => {
        const map = new Map<number, PrinterRoute>();
        for (const route of routes) {
            if (String(route.job_type).toUpperCase() !== 'KOT') continue;
            if (String(route.scope_type).toUpperCase() !== 'CATEGORY') continue;
            if (route.branch_id !== null && route.branch_id !== undefined) continue;
            const key = Number(route.scope_value);
            if (!Number.isInteger(key)) continue;
            const current = map.get(key);
            if (!current || (!isActiveRecord(current) && isActiveRecord(route))) {
                map.set(key, route);
            }
        }
        return map;
    }, [routes]);

    const printerById = useMemo(() => new Map(printers.map(printer => [Number(printer.id), printer])), [printers]);

    const effectivePrinter = useCallback((departmentId: number) => {
        const route = routeByCategory.get(departmentId);
        if (!route || !isActiveRecord(route)) return null;
        return printerById.get(Number(route.printer_id)) || null;
    }, [printerById, routeByCategory]);

    const filteredDepartments = useMemo(() => {
        const term = search.trim().toLowerCase();
        if (!term) return departments;
        return departments.filter(department =>
            department.name.toLowerCase().includes(term)
            || String(department.description || '').toLowerCase().includes(term)
        );
    }, [departments, search]);

    const summary = useMemo(() => ({
        total: departments.length,
        active: departments.filter(department => isActiveRecord(department)).length,
        linkedPrinters: departments.filter(department => Boolean(effectivePrinter(Number(department.id)))).length,
        products: departments.reduce((total, department) => total + Number(department.product_count || 0), 0)
    }), [departments, effectivePrinter]);

    const openCreate = () => {
        setDraft({ ...EMPTY_DRAFT });
    };

    const openEdit = (department: Department) => {
        const route = routeByCategory.get(Number(department.id));
        const printer = route && isActiveRecord(route) ? String(route.printer_id) : '';
        setDraft({
            id: Number(department.id),
            name: department.name,
            description: department.description || '',
            color: department.color || '#3b82f6',
            kitchenStationId: department.kitchen_station_id ? String(department.kitchen_station_id) : '',
            printerId: printer,
            isActive: isActiveRecord(department)
        });
    };

    const saveDepartment = async () => {
        if (!draft) return;
        if (!draft.name.trim()) {
            toast.error('اسم القسم مطلوب.');
            return;
        }
        setIsSaving(true);
        try {
            const payload: Record<string, unknown> = {
                name: draft.name.trim(),
                description: draft.description.trim() || null,
                color: draft.color || null
            };
            if (draft.id) payload.is_active = draft.isActive ? 1 : 0;
            if (canViewStations) {
                payload.kitchen_station_id = draft.kitchenStationId ? Number(draft.kitchenStationId) : null;
            }

            let departmentId = draft.id;
            if (departmentId) {
                await api(`/inventory/categories/${departmentId}`, {
                    method: 'PUT',
                    body: JSON.stringify(payload)
                });
            } else {
                const created = await api<Department>('/inventory/categories', {
                    method: 'POST',
                    body: JSON.stringify(payload)
                });
                departmentId = Number(created.id);
            }

            if (canManagePrinting && departmentId) {
                const existingRoute = routeByCategory.get(departmentId);
                if (!draft.printerId) {
                    if (existingRoute && isActiveRecord(existingRoute)) {
                        await api(`/printing/routes/${existingRoute.id}`, {
                            method: 'PUT',
                            body: JSON.stringify({ is_active: false })
                        });
                    }
                } else if (existingRoute) {
                    await api(`/printing/routes/${existingRoute.id}`, {
                        method: 'PUT',
                        body: JSON.stringify({ printer_id: Number(draft.printerId), is_active: true })
                    });
                } else {
                    await api('/printing/routes', {
                        method: 'POST',
                        body: JSON.stringify({
                            scope_type: 'CATEGORY',
                            scope_value: String(departmentId),
                            job_type: 'KOT',
                            branch_id: null,
                            printer_id: Number(draft.printerId),
                            is_active: true
                        })
                    });
                }
            }

            toast.success(draft.id ? 'تم تحديث القسم وربط الطباعة.' : 'تم إنشاء القسم وربط الطباعة.');
            setDraft(null);
            await load();
        } catch (err: any) {
            toast.error(err?.message || 'تعذر حفظ القسم.');
            await load();
        } finally {
            setIsSaving(false);
        }
    };

    // اختبار طباعة قسم عبر مساره الفعلي (القسم ← الطابعة المرتبطة به).
    const testDepartmentPrinter = async (department: Department) => {
        setTestDepartment(department);
        setTestResult(null);
        setIsTestingPrinter(true);
        try {
            const result = await api<{ jobId: string; stages: Array<{ stage: string; status: string; detail: string }> }>(
                '/printing/jobs/full-path-test',
                { method: 'POST', body: JSON.stringify({ type: 'KOT', categoryId: Number(department.id) }) }
            );
            setTestResult({ jobId: result.jobId, stages: result.stages || [] });
        } catch (err: any) {
            const stages = err?.data?.stages || err?.details?.stages || [];
            setTestResult({ error: err?.message || 'فشل اختبار طابعة القسم.', stages });
        } finally {
            setIsTestingPrinter(false);
        }
    };

    const archiveDepartment = async (department: Department) => {
        if (!await confirm({
            title: `أرشفة قسم ${department.name}`,
            message: Number(department.product_count || 0) > 0
                ? 'سيُخفى القسم وأصنافه من شاشة البيع، وسيُلغى ربط طابعة القسم. يمكنك إعادة تفعيله من التعديل لاحقاً. هل تريد المتابعة؟'
                : 'سيُخفى القسم من شاشة البيع ويُلغى ربط طابعة القسم. هل تريد المتابعة؟',
            confirmLabel: 'أرشفة القسم',
            destructive: true
        })) return;
        try {
            await api(`/inventory/categories/${department.id}`, { method: 'DELETE' });
            toast.success('تمت أرشفة القسم.');
            await load();
        } catch (err: any) {
            toast.error(err?.message || 'تعذر أرشفة القسم.');
        }
    };

    const loadProducts = async (): Promise<Product[]> => {
        const data = await api<{ items: Product[] }>('/inventory/products?isActive=true&pageSize=1000');
        return (data.items || []).filter(product => String(product.type).toUpperCase() !== 'RAW_MATERIAL');
    };

    const openProducts = async (department: Department) => {
        setProductDepartment(department);
        setProductQuery('');
        setProductFilter('ALL');
        setIsLoadingProducts(true);
        try {
            const products = allProducts.length > 0 ? allProducts : await loadProducts();
            if (allProducts.length === 0) setAllProducts(products);
            setSelectedProductIds(new Set(
                products
                    .filter(product => Number(product.category_id) === Number(department.id))
                    .map(product => Number(product.id))
            ));
        } catch (err: any) {
            toast.error(err?.message || 'تعذر تحميل الأصناف.');
            setProductDepartment(null);
        } finally {
            setIsLoadingProducts(false);
        }
    };

    const toggleProduct = (productId: number) => {
        setSelectedProductIds(previous => {
            const next = new Set(previous);
            if (next.has(productId)) next.delete(productId);
            else next.add(productId);
            return next;
        });
    };

    const saveProducts = async () => {
        if (!productDepartment) return;
        setIsSavingProducts(true);
        try {
            await api(`/inventory/categories/${productDepartment.id}/products`, {
                method: 'PUT',
                body: JSON.stringify({ productIds: Array.from(selectedProductIds) })
            });
            toast.success('تم تحديث أصناف القسم.');
            setProductDepartment(null);
            await load();
        } catch (err: any) {
            toast.error(err?.message || 'تعذر تحديث أصناف القسم.');
        } finally {
            setIsSavingProducts(false);
        }
    };

    const filteredProducts = useMemo(() => {
        const term = productQuery.trim().toLowerCase();
        const departmentId = Number(productDepartment?.id);
        return allProducts.filter(product => {
            if (term && !(
                product.name.toLowerCase().includes(term)
                || String(product.sku || '').toLowerCase().includes(term)
                || String(product.category_name || '').toLowerCase().includes(term)
            )) return false;
            const id = Number(product.id);
            const hasDepartment = product.category_id !== null && product.category_id !== undefined;
            if (productFilter === 'SELECTED') return selectedProductIds.has(id);
            if (productFilter === 'UNASSIGNED') return !hasDepartment;
            if (productFilter === 'OTHER') return hasDepartment && Number(product.category_id) !== departmentId;
            return true;
        });
    }, [allProducts, productQuery, productFilter, productDepartment, selectedProductIds]);

    const selectVisibleProducts = () => setSelectedProductIds(previous => {
        const next = new Set(previous);
        filteredProducts.forEach(product => next.add(Number(product.id)));
        return next;
    });
    const clearVisibleProducts = () => setSelectedProductIds(previous => {
        const next = new Set(previous);
        filteredProducts.forEach(product => next.delete(Number(product.id)));
        return next;
    });

    const columns: Column<Department>[] = [
        {
            header: 'القسم',
            cell: (row) => (
                <div className="departments-name">
                    <span className="departments-name__dot" style={{ background: row.color || '#3b82f6' }} />
                    <div>
                        <div className="departments-name__title">
                            <strong>{row.name}</strong>
                            <span className={`departments-status ${isActiveRecord(row) ? 'is-active' : 'is-inactive'}`}>
                                {isActiveRecord(row) ? 'نشط' : 'مؤرشف'}
                            </span>
                        </div>
                        {row.description && <small>{row.description}</small>}
                    </div>
                </div>
            )
        },
        {
            header: 'الأصناف',
            cell: (row) => <span className="departments-count">{Number(row.product_count || 0)} صنف</span>
        },
        {
            header: 'طابعة القسم',
            cell: (row) => {
                const printer = effectivePrinter(Number(row.id));
                return printer
                    ? (
                        <div>
                            <span className="departments-link">{printer.name}</span>
                            <div><small className="departments-muted">{printerMeta(printer)}</small></div>
                        </div>
                    )
                    : <span className="departments-muted">بدون طابعة</span>;
            }
        },
        {
            header: 'محطة التحضير',
            cell: (row) => row.kitchen_station_name
                ? <span className="departments-link">{row.kitchen_station_name}</span>
                : <span className="departments-muted">بدون محطة</span>
        },
        {
            header: 'الإجراءات',
            cell: (row) => (
                <div className="departments-actions">
                    {canEdit && (
                        <Button size="sm" variant="ghost" onClick={() => openEdit(row)}>تعديل</Button>
                    )}
                    {canEdit && (
                        <Button size="sm" variant="secondary" onClick={() => void openProducts(row)}>الأصناف</Button>
                    )}
                    {canTestPrinters && isActiveRecord(row) && (
                        <Button
                            size="sm"
                            variant="ghost"
                            isLoading={isTestingPrinter && Number(testDepartment?.id) === Number(row.id)}
                            onClick={() => void testDepartmentPrinter(row)}
                        >
                            اختبار الطابعة
                        </Button>
                    )}
                    {canEdit && isActiveRecord(row) && (
                        <Button size="sm" variant="danger" onClick={() => void archiveDepartment(row)}>أرشفة</Button>
                    )}
                </div>
            )
        }
    ];

    return (
        <div className="departments-page" dir="rtl">
            {confirmationDialog}
            <PageHeader
                title="الأقسام"
                subtitle="إدارة أقسام المطعم بالكامل: الأصناف، طابعة تذاكر القسم، ومحطة التحضير في شاشة المطبخ."
                backButton={<BackButton />}
                actions={canEdit ? (
                    <Button variant="primary" onClick={openCreate}>إضافة قسم</Button>
                ) : undefined}
            />

            {error && <div className="departments-error">{error}</div>}
            {assetWarning && <div className="departments-warning">{assetWarning}</div>}

            <section className="departments-summary">
                <div className="departments-summary__item">
                    <span>إجمالي الأقسام</span>
                    <strong>{summary.total}</strong>
                </div>
                <div className="departments-summary__item">
                    <span>الأقسام النشطة</span>
                    <strong>{summary.active}</strong>
                </div>
                <div className="departments-summary__item">
                    <span>أقسام مرتبطة بطابعة</span>
                    <strong>{summary.linkedPrinters}</strong>
                </div>
                <div className="departments-summary__item">
                    <span>الأصناف الموزعة</span>
                    <strong>{summary.products}</strong>
                </div>
            </section>

            <section className="departments-panel">
                <div className="departments-toolbar">
                    <Input
                        label="بحث"
                        placeholder="اسم القسم أو وصفه..."
                        value={search}
                        onChange={(event) => setSearch(event.target.value)}
                    />
                </div>

                {isLoading ? (
                    <div className="departments-state">جارٍ تحميل الأقسام...</div>
                ) : filteredDepartments.length === 0 ? (
                    <div className="departments-state">
                        <strong>{departments.length === 0 ? 'لا توجد أقسام بعد.' : 'لا توجد نتائج مطابقة.'}</strong>
                        <p>{departments.length === 0 ? 'أضف أول قسم ثم اربطه بطابعة ومحطة تحضير وأصناف.' : 'جرّب تعديل كلمة البحث.'}</p>
                    </div>
                ) : (
                    <Table<Department> columns={columns} data={filteredDepartments} />
                )}
            </section>

            <Modal
                isOpen={Boolean(draft)}
                onClose={() => { if (!isSaving) setDraft(null); }}
                title={draft?.id ? 'تعديل القسم' : 'إضافة قسم جديد'}
                subtitle="القسم هو تصنيف الأصناف في شاشة البيع، وبه يتفرع الطلب إلى تذاكر الطباعة."
                size="lg"
                preventClose={isSaving}
                footer={(
                    <div className="departments-modal-actions">
                        <Button variant="secondary" onClick={() => setDraft(null)} disabled={isSaving}>إلغاء</Button>
                        <Button onClick={() => void saveDepartment()} disabled={isSaving}>
                            {isSaving ? 'جارٍ الحفظ...' : 'حفظ القسم'}
                        </Button>
                    </div>
                )}
            >
                {draft && (
                    <div className="departments-form">
                        <Input
                            label="اسم القسم"
                            value={draft.name}
                            onChange={(event) => setDraft(prev => prev ? { ...prev, name: event.target.value } : prev)}
                            placeholder="مثال: المشاوي"
                        />
                        <Input
                            label="الوصف"
                            value={draft.description}
                            onChange={(event) => setDraft(prev => prev ? { ...prev, description: event.target.value } : prev)}
                            placeholder="وصف مختصر يظهر لموظفي الإدارة فقط"
                        />
                        <div className="departments-form__row">
                            <Input
                                label="اللون في شاشة البيع"
                                type="color"
                                value={draft.color}
                                onChange={(event) => setDraft(prev => prev ? { ...prev, color: event.target.value } : prev)}
                            />
                            <label className="departments-switch">
                                <input
                                    type="checkbox"
                                    checked={draft.isActive}
                                    onChange={(event) => setDraft(prev => prev ? { ...prev, isActive: event.target.checked } : prev)}
                                />
                                <span>قسم نشط ويظهر في البيع</span>
                            </label>
                        </div>

                        <Select
                            label="طابعة تذاكر القسم"
                            value={draft.printerId}
                            disabled={!canManagePrinting}
                            onChange={(event) => setDraft(prev => prev ? { ...prev, printerId: event.target.value } : prev)}
                        >
                            <option value="">بدون طابعة (المسار الافتراضي)</option>
                            {draft.printerId && !departmentPrinters.some(printer => String(printer.id) === draft.printerId) && (
                                <option value={draft.printerId}>
                                    {printerById.get(Number(draft.printerId))?.name || `طابعة #${draft.printerId}`} — غير مفعلة
                                </option>
                            )}
                            {printerGroups.map(([target, group]) => (
                                <optgroup key={target} label={TARGET_LABELS[target] || target}>
                                    {group.map(printer => (
                                        <option key={printer.id} value={printer.id}>
                                            {printer.name} — {printerMeta(printer)}
                                        </option>
                                    ))}
                                </optgroup>
                            ))}
                        </Select>
                        <p className="departments-form__hint">
                            {canManagePrinting
                                ? 'تُطبع أصناف هذا القسم على الطابعة المحددة هنا، وتُحفظ مباشرة في مسارات الطباعة.'
                                : 'لا تملك صلاحية إدارة الطابعات، لذا يبقى ربط الطباعة الحالي دون تغيير.'}
                        </p>

                        <Select
                            label="محطة التحضير في المطبخ (KDS)"
                            value={draft.kitchenStationId}
                            disabled={!canViewStations}
                            onChange={(event) => setDraft(prev => prev ? { ...prev, kitchenStationId: event.target.value } : prev)}
                        >
                            <option value="">بدون محطة (تذاكر عامة)</option>
                            {availableStations.map(station => (
                                <option key={station.id} value={station.id}>
                                    {station.name}{station.code ? ` — ${station.code}` : ''}
                                </option>
                            ))}
                        </Select>
                        <p className="departments-form__hint">
                            {canViewStations
                                ? 'تظهر تذاكر أصناف القسم في هذه المحطة، ما لم يكن للمنتج محطة خاصة به.'
                                : 'لا تملك صلاحية عرض محطات المطبخ، لذا يبقى ربط المحطة الحالي دون تغيير.'}
                        </p>
                    </div>
                )}
            </Modal>

            <Modal
                isOpen={Boolean(testDepartment)}
                onClose={() => { if (!isTestingPrinter) setTestDepartment(null); }}
                title={`اختبار طابعة قسم ${testDepartment?.name || ''}`}
                subtitle="تُرسل تذكرة اختبار عبر مسار القسم الفعلي، فتظهر الطابعة التي ستستقبل أصناف هذا القسم."
                size="lg"
                footer={(
                    <div className="departments-modal-actions">
                        <Button variant="secondary" onClick={() => setTestDepartment(null)} disabled={isTestingPrinter}>إغلاق</Button>
                        {testDepartment && (
                            <Button onClick={() => void testDepartmentPrinter(testDepartment)} disabled={isTestingPrinter}>
                                {isTestingPrinter ? 'جارٍ الاختبار...' : 'إعادة الاختبار'}
                            </Button>
                        )}
                    </div>
                )}
            >
                {isTestingPrinter && !testResult ? (
                    <div className="departments-state">جارٍ تنفيذ الاختبار...</div>
                ) : testResult && (
                    <div className="departments-form">
                        {testResult.jobId && <small>المهمة: <span dir="ltr">{testResult.jobId}</span></small>}
                        {testResult.error && <div className="departments-error">{testResult.error}</div>}
                        {testResult.stages.map((stage, index) => (
                            <div key={index}>
                                <span aria-hidden="true">{stage.status === 'ok' ? '✅' : stage.status === 'failed' ? '❌' : '⏳'}</span>{' '}
                                <strong>{stage.stage}</strong>: {stage.detail}
                            </div>
                        ))}
                    </div>
                )}
            </Modal>

            <Modal
                isOpen={Boolean(productDepartment)}
                onClose={() => { if (!isSavingProducts) setProductDepartment(null); }}
                title={`أصناف قسم ${productDepartment?.name || ''}`}
                subtitle="اختر الأصناف التي تتبع هذا القسم. الأصناف غير المحددة تبقى في أقسامها الحالية أو تصبح بدون قسم."
                size="lg"
                preventClose={isSavingProducts}
                footer={(
                    <div className="departments-modal-actions">
                        <span className="departments-selected-count">{selectedProductIds.size} صنف محدد</span>
                        <Button variant="secondary" onClick={() => setProductDepartment(null)} disabled={isSavingProducts}>إلغاء</Button>
                        <Button onClick={() => void saveProducts()} disabled={isSavingProducts || isLoadingProducts}>
                            {isSavingProducts ? 'جارٍ الحفظ...' : 'حفظ الأصناف'}
                        </Button>
                    </div>
                )}
            >
                <div className="departments-products">
                    <Input
                        label="بحث عن صنف"
                        placeholder="الاسم أو الرمز أو القسم الحالي..."
                        value={productQuery}
                        onChange={(event) => setProductQuery(event.target.value)}
                    />
                    <div className="departments-actions" role="group" aria-label="تصفية الأصناف">
                        {([
                            ['ALL', 'الكل'],
                            ['SELECTED', 'المحددة'],
                            ['UNASSIGNED', 'بدون قسم'],
                            ['OTHER', 'في أقسام أخرى']
                        ] as Array<[ProductFilter, string]>).map(([value, label]) => (
                            <Button
                                key={value}
                                size="sm"
                                variant={productFilter === value ? 'primary' : 'ghost'}
                                onClick={() => setProductFilter(value)}
                            >
                                {label}
                            </Button>
                        ))}
                        <Button size="sm" variant="secondary" onClick={selectVisibleProducts} disabled={filteredProducts.length === 0}>
                            تحديد الظاهر ({filteredProducts.length})
                        </Button>
                        <Button size="sm" variant="secondary" onClick={clearVisibleProducts} disabled={filteredProducts.length === 0}>
                            إلغاء تحديد الظاهر
                        </Button>
                    </div>
                    {isLoadingProducts ? (
                        <div className="departments-state">جارٍ تحميل الأصناف...</div>
                    ) : filteredProducts.length === 0 ? (
                        <div className="departments-state">
                            <strong>لا توجد أصناف مطابقة.</strong>
                            <p>أضف أصنافاً من شاشة المنتجات أولاً.</p>
                        </div>
                    ) : (
                        <div className="departments-products__list">
                            {filteredProducts.map(product => {
                                const checked = selectedProductIds.has(Number(product.id));
                                const otherDepartment = product.category_id
                                    && Number(product.category_id) !== Number(productDepartment?.id)
                                    ? product.category_name
                                    : null;
                                return (
                                    <label key={product.id} className={`departments-product ${checked ? 'is-selected' : ''}`}>
                                        <input
                                            type="checkbox"
                                            checked={checked}
                                            onChange={() => toggleProduct(Number(product.id))}
                                        />
                                        <span className="departments-product__body">
                                            <strong>{product.name}</strong>
                                            <small>{product.sku} — {Number(product.price).toFixed(2)}</small>
                                        </span>
                                        {otherDepartment && (
                                            <span className="departments-product__badge">ينتقل من: {otherDepartment}</span>
                                        )}
                                    </label>
                                );
                            })}
                        </div>
                    )}
                </div>
            </Modal>
        </div>
    );
};

export default DepartmentsPage;
