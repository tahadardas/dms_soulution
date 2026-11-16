import React, { useEffect, useMemo, useState } from 'react';
import { Button, LoadingState, useToast } from '@dms/ui';
import { Check, ChevronLeft, ChevronRight, Printer, Sparkles, Upload } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { useAppConfig } from '../context/AppConfigContext';
import { useAuth } from '../context/AuthContext';
import { apiFetch } from '../lib/api';
import { buildProductImportPreview, type CsvImportPreview } from './onboardingCsv';
import './FirstRunWizard.css';

type OnboardingStatus = {
    currentStep: number;
    completed: boolean;
    draft: Record<string, any>;
    snapshot: {
        business?: Record<string, any>;
        branch?: Record<string, any> | null;
        pos?: Record<string, any>;
        accounting?: Record<string, any>;
        printing?: Record<string, any>;
        inventory?: Record<string, any>;
        owner?: Record<string, any> | null;
        printers?: Array<Record<string, any>>;
        productCount?: number;
    };
};

type QuickProduct = {
    id?: number;
    clientKey: string;
    name: string;
    category: string;
    price: string;
    unit: string;
    cost: string;
    openingStock: string;
    appliedOpeningStock?: string;
};

type WizardForm = {
    business: { name: string; shortName: string; phone: string; address: string; receiptHeader: string; receiptFooter: string };
    branch: { name: string; code: string; address: string };
    restaurant: { restaurantMode: 'COUNTER' | 'TABLE_SERVICE' };
    currency: { currencyCode: string; currencySymbol: string };
    station: { stationId: string; stationName: string };
    printers: { deviceKey: string; workstationName: string; receiptPrinterName: string; receiptPaperWidth: 58 | 80; kitchenPrinterName: string; kitchenPaperWidth: 58 | 80 };
    owner: { displayName: string; username: string; password: string; confirmPassword: string };
    products: QuickProduct[];
    inventory: { recipesEnabled: boolean };
};

const productKey = () => globalThis.crypto?.randomUUID?.() || `product-${Date.now()}-${Math.random().toString(36).slice(2)}`;
const emptyProduct = (): QuickProduct => ({ clientKey: productKey(), name: '', category: 'عام', price: '', unit: 'قطعة', cost: '', openingStock: '' });

const stepKeys = ['business', 'branch', 'restaurant', 'currency', 'station', 'printers', 'owner', 'products', 'inventory', 'review'] as const;

function createInitialForm(status: OnboardingStatus): WizardForm {
    const snapshot = status.snapshot || {};
    const draft = status.draft || {};
    const printing = snapshot.printing || {};
    const receiptPrinter = snapshot.printers?.find(item => item.target === 'CASHIER' && Number(item.is_active ?? 1) === 1);
    const kitchenPrinter = snapshot.printers?.find(item => item.target === 'KITCHEN' && Number(item.is_active ?? 1) === 1);
    return {
        business: {
            name: draft.step1?.name || snapshot.business?.name || printing.businessName || '',
            shortName: draft.step1?.shortName || snapshot.business?.shortName || '',
            phone: draft.step1?.phone || snapshot.business?.phone || printing.receiptPhone || '',
            address: draft.step1?.address || snapshot.business?.address || printing.receiptAddress || '',
            receiptHeader: draft.step1?.receiptHeader || snapshot.business?.receiptHeader || printing.receiptHeader || '',
            receiptFooter: draft.step1?.receiptFooter || snapshot.business?.receiptFooter || printing.receiptFooter || 'شكراً لزيارتكم'
        },
        branch: {
            name: draft.step2?.name || snapshot.branch?.name || 'الفرع الرئيسي',
            code: draft.step2?.code || snapshot.branch?.code || 'MAIN',
            address: draft.step2?.address || snapshot.branch?.address || ''
        },
        restaurant: { restaurantMode: draft.step3?.restaurantMode || snapshot.pos?.restaurantMode || 'COUNTER' },
        currency: {
            currencyCode: draft.step4?.currencyCode || snapshot.accounting?.currencyCode || 'SYP',
            currencySymbol: draft.step4?.currencySymbol || snapshot.accounting?.currencySymbol || 'ل.س'
        },
        station: {
            stationId: draft.step5?.stationId || snapshot.pos?.stationId || 'MAIN-POS',
            stationName: draft.step5?.stationName || snapshot.pos?.stationName || 'نقطة البيع الرئيسية'
        },
        printers: {
            deviceKey: draft.step6?.deviceKey || receiptPrinter?.device_id || kitchenPrinter?.device_id || '',
            workstationName: draft.step6?.workstationName || 'نقطة البيع الرئيسية',
            receiptPrinterName: draft.step6?.receiptPrinterName || receiptPrinter?.windows_printer_name || '',
            receiptPaperWidth: Number(draft.step6?.receiptPaperWidth || receiptPrinter?.paper_width) === 58 ? 58 : 80,
            kitchenPrinterName: draft.step6?.kitchenPrinterName || kitchenPrinter?.windows_printer_name || '',
            kitchenPaperWidth: Number(draft.step6?.kitchenPaperWidth || kitchenPrinter?.paper_width) === 58 ? 58 : 80
        },
        owner: {
            displayName: draft.step7?.displayName || snapshot.owner?.displayName || '',
            username: draft.step7?.username || snapshot.owner?.username || '',
            password: '',
            confirmPassword: ''
        },
        products: Array.isArray(draft.step8?.products) && draft.step8.products.length
            ? draft.step8.products.map((item: any) => ({ ...emptyProduct(), ...item, clientKey: item.clientKey || `product-${item.id || productKey()}` }))
            : [emptyProduct()],
        inventory: { recipesEnabled: draft.step9?.recipesEnabled ?? snapshot.inventory?.recipesEnabled ?? false }
    };
}

