import React, { useState, useEffect, useMemo } from 'react';
import { Button, Input, Modal, Select, Switch, useToast } from '@dms/ui';
import { useTranslation } from 'react-i18next';
import { useApi } from '../../hooks/useApi';
import { Branch } from '../../types/inventory';
import { Printer, PrintTemplate } from '../../types/printing';
import { ElectronPrinter } from '../../types/window';
import { PrinterService } from '../../services/printer.service';
import './PrinterSetupWizard.css';

interface PrinterSetupWizardProps {
    isOpen: boolean;
    onClose: () => void;
    onSuccess: (printer: Printer) => void;
    printerToEdit?: Printer | null;
    branches: Branch[];
    templates: PrintTemplate[];
    categories: Array<{ id: number; name: string }>;
    systemPrinters: ElectronPrinter[];
    isElectron: boolean;
}

export const PrinterSetupWizard: React.FC<PrinterSetupWizardProps> = ({
    isOpen,
    onClose,
    onSuccess,
    printerToEdit,
    branches,
    templates,
    categories,
    systemPrinters,
    isElectron
}) => {
    const { t } = useTranslation();
    const api = useApi();
    const toast = useToast();

    const [currentStep, setCurrentStep] = useState<1 | 2 | 3 | 4>(1);
    const [isSubmitting, setIsSubmitting] = useState(false);

    // Form State
    const [name, setName] = useState('');
    const [branchId, setBranchId] = useState<number | null>(null);
    const [type, setType] = useState<'NETWORK' | 'WINDOWS'>('NETWORK');
    const [ipAddress, setIpAddress] = useState('192.168.1.80');
    const [port, setPort] = useState(9100);
    const [windowsPrinterName, setWindowsPrinterName] = useState('');
    const [deviceId, setDeviceId] = useState('');

    // Step 2: Paper & Mechanics
    const [paperWidth, setPaperWidth] = useState<58 | 80>(80);
    const [cutEnabled, setCutEnabled] = useState(true);
    const [openCashDrawer, setOpenCashDrawer] = useState(false);
    const [buzzerEnabled, setBuzzerEnabled] = useState(false);

    // Step 3: Routes & Purpose
    const [enableReceiptRoute, setEnableReceiptRoute] = useState(true);
    const [receiptTemplateId, setReceiptTemplateId] = useState<number | null>(null);

    const [enableKitchenRoute, setEnableKitchenRoute] = useState(false);
    const [kitchenTemplateId, setKitchenTemplateId] = useState<number | null>(null);
    const [kitchenScopeType, setKitchenScopeType] = useState<'DEFAULT' | 'CATEGORY'>('DEFAULT');
    const [selectedCategoryIds, setSelectedCategoryIds] = useState<number[]>([]);

    const [enableReportRoute, setEnableReportRoute] = useState(false);
    const [reportTemplateId, setReportTemplateId] = useState<number | null>(null);

    // Testing States
    const [connectionTestState, setConnectionTestState] = useState<{
        status: 'idle' | 'testing' | 'success' | 'error';
        message?: string;
        latencyMs?: number;
    }>({ status: 'idle' });

    const [mechanicTestState, setMechanicTestState] = useState<{
        status: 'idle' | 'testing' | 'success' | 'error';
        message?: string;
    }>({ status: 'idle' });

    const [userConfirmedMechanic, setUserConfirmedMechanic] = useState<boolean | null>(null);

    const [receiptTestState, setReceiptTestState] = useState<{
        status: 'idle' | 'testing' | 'success' | 'error';
        message?: string;
    }>({ status: 'idle' });

    // Initialize or load edit data
    useEffect(() => {
        if (!isOpen) {
            setCurrentStep(1);
            setConnectionTestState({ status: 'idle' });
            setMechanicTestState({ status: 'idle' });
            setUserConfirmedMechanic(null);
            setReceiptTestState({ status: 'idle' });
            return;
        }

        if (printerToEdit) {
            setName(printerToEdit.name || '');
            setBranchId(printerToEdit.branch_id || null);
            setType((printerToEdit.type === 'NETWORK' ? 'NETWORK' : 'WINDOWS'));
            setIpAddress(printerToEdit.ip_address || '192.168.1.80');
            setPort(printerToEdit.port || 9100);
            setWindowsPrinterName(printerToEdit.windows_printer_name || '');
            setDeviceId(printerToEdit.device_id || '');
            setPaperWidth(Number(printerToEdit.paper_width) === 58 ? 58 : 80);
            setCutEnabled((printerToEdit.cut_margin_mm ?? 4) > 0);
            setReceiptTemplateId(printerToEdit.receipt_template_id || null);
            setKitchenTemplateId(printerToEdit.kot_template_id || null);
            setReportTemplateId(printerToEdit.report_template_id || null);
        } else {
            // New Printer Defaults
            setName('');
            setBranchId(branches[0]?.id || null);
            setType('NETWORK');
            setIpAddress('192.168.1.80');
            setPort(9100);
            setWindowsPrinterName('');
            setDeviceId('');
            setPaperWidth(80);
            setCutEnabled(true);
            setOpenCashDrawer(false);
            setBuzzerEnabled(false);
            setEnableReceiptRoute(true);
            setEnableKitchenRoute(false);
            setEnableReportRoute(false);
            setSelectedCategoryIds([]);
        }
    }, [isOpen, printerToEdit, branches]);

    // Compatible templates
    const compatibleReceiptTemplates = useMemo(() => {
        return templates.filter(t => t.type === 'RECEIPT' && (!t.paper_width || Number(t.paper_width) === paperWidth));
    }, [templates, paperWidth]);

    const compatibleKitchenTemplates = useMemo(() => {
        return templates.filter(t => t.type === 'KOT' && (!t.paper_width || Number(t.paper_width) === paperWidth));
    }, [templates, paperWidth]);

    const compatibleReportTemplates = useMemo(() => {
        return templates.filter(t => t.type === 'Z_REPORT' && (!t.paper_width || Number(t.paper_width) === paperWidth));
    }, [templates, paperWidth]);

    // Test 1: Connection Test
    const handleTestConnection = async () => {
        setConnectionTestState({ status: 'testing', message: 'جاري محاولة الاتصال بالطابعة...' });
        try {
            const res = await api<{ success: boolean; message: string; latencyMs?: number }>('/printing/test-connection', {
                method: 'POST',
                body: JSON.stringify({
                    type,
                    ip_address: ipAddress,
                    port,
                    windows_printer_name: windowsPrinterName
                })
            });

            if (res.success) {
                setConnectionTestState({
                    status: 'success',
                    message: res.message,
                    latencyMs: res.latencyMs
                });
                toast.success('تم الاتصال بالطابعة بنجاح!');
            } else {
                setConnectionTestState({
                    status: 'error',
                    message: res.message || 'فشل الاتصال بالطابعة.'
                });
                toast.error(res.message || 'فشل الاتصال.');
            }
        } catch (err: any) {
            setConnectionTestState({
                status: 'error',
                message: err.message || 'تعذر الاتصال بعنوان IP أو المنفذ المحدد.'
            });
            toast.error(err.message || 'فشل الاتصال.');
        }
    };

    // Test 2: Mechanic & Cut Test
    const handleTestMechanics = async () => {
        setMechanicTestState({ status: 'testing', message: 'جاري إرسال أمر فحص الميكانيكا والقص...' });
        setUserConfirmedMechanic(null);
        try {
            if (type === 'WINDOWS' && isElectron && windowsPrinterName) {
                await PrinterService.printTest(windowsPrinterName, paperWidth);
                setMechanicTestState({
                    status: 'success',
                    message: 'تم إرسال أمر الطباعة عبر Windows Spooler. تفقد الطابعة للتأكد من خروج الورق.'
                });
            } else {
                const res = await api<{ success: boolean; message: string }>('/printing/test-unsaved', {
                    method: 'POST',
                    body: JSON.stringify({
                        type,
                        ip_address: ipAddress,
                        port,
                        windows_printer_name: windowsPrinterName,
                        paper_width: paperWidth,
                        testType: 'mechanic',
                        openDrawer: openCashDrawer,
                        buzzer: buzzerEnabled,
                        cut: cutEnabled
                    })
                });
                setMechanicTestState({
                    status: 'success',
                    message: res.message || 'تم إرسال أمر الفحص الميكانيكي بنجاح.'
                });
            }
            toast.success('تم إرسال أمر الفحص الميكانيكي.');
        } catch (err: any) {
            setMechanicTestState({
                status: 'error',
                message: err.message || 'فشل إرسال أمر الفحص الميكانيكي.'
            });
            toast.error(err.message || 'فشل أمر الفحص.');
        }
    };

    // Test 3: Receipt Sample Test
    const handleTestReceipt = async () => {
        setReceiptTestState({ status: 'testing', message: 'جاري إرسال الفاتورة التجريبية...' });
        try {
            if (type === 'WINDOWS' && isElectron && windowsPrinterName) {
                await PrinterService.printTest(windowsPrinterName, paperWidth);
                setReceiptTestState({
                    status: 'success',
                    message: 'تمت طباعة الفاتورة التجريبية عبر Windows بنجاح.'
                });
            } else {
                const res = await api<{ success: boolean; message: string }>('/printing/test-unsaved', {
                    method: 'POST',
                    body: JSON.stringify({
                        type,
                        ip_address: ipAddress,
                        port,
                        windows_printer_name: windowsPrinterName,
                        paper_width: paperWidth,
                        testType: 'receipt',
                        cut: cutEnabled
                    })
                });
                setReceiptTestState({
                    status: 'success',
                    message: res.message || 'تمت طباعة الفاتورة التجريبية بنجاح.'
                });
            }
            toast.success('تمت طباعة الفاتورة التجريبية!');
        } catch (err: any) {
            setReceiptTestState({
                status: 'error',
                message: err.message || 'فشلت طباعة الفاتورة التجريبية.'
            });
            toast.error(err.message || 'فشلت طباعة الفاتورة.');
        }
    };

    // Validate Step 1
    const canProceedStep1 = Boolean(
        name.trim() &&
        (type === 'NETWORK' ? (ipAddress.trim() && port > 0) : (windowsPrinterName.trim()))
    );

    // Save All on Step 4
    const handleFinalSubmit = async () => {
        setIsSubmitting(true);
        try {
            // Build explicit routes chosen by the user
            const chosenRoutes: Array<{
                job_type: 'RECEIPT' | 'KOT' | 'REPORT';
                scope_type?: string;
                scope_value?: string | null;
                template_id?: number | null;
            }> = [];

            if (enableReceiptRoute) {
                chosenRoutes.push({
                    job_type: 'RECEIPT',
                    scope_type: 'DEFAULT',
                    template_id: receiptTemplateId
                });
            }

            if (enableKitchenRoute) {
                if (kitchenScopeType === 'CATEGORY' && selectedCategoryIds.length > 0) {
                    for (const catId of selectedCategoryIds) {
                        chosenRoutes.push({
                            job_type: 'KOT',
                            scope_type: 'CATEGORY',
                            scope_value: String(catId),
                            template_id: kitchenTemplateId
                        });
                    }
                } else {
                    chosenRoutes.push({
                        job_type: 'KOT',
                        scope_type: 'DEFAULT',
                        template_id: kitchenTemplateId
                    });
                }
            }

            if (enableReportRoute) {
                chosenRoutes.push({
                    job_type: 'REPORT',
                    scope_type: 'DEFAULT',
                    template_id: reportTemplateId
                });
            }

            const payload = {
                name: name.trim(),
                branch_id: branchId,
                type,
                target: enableKitchenRoute ? 'KITCHEN' : 'CASHIER',
                ip_address: type === 'NETWORK' ? ipAddress.trim() : null,
                port: type === 'NETWORK' ? Number(port) : 9100,
                windows_printer_name: type === 'WINDOWS' ? windowsPrinterName.trim() : null,
                display_name: name.trim(),
                device_id: deviceId.trim() || null,
                paper_width: paperWidth,
                printable_width_mm: paperWidth === 58 ? 48 : 72,
                cut_margin_mm: cutEnabled ? 4 : 0,
                receipt_template_id: receiptTemplateId,
                kot_template_id: kitchenTemplateId,
                report_template_id: reportTemplateId,
                is_active: 1,
                routes: chosenRoutes
            };

            let savedPrinter: Printer;
            if (printerToEdit?.id) {
                savedPrinter = await api<Printer>(`/printing/printers/${printerToEdit.id}`, {
                    method: 'PUT',
                    body: JSON.stringify(payload)
                });
                toast.success('تم تحديث الطابعة بنجاح.');
            } else {
                savedPrinter = await api<Printer>('/printing/printers', {
                    method: 'POST',
                    body: JSON.stringify(payload)
                });
                toast.success('تمت إضافة الطابعة وتفعيل مساراتها المختارة بنجاح!');
            }

            onSuccess(savedPrinter);
            onClose();
        } catch (err: any) {
            toast.error(err.message || 'تعذر حفظ الطابعة.');
        } finally {
            setIsSubmitting(false);
        }
    };

    return (
        <Modal
            isOpen={isOpen}
            onClose={onClose}
            title={printerToEdit ? 'تعديل إعدادات الطابعة' : 'معالج إضافة واختبار الطابعة خطوة بخطوة'}
            closeLabel={t('common.close')}
        >
            <div className="printer-wizard">
                {/* Stepper Navigation */}
                <div className="printer-wizard__stepper">
                    <div className={`printer-wizard__step-item ${currentStep === 1 ? 'printer-wizard__step-item--active' : currentStep > 1 ? 'printer-wizard__step-item--completed' : ''}`}>
                        <div className="printer-wizard__step-circle">1</div>
                        <span className="printer-wizard__step-label">الاتصال والهوية</span>
                    </div>
                    <div className={`printer-wizard__step-item ${currentStep === 2 ? 'printer-wizard__step-item--active' : currentStep > 2 ? 'printer-wizard__step-item--completed' : ''}`}>
                        <div className="printer-wizard__step-circle">2</div>
                        <span className="printer-wizard__step-label">الورق والميكانيكا</span>
                    </div>
                    <div className={`printer-wizard__step-item ${currentStep === 3 ? 'printer-wizard__step-item--active' : currentStep > 3 ? 'printer-wizard__step-item--completed' : ''}`}>
                        <div className="printer-wizard__step-circle">3</div>
                        <span className="printer-wizard__step-label">الغرض والمسارات</span>
                    </div>
                    <div className={`printer-wizard__step-item ${currentStep === 4 ? 'printer-wizard__step-item--active' : ''}`}>
                        <div className="printer-wizard__step-circle">4</div>
                        <span className="printer-wizard__step-label">المراجعة والحفظ</span>
                    </div>
                </div>

                {/* STEP 1: Connection & Identity */}
                {currentStep === 1 && (
                    <div className="printer-wizard__step-content">
                        <h3>الخطوة 1: تحديد هوية الطابعة ونوع الاتصال</h3>
                        <p style={{ color: 'var(--text-secondary)', fontSize: '0.9rem', marginBottom: '1rem' }}>
                            أدخل اسم الطابعة وحدد ما إذا كانت متصلة عبر شبكة المطعم (LAN) أو عبر منفذ USB المباشر.
                        </p>

                        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '1rem', marginBottom: '1rem' }}>
                            <Input
                                label="اسم الطابعة *"
                                placeholder="مثال: طابعة الكاشير 1، طابعة المطبخ والمشاوي"
                                value={name}
                                onChange={(e) => setName(e.target.value)}
                            />
                            <Select
                                label="الفرع التابعة له *"
                                value={branchId ? String(branchId) : ''}
                                onChange={(e) => setBranchId(e.target.value ? Number(e.target.value) : null)}
                            >
                                <option value="">كافة الفروع</option>
                                {branches.map(b => (
                                    <option key={b.id} value={b.id}>{b.name}</option>
                                ))}
                            </Select>
                        </div>

                        <div style={{ fontWeight: 600, marginBottom: '0.5rem' }}>اختر نوع اتصال الطابعة:</div>
                        <div className="printer-wizard__cards-grid">
                            <div
                                className={`printer-wizard__choice-card ${type === 'NETWORK' ? 'printer-wizard__choice-card--selected' : ''}`}
                                onClick={() => setType('NETWORK')}
                            >
                                <div className="printer-wizard__choice-header">
                                    <span>🌐</span>
                                    <span>طابعة شبكة (LAN / Ethernet)</span>
                                </div>
                                <div className="printer-wizard__choice-desc">
                                    طابعة موصولة بسويتش أو راوتر المطعم وتستقبل الأوامر عبر منفذ TCP 9100 المباشر (مثل Xprinter XP-Q838L).
                                </div>
                            </div>

                            <div
                                className={`printer-wizard__choice-card ${type === 'WINDOWS' ? 'printer-wizard__choice-card--selected' : ''}`}
                                onClick={() => setType('WINDOWS')}
                            >
                                <div className="printer-wizard__choice-header">
                                    <span>🔌</span>
                                    <span>طابعة USB / نظام Windows</span>
                                </div>
                                <div className="printer-wizard__choice-desc">
                                    طابعة موصولة مباشرة بكابل USB إلى جهاز الكاشير أو محطة العمل وتُدار عبر Windows Spooler (مثل TYSSO PRP-250C).
                                </div>
                            </div>
                        </div>

                        {type === 'NETWORK' ? (
                            <div style={{ display: 'grid', gridTemplateColumns: '2fr 1fr', gap: '1rem', marginTop: '1rem' }}>
                                <Input
                                    label="عنوان IP الطابعة في الشبكة *"
                                    placeholder="مثال: 192.168.1.80"
                                    value={ipAddress}
                                    onChange={(e) => setIpAddress(e.target.value)}
                                />
                                <Input
                                    label="منفذ الاتصال (Port)"
                                    type="number"
                                    value={String(port)}
                                    onChange={(e) => setPort(Number(e.target.value) || 9100)}
                                />
                            </div>
                        ) : (
                            <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem', marginTop: '1rem' }}>
                                {isElectron && systemPrinters.length > 0 ? (
                                    <Select
                                        label="اختر طابعة Windows المكتشفة نظامياً *"
                                        value={windowsPrinterName}
                                        onChange={(e) => {
                                            setWindowsPrinterName(e.target.value);
                                            if (!name) setName(e.target.value);
                                        }}
                                    >
                                        <option value="">-- اختر الطابعة من قائمة أجهزة الويندوز --</option>
                                        {systemPrinters.map(p => (
                                            <option key={p.name} value={p.name}>
                                                {p.displayName && p.displayName !== p.name ? `${p.displayName} (${p.name})` : p.name}
                                            </option>
                                        ))}
                                    </Select>
                                ) : (
                                    <Input
                                        label="الاسم الدقيق لطابعة Windows *"
                                        placeholder="مثال: TYSSO PRP-250C أو POS-80"
                                        value={windowsPrinterName}
                                        onChange={(e) => setWindowsPrinterName(e.target.value)}
                                    />
                                )}
                                <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'flex-end' }}>
                                    <div style={{ flex: 1 }}>
                                        <Input
                                            label="معرف جهاز الكاشير (Workstation Key)"
                                            placeholder="مثال: CASHIER-MAIN-01"
                                            value={deviceId}
                                            onChange={(e) => setDeviceId(e.target.value)}
                                        />
                                    </div>
                                    {isElectron && (
                                        <Button
                                            variant="secondary"
                                            onClick={async () => {
                                                const info = await PrinterService.getDeviceInfo();
                                                if (info?.deviceKey) setDeviceId(info.deviceKey);
                                            }}
                                        >
                                            تعبئة جهاز الكاشير الحالي
                                        </Button>
                                    )}
                                </div>
                            </div>
                        )}

                        {/* Interactive Connection Test */}
                        <div className="printer-wizard__test-box">
                            <div className="printer-wizard__test-header">
                                <span className="printer-wizard__test-title">
                                    <span>⚡</span>
                                    <span>فحص الاتصال الفعلي بالطابعة (موصى به قبل المتابعة)</span>
                                </span>
                                <Button
                                    variant="secondary"
                                    size="sm"
                                    onClick={handleTestConnection}
                                    disabled={!canProceedStep1 || connectionTestState.status === 'testing'}
                                >
                                    {connectionTestState.status === 'testing' ? 'جاري الفحص...' : 'فحص الاتصال الآن'}
                                </Button>
                            </div>

                            <div className={`printer-wizard__test-status printer-wizard__test-status--${connectionTestState.status}`}>
                                {connectionTestState.status === 'idle' && 'اضغط على زر «فحص الاتصال الآن» للتحقق من استجابة الطابعة.'}
                                {connectionTestState.status === 'testing' && 'جاري محاولة الاتصال والتحقق من المنفذ...'}
                                {connectionTestState.status === 'success' && (
                                    <div>
                                        <strong>✅ نجح الاتصال: </strong>
                                        {connectionTestState.message}
                                    </div>
                                )}
                                {connectionTestState.status === 'error' && (
                                    <div>
                                        <strong>❌ فشل الاتصال: </strong>
                                        {connectionTestState.message}
                                    </div>
                                )}
                            </div>
                        </div>
                    </div>
                )}

                {/* STEP 2: Paper & Mechanics */}
                {currentStep === 2 && (
                    <div className="printer-wizard__step-content">
                        <h3>الخطوة 2: مواصفات الورق والوظائف الميكانيكية</h3>
                        <p style={{ color: 'var(--text-secondary)', fontSize: '0.9rem', marginBottom: '1rem' }}>
                            حدد عرض رول الورق واختبر القاطع الآلي وفتح الدرج وجرس التنبيه لتتأكد من استجابتها الفيزيائية.
                        </p>

                        <div style={{ fontWeight: 600, marginBottom: '0.5rem' }}>اختر مقاس الورق المستخدم:</div>
                        <div className="printer-wizard__cards-grid">
                            <div
                                className={`printer-wizard__choice-card ${paperWidth === 80 ? 'printer-wizard__choice-card--selected' : ''}`}
                                onClick={() => setPaperWidth(80)}
                            >
                                <div className="printer-wizard__choice-header">
                                    <span>📜</span>
                                    <span>ورق عريض 80 مم (القياسي للمطاعم)</span>
                                </div>
                                <div className="printer-wizard__choice-desc">
                                    عرض الطباعة الفعلي 72 مم (576 نقطة). مثالي لفواتير المبيعات وتذاكر المطبخ الواسعة.
                                </div>
                            </div>

                            <div
                                className={`printer-wizard__choice-card ${paperWidth === 58 ? 'printer-wizard__choice-card--selected' : ''}`}
                                onClick={() => setPaperWidth(58)}
                            >
                                <div className="printer-wizard__choice-header">
                                    <span>🧾</span>
                                    <span>ورق مدمج 58 مم</span>
                                </div>
                                <div className="printer-wizard__choice-desc">
                                    عرض الطباعة الفعلي 48 مم (512 نقطة). مناسب للأجهزة المتنقلة والإيصالات المصغرة.
                                </div>
                            </div>
                        </div>

                        <div style={{ marginTop: '1.25rem', display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
                            <div style={{ fontWeight: 600 }}>المميزات الميكانيكية الملحقة:</div>

                            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '0.75rem', background: '#f8fafc', borderRadius: '0.5rem' }}>
                                <div>
                                    <div style={{ fontWeight: 600 }}>قاطع الورق الآلي (Auto Cutter)</div>
                                    <div style={{ fontSize: '0.85rem', color: 'var(--text-secondary)' }}>قص الورقة تلقائياً بعد انتهاء طباعة الإيصال</div>
                                </div>
                                <Switch checked={cutEnabled} onCheckedChange={setCutEnabled} />
                            </div>

                            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '0.75rem', background: '#f8fafc', borderRadius: '0.5rem' }}>
                                <div>
                                    <div style={{ fontWeight: 600 }}>فتح درج النقدية تلقائياً (Cash Drawer Kick)</div>
                                    <div style={{ fontSize: '0.85rem', color: 'var(--text-secondary)' }}>إرسال نبضة لفتح صندوق الكاشير فور إتمام الفاتورة</div>
                                </div>
                                <Switch checked={openCashDrawer} onCheckedChange={setOpenCashDrawer} />
                            </div>

                            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '0.75rem', background: '#f8fafc', borderRadius: '0.5rem' }}>
                                <div>
                                    <div style={{ fontWeight: 600 }}>جرس التنبيه الصوتي (Kitchen Buzzer)</div>
                                    <div style={{ fontSize: '0.85rem', color: 'var(--text-secondary)' }}>إطلاق رنة تنبيه صوتية عند خروج تذاكر المطبخ</div>
                                </div>
                                <Switch checked={buzzerEnabled} onCheckedChange={setBuzzerEnabled} />
                            </div>
                        </div>

                        {/* Interactive Mechanic Test */}
                        <div className="printer-wizard__test-box">
                            <div className="printer-wizard__test-header">
                                <span className="printer-wizard__test-title">
                                    <span>✂️</span>
                                    <span>اختبار القص الميكانيكي والدرج/الجرس</span>
                                </span>
                                <Button
                                    variant="secondary"
                                    size="sm"
                                    onClick={handleTestMechanics}
                                    disabled={mechanicTestState.status === 'testing'}
                                >
                                    {mechanicTestState.status === 'testing' ? 'جاري الإرسال...' : 'إرسال أمر فحص الميكانيكا'}
                                </Button>
                            </div>

                            <div className={`printer-wizard__test-status printer-wizard__test-status--${mechanicTestState.status}`}>
                                {mechanicTestState.status === 'idle' && 'اضغط على الزر أعلاه لخروج ورقة فحص قصيرة واختبار القاطع الآلي والدرج.'}
                                {mechanicTestState.status === 'testing' && 'جاري إرسال أوامر الـ ESC/POS الميكانيكية...'}
                                {mechanicTestState.status === 'success' && (
                                    <div>
                                        <strong>✅ تم الإرسال: </strong>
                                        {mechanicTestState.message}
                                    </div>
                                )}
                                {mechanicTestState.status === 'error' && (
                                    <div>
                                        <strong>❌ حدث خطأ: </strong>
                                        {mechanicTestState.message}
                                    </div>
                                )}
                            </div>

                            {mechanicTestState.status === 'success' && (
                                <div className="printer-wizard__verify-prompt">
                                    <span>هل خرجت ورقة الفحص وتم قصها بنجاح؟</span>
                                    <div className="printer-wizard__verify-actions">
                                        <Button
                                            variant={userConfirmedMechanic === true ? 'primary' : 'secondary'}
                                            size="sm"
                                            onClick={() => setUserConfirmedMechanic(true)}
                                        >
                                            نعم، تعمل بنجاح ✅
                                        </Button>
                                        <Button
                                            variant={userConfirmedMechanic === false ? 'danger' : 'secondary'}
                                            size="sm"
                                            onClick={() => setUserConfirmedMechanic(false)}
                                        >
                                            لم يتم القص ⚠️
                                        </Button>
                                    </div>
                                </div>
                            )}
                        </div>
                    </div>
                )}

                {/* STEP 3: Routing & Purpose */}
                {currentStep === 3 && (
                    <div className="printer-wizard__step-content">
                        <h3>الخطوة 3: تحديد الغرض ومسارات الطباعة</h3>
                        <p style={{ color: 'var(--text-secondary)', fontSize: '0.9rem', marginBottom: '1rem' }}>
                            حدد بوضوح ما هي المستندات التي ترغب في توجيهها لهذه الطابعة. لن يُضاف أي مسار تلقائي دون موافقتك.
                        </p>

                        {/* Route 1: Cashier Receipts */}
                        <div className="printer-wizard__route-item">
                            <div className="printer-wizard__route-header">
                                <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                                    <span>🧾</span>
                                    <div>
                                        <div style={{ fontWeight: 700 }}>فواتير وإيصالات الكاشير للعملاء (Sales Receipts)</div>
                                        <div style={{ fontSize: '0.85rem', color: 'var(--text-secondary)' }}>توجيه فواتير نقاط البيع التلقائية لهذه الطابعة</div>
                                    </div>
                                </div>
                                <Switch checked={enableReceiptRoute} onCheckedChange={setEnableReceiptRoute} />
                            </div>

                            {enableReceiptRoute && (
                                <div className="printer-wizard__route-details">
                                    <Select
                                        label="قالب فاتورة البيع المتوافق"
                                        value={receiptTemplateId ? String(receiptTemplateId) : ''}
                                        onChange={(e) => setReceiptTemplateId(e.target.value ? Number(e.target.value) : null)}
                                    >
                                        <option value="">القالب الافتراضي للإيصالات ({paperWidth} مم)</option>
                                        {compatibleReceiptTemplates.map(t => (
                                            <option key={t.id} value={t.id}>{t.name}</option>
                                        ))}
                                    </Select>
                                </div>
                            )}
                        </div>

                        {/* Route 2: Kitchen KOT Orders */}
                        <div className="printer-wizard__route-item">
                            <div className="printer-wizard__route-header">
                                <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                                    <span>🍳</span>
                                    <div>
                                        <div style={{ fontWeight: 700 }}>تذاكر تحضير المطبخ (Kitchen Orders / KOT)</div>
                                        <div style={{ fontSize: '0.85rem', color: 'var(--text-secondary)' }}>توجيه طلبات الأطباق لتحضيرها في المطبخ</div>
                                    </div>
                                </div>
                                <Switch checked={enableKitchenRoute} onCheckedChange={setEnableKitchenRoute} />
                            </div>

                            {enableKitchenRoute && (
                                <div className="printer-wizard__route-details">
                                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '1rem' }}>
                                        <Select
                                            label="نطاق الأصناف الموجهة"
                                            value={kitchenScopeType}
                                            onChange={(e) => setKitchenScopeType(e.target.value as any)}
                                        >
                                            <option value="DEFAULT">كافة أصناف المطبخ</option>
                                            <option value="CATEGORY">أقسام ومحطات محددة فقط</option>
                                        </Select>

                                        <Select
                                            label="قالب تذكرة المطبخ"
                                            value={kitchenTemplateId ? String(kitchenTemplateId) : ''}
                                            onChange={(e) => setKitchenTemplateId(e.target.value ? Number(e.target.value) : null)}
                                        >
                                            <option value="">القالب الافتراضي لتذاكر المطبخ</option>
                                            {compatibleKitchenTemplates.map(t => (
                                                <option key={t.id} value={t.id}>{t.name}</option>
                                            ))}
                                        </Select>
                                    </div>

                                    {kitchenScopeType === 'CATEGORY' && (
                                        <div style={{ marginTop: '0.5rem' }}>
                                            <div style={{ fontSize: '0.85rem', fontWeight: 600, marginBottom: '0.35rem' }}>
                                                حدد الأقسام الموجهة لهذه الطابعة:
                                            </div>
                                            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem' }}>
                                                {categories.map(cat => {
                                                    const isChecked = selectedCategoryIds.includes(cat.id);
                                                    return (
                                                        <Button
                                                            key={cat.id}
                                                            size="sm"
                                                            variant={isChecked ? 'primary' : 'secondary'}
                                                            onClick={() => {
                                                                if (isChecked) {
                                                                    setSelectedCategoryIds(prev => prev.filter(id => id !== cat.id));
                                                                } else {
                                                                    setSelectedCategoryIds(prev => [...prev, cat.id]);
                                                                }
                                                            }}
                                                        >
                                                            {isChecked ? '✓ ' : ''}{cat.name}
                                                        </Button>
                                                    );
                                                })}
                                            </div>
                                        </div>
                                    )}
                                </div>
                            )}
                        </div>

                        {/* Route 3: Reports */}
                        <div className="printer-wizard__route-item">
                            <div className="printer-wizard__route-header">
                                <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                                    <span>📊</span>
                                    <div>
                                        <div style={{ fontWeight: 700 }}>تقارير الإغلاق وجلسات الصندوق (Z-Reports)</div>
                                        <div style={{ fontSize: '0.85rem', color: 'var(--text-secondary)' }}>توجيه تقارير الإقفال والمبيعات اليومية</div>
                                    </div>
                                </div>
                                <Switch checked={enableReportRoute} onCheckedChange={setEnableReportRoute} />
                            </div>

                            {enableReportRoute && (
                                <div className="printer-wizard__route-details">
                                    <Select
                                        label="قالب تقرير الإغلاق"
                                        value={reportTemplateId ? String(reportTemplateId) : ''}
                                        onChange={(e) => setReportTemplateId(e.target.value ? Number(e.target.value) : null)}
                                    >
                                        <option value="">القالب الافتراضي لتقارير Z</option>
                                        {compatibleReportTemplates.map(t => (
                                            <option key={t.id} value={t.id}>{t.name}</option>
                                        ))}
                                    </Select>
                                </div>
                            )}
                        </div>

                        {/* Interactive Receipt Print Test */}
                        <div className="printer-wizard__test-box">
                            <div className="printer-wizard__test-header">
                                <span className="printer-wizard__test-title">
                                    <span>📄</span>
                                    <span>طباعة فاتورة تجريبية حقيقية باللغة العربية مع QR</span>
                                </span>
                                <Button
                                    variant="secondary"
                                    size="sm"
                                    onClick={handleTestReceipt}
                                    disabled={receiptTestState.status === 'testing'}
                                >
                                    {receiptTestState.status === 'testing' ? 'جاري الطباعة...' : 'طباعة فاتورة تجريبية'}
                                </Button>
                            </div>

                            <div className={`printer-wizard__test-status printer-wizard__test-status--${receiptTestState.status}`}>
                                {receiptTestState.status === 'idle' && 'اضغط لمعاينة جودة الخط العربي وتنسيق الجداول والباركود على الورق.'}
                                {receiptTestState.status === 'testing' && 'جاري توليد وإرسال الفاتورة التجريبية...'}
                                {receiptTestState.status === 'success' && (
                                    <div>
                                        <strong>✅ نجحت الطباعة: </strong>
                                        {receiptTestState.message}
                                    </div>
                                )}
                                {receiptTestState.status === 'error' && (
                                    <div>
                                        <strong>❌ خطأ في الطباعة: </strong>
                                        {receiptTestState.message}
                                    </div>
                                )}
                            </div>
                        </div>
                    </div>
                )}

                {/* STEP 4: Review & Summary */}
                {currentStep === 4 && (
                    <div className="printer-wizard__step-content">
                        <h3>الخطوة 4: مراجعة الإعدادات والاعتماد النهائي</h3>
                        <p style={{ color: 'var(--text-secondary)', fontSize: '0.9rem', marginBottom: '1rem' }}>
                            راجع ملخص إعدادات الطابعة والمسارات التي اخترتها قبل الحفظ النهائي.
                        </p>

                        <div className="printer-wizard__summary-card">
                            <div className="printer-wizard__summary-row">
                                <span className="printer-wizard__summary-label">اسم الطابعة:</span>
                                <span className="printer-wizard__summary-value">{name}</span>
                            </div>
                            <div className="printer-wizard__summary-row">
                                <span className="printer-wizard__summary-label">نوع الاتصال:</span>
                                <span className="printer-wizard__summary-value">
                                    {type === 'NETWORK' ? `شبكة LAN (${ipAddress}:${port})` : `طابعة Windows (${windowsPrinterName})`}
                                </span>
                            </div>
                            <div className="printer-wizard__summary-row">
                                <span className="printer-wizard__summary-label">حالة فحص الاتصال:</span>
                                <span className="printer-wizard__summary-value">
                                    {connectionTestState.status === 'success' ? '✅ تم الفحص بنجاح' : '⚠️ لم يتم الفحص'}
                                </span>
                            </div>
                            <div className="printer-wizard__summary-row">
                                <span className="printer-wizard__summary-label">مقاس الورق:</span>
                                <span className="printer-wizard__summary-value">{paperWidth} مم</span>
                            </div>
                            <div className="printer-wizard__summary-row">
                                <span className="printer-wizard__summary-label">الخصائص الميكانيكية:</span>
                                <span className="printer-wizard__summary-value">
                                    {[
                                        cutEnabled ? 'قص الورق' : null,
                                        openCashDrawer ? 'فتح الدرج' : null,
                                        buzzerEnabled ? 'جرس التنبيه' : null
                                    ].filter(Boolean).join(' + ') || 'بدون إضافات'}
                                </span>
                            </div>
                            <div className="printer-wizard__summary-row">
                                <span className="printer-wizard__summary-label">المسارات المعتمدة:</span>
                                <span className="printer-wizard__summary-value" style={{ color: 'var(--primary-color)' }}>
                                    {[
                                        enableReceiptRoute ? 'إيصالات الكاشير' : null,
                                        enableKitchenRoute ? `طلبات المطبخ (${kitchenScopeType === 'CATEGORY' ? `${selectedCategoryIds.length} أقسام` : 'كافة الأصناف'})` : null,
                                        enableReportRoute ? 'تقارير الإغلاق' : null
                                    ].filter(Boolean).join(' | ') || 'لا توجد مسارات محددة (يدوي)'}
                                </span>
                            </div>
                        </div>
                    </div>
                )}

                {/* Footer Navigation Actions */}
                <div className="printer-wizard__footer-actions">
                    <div>
                        {currentStep > 1 && (
                            <Button
                                variant="secondary"
                                onClick={() => setCurrentStep((prev) => (prev - 1) as any)}
                                disabled={isSubmitting}
                            >
                                السابق
                            </Button>
                        )}
                    </div>

                    <div style={{ display: 'flex', gap: '0.75rem' }}>
                        <Button variant="ghost" onClick={onClose} disabled={isSubmitting}>
                            إلغاء
                        </Button>

                        {currentStep < 4 ? (
                            <Button
                                variant="primary"
                                onClick={() => setCurrentStep((prev) => (prev + 1) as any)}
                                disabled={currentStep === 1 && !canProceedStep1}
                            >
                                التالي ➔
                            </Button>
                        ) : (
                            <Button
                                variant="primary"
                                onClick={handleFinalSubmit}
                                disabled={isSubmitting}
                            >
                                {isSubmitting ? 'جاري الاعتماد...' : 'اعتماد وحفظ الطابعة ومساراتها ✅'}
                            </Button>
                        )}
                    </div>
                </div>
            </div>
        </Modal>
    );
};
