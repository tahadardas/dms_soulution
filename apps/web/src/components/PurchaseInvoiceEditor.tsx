import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
    Button,
    Input,
    LoadingState,
    Modal,
    useToast
} from '@dms/ui';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useApi } from '../hooks/useApi';
import { useFinancialSubmission } from '../hooks/useFinancialSubmission';
import { useCurrencyFormatter } from '../hooks/useCurrencyFormatter';
import { toLocalDateInputValue } from '../utils/format';
import { Branch } from '../types/inventory';
import { Product } from '../types/products';
import { PurchaseInvoice, Supplier } from '../types/invoices';
import { Account } from '../types/accounting';
import {
    buildPurchaseInvoicePayload,
    calculatePurchaseInvoiceTotals,
    PurchaseInvoiceFormLine,
    PurchaseInvoiceFormState
} from '../features/purchases/purchaseInvoiceModel';
import { filterPurchasableProducts, PURCHASE_PRODUCT_TYPE } from '../features/purchases/purchaseProductSelection';
import { EntityLookup, type LookupOption } from './lookups/EntityLookup';
import {
    focusInvoiceGridCell,
    handleInvoiceGridKeyDown,
    parseExcelTsvPaste,
    type GridColKey
} from './invoices/invoiceGridUtils';
import { resolveProductsForPaste, type ExactProductMatch } from './invoices/productResolution';
import { BufferedNumericInput } from './invoices/BufferedNumericInput';
import {
    ExcelPastePreviewModal,
    getEffectiveResolvedProduct,
    getPreviewRowBlockingReason,
    type ExcelPastePreviewRow
} from './invoices/ExcelPastePreviewModal';
import { useUnsavedChangesGuard } from './invoices/unsavedChangesGuard';
import { NumericEditSessionContext, useNumericEditSession, useSnapshotState } from './invoices/numericEditSession';
import { POST_FAILED_MESSAGE, POST_UNCERTAIN_MESSAGE, saveInvoice } from '../services/invoiceOperationService';
import { generateOperationUuid } from '../lib/operationUuid';
import '../styles/PurchaseInvoiceEditor.css';

const DEFAULT_GRID_ROWS = 8;

const createBlankLine = (index: number): PurchaseInvoiceFormLine => ({
    key: `line-${Date.now()}-${index}-${Math.random().toString(36).substring(2, 7)}`,
    product_id: '',
    product_name: '',
    product_sku: '',
    unit_name: '',
    unit_abbr: '',
    quantity: 0,
    unit_price: 0,
    tax_amount: 0,
    discount_rate: 0,
    notes: ''
});

const createBlankRows = (count: number): PurchaseInvoiceFormLine[] => {
    return Array.from({ length: count }, (_, i) => createBlankLine(i));
};

const emptyForm = (): PurchaseInvoiceFormState => ({
    supplier_id: '',
    branch_id: '',
    invoice_number: `PUR-${Date.now().toString().slice(-6)}`,
    date: toLocalDateInputValue(),
    notes: '',
    discount_amount: 0,
    landed_cost_amount: 0,
    payment_account_id: '',
    discount_account_id: '',
    lines: createBlankRows(DEFAULT_GRID_ROWS)
});

const serializePurchaseFormSnapshot = (value: PurchaseInvoiceFormState): string => JSON.stringify({
    supplier_id: String(value.supplier_id || ''),
    branch_id: String(value.branch_id || ''),
    invoice_number: String(value.invoice_number || '').trim(),
    date: String(value.date || ''),
    notes: String(value.notes || '').trim(),
    discount_amount: Number(value.discount_amount || 0),
    landed_cost_amount: Number(value.landed_cost_amount || 0),
    payment_account_id: String(value.payment_account_id || ''),
    discount_account_id: String(value.discount_account_id || ''),
    lines: value.lines
        .filter((line) => Boolean(line.product_id) || Number(line.quantity || 0) !== 0 || Number(line.unit_price || 0) !== 0 || Number(line.discount_rate || 0) !== 0 || Boolean((line.notes || '').trim()))
        .map((line) => ({
            product_id: String(line.product_id || ''),
            quantity: Number(line.quantity || 0),
            unit_price: Number(line.unit_price || 0),
            tax_amount: Number(line.tax_amount || 0),
            discount_rate: Number(line.discount_rate || 0),
            notes: String(line.notes || '').trim()
        }))
});