const Field: React.FC<React.InputHTMLAttributes<HTMLInputElement> & { label: string; hint?: string }> = ({ label, hint, ...props }) => (
    <label className="first-run__field">
        <span>{label}</span>
        <input {...props} />
        {hint && <small>{hint}</small>}
    </label>
);

export const FirstRunWizard: React.FC<{ initialStatus: OnboardingStatus; onCompleted: () => void; editMode?: boolean }> = ({ initialStatus, onCompleted, editMode = false }) => {
    const { t, i18n } = useTranslation();
    const { apiUrl } = useAppConfig();
    const { login, accessToken } = useAuth();
    const navigate = useNavigate();
    const toast = useToast();
    const [status, setStatus] = useState(initialStatus);
    const [step, setStep] = useState(Math.max(1, Math.min(10, initialStatus.currentStep || 1)));
    const [form, setForm] = useState<WizardForm>(() => createInitialForm(initialStatus));
    const [isSaving, setIsSaving] = useState(false);
    const [systemPrinters, setSystemPrinters] = useState<Array<{ name: string; displayName?: string; isDefault?: boolean }>>([]);
    const [printerTestState, setPrinterTestState] = useState<'idle' | 'testing' | 'success' | 'failed'>('idle');
    const [fullPathState, setFullPathState] = useState<'idle' | 'testing' | 'success' | 'failed'>('idle');
    const [fullPathStages, setFullPathStages] = useState<Array<{ stage: string; status: string; detail: string }>>([]);
    const [fullPathJobId, setFullPathJobId] = useState('');
    const [importPreview, setImportPreview] = useState<CsvImportPreview | null>(null);
    const [flow, setFlow] = useState<'full' | 'quick'>('full');

    const systemPrinterLabel = (printer: { name: string; displayName?: string }) =>
        printer.displayName && printer.displayName !== printer.name
            ? `${printer.displayName} (${printer.name})`
            : printer.name;

    const steps = useMemo(() => stepKeys.map(key => t(`onboarding.steps.${key}`)), [t]);
    const flowSteps = flow === 'quick' && !editMode ? [1, 2, 7, 4, 10] : [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];

    useEffect(() => {
        let active = true;
        const electron = window.electronAPI;
        if (!electron?.getDeviceInfo) return;
        Promise.all([electron.getDeviceInfo(), electron.getPrinters?.() || Promise.resolve([])])
            .then(([device, printers]) => {
                if (!active) return;
                setSystemPrinters((printers || []).map((item: any) => ({
                    name: item.name,
                    displayName: item.displayName,
                    isDefault: item.isDefault
                })));
                setForm(current => ({
                    ...current,
                    station: { ...current.station, stationId: device?.deviceKey || current.station.stationId },
                    printers: {
                        ...current.printers,
                        deviceKey: device?.deviceKey || current.printers.deviceKey,
                        workstationName: current.station.stationName || current.printers.workstationName
                    }
                }));
            })
            .catch(() => undefined);
        return () => { active = false; };
    }, []);

    const updateSection = <K extends keyof WizardForm>(key: K, patch: Partial<WizardForm[K]>) => {
        setForm(current => ({ ...current, [key]: { ...(current[key] as any), ...patch } }));
    };

    const stepData = (stepNumber: number): Record<string, any> => {
        if (stepNumber === 1) return form.business;
        if (stepNumber === 2) return form.branch;
        if (stepNumber === 3) return form.restaurant;
        if (stepNumber === 4) return form.currency;
        if (stepNumber === 5) return form.station;
        if (stepNumber === 6) return form.printers;
        if (stepNumber === 7) return form.owner;
        if (stepNumber === 8) return { products: form.products.filter(product => product.name.trim()).map(product => ({
            ...product,
            price: Number(product.price || 0),
            cost: Number(product.cost || 0),
            openingStock: Number(product.openingStock || 0)
        })) };
        if (stepNumber === 9) return form.inventory;
        return {};
    };

    const validateStep = () => {
        if (step === 1 && !form.business.name.trim()) return t('onboarding.validation.businessName');
        if (step === 7) {
            if (!form.owner.username.trim()) return t('onboarding.validation.username');
            if (!status.snapshot.owner && form.owner.password.length < 8) return t('onboarding.validation.passwordLength');
            if (form.owner.password && form.owner.password !== form.owner.confirmPassword) return t('onboarding.validation.passwordMatch');
        }
        return '';
    };

    const saveCurrent = async (targetStep?: number) => {
        const validation = validateStep();
        if (validation) {
            toast.error(validation);
            return;
        }
        setIsSaving(true);
        try {
            const next = await apiFetch<OnboardingStatus>(apiUrl, editMode ? '/onboarding/edit-progress' : '/onboarding/progress', {
                method: 'PUT',
                body: JSON.stringify({ step, data: stepData(step) })
            }, editMode ? accessToken : undefined);
            setStatus(next);
            if (step === 8 && Array.isArray(next.draft?.step8?.products)) {
                setForm(current => ({
                    ...current,
                    products: next.draft.step8.products.map((item: any) => ({
                        ...emptyProduct(),
                        ...item,
                        clientKey: item.clientKey || `product-${item.id}`,
                        price: String(item.price ?? ''),
                        cost: String(item.cost ?? ''),
                        openingStock: String(item.openingStock ?? '')
                    }))
                }));
            }
            const currentIndex = flowSteps.indexOf(step);
            setStep(targetStep ?? flowSteps[Math.min(flowSteps.length - 1, currentIndex + 1)] ?? 10);
        } catch (error: any) {
            toast.error(error?.message || t('onboarding.saveFailed'));
        } finally {
            setIsSaving(false);
        }
    };

    const finish = async () => {
        setIsSaving(true);
        try {
            const completed = await apiFetch<OnboardingStatus>(apiUrl, editMode ? '/onboarding/edit-complete' : '/onboarding/complete', { method: 'POST' }, editMode ? accessToken : undefined);
            setStatus(completed);
            toast.success(t('onboarding.completed'));
            if (editMode) {
                onCompleted();
                navigate('/settings', { replace: true });
                return;
            }
            if (form.owner.username && form.owner.password) {
                await login(form.owner.username, form.owner.password);
                onCompleted();
                navigate('/pos', { replace: true });
            } else {
                onCompleted();
                navigate('/login', { replace: true });
            }
        } catch (error: any) {
            toast.error(error?.message || t('onboarding.completeFailed'));
        } finally {
            setIsSaving(false);
        }
    };

    // «اختبار اتصال طابعة Windows»: طباعة مباشرة عبر سطح المكتب فقط، دون مسار DMS.
    // النجاح هنا يعني قبول Windows للمهمة في قائمة الانتظار، وليس خروج الورق فيزيائياً.
    const testConnectivity = async (target: 'CASHIER' | 'KITCHEN') => {
        const selected = target === 'CASHIER' ? form.printers.receiptPrinterName : form.printers.kitchenPrinterName;
        const width = target === 'CASHIER' ? form.printers.receiptPaperWidth : form.printers.kitchenPaperWidth;
        if (!selected || !window.electronAPI?.printText) {
            toast.error(t('onboarding.printers.desktopRequired'));
            return;
        }
        setPrinterTestState('testing');
        try {
            const content = [
                'اختبار اتصال طابعة Windows',
                'DMS SOULUTION',
                `الطابعة النظامية: ${selected}`,
                `عرض الورق: ${width} مم`,
                `الوقت: ${new Date().toLocaleString()}`
            ].join('\n');
            const result = await window.electronAPI.printText(selected, content, width);
            if (result?.success === false) throw new Error(result?.error || t('onboarding.printers.testFailed'));
            setPrinterTestState('success');
            toast.success(`تم إرسال اختبار الاتصال إلى قائمة انتظار Windows للطابعة «${selected}» بعرض ${width} مم. تحقق من خروج الورق فيزيائياً.`);
        } catch (error: any) {
            setPrinterTestState('failed');
            toast.error(error?.message || t('onboarding.printers.testFailed'));
        }
    };

    // «اختبار مسار DMS الكامل»: API → Job → Route → Desktop → Windows مع حالة كل مرحلة.
    const testFullPath = async (target: 'CASHIER' | 'KITCHEN') => {
        if (!window.electronAPI) {
            toast.error(t('onboarding.printers.desktopRequired'));
            return;
        }
        setFullPathState('testing');
        setFullPathStages([]);
        setFullPathJobId('');
        try {
            const result = await apiFetch<{ jobId: string; stages: Array<{ stage: string; status: string; detail: string }> }>(apiUrl, editMode ? '/onboarding/edit/printers/full-path-test' : '/onboarding/printers/full-path-test', {
                method: 'POST',
                body: JSON.stringify({ ...form.printers, target })
            }, editMode ? accessToken : undefined);
            setFullPathStages(result.stages || []);
            setFullPathJobId(result.jobId || '');
            setFullPathState('success');
        } catch (error: any) {
            const data = (error as any)?.data as { stages?: Array<{ stage: string; status: string; detail: string }> } | undefined;
            if (data?.stages) setFullPathStages(data.stages);
            setFullPathState('failed');
            toast.error(error?.message || t('onboarding.printers.testFailed'));
        }
    };

    const importProducts = (file?: File) => {
        if (!file) return;
        const reader = new FileReader();
        reader.onload = () => {
            setImportPreview(buildProductImportPreview(String(reader.result || ''), form.currency.currencyCode));
        };
        reader.readAsText(file, 'utf-8');
    };

    const setProduct = (index: number, patch: Partial<QuickProduct>) => {
        setForm(current => ({
            ...current,
            products: current.products.map((product, productIndex) => productIndex === index ? { ...product, ...patch } : product)
        }));
    };

    const applyImportPreview = () => {
        if (!importPreview?.products.length) return;
        setForm(current => ({
            ...current,
            products: importPreview.products.map(product => ({ ...product, clientKey: productKey() }))
        }));
        setImportPreview(null);
    };

    const renderStep = () => {
        if (step === 1) return (
            <div className="first-run__form-grid">
                <Field required label={t('onboarding.business.name')} value={form.business.name} onChange={event => updateSection('business', { name: event.target.value })} autoFocus />
                <Field label={t('onboarding.business.shortName')} value={form.business.shortName} onChange={event => updateSection('business', { shortName: event.target.value })} />
                <Field label={t('onboarding.business.phone')} value={form.business.phone} onChange={event => updateSection('business', { phone: event.target.value })} />
                <Field label={t('onboarding.business.address')} value={form.business.address} onChange={event => updateSection('business', { address: event.target.value })} />
                <Field label={t('onboarding.business.header')} value={form.business.receiptHeader} onChange={event => updateSection('business', { receiptHeader: event.target.value })} />
                <Field label={t('onboarding.business.footer')} value={form.business.receiptFooter} onChange={event => updateSection('business', { receiptFooter: event.target.value })} />
            </div>
        );
        if (step === 2) return (
            <div className="first-run__form-grid">
                <Field required label={t('onboarding.branch.name')} value={form.branch.name} onChange={event => updateSection('branch', { name: event.target.value })} />
                <Field label={t('onboarding.branch.code')} value={form.branch.code} onChange={event => updateSection('branch', { code: event.target.value })} />
                <Field label={t('onboarding.branch.address')} value={form.branch.address} onChange={event => updateSection('branch', { address: event.target.value })} />
            </div>
        );
        if (step === 3) return (
            <div className="first-run__choice-grid">
                {(['COUNTER', 'TABLE_SERVICE'] as const).map(mode => (
                    <button key={mode} type="button" className={`first-run__choice ${form.restaurant.restaurantMode === mode ? 'is-selected' : ''}`} onClick={() => updateSection('restaurant', { restaurantMode: mode })}>
                        <strong>{t(`onboarding.restaurant.${mode}.title`)}</strong>
                        <span>{t(`onboarding.restaurant.${mode}.description`)}</span>
                        {form.restaurant.restaurantMode === mode && <Check aria-hidden="true" />}
                    </button>
                ))}
            </div>
        );
        if (step === 4) return (
            <div className="first-run__form-grid">
                <label className="first-run__field"><span>{t('onboarding.currency.code')}</span><select value={form.currency.currencyCode} onChange={event => {
                    const code = event.target.value;
                    const symbols: Record<string, string> = { SYP: 'ل.س', USD: '$', EUR: '€', SAR: 'ر.س', AED: 'د.إ' };
                    updateSection('currency', { currencyCode: code, currencySymbol: symbols[code] || code });
                }}><option value="SYP">SYP — الليرة السورية</option><option value="USD">USD</option><option value="EUR">EUR</option><option value="SAR">SAR</option><option value="AED">AED</option></select></label>
                <Field label={t('onboarding.currency.symbol')} value={form.currency.currencySymbol} onChange={event => updateSection('currency', { currencySymbol: event.target.value })} hint={t('onboarding.currency.hint')} />
            </div>
        );
        if (step === 5) return (
            <div className="first-run__form-grid">
                <Field label={t('onboarding.station.name')} value={form.station.stationName} onChange={event => updateSection('station', { stationName: event.target.value })} />
                <Field label={t('onboarding.station.id')} value={form.station.stationId} onChange={event => updateSection('station', { stationId: event.target.value })} hint={t('onboarding.station.hint')} />
            </div>
        );
        if (step === 6) return (
            <div className="first-run__printer-grid">
                <PrinterCard title={t('onboarding.printers.receipt')} value={form.printers.receiptPrinterName} width={form.printers.receiptPaperWidth} printers={systemPrinters} labelOf={systemPrinterLabel} onChange={value => updateSection('printers', { receiptPrinterName: value })} onWidth={value => updateSection('printers', { receiptPaperWidth: value })} onConnectivityTest={() => testConnectivity('CASHIER')} onFullPathTest={() => testFullPath('CASHIER')} testing={printerTestState === 'testing'} fullPathTesting={fullPathState === 'testing'} />
                <PrinterCard title={t('onboarding.printers.kitchen')} value={form.printers.kitchenPrinterName} width={form.printers.kitchenPaperWidth} printers={systemPrinters} labelOf={systemPrinterLabel} onChange={value => updateSection('printers', { kitchenPrinterName: value })} onWidth={value => updateSection('printers', { kitchenPaperWidth: value })} onConnectivityTest={() => testConnectivity('KITCHEN')} onFullPathTest={() => testFullPath('KITCHEN')} testing={printerTestState === 'testing'} fullPathTesting={fullPathState === 'testing'} />
                {!window.electronAPI && <div className="first-run__notice">{t('onboarding.printers.desktopHint')}</div>}
                {printerTestState === 'success' && <div className="first-run__success"><Check /> {t('onboarding.printers.testSuccess')}</div>}
                {fullPathStages.length > 0 && (
                    <div className="first-run__fullpath" style={{ gridColumn: '1 / -1', display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 }}>
                        {fullPathJobId && <div style={{ color: 'var(--text-muted)' }}>المهمة: <span dir="ltr">{fullPathJobId}</span></div>}
                        {fullPathStages.map((stage, index) => (
                            <div key={index} style={{ display: 'flex', gap: 6 }}>
                                <span aria-hidden="true">{stage.status === 'ok' ? '✅' : stage.status === 'failed' ? '❌' : '⏳'}</span>
                                <span><strong>{stage.stage}</strong>: {stage.detail}</span>
                            </div>
                        ))}
                    </div>
                )}
                <div className="first-run__notice" style={{ gridColumn: '1 / -1' }}>
                    تنبيه مقاس الرول: اختيار 80/58 مم يصل فعلياً إلى محرك الطباعة الموحد، لكنه لا يغيّر تعريف الورق داخل Windows تلقائياً.
                    إذا خرجت الطباعة بمقاس A4، افتح Printing Preferences للطابعة واختر 80mm Receipt أو عرّف نموذج ورق مخصصاً بالهوامش صفر، ثم أعد «اختبار مسار DMS الكامل».
                </div>
            </div>
        );
        if (step === 7) return (
            <div className="first-run__form-grid">
                <Field label={t('onboarding.owner.name')} value={form.owner.displayName} onChange={event => updateSection('owner', { displayName: event.target.value })} autoComplete="name" />
                <Field required label={t('onboarding.owner.username')} value={form.owner.username} onChange={event => updateSection('owner', { username: event.target.value })} autoComplete="username" />
                <Field required={!status.snapshot.owner} type="password" label={t('onboarding.owner.password')} value={form.owner.password} onChange={event => updateSection('owner', { password: event.target.value })} autoComplete="new-password" hint={status.snapshot.owner ? t('onboarding.owner.keepPasswordHint') : t('onboarding.owner.passwordHint')} />
                <Field required={!status.snapshot.owner || Boolean(form.owner.password)} type="password" label={t('onboarding.owner.confirm')} value={form.owner.confirmPassword} onChange={event => updateSection('owner', { confirmPassword: event.target.value })} autoComplete="new-password" />
            </div>
        );
        if (step === 8) return (
            <div className="first-run__products">
                <label className="first-run__import"><Upload /><span>{t('onboarding.products.import')}</span><input type="file" accept=".csv,text/csv" onChange={event => importProducts(event.target.files?.[0])} /></label>
                {importPreview && <section className="first-run__import-preview" aria-live="polite">
                    <div>
                        <strong>معاينة الاستيراد</strong>
                        <span>{importPreview.products.length} صنف صالح · {importPreview.errors.length} خطأ · الفاصل «{importPreview.delimiter}»</span>
                    </div>
                    {importPreview.products.length > 0 && <div className="first-run__import-sample">
                        {importPreview.products.slice(0, 5).map((product, index) => <span key={`${product.name}-${index}`}>{product.name} — {product.price || '0'}</span>)}
                    </div>}
                    {importPreview.errors.length > 0 && <ul>{importPreview.errors.slice(0, 12).map(error => <li key={`${error.row}-${error.message}`}>الصف {error.row}: {error.message}</li>)}</ul>}
                    <div className="first-run__import-actions">
                        <Button type="button" variant="secondary" onClick={() => setImportPreview(null)}>إلغاء</Button>
                        <Button type="button" variant="primary" disabled={!importPreview.products.length} onClick={applyImportPreview}>اعتماد الأصناف الصالحة</Button>
                    </div>
                </section>}
                <div className="first-run__products-list">
                    {form.products.map((product, index) => <div className="first-run__product-row" key={product.clientKey}>
                        <input aria-label={t('onboarding.products.name')} placeholder={t('onboarding.products.name')} value={product.name} onChange={event => setProduct(index, { name: event.target.value })} />
                        <input aria-label={t('onboarding.products.category')} placeholder={t('onboarding.products.category')} value={product.category} onChange={event => setProduct(index, { category: event.target.value })} />
                        <input aria-label={t('onboarding.products.price')} type="number" min="0" placeholder={t('onboarding.products.price')} value={product.price} onChange={event => setProduct(index, { price: event.target.value })} />
                        <input aria-label={t('onboarding.products.unit')} placeholder={t('onboarding.products.unit')} value={product.unit} onChange={event => setProduct(index, { unit: event.target.value })} />
                        <input aria-label={t('onboarding.products.cost')} type="number" min="0" placeholder={t('onboarding.products.cost')} value={product.cost} onChange={event => setProduct(index, { cost: event.target.value })} />
                        <input aria-label={t('onboarding.products.stock')} type="number" min="0" placeholder={t('onboarding.products.stock')} value={product.openingStock} onChange={event => setProduct(index, { openingStock: event.target.value })} />
                        {form.products.length > 1 && <button type="button" onClick={() => setForm(current => ({ ...current, products: current.products.filter((_, productIndex) => productIndex !== index) }))}>×</button>}
                    </div>)}
                </div>
                <Button type="button" variant="secondary" onClick={() => setForm(current => ({ ...current, products: [...current.products, emptyProduct()] }))}>{t('onboarding.products.add')}</Button>
            </div>
        );
        if (step === 9) return (
            <div className="first-run__choice-grid">
                {[true, false].map(enabled => <button key={String(enabled)} type="button" className={`first-run__choice ${form.inventory.recipesEnabled === enabled ? 'is-selected' : ''}`} onClick={() => updateSection('inventory', { recipesEnabled: enabled })}>
                    <strong>{t(enabled ? 'onboarding.inventory.now' : 'onboarding.inventory.later')}</strong>
                    <span>{t(enabled ? 'onboarding.inventory.nowHint' : 'onboarding.inventory.laterHint')}</span>
                    {form.inventory.recipesEnabled === enabled && <Check aria-hidden="true" />}
                </button>)}
            </div>
        );
        return (
            <div className="first-run__summary">
                <Summary label={t('onboarding.steps.business')} value={form.business.name} />
                <Summary label={t('onboarding.steps.branch')} value={form.branch.name} />
                <Summary label={t('onboarding.steps.restaurant')} value={t(`onboarding.restaurant.${form.restaurant.restaurantMode}.title`)} />
                <Summary label={t('onboarding.steps.currency')} value={`${form.currency.currencyCode} · ${form.currency.currencySymbol}`} />
                <Summary label={t('onboarding.steps.station')} value={form.station.stationName} />
                <Summary label={t('onboarding.printers.receipt')} value={form.printers.receiptPrinterName || t('onboarding.notConfigured')} />
                <Summary label={t('onboarding.printers.kitchen')} value={form.printers.kitchenPrinterName || t('onboarding.notConfigured')} />
                <Summary label={t('onboarding.steps.owner')} value={form.owner.displayName || form.owner.username} />
                <Summary label={t('onboarding.steps.products')} value={String(status.snapshot.productCount || 0)} />
            </div>
        );
    };

    const isSkippable = [6, 8, 9].includes(step);
    const nextIcon = i18n.dir() === 'rtl' ? <ChevronLeft /> : <ChevronRight />;
    const backIcon = i18n.dir() === 'rtl' ? <ChevronRight /> : <ChevronLeft />;

    return (
        <main className="first-run" dir={i18n.dir()}>
            <aside className="first-run__sidebar">
                <div className="first-run__brand"><Sparkles /><div><strong>DMS SOULUTION</strong><span>{t('onboarding.releaseReady')}</span></div></div>
                {!editMode && <div className="first-run__flow-switch" role="group" aria-label="نمط الإعداد">
                    <button type="button" className={flow === 'quick' ? 'is-active' : ''} onClick={() => { setFlow('quick'); setStep(1); }}>بدء سريع</button>
                    <button type="button" className={flow === 'full' ? 'is-active' : ''} onClick={() => { setFlow('full'); setStep(Math.max(1, initialStatus.currentStep || 1)); }}>تهيئة كاملة</button>
                </div>}
                <ol>{flowSteps.map((stepNumber, index) => <li key={stepNumber} className={`${stepNumber === step ? 'is-active' : ''} ${flowSteps.indexOf(step) > index ? 'is-done' : ''}`}><span>{flowSteps.indexOf(step) > index ? <Check /> : index + 1}</span><em>{steps[stepNumber - 1]}</em></li>)}</ol>
            </aside>
            <section className="first-run__workspace">
                <header><div><span>{editMode ? 'مراجعة إعدادات المطعم' : t('onboarding.progress', { current: flowSteps.indexOf(step) + 1, total: flowSteps.length })}</span><h1>{steps[step - 1]}</h1><p>{t(`onboarding.descriptions.${stepKeys[step - 1]}`)}</p></div><button type="button" className="first-run__language" onClick={() => i18n.changeLanguage(i18n.language.startsWith('ar') ? 'en' : 'ar')}>{i18n.language.startsWith('ar') ? 'EN' : 'AR'}</button></header>
                <div className="first-run__progress"><span style={{ width: `${((flowSteps.indexOf(step) + 1) / flowSteps.length) * 100}%` }} /></div>
                <div className="first-run__content">{renderStep()}</div>
                <footer>
                    <div>{flowSteps.indexOf(step) > 0 && <Button type="button" variant="secondary" disabled={isSaving} onClick={() => setStep(flowSteps[flowSteps.indexOf(step) - 1])}>{backIcon}{t('onboarding.back')}</Button>}</div>
                    <div className="first-run__footer-actions">
                        {isSkippable && <Button type="button" variant="ghost" disabled={isSaving} onClick={() => void saveCurrent()}>{t('onboarding.skip')}</Button>}
                        {step < 10 ? <Button type="button" variant="primary" isLoading={isSaving} onClick={() => void saveCurrent()}>{t('onboarding.saveContinue')}{nextIcon}</Button> : <Button type="button" variant="primary" isLoading={isSaving} onClick={() => void finish()}><Check />{t('onboarding.finish')}</Button>}
                    </div>
                </footer>
            </section>
        </main>
    );
};