export const PurchaseInvoiceEditor: React.FC = () => {
    const { id } = useParams<{ id: string }>();
    const isNew = !id || id === 'new';
    const [searchParams] = useSearchParams();
    const supplierIdFromQuery = searchParams.get('supplierId') || '';
    const api = useApi();
    const navigate = useNavigate();
    const { t } = useTranslation();
    const toast = useToast();
    const submitFinancial = useFinancialSubmission();
    const { formatCurrency } = useCurrencyFormatter();

    const [form, setForm, formRef] = useSnapshotState<PurchaseInvoiceFormState>(emptyForm);
    const { session: numericSession, hasPendingEdits } = useNumericEditSession();
    /** Identity of the new document being typed, and its server id once created. */
    const intentRef = useRef(generateOperationUuid());
    const draftIdRef = useRef<string | null>(null);
    const [invoice, setInvoice] = useState<PurchaseInvoice | null>(null);
    const [suppliers, setSuppliers] = useState<Supplier[]>([]);
    const [branches, setBranches] = useState<Branch[]>([]);
    const [products, setProducts] = useState<Product[]>([]);
    const [accounts, setAccounts] = useState<Account[]>([]);
    const [allInvoices, setAllInvoices] = useState<PurchaseInvoice[]>([]);
    const [isLoading, setIsLoading] = useState(true);
    const [savingAction, setSavingAction] = useState<'draft' | 'post' | 'return' | null>(null);
    const [loadError, setLoadError] = useState('');

    // Modals
    const [returnOpen, setReturnOpen] = useState(false);
    const [returnReason, setReturnReason] = useState('');
    const [journalModalOpen, setJournalModalOpen] = useState(false);
    const [journalData, setJournalData] = useState<any>(null);
    const [accountsModalOpen, setAccountsModalOpen] = useState(false);
    const [infoModalOpen, setInfoModalOpen] = useState(false);

    // Active row tracking for styling
    const [activeRowIndex, setActiveRowIndex] = useState<number | null>(0);
    const [baselineSnapshot, setBaselineSnapshot] = useState<string | null>(null);
    const gridRef = useRef<HTMLDivElement>(null);
    const savingRef = useRef(false);
    const resolvedProductsRef = useRef<Map<string, Product>>(new Map());
    const resolvedSuppliersRef = useRef<Map<string, Supplier>>(new Map());
    const invalidFieldsRef = useRef<Map<string, string>>(new Map());
    const pendingGridFocusRef = useRef<{ row: number; col: GridColKey } | null>(null);
    const pasteAbortRef = useRef<AbortController | null>(null);
    const pasteSessionRef = useRef(0);
    const [pastePreviewOpen, setPastePreviewOpen] = useState(false);
    const [pasteResolving, setPasteResolving] = useState(false);
    const [pasteRows, setPasteRows] = useState<ExcelPastePreviewRow<Product>[]>([]);
    const [pasteTruncatedReason, setPasteTruncatedReason] = useState<string | undefined>(undefined);
    const [pasteStartIndex, setPasteStartIndex] = useState(0);
    const [pasteConfirmOverwrite, setPasteConfirmOverwrite] = useState(false);

    const handleNumericValidityChange = useCallback((fieldKey: string, errorMessage: string | null) => {
        if (!fieldKey) return;
        if (errorMessage) invalidFieldsRef.current.set(fieldKey, errorMessage);
        else invalidFieldsRef.current.delete(fieldKey);
    }, []);

    const applyInvoice = useCallback((value: PurchaseInvoice) => {
        setInvoice(value);
        if (value.supplier_id) {
            resolvedSuppliersRef.current.set(String(value.supplier_id), {
                id: Number(value.supplier_id),
                name: (value as any).supplier_name || `#${value.supplier_id}`,
                phone: (value as any).supplier_phone || undefined,
                is_active: 1
            });
        }
        const mappedLines: PurchaseInvoiceFormLine[] = (value.lines || []).map((line, idx) => {
            if (line.product_id) {
                resolvedProductsRef.current.set(String(line.product_id), {
                    id: Number(line.product_id),
                    name: line.product_name || `#${line.product_id}`,
                    sku: line.product_sku || '',
                    price: Number(line.unit_price || 0),
                    cost: Number(line.unit_price || 0),
                    unit_name: line.unit_name || '',
                    unit_abbr: line.unit_abbr || '',
                    type: PURCHASE_PRODUCT_TYPE
                });
            }
            return {
                key: String(line.id || `line-${line.product_id}-${idx}`),
                product_id: String(line.product_id),
                product_name: line.product_name || '',
                product_sku: line.product_sku || '',
                unit_name: line.unit_name || '',
                unit_abbr: line.unit_abbr || '',
                quantity: Number(line.quantity || 0),
                unit_price: Number(line.unit_price || 0),
                tax_amount: Number(line.tax_amount || 0),
                discount_rate: Number(line.discount_rate || 0),
                notes: ''
            };
        });

        // Pad with blank rows if read/write mode to maintain spreadsheet look
        const neededBlankRows = Math.max(0, DEFAULT_GRID_ROWS - mappedLines.length);
        const padding = value.status === 'POSTED' || value.status === 'CANCELLED'
            ? []
            : createBlankRows(neededBlankRows);

        const nextForm: PurchaseInvoiceFormState = {
            supplier_id: String(value.supplier_id),
            branch_id: String(value.branch_id),
            invoice_number: value.invoice_number || '',
            date: value.date,
            notes: value.notes || '',
            discount_amount: Number(value.discount_amount || 0),
            landed_cost_amount: Number(value.landed_cost_amount || 0),
            lines: [...mappedLines, ...padding]
        };
        setForm(nextForm);
        setBaselineSnapshot(serializePurchaseFormSnapshot(nextForm));
    }, []);

    const load = useCallback(async () => {
        setIsLoading(true);
        setLoadError('');
        try {
            const requests: [
                Promise<{ items: Supplier[] }>,
                Promise<{ items: Branch[] }>,
                Promise<{ items: Product[] }>,
                Promise<{ items: Account[] }>,
                Promise<{ items: PurchaseInvoice[] }>,
                Promise<PurchaseInvoice | null>
            ] = [
                api<{ items: Supplier[] }>('/suppliers?pageSize=30'),
                api<{ items: Branch[] }>('/branches'),
                api<{ items: Product[] }>(`/inventory/products?isActive=true&pageSize=30&type=${PURCHASE_PRODUCT_TYPE}`),
                api<{ items: Account[] }>('/accounting/accounts'),
                api<{ items: PurchaseInvoice[] }>('/purchase-invoices'),
                !isNew ? api<PurchaseInvoice>(`/purchase-invoices/${id}`) : Promise.resolve(null)
            ];

            const [supplierData, branchData, productData, accountData, invoiceListData, invoiceData] =
                await Promise.all(requests);

            const supplierList = supplierData.items || [];
            const branchList = branchData.items || [];
            const productList = filterPurchasableProducts(productData.items || []);
            const accountList = accountData.items || [];
            const invList = invoiceListData.items || [];

            supplierList.forEach((s) => resolvedSuppliersRef.current.set(String(s.id), s));
            productList.forEach((p) => resolvedProductsRef.current.set(String(p.id), p));
            setSuppliers(supplierList);
            setBranches(branchList);
            setProducts(productList);
            setAccounts(accountList);
            setAllInvoices(invList);

            if (invoiceData) {
                applyInvoice(invoiceData);
            } else {
                setInvoice(null);
                const defaultSupplier = supplierIdFromQuery || (supplierList[0] ? String(supplierList[0].id) : '');
                const defaultBranch = branchList[0] ? String(branchList[0].id) : '';
                const defaultCashAccount = accountList.find(a => a.code === '1010')?.id || '';
                const defaultDiscountAccount = accountList.find(a => a.code === '4200' || a.code === '5100')?.id || '';

                setForm(current => {
                    const nextForm: PurchaseInvoiceFormState = {
                        ...emptyForm(),
                        supplier_id: current.supplier_id || defaultSupplier,
                        branch_id: current.branch_id || defaultBranch,
                        payment_account_id: String(defaultCashAccount),
                        discount_account_id: String(defaultDiscountAccount)
                    };
                    setBaselineSnapshot(serializePurchaseFormSnapshot(nextForm));
                    return nextForm;
                });
            }
        } catch (error: any) {
            setLoadError(error?.message || t('invoices.purchase.errors.load', 'تعذر تحميل بيانات الفاتورة'));
        } finally {
            setIsLoading(false);
        }
    }, [api, applyInvoice, id, isNew, supplierIdFromQuery, t]);

    useEffect(() => {
        load();
    }, [load]);

    const readOnly = invoice?.status === 'POSTED' || invoice?.status === 'CANCELLED';
    const totals = useMemo(() => calculatePurchaseInvoiceTotals(form), [form]);
    const selectedSupplier = suppliers.find(item => String(item.id) === form.supplier_id)
        || (form.supplier_id ? resolvedSuppliersRef.current.get(form.supplier_id) : undefined);
    const selectedBranch = branches.find(item => String(item.id) === form.branch_id);

    const fetchSuppliersLookup = useCallback(async (query: string, _page: number, signal: AbortSignal) => {
        const res = await api<{ items: Supplier[] }>(
            `/suppliers?search=${encodeURIComponent(query)}&pageSize=30`,
            { signal }
        );
        const items = res.items || [];
        items.forEach((s) => resolvedSuppliersRef.current.set(String(s.id), s));
        return {
            options: items.map((s) => ({
                id: String(s.id),
                label: s.name,
                sublabel: s.phone || undefined,
                data: s
            })),
            hasMore: false
        };
    }, [api]);

    const fetchProductsLookup = useCallback(async (query: string, page: number, signal: AbortSignal) => {
        const res = await api<{ items: Product[]; total?: number }>(
            `/inventory/products?isActive=true&type=${PURCHASE_PRODUCT_TYPE}&page=${page}&pageSize=30&search=${encodeURIComponent(query)}`,
            { signal }
        );
        const items = filterPurchasableProducts(res.items || []);
        items.forEach((p) => resolvedProductsRef.current.set(String(p.id), p));
        return {
            options: items.map((p) => ({
                id: String(p.id),
                label: `${p.sku ? `[${p.sku}] ` : ''}${p.name}`,
                sublabel: p.unit_abbr || p.unit_name || undefined,
                data: p
            })),
            hasMore: items.length === 30
        };
    }, [api]);

    // Navigation indexes
    const currentInvoiceIndex = useMemo(() => {
        if (!invoice) return -1;
        return allInvoices.findIndex(inv => String(inv.id) === String(invoice.id));
    }, [allInvoices, invoice]);

    const hasPrev = currentInvoiceIndex > 0;
    const hasNext = currentInvoiceIndex >= 0 && currentInvoiceIndex < allInvoices.length - 1;

    const navigateToInvoice = (targetId: string) => {
        navigate(`/purchase-invoices/${targetId}`);
    };

    const updateLine = (key: string, patch: Partial<PurchaseInvoiceFormLine>) => {
        if (readOnly) return;
        setForm(current => {
            const nextLines = current.lines.map(line => line.key === key ? { ...line, ...patch } : line);

            // Auto-grow: if the updated line is the last line and has a product, append another blank row
            const lastLine = nextLines[nextLines.length - 1];
            if (lastLine.key === key && Boolean(patch.product_id || lastLine.product_id)) {
                nextLines.push(createBlankLine(nextLines.length));
            }

            return {
                ...current,
                lines: nextLines
            };
        });
    };

    const selectProduct = (line: PurchaseInvoiceFormLine, productId: string, pickedProduct?: Product) => {
        if (readOnly) return;
        if (!productId) {
            clearLine(line.key);
            return;
        }
        if (pickedProduct) {
            resolvedProductsRef.current.set(String(pickedProduct.id), pickedProduct);
        }
        const product = pickedProduct
            || resolvedProductsRef.current.get(productId)
            || products.find(item => String(item.id) === productId);
        updateLine(line.key, {
            product_id: productId,
            product_name: product?.name || '',
            product_sku: product?.sku || '',
            unit_name: product?.unit_name || '',
            unit_abbr: product?.unit_abbr || product?.unit_name || 'قطعة',
            unit_price: line.unit_price > 0 ? line.unit_price : Number(product?.cost || 0),
            quantity: line.quantity > 0 ? line.quantity : 1
        });
    };

    const addMoreRows = (targetRow?: number, targetCol: GridColKey = 'product') => {
        if (readOnly) return;
        if (typeof targetRow === 'number') {
            pendingGridFocusRef.current = { row: targetRow, col: targetCol };
        }
        setForm(current => ({
            ...current,
            lines: [...current.lines, ...createBlankRows(4)]
        }));
    };

    useEffect(() => {
        const pendingFocus = pendingGridFocusRef.current;
        if (!pendingFocus) return;
        if (pendingFocus.row >= form.lines.length) return;
        pendingGridFocusRef.current = null;
        requestAnimationFrame(() => {
            focusInvoiceGridCell(gridRef.current, pendingFocus.row, pendingFocus.col);
        });
    }, [form.lines.length]);

    const clearLine = (key: string) => {
        if (readOnly) return;
        setForm(current => ({
            ...current,
            lines: current.lines.map(line =>
                line.key === key
                    ? {
                          ...line,
                          product_id: '',
                          product_name: '',
                          product_sku: '',
                          unit_name: '',
                          unit_abbr: '',
                          quantity: 0,
                          unit_price: 0,
                          tax_amount: 0,
                          discount_rate: 0,
                          notes: ''
                      }
                    : line
            )
        }));
    };

    const validate = (snapshot: PurchaseInvoiceFormState) => {
        if (!snapshot.supplier_id) return t('invoices.purchase.errors.supplierRequired', 'يرجى تحديد المورد');
        if (!snapshot.branch_id) return t('invoices.purchase.errors.branchRequired', 'يرجى تحديد المستودع/الفرع');
        if (!snapshot.invoice_number.trim()) return t('invoices.purchase.errors.numberRequired', 'يرجى إدخال رقم الفاتورة');
        if (!snapshot.date) return t('invoices.purchase.errors.dateRequired', 'يرجى تحديد تاريخ الفاتورة');

        const activeLines = snapshot.lines.filter(line => Boolean(line.product_id) && Number(line.quantity || 0) > 0);
        if (!activeLines.length) return 'يرجى إدخال مادة واحدة على الأقل بالكمية والسعر.';

        if (activeLines.some(line => {
            const prod = resolvedProductsRef.current.get(line.product_id) || products.find(p => String(p.id) === line.product_id);
            return prod ? !filterPurchasableProducts([prod]).length : false;
        })) {
            return t('invoices.purchase.errors.rawMaterialsOnly', 'الفاتورة تقبل فقط المواد الأولية أو السلع المشتراة.');
        }

        const productIds = activeLines.map(l => l.product_id);
        if (new Set(productIds).size !== productIds.length) {
            return t('invoices.purchase.errors.duplicateProduct', 'لا يمكن تكرار نفس المادة في أكثر من سطر.');
        }

        if (activeLines.some(line => Number(line.quantity) <= 0)) {
            return t('invoices.purchase.errors.quantityInvalid', 'الكمية يجب أن تكون أكبر من الصفر.');
        }

        if (activeLines.some(line => Number(line.unit_price) < 0 || Number(line.tax_amount) < 0)) {
            return t('invoices.purchase.errors.amountInvalid', 'السعر والضريبة يجب أن تكون قيماً موجبة.');
        }

        if (activeLines.some(line => Number(line.discount_rate) < 0 || Number(line.discount_rate) > 100)) {
            return t('invoices.purchase.errors.discountRateInvalid', 'نسبة الحسم يجب أن تكون بين 0 و 100%.');
        }

        if (Number(snapshot.discount_amount) < 0 || Number(snapshot.landed_cost_amount) < 0) {
            return t('invoices.purchase.errors.amountInvalid', 'الحسم والمصاريف الإضافية يجب أن تكون موجبة.');
        }

        if (Number(snapshot.discount_amount) > calculatePurchaseInvoiceTotals(snapshot).subtotal) {
            return t('invoices.purchase.errors.discountTooLarge', 'قيمة الحسم لا يمكن أن تتجاوز صافي الفاتورة.');
        }

        return '';
    };

    const isDirty = Boolean(
        !readOnly
        && !isLoading
        && (
            hasPendingEdits
            || pastePreviewOpen
            || (baselineSnapshot !== null && serializePurchaseFormSnapshot(form) !== baselineSnapshot)
        )
    );

    useEffect(() => {
        draftIdRef.current = null;
        intentRef.current = generateOperationUuid();
    }, [id]);

    /** `stayInPlace` saves without navigating, so a blocked navigation can then proceed. */
    const save = async (postAfterSave: boolean, options: { stayInPlace?: boolean } = {}): Promise<boolean> => {
        if (savingRef.current || savingAction) return false;
        if (invoice && invoice.status !== 'DRAFT') return false;
        if (pastePreviewOpen) {
            toast.error('أكمل معاينة اللصق أو ألغها قبل الحفظ.');
            return false;
        }
        savingRef.current = true;
        setSavingAction(postAfterSave ? 'post' : 'draft');
        try {
            // Commit raw cell text first; the validated snapshot is the one that gets sent.
            const rawError = numericSession.flush() || Array.from(invalidFieldsRef.current.values())[0];
            if (rawError) {
                toast.error(rawError);
                return false;
            }
            const snapshot = formRef.current;
            const validationError = validate(snapshot);
            if (validationError) {
                toast.error(validationError);
                return false;
            }

            const outcome = await saveInvoice({
                kind: 'PURCHASE',
                api,
                invoiceId: invoice?.id ? String(invoice.id) : draftIdRef.current,
                intentId: intentRef.current,
                payload: buildPurchaseInvoicePayload(snapshot),
                post: postAfterSave,
                onDraftId: (draftId) => {
                    draftIdRef.current = draftId;
                }
            });
            setBaselineSnapshot(serializePurchaseFormSnapshot(snapshot));
            if (outcome.status === 'DRAFT_SAVED_POST_FAILED') {
                toast.error(`${POST_FAILED_MESSAGE} ${outcome.message === POST_FAILED_MESSAGE ? '' : outcome.message}`.trim());
            } else if (outcome.status === 'POST_UNCERTAIN') {
                toast.error(POST_UNCERTAIN_MESSAGE);
            } else {
                toast.success(outcome.status === 'POSTED' ? t('invoices.purchase.messages.posted', 'تم حفظ وترحيل الفاتورة وتوليد القيد المحاسبي بنجاح.') : t('invoices.purchase.messages.saved', 'تم حفظ مسودة الفاتورة بنجاح.'));
            }
            if (!options.stayInPlace) {
                allowNavigation(() => navigate(`/purchase-invoices/${outcome.invoiceId}`, { replace: true }));
                if (!isNew) await load();
            }
            return outcome.status === 'POSTED' || outcome.status === 'DRAFT_SAVED';
        } catch (err: any) {
            toast.error(err?.message || t('invoices.purchase.errors.save', 'فشل حفظ الفاتورة'));
            return false;
        } finally {
            savingRef.current = false;
            setSavingAction(null);
        }
    };

    const { unsavedChangesModal, allowNavigation } = useUnsavedChangesGuard({
        isDirty,
        disabled: readOnly || isLoading,
        onSaveDraft: () => save(false, { stayInPlace: true }),
        onDiscard: () => setBaselineSnapshot(serializePurchaseFormSnapshot(form))
    });

    useEffect(() => {
        const onKeyDown = (event: KeyboardEvent) => {
            if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
                if (readOnly || savingRef.current || Boolean(savingAction)) return;
                if (returnOpen || journalModalOpen || accountsModalOpen || infoModalOpen || pastePreviewOpen) return;
                event.preventDefault();
                void save(false);
            }
        };
        window.addEventListener('keydown', onKeyDown);
        return () => window.removeEventListener('keydown', onKeyDown);
    });

    const closePastePreview = useCallback(() => {
        pasteAbortRef.current?.abort();
        pasteAbortRef.current = null;
        pasteSessionRef.current += 1;
        setPastePreviewOpen(false);
        setPasteResolving(false);
        setPasteRows([]);
        setPasteTruncatedReason(undefined);
        setPasteConfirmOverwrite(false);
    }, []);

    useEffect(() => {
        // Cancel any pending Excel resolution when invoice route/ID changes or unmounts.
        return () => {
            pasteAbortRef.current?.abort();
            pasteSessionRef.current += 1;
        };
    }, [id]);

    const handleGridPaste = useCallback(async (event: React.ClipboardEvent<HTMLDivElement>) => {
        if (readOnly) return;
        const text = event.clipboardData?.getData('text/plain') || '';
        if (!text.includes('\t') && !text.includes('\n')) return;
        const parsedResult = parseExcelTsvPaste(text, { locale: 'auto' });
        if (parsedResult.rows.length === 0) {
            if (parsedResult.exceedsLimitReason) {
                toast.error(parsedResult.exceedsLimitReason);
            }
            return;
        }
        event.preventDefault();

        pasteAbortRef.current?.abort();
        const controller = new AbortController();
        pasteAbortRef.current = controller;
        const sessionToken = pasteSessionRef.current + 1;
        pasteSessionRef.current = sessionToken;

        setPasteStartIndex(activeRowIndex ?? 0);
        setPasteTruncatedReason(parsedResult.exceedsLimitReason);
        setPasteConfirmOverwrite(false);
        setPasteRows(
            parsedResult.rows.map((parsed) => ({
                parsed,
                resolution: { status: 'NOT_FOUND' as const },
                manualProduct: null,
                excluded: false
            }))
        );
        setPasteResolving(true);
        setPastePreviewOpen(true);

        const resolutionMap = await resolveProductsForPaste<Product>({
            queries: parsedResult.rows.map((r) => r.query),
            filterCandidate: (product) => filterPurchasableProducts([product]).length > 0,
            concurrency: 4,
            signal: controller.signal,
            fetchExactMatch: (query, signal) => api<ExactProductMatch<Product>>(
                `/inventory/products/match?query=${encodeURIComponent(query)}&type=${PURCHASE_PRODUCT_TYPE}`,
                { signal }
            )
        });

        if (controller.signal.aborted || pasteSessionRef.current !== sessionToken) {
            return;
        }

        const nextRows: ExcelPastePreviewRow<Product>[] = parsedResult.rows.map((parsed) => {
            const key = parsed.query.trim().toLowerCase();
            const resolution = key ? (resolutionMap.get(key) || { status: 'NOT_FOUND' as const }) : { status: 'NOT_FOUND' as const };
            if (resolution.status === 'MATCHED') {
                resolvedProductsRef.current.set(String(resolution.product.id), resolution.product);
            }
            return {
                parsed,
                resolution,
                manualProduct: null,
                excluded: false
            };
        });

        setPasteRows(nextRows);
        setPasteResolving(false);
    }, [activeRowIndex, api, readOnly, toast]);

    const pasteHasExistingTargetData = useMemo(() => {
        const includedCount = pasteRows.filter(r => !r.excluded).length;
        if (includedCount === 0) return false;
        for (let i = 0; i < includedCount; i += 1) {
            const existing = form.lines[pasteStartIndex + i];
            if (!existing) continue;
            if (existing.product_id || existing.quantity > 0 || existing.unit_price > 0 || existing.discount_rate > 0 || (existing.notes || '').trim()) {
                return true;
            }
        }
        return false;
    }, [form.lines, pasteRows, pasteStartIndex]);

    const applyPastePreview = useCallback(() => {
        const included = pasteRows.filter(r => !r.excluded);
        if (included.length === 0) return;
        if (included.some(r => getPreviewRowBlockingReason(r) !== null)) {
            toast.error('يرجى مراجعة الأسطر الملتبسة أو التي تحتوي على أخطاء قبل التطبيق.');
            return;
        }
        setForm(current => {
            const nextLines = [...current.lines];
            while (nextLines.length < pasteStartIndex + included.length + 1) {
                nextLines.push(createBlankLine(nextLines.length));
            }
            included.forEach((entry, offset) => {
                const match = getEffectiveResolvedProduct(entry);
                if (!match) return;
                resolvedProductsRef.current.set(String(match.id), match);
                const targetIdx = pasteStartIndex + offset;
                nextLines[targetIdx] = {
                    ...nextLines[targetIdx],
                    product_id: String(match.id),
                    product_name: match.name,
                    product_sku: match.sku || '',
                    unit_name: match.unit_name || '',
                    unit_abbr: match.unit_abbr || match.unit_name || 'قطعة',
                    quantity: entry.parsed.quantity ?? 1,
                    unit_price: entry.parsed.unitPrice ?? Number(match.cost || 0),
                    discount_rate: entry.parsed.discountRate ?? 0,
                    notes: entry.parsed.notes ?? nextLines[targetIdx].notes
                };
            });
            return { ...current, lines: nextLines };
        });
        toast.info(t('invoices.pasteApplied', `تم لصق ${included.length} سطور من الحافظة.`));
        closePastePreview();
    }, [closePastePreview, pasteRows, pasteStartIndex, t, toast]);

    const createFullReturn = async () => {
        if (!invoice || invoice.status !== 'POSTED') return;
        const reason = returnReason.trim();
        if (reason.length < 3) {
            toast.error(t('invoices.purchase.errors.returnReason', 'يرجى كتابة سبب الإرجاع.'));
            return;
        }
        setSavingAction('return');
        try {
            const outcome = await submitFinancial({
                operationType: 'PURCHASE_INVOICE_RETURN',
                resourceId: String(invoice.id),
                branchId: invoice.branch_id,
                payload: { invoiceId: String(invoice.id), reason }
            });
            setReturnOpen(false);
            setReturnReason('');
            if (outcome.status === 'PREVIOUS_CONFIRMED') toast.info(outcome.message);
            else toast.success(t('invoices.purchase.messages.returned', 'تم إنشاء سند مرتجع الشراء بنجاح.'));
            await load();
        } catch (error: any) {
            toast.error(error?.message || t('invoices.purchase.errors.return', 'تعذر إتمام الإرجاع.'));
        } finally {
            setSavingAction(null);
        }
    };

    const openJournalVoucher = async () => {
        if (!invoice?.journal_entry_id) {
            toast.info('سند القيد يتولد تلقائياً فور ترحيل الفاتورة.');
            return;
        }
        try {
            const entry = await api<any>(`/accounting/entries/${invoice.journal_entry_id}`);
            setJournalData(entry);
            setJournalModalOpen(true);
        } catch {
            navigate(`/accounting/journals`);
        }
    };

    if (isLoading) return <LoadingState message={t('common.loading', 'جاري تحميل فاتورة المشتريات...')} />;

    return (
        <NumericEditSessionContext.Provider value={numericSession}>
            <div className="alameen-invoice-window">
                {/* Top Window Title Tab & Navigation Ribbon */}
                <div className="alameen-window-topbar">
                    <div className="alameen-tab-tag">
                        <span className="alameen-tab-tag__title">مشتريات</span>
                        {invoice && (
                            <span className={`alameen-status-pill alameen-status-pill--${invoice.status.toLowerCase()}`}>
                                {invoice.status === 'POSTED' ? 'مرحلة ومقيدة' : invoice.status === 'DRAFT' ? 'مسودة' : 'ملغاة'}
                            </span>
                        )}
                    </div>

                    <div className="alameen-nav-controls">
                        <button
                            type="button"
                            className="alameen-nav-btn"
                            disabled={!hasPrev}
                            onClick={() => allInvoices[0] && navigateToInvoice(allInvoices[0].id)}
                            title="الفاتورة الأولى |<<"
                        >
                            |«
                        </button>
                        <button
                            type="button"
                            className="alameen-nav-btn"
                            disabled={!hasPrev}
                            onClick={() => hasPrev && navigateToInvoice(allInvoices[currentInvoiceIndex - 1].id)}
                            title="السابقة <"
                        >
                            ‹
                        </button>
                        <div className="alameen-nav-indicator">
                            <span className="alameen-nav-label">رقم الفاتورة:</span>
                            <input
                                type="text"
                                className="alameen-nav-input"
                                aria-label="رقم الفاتورة"
                                value={form.invoice_number}
                                readOnly
                            />
                        </div>
                        <button
                            type="button"
                            className="alameen-nav-btn"
                            disabled={!hasNext}
                            onClick={() => hasNext && navigateToInvoice(allInvoices[currentInvoiceIndex + 1].id)}
                            title="التالية >"
                        >
                            ›
                        </button>
                        <button
                            type="button"
                            className="alameen-nav-btn"
                            disabled={!hasNext}
                            onClick={() => allInvoices.length > 0 && navigateToInvoice(allInvoices[allInvoices.length - 1].id)}
                            title="الفاتورة الأخيرة >>|"
                        >
                            »|
                        </button>

                        <button
                            type="button"
                            className="alameen-nav-btn alameen-nav-btn--search"
                            onClick={() => navigate('/purchase-invoices')}
                            title="بحث في الفواتير السابقة"
                        >
                            🔍
                        </button>

                        <div className="alameen-security-badge">
                            <span className="alameen-security-icon">🛡️</span>
                            <span>درجة السرية:</span>
                            <strong>عادي (0)</strong>
                        </div>
                    </div>
                </div>

                {loadError && <div className="alameen-error-banner">{loadError}</div>}

                {/* Header Form Grid (الترويسة المطابقة للأنظمة السورية) */}
                <div className="alameen-header-card">
                    <div className="alameen-header-grid">
                        {/* Row 1 */}
                        <div className="alameen-field-row">
                            <label className="alameen-field-label">المورد / العميل:</label>
                            <div className="alameen-input-group">
                                <EntityLookup
                                    value={form.supplier_id}
                                    displayLabel={selectedSupplier ? `${selectedSupplier.name}${selectedSupplier.phone ? ` (${selectedSupplier.phone})` : ''}` : ''}
                                    placeholder="-- اختر المورد --"
                                    ariaLabel="المورد / العميل"
                                    fetchOptions={fetchSuppliersLookup}
                                    initialOptions={suppliers.slice(0, 30).map((s) => ({
                                        id: String(s.id),
                                        label: s.name,
                                        sublabel: s.phone || undefined,
                                        data: s
                                    }))}
                                    onSelect={(opt: LookupOption | null) => {
                                        setForm(c => ({ ...c, supplier_id: opt ? opt.id : '' }));
                                    }}
                                    disabled={readOnly}
                                />
                                <button
                                    type="button"
                                    className="alameen-icon-btn"
                                    onClick={() => navigate('/suppliers')}
                                    title="إدارة الموردين"
                                >
                                    🔍
                                </button>
                            </div>
                        </div>

                        <div className="alameen-field-row">
                            <label className="alameen-field-label">الحساب المقابل:</label>
                            <div className="alameen-input-group">
                                <select
                                    className="alameen-select"
                                    aria-label="الحساب المقابل"
                                    value={form.payment_account_id}
                                    onChange={e => setForm(c => ({ ...c, payment_account_id: e.target.value }))}
                                    disabled={readOnly}
                                >
                                    <option value="">2110 - ذمم الموردين (أجل)</option>
                                    <option value="1010">1010 - الصندوق والنقدية (نقداً)</option>
                                    <option value="1020">1020 - المصارف والبنوك (تحويل/شبكة)</option>
                                    {accounts
                                        .filter(a => a.code.startsWith('101') || a.code.startsWith('102') || a.code.startsWith('211'))
                                        .map(a => (
                                            <option key={a.id} value={a.id}>
                                                {a.code} - {a.name}
                                            </option>
                                        ))}
                                </select>
                                <button
                                    type="button"
                                    className="alameen-icon-btn"
                                    onClick={() => navigate('/accounting/accounts')}
                                    title="دليل الحسابات"
                                >
                                    🔍
                                </button>
                            </div>
                        </div>

                        {/* Row 2 */}
                        <div className="alameen-field-row">
                            <label className="alameen-field-label">العملة / التعادل:</label>
                            <div className="alameen-currency-box">
                                <input
                                    type="text"
                                    className="alameen-text-input alameen-text-input--sm"
                                    value="ل.س (ليرة سورية)"
                                    aria-label="العملة"
                                    readOnly
                                />
                                <span className="alameen-exchange-label">سعر الصرف:</span>
                                <input
                                    type="text"
                                    className="alameen-text-input alameen-text-input--sm alameen-text-input--num"
                                    value="1.00000"
                                    aria-label="سعر الصرف"
                                    readOnly
                                />
                            </div>
                        </div>

                        <div className="alameen-field-row">
                            <label className="alameen-field-label">تاريخ الفاتورة:</label>
                            <div className="alameen-input-group">
                                <input
                                    type="date"
                                    aria-label="تاريخ الفاتورة"
                                    className="alameen-text-input"
                                    value={form.date}
                                    onChange={e => setForm(c => ({ ...c, date: e.target.value }))}
                                    disabled={readOnly}
                                />
                                <span className="alameen-addon-icon">📅</span>
                            </div>
                        </div>

                        {/* Row 3 */}
                        <div className="alameen-field-row">
                            <label className="alameen-field-label">مستودع الإدخال:</label>
                            <div className="alameen-input-group">
                                <select
                                    className="alameen-select"
                                    aria-label="مستودع الإدخال"
                                    value={form.branch_id}
                                    onChange={e => setForm(c => ({ ...c, branch_id: e.target.value }))}
                                    disabled={readOnly}
                                >
                                    <option value="">-- المستودع / الفرع --</option>
                                    {branches.map(b => (
                                        <option key={b.id} value={b.id}>
                                            {b.name}
                                        </option>
                                    ))}
                                </select>
                                <button
                                    type="button"
                                    className="alameen-icon-btn"
                                    onClick={() => navigate('/inventory')}
                                    title="المستودعات"
                                >
                                    🔍
                                </button>
                            </div>
                        </div>

                        <div className="alameen-field-row">
                            <label className="alameen-field-label">رقم الفاتورة الورقية:</label>
                            <input
                                type="text"
                                className="alameen-text-input"
                                value={form.invoice_number}
                                onChange={e => setForm(c => ({ ...c, invoice_number: e.target.value }))}
                                placeholder="مثال: فاتورة المورد 1054"
                                disabled={readOnly}
                            />
                        </div>

                        {/* Row 4 */}
                        <div className="alameen-field-row">
                            <label className="alameen-field-label">حساب الحسم:</label>
                            <div className="alameen-input-group">
                                <select
                                    className="alameen-select"
                                    aria-label="حساب الحسم"
                                    value={form.discount_account_id}
                                    onChange={e => setForm(c => ({ ...c, discount_account_id: e.target.value }))}
                                    disabled={readOnly}
                                >
                                    <option value="">4200 - الخصومات والتسويات</option>
                                    <option value="5100">5100 - تكلفة المبيعات (تخفيض مباشر)</option>
                                </select>
                                <button type="button" className="alameen-icon-btn" title="حساب الحسم">
                                    🔍
                                </button>
                            </div>
                        </div>

                        <div className="alameen-field-row alameen-field-row--wide">
                            <label className="alameen-field-label">البيان والملاحظات:</label>
                            <input
                                type="text"
                                className="alameen-text-input"
                                value={form.notes}
                                onChange={e => setForm(c => ({ ...c, notes: e.target.value }))}
                                placeholder="بيان الفاتورة وتفاصيل التوريد..."
                                disabled={readOnly}
                            />
                        </div>
                    </div>
                </div>

                {/* Middle Section: Spreadsheet Grid of Pre-existing Multiple Rows */}
                <div className="alameen-grid-container" ref={gridRef} onPaste={(e) => void handleGridPaste(e)}>
                    <div className="alameen-grid-table-wrap">
                        <table className="alameen-grid-table">
                            <thead>
                                <tr>
                                    <th className="alameen-th alameen-th--num">م</th>
                                    <th className="alameen-th alameen-th--product">المادة / الصنف</th>
                                    <th className="alameen-th alameen-th--unit">الوحدة</th>
                                    <th className="alameen-th alameen-th--qty">الكمية</th>
                                    <th className="alameen-th alameen-th--price">الإفرادي</th>
                                    <th className="alameen-th alameen-th--discount">حسم %</th>
                                    <th className="alameen-th alameen-th--total">الإجمالي</th>
                                    <th className="alameen-th alameen-th--warehouse">مستودع الصنف</th>
                                    <th className="alameen-th alameen-th--notes">البيان</th>
                                    {!readOnly && <th className="alameen-th alameen-th--del">حذف</th>}
                                </tr>
                            </thead>
                            <tbody>
                                {form.lines.map((line, idx) => {
                                    const rowNum = idx + 1;
                                    const isZebra = rowNum % 2 === 0;
                                    const isActive = activeRowIndex === idx;
                                    const lineGross = Number(line.quantity || 0) * Number(line.unit_price || 0);
                                    const lineNet = lineGross * (1 - Number(line.discount_rate || 0) / 100);

                                    return (
                                        <tr
                                            key={line.key}
                                            className={`alameen-tr ${isZebra ? 'alameen-tr--zebra' : 'alameen-tr--white'} ${
                                                isActive ? 'alameen-tr--active' : ''
                                            }`}
                                            onClick={() => setActiveRowIndex(idx)}
                                        >
                                            <td className="alameen-td alameen-td--num"><bdi dir="ltr">{rowNum}</bdi></td>
                                            <td className="alameen-td alameen-td--product">
                                                <EntityLookup
                                                    variant="cell"
                                                    value={line.product_id}
                                                    displayLabel={line.product_name ? `${line.product_sku ? `[${line.product_sku}] ` : ''}${line.product_name}` : ''}
                                                    placeholder="-- اضغط لاختيار المادة --"
                                                    ariaLabel={`المادة سطر ${rowNum}`}
                                                    fetchOptions={fetchProductsLookup}
                                                    initialOptions={products.slice(0, 30).map((p) => ({
                                                        id: String(p.id),
                                                        label: `${p.sku ? `[${p.sku}] ` : ''}${p.name}`,
                                                        sublabel: p.unit_abbr || p.unit_name || undefined,
                                                        data: p
                                                    }))}
                                                    onSelect={(opt: LookupOption | null) => selectProduct(line, opt ? opt.id : '', opt?.data)}
                                                    inputProps={{ 'data-grid-row': idx, 'data-grid-col': 'product' }}
                                                    onCellKeyDown={(e) => handleInvoiceGridKeyDown(e, gridRef.current, idx, 'product', form.lines.length, addMoreRows)}
                                                    disabled={readOnly}
                                                />
                                            </td>
                                            <td className="alameen-td alameen-td--unit">
                                                <input
                                                    type="text"
                                                    className="alameen-cell-input alameen-cell-input--readonly"
                                                    aria-label={`الوحدة سطر ${rowNum}`}
                                                    value={line.unit_abbr || line.unit_name || (line.product_id ? 'قطعة' : '')}
                                                    readOnly
                                                />
                                            </td>
                                            <td className="alameen-td alameen-td--qty">
                                                <BufferedNumericInput
                                                    kind="quantity"
                                                    fieldKey={`${line.key}-qty`}
                                                    ariaLabel={`الكمية سطر ${rowNum}`}
                                                    className="alameen-cell-input alameen-cell-input--num"
                                                    value={Number(line.quantity || 0)}
                                                    min={0}
                                                    displayBlankWhenZero={!line.product_id}
                                                    onCommit={(val) => updateLine(line.key, { quantity: val })}
                                                    onValidityChange={handleNumericValidityChange}
                                                    onKeyDown={e => handleInvoiceGridKeyDown(e, gridRef.current, idx, 'qty', form.lines.length, addMoreRows)}
                                                    inputProps={{ 'data-grid-row': idx, 'data-grid-col': 'qty' }}
                                                    placeholder="0.00"
                                                    disabled={readOnly}
                                                />
                                            </td>
                                            <td className="alameen-td alameen-td--price">
                                                <BufferedNumericInput
                                                    kind="price"
                                                    fieldKey={`${line.key}-price`}
                                                    ariaLabel={`السعر الإفرادي سطر ${rowNum}`}
                                                    className="alameen-cell-input alameen-cell-input--num"
                                                    value={Number(line.unit_price || 0)}
                                                    min={0}
                                                    displayBlankWhenZero={!line.product_id}
                                                    onCommit={(val) => updateLine(line.key, { unit_price: val })}
                                                    onValidityChange={handleNumericValidityChange}
                                                    onKeyDown={e => handleInvoiceGridKeyDown(e, gridRef.current, idx, 'price', form.lines.length, addMoreRows)}
                                                    inputProps={{ 'data-grid-row': idx, 'data-grid-col': 'price' }}
                                                    placeholder="0.00"
                                                    disabled={readOnly}
                                                />
                                            </td>
                                            <td className="alameen-td alameen-td--discount">
                                                <BufferedNumericInput
                                                    kind="percent"
                                                    fieldKey={`${line.key}-discount`}
                                                    ariaLabel={`نسبة الحسم سطر ${rowNum}`}
                                                    className="alameen-cell-input alameen-cell-input--num"
                                                    value={Number(line.discount_rate || 0)}
                                                    min={0}
                                                    max={100}
                                                    displayBlankWhenZero={true}
                                                    onCommit={(val) => updateLine(line.key, { discount_rate: val })}
                                                    onValidityChange={handleNumericValidityChange}
                                                    onKeyDown={e => handleInvoiceGridKeyDown(e, gridRef.current, idx, 'discount', form.lines.length, addMoreRows)}
                                                    inputProps={{ 'data-grid-row': idx, 'data-grid-col': 'discount' }}
                                                    placeholder="0%"
                                                    disabled={readOnly}
                                                />
                                            </td>
                                            <td className="alameen-td alameen-td--total">
                                                <span className="alameen-cell-total">
                                                    <bdi dir="ltr">{lineNet > 0 ? lineNet.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '0.00'}</bdi>
                                                </span>
                                            </td>
                                            <td className="alameen-td alameen-td--warehouse">
                                                <input
                                                    type="text"
                                                    className="alameen-cell-input alameen-cell-input--readonly"
                                                    aria-label={`المستودع سطر ${rowNum}`}
                                                    value={selectedBranch?.name || 'المستودع الرئيسي'}
                                                    readOnly
                                                />
                                            </td>
                                            <td className="alameen-td alameen-td--notes">
                                                <input
                                                    type="text"
                                                    data-grid-row={idx}
                                                    data-grid-col="notes"
                                                    className="alameen-cell-input"
                                                    value={line.notes || ''}
                                                    onChange={e => updateLine(line.key, { notes: e.target.value })}
                                                    onKeyDown={e => handleInvoiceGridKeyDown(e, gridRef.current, idx, 'notes', form.lines.length, addMoreRows)}
                                                    placeholder="ملاحظة السطر..."
                                                    disabled={readOnly}
                                                />
                                            </td>
                                            {!readOnly && (
                                                <td className="alameen-td alameen-td--del">
                                                    <button
                                                        type="button"
                                                        className="alameen-del-btn"
                                                        onClick={() => clearLine(line.key)}
                                                        title="تفريغ هذا السطر"
                                                    >
                                                        ×
                                                    </button>
                                                </td>
                                            )}
                                        </tr>
                                    );
                                })}
                            </tbody>
                        </table>
                    </div>

                    {!readOnly && (
                        <div className="alameen-grid-foot-actions">
                            <button type="button" className="alameen-add-rows-btn" onClick={() => addMoreRows()}>
                                + إضافة 4 أسطر إضافية للجدول
                            </button>
                            <span className="alameen-grid-hint">
                                💡 النظام يقبل إدخال مباشر بدون الحاجة لفتح نوافذ، والأسطر الفارغة تُستثنى تلقائياً عند الحفظ.
                            </span>
                        </div>
                    )}
                </div>

                {/* Accounting Sub-Table (مطابق لما أسفل جدول المواد في برنامج الأمين) */}
                <div className="alameen-sub-accounting-section">
                    <div className="alameen-sub-accounting-table">
                        <div className="alameen-sub-row alameen-sub-row--green">
                            <div className="alameen-sub-col alameen-sub-col--badge">
                                <span className="alameen-acc-badge alameen-acc-badge--green">1200</span>
                            </div>
                            <div className="alameen-sub-col alameen-sub-col--name">
                                <strong>مخزون الأغذية والمشروبات والمستودعات</strong> (حساب البضاعة - مدين)
                            </div>
                            <div className="alameen-sub-col alameen-sub-col--val">
                                الصافي المضاف للمستودع: <strong>{formatCurrency(totals.subtotal)}</strong>
                            </div>
                        </div>
                        <div className="alameen-sub-row alameen-sub-row--blue">
                            <div className="alameen-sub-col alameen-sub-col--badge">
                                <span className="alameen-acc-badge alameen-acc-badge--blue">
                                    {form.payment_account_id === '1010' ? '1010' : form.payment_account_id === '1020' ? '1020' : '2110'}
                                </span>
                            </div>
                            <div className="alameen-sub-col alameen-sub-col--name">
                                <strong>{selectedSupplier?.name || 'حساب المورد / الصندوق'}</strong> (الحساب الدائن - المستحق)
                            </div>
                            <div className="alameen-sub-col alameen-sub-col--val">
                                المطلوب سداده: <strong>{formatCurrency(totals.payable)}</strong>
                            </div>
                        </div>
                    </div>

                    <div className="alameen-sub-adjustments">
                        <div className="alameen-adjust-field">
                            <label>حسم إضافي على الفاتورة (مبلغ):</label>
                            <BufferedNumericInput
                                kind="amount"
                                fieldKey="header-discount_amount"
                                className="alameen-adjust-input"
                                ariaLabel="حسم إضافي على الفاتورة"
                                value={Number(form.discount_amount || 0)}
                                min={0}
                                displayBlankWhenZero={true}
                                onCommit={(val) => {
                                    setForm(c => ({ ...c, discount_amount: val }));
                                }}
                                onValidityChange={handleNumericValidityChange}
                                placeholder="0.00"
                                disabled={readOnly}
                            />
                        </div>
                        <div className="alameen-adjust-field">
                            <label>مصاريف إضافية / نقل وتوزيع:</label>
                            <BufferedNumericInput
                                kind="amount"
                                fieldKey="header-landed_cost_amount"
                                className="alameen-adjust-input"
                                ariaLabel="مصاريف إضافية على الفاتورة"
                                value={Number(form.landed_cost_amount || 0)}
                                min={0}
                                displayBlankWhenZero={true}
                                onCommit={(val) => {
                                    setForm(c => ({ ...c, landed_cost_amount: val }));
                                }}
                                onValidityChange={handleNumericValidityChange}
                                placeholder="0.00"
                                disabled={readOnly}
                            />
                        </div>
                    </div>
                </div>

                {/* Bottom Section: Iconic Dual Big LCD Totals Display & Action Ribbon */}
                <div className="alameen-bottom-dock">
                    {/* Big Totals Boxes - EXACTLY matching the user screenshot */}
                    <div className="alameen-big-totals-cluster">
                        {/* Big Blue Box: الصافي */}
                        <div className="alameen-lcd-box alameen-lcd-box--blue">
                            <div className="alameen-lcd-box__val">
                                {totals.payable.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                            </div>
                            <div className="alameen-lcd-box__label">الصافي</div>
                        </div>

                        {/* Dark Box: المجموع */}
                        <div className="alameen-lcd-box alameen-lcd-box--dark">
                            <div className="alameen-lcd-box__val">
                                {totals.gross.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                            </div>
                            <div className="alameen-lcd-box__label">المجموع</div>
                        </div>

                        <div className="alameen-totals-links">
                            <button
                                type="button"
                                className="alameen-totals-link-btn"
                                onClick={() => setAccountsModalOpen(true)}
                            >
                                🏷️ حسابات الفاتورة
                            </button>
                            <button
                                type="button"
                                className="alameen-totals-link-btn"
                                onClick={() => setInfoModalOpen(true)}
                            >
                                📋 معلومات الفاتورة
                            </button>
                        </div>
                    </div>

                    {/* Classic ERP Bottom Action Ribbon */}
                    <div className="alameen-action-ribbon">
                        {!readOnly && (
                            <>
                                <button
                                    type="button"
                                    className="alameen-ribbon-btn alameen-ribbon-btn--primary"
                                    onClick={() => save(true)}
                                    disabled={Boolean(savingAction)}
                                >
                                    <span className="alameen-ribbon-icon">➕</span>
                                    <span className="alameen-ribbon-text">إضافة وترحيل</span>
                                </button>

                                <button
                                    type="button"
                                    className="alameen-ribbon-btn alameen-ribbon-btn--secondary"
                                    onClick={() => save(false)}
                                    disabled={Boolean(savingAction)}
                                >
                                    <span className="alameen-ribbon-icon">💾</span>
                                    <span className="alameen-ribbon-text">حفظ مسودة</span>
                                </button>
                            </>
                        )}

                        <button
                            type="button"
                            className="alameen-ribbon-btn"
                            onClick={() => {
                                setInvoice(null);
                                setForm(emptyForm());
                                navigate('/purchase-invoices/new');
                            }}
                        >
                            <span className="alameen-ribbon-icon">📄</span>
                            <span className="alameen-ribbon-text">جديد</span>
                        </button>

                        <button
                            type="button"
                            className="alameen-ribbon-btn"
                            onClick={() => window.print()}
                        >
                            <span className="alameen-ribbon-icon">🖨️</span>
                            <span className="alameen-ribbon-text">طباعة</span>
                        </button>

                        <button
                            type="button"
                            className="alameen-ribbon-btn"
                            onClick={openJournalVoucher}
                            title="عرض سند القيد المحاسبي المتولد"
                        >
                            <span className="alameen-ribbon-icon">📜</span>
                            <span className="alameen-ribbon-text">سند القيد</span>
                        </button>

                        {invoice?.status === 'POSTED' && (
                            <button
                                type="button"
                                className="alameen-ribbon-btn alameen-ribbon-btn--danger"
                                onClick={() => setReturnOpen(true)}
                            >
                                <span className="alameen-ribbon-icon">↩️</span>
                                <span className="alameen-ribbon-text">مرتجع</span>
                            </button>
                        )}

                        {form.supplier_id && (
                            <button
                                type="button"
                                className="alameen-ribbon-btn"
                                onClick={() => navigate(`/suppliers/${form.supplier_id}/statement`)}
                            >
                                <span className="alameen-ribbon-icon">📊</span>
                                <span className="alameen-ribbon-text">كشف المورد</span>
                            </button>
                        )}

                        <button
                            type="button"
                            className="alameen-ribbon-btn alameen-ribbon-btn--cancel"
                            onClick={() => navigate('/purchase-invoices')}
                        >
                            <span className="alameen-ribbon-icon">❌</span>
                            <span className="alameen-ribbon-text">إلغاء الأمر</span>
                        </button>
                    </div>
                </div>

                <ExcelPastePreviewModal
                    isOpen={pastePreviewOpen}
                    isResolving={pasteResolving}
                    rows={pasteRows}
                    truncatedReason={pasteTruncatedReason}
                    hasExistingTargetData={pasteHasExistingTargetData}
                    confirmOverwrite={pasteConfirmOverwrite}
                    onConfirmOverwriteChange={setPasteConfirmOverwrite}
                    onSelectCandidate={(rowNumber, candidate) => {
                        if (candidate) resolvedProductsRef.current.set(String(candidate.id), candidate);
                        setPasteRows(prev =>
                            prev.map(r => r.parsed.rowNumber === rowNumber ? { ...r, manualProduct: candidate } : r)
                        );
                    }}
                    onToggleExclude={(rowNumber) => {
                        setPasteRows(prev =>
                            prev.map(r => r.parsed.rowNumber === rowNumber ? { ...r, excluded: !r.excluded } : r)
                        );
                    }}
                    onApply={applyPastePreview}
                    onCancel={closePastePreview}
                    fetchProductsLookup={fetchProductsLookup}
                />

                {/* Return Modal */}
                <Modal
                    isOpen={returnOpen}
                    onClose={() => setReturnOpen(false)}
                    title="إنشاء مرتجع شراء كلي لهذه الفاتورة"
                    size="sm"
                    footer={(
                        <>
                            <Button variant="secondary" onClick={() => setReturnOpen(false)}>إلغاء</Button>
                            <Button variant="danger" onClick={createFullReturn} isLoading={savingAction === 'return'}>
                                تأكيد الإرجاع
                            </Button>
                        </>
                    )}
                >
                    <Input
                        label="سبب الإرجاع أو الملاحظات"
                        multiline
                        rows={3}
                        value={returnReason}
                        onChange={e => setReturnReason(e.target.value)}
                        placeholder="اكتب سبب إرجاع المواد للمورد..."
                        required
                    />
                </Modal>

                {/* Journal Voucher Modal */}
                <Modal
                    isOpen={journalModalOpen}
                    onClose={() => setJournalModalOpen(false)}
                    title={`سند القيد المحاسبي المتولد - ${invoice?.invoice_number || ''}`}
                    size="lg"
                    footer={(
                        <Button variant="primary" onClick={() => setJournalModalOpen(false)}>إغلاق</Button>
                    )}
                >
                    {journalData ? (
                        <div className="alameen-voucher-modal">
                            <div className="alameen-voucher-head">
                                <div><strong>رقم القيد:</strong> {journalData.id}</div>
                                <div><strong>التاريخ:</strong> {journalData.date}</div>
                                <div><strong>البيان:</strong> {journalData.description}</div>
                            </div>
                            <table className="alameen-voucher-table">
                                <thead>
                                    <tr>
                                        <th>الحساب</th>
                                        <th>مدين</th>
                                        <th>دائن</th>
                                        <th>ملاحظة السطر</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {(journalData.lines || []).map((line: any, idx: number) => (
                                        <tr key={idx}>
                                            <td>{line.account_code} - {line.account_name}</td>
                                            <td className="alameen-voucher-num">{Number(line.debit || 0).toFixed(2)}</td>
                                            <td className="alameen-voucher-num">{Number(line.credit || 0).toFixed(2)}</td>
                                            <td>{line.description || '-'}</td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    ) : (
                        <div>جاري تحميل بيانات القيد المحاسبي...</div>
                    )}
                </Modal>

                {/* Accounts Breakdown Modal */}
                <Modal
                    isOpen={accountsModalOpen}
                    onClose={() => setAccountsModalOpen(false)}
                    title="توزيع حسابات الفاتورة المحاسبية"
                    size="md"
                    footer={<Button variant="primary" onClick={() => setAccountsModalOpen(false)}>حسناً</Button>}
                >
                    <div className="alameen-info-list">
                        <div className="alameen-info-item">
                            <span>حساب المشتريات / المخزون (مدين):</span>
                            <strong>1200 - مخزون الأغذية والمشروبات والمستودعات</strong>
                        </div>
                        <div className="alameen-info-item">
                            <span>حساب المورد / الدائن (دائن):</span>
                            <strong>{selectedSupplier?.name || 'ذمم الموردين'}</strong>
                        </div>
                        <div className="alameen-info-item">
                            <span>حساب حسم الشراء المكتسب:</span>
                            <strong>4200 - الخصومات والتسويات</strong>
                        </div>
                        <div className="alameen-info-item">
                            <span>صافي قيمة المواد:</span>
                            <strong>{formatCurrency(totals.subtotal)}</strong>
                        </div>
                        <div className="alameen-info-item">
                            <span>إجمالي المستحق النهائي:</span>
                            <strong className="text-primary">{formatCurrency(totals.payable)}</strong>
                        </div>
                    </div>
                </Modal>

                {/* Invoice Info Modal */}
                <Modal
                    isOpen={infoModalOpen}
                    onClose={() => setInfoModalOpen(false)}
                    title="معلومات الفاتورة والعمليات"
                    size="md"
                    footer={<Button variant="primary" onClick={() => setInfoModalOpen(false)}>حسناً</Button>}
                >
                    <div className="alameen-info-list">
                        <div className="alameen-info-item">
                            <span>رقم الفاتورة:</span>
                            <strong>{form.invoice_number}</strong>
                        </div>
                        <div className="alameen-info-item">
                            <span>تاريخ الإنشاء:</span>
                            <strong>{form.date}</strong>
                        </div>
                        <div className="alameen-info-item">
                            <span>المستودع:</span>
                            <strong>{selectedBranch?.name || 'المستودع الرئيسي'}</strong>
                        </div>
                        <div className="alameen-info-item">
                            <span>المورد:</span>
                            <strong>{selectedSupplier?.name || 'غير محدد'}</strong>
                        </div>
                        <div className="alameen-info-item">
                            <span>العملة:</span>
                            <strong>ليرة سورية (SYP)</strong>
                        </div>
                        <div className="alameen-info-item">
                            <span>عدد المواد المدخلة:</span>
                            <strong>{form.lines.filter(l => Boolean(l.product_id) && l.quantity > 0).length} مادة</strong>
                        </div>
                    </div>
                </Modal>
                {unsavedChangesModal}
            </div>
        </NumericEditSessionContext.Provider>
    );
};

export default PurchaseInvoiceEditor;