const Summary: React.FC<{ label: string; value: string }> = ({ label, value }) => <div className="first-run__summary-item"><span>{label}</span><strong>{value || '—'}</strong></div>;

const PrinterCard: React.FC<{
    title: string;
    value: string;
    width: 58 | 80;
    printers: Array<{ name: string; displayName?: string }>;
    labelOf?: (printer: { name: string; displayName?: string }) => string;
    onChange: (value: string) => void;
    onWidth: (value: 58 | 80) => void;
    onConnectivityTest: () => void;
    onFullPathTest: () => void;
    testing: boolean;
    fullPathTesting: boolean;
}> = ({ title, value, width, printers, labelOf, onChange, onWidth, onConnectivityTest, onFullPathTest, testing, fullPathTesting }) => {
    const { t } = useTranslation();
    const label = (printer: { name: string; displayName?: string }) => labelOf ? labelOf(printer) : (printer.displayName || printer.name);
    return <article className="first-run__printer-card"><div className="first-run__printer-title"><Printer /><strong>{title}</strong></div><label className="first-run__field"><span>{t('onboarding.printers.systemPrinter')}</span><select value={value} onChange={event => onChange(event.target.value)}><option value="">{t('onboarding.printers.none')}</option>{printers.map(printer => <option key={printer.name} value={printer.name}>{label(printer)}</option>)}</select></label><div className="first-run__paper"><span>{t('onboarding.printers.paper')} (يصل فعلياً للمحرك)</span>{([58, 80] as const).map(size => <button type="button" className={width === size ? 'is-selected' : ''} onClick={() => onWidth(size)} key={size}>{size}mm</button>)}</div><div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}><Button type="button" variant="secondary" disabled={!value} isLoading={testing} onClick={onConnectivityTest}>اختبار اتصال طابعة Windows</Button><Button type="button" variant="primary" disabled={!value} isLoading={fullPathTesting} onClick={onFullPathTest}>اختبار مسار DMS الكامل</Button></div></article>;
};

export const FirstRunGate: React.FC<{ children: React.ReactElement }> = ({ children }) => {
    const { apiUrl, runtimeConfig, isLoading: configLoading } = useAppConfig();
    const [status, setStatus] = useState<OnboardingStatus | null>(null);
    const [error, setError] = useState('');

    const load = async () => {
        setError('');
        try {
            setStatus(await apiFetch<OnboardingStatus>(apiUrl, '/onboarding/status', { skipAuthRefresh: true }));
        } catch (cause: any) {
            setError(cause?.message || 'تعذر قراءة حالة إعداد النظام.');
        }
    };

    useEffect(() => {
        if (configLoading) return;
        void load();
    }, [apiUrl, configLoading]);

    if (configLoading || (!status && !error)) return <LoadingState fullPage />;
    if (error) return <div className="first-run__fatal"><strong>{error}</strong><Button onClick={() => void load()}>إعادة المحاولة</Button></div>;
    if (status && !status.completed && runtimeConfig.installationMode === 'WORKSTATION') {
        return <div className="first-run__fatal"><strong>إعداد المطعم على HOST غير مكتمل بعد.</strong><span>أكمل معالج المالك من الكمبيوتر الرئيسي ثم أعد المحاولة هنا.</span><Button onClick={() => void load()}>إعادة المحاولة</Button></div>;
    }
    if (status && !status.completed) return <FirstRunWizard initialStatus={status} onCompleted={() => setStatus(current => current ? { ...current, completed: true } : current)} />;
    return children;
};

export default FirstRunWizard;
