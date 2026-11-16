import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Button, Card, CardContent, CardHeader, CardTitle, Input, Modal, PageHeader, Select, StatusBadge, Switch, Table, useToast, useConfirmDialog, Column } from '@dms/ui';
import { BackButton } from '../components/BackButton';
import PermissionGate from '../components/PermissionGate';
import { useApi } from '../hooks/useApi';
import { PERMISSIONS } from '../lib/permissions';
import { useTranslation } from 'react-i18next';
import { Branch } from '../types/inventory';
import { Printer, PrintTemplate } from '../types/printing';
import { PrinterService } from '../services/printer.service';
import { ElectronPrinter, PrinterConfig, PrinterPaperCheckResult } from '../types/window';
import { useAuth } from '../context/AuthContext';
import { PrinterSetupWizard } from '../components/printers/PrinterSetupWizard';
import '../styles/PrintersPage.css';

const TYPE_OPTIONS = ['NETWORK', 'USB', 'WINDOWS'];
const TARGET_OPTIONS = ['CASHIER', 'KITCHEN', 'BAR', 'LABEL', 'HANDOVER'];

const templateMatchesPaperWidth = (
    template: PrintTemplate,
    paperWidth: number | string | null | undefined
): boolean => {
    if (template.paper_width == null || paperWidth == null || paperWidth === '') return true;
    return Number(template.paper_width) === Number(paperWidth);
};

const PrintersPage: React.FC = () => {
    const api = useApi();
    const toast = useToast();
    const { confirm, confirmationDialog } = useConfirmDialog();
    const { t } = useTranslation();
    const { user } = useAuth();
    const [printers, setPrinters] = useState<Printer[]>([]);
    const [branches, setBranches] = useState<Branch[]>([]);
    const [templates, setTemplates] = useState<PrintTemplate[]>([]);
    const [isLoading, setIsLoading] = useState(true);
    const [error, setError] = useState('');
    const [isModalOpen, setIsModalOpen] = useState(false);
    const [categories, setCategories] = useState<Array<{ id: number; name: string }>>([]);
    const [isWizardOpen, setIsWizardOpen] = useState(false);
    const [printerToEditInWizard, setPrinterToEditInWizard] = useState<Printer | null>(null);

    // Electron System Printers State
    const [systemPrinters, setSystemPrinters] = useState<ElectronPrinter[]>([]);
    const [printerConfig, setPrinterConfig] = useState<PrinterConfig>({ receiptPrinter: null, kitchenPrinter: null });
    const [isElectron] = useState(PrinterService.isAvailable());
    const [deviceInfo, setDeviceInfo] = useState<{ deviceKey: string; name: string } | null>(null);
    const [devicePaperWidth, setDevicePaperWidth] = useState<'58' | '80'>('80');
    const [kitchenPaperWidth, setKitchenPaperWidth] = useState<'58' | '80'>('80');
    const [receiptTemplateId, setReceiptTemplateId] = useState<number | null>(null);
    const [kitchenTemplateId, setKitchenTemplateId] = useState<number | null>(null);
    const [isSavingBinding, setIsSavingBinding] = useState(false);
    const [testingPrinter, setTestingPrinter] = useState<string | null>(null);
    const [testingServerPrinterId, setTestingServerPrinterId] = useState<number | null>(null);
    const [bindingBranchId, setBindingBranchId] = useState<number | null>(user?.branch_id ?? null);
    const [pollingStatus, setPollingStatus] = useState<{ isPolling: boolean; isBusy: boolean } | null>(null);
    const [testingFullPath, setTestingFullPath] = useState<string | null>(null);
    const [routeTestPrinter, setRouteTestPrinter] = useState<Printer | null>(null);
    const [fullPathResults, setFullPathResults] = useState<Record<string, { stages: Array<{ stage: string; status: string; detail: string }>; jobId?: string } | { error: string; stages?: Array<{ stage: string; status: string; detail: string }> }>>({});
    const [checkingPaper, setCheckingPaper] = useState<string | null>(null);
    const [paperChecks, setPaperChecks] = useState<Record<string, PrinterPaperCheckResult>>({});

    // The <select> value must always be the real Windows system device name
    // (getPrintersAsync → name); displayName is only a friendly label.
    const systemPrinterLabel = (printer: { name: string; displayName?: string }) =>
        printer.displayName && printer.displayName !== printer.name
            ? `${printer.displayName} (${printer.name})`
            : printer.name;

    const [form, setForm] = useState<Printer>({
        id: 0,
        name: '',
        branch_id: null,
        type: 'NETWORK',
        target: 'KITCHEN',
        ip_address: '',
        port: 9100,
        is_active: 1,
        display_name: '',
        windows_printer_name: '',
        device_id: '',
        paper_width: 80,
        printable_width_mm: 72,
        margin_top_mm: 1,
        margin_bottom_mm: 1,
        cut_margin_mm: 4,
        max_page_height_mm: 2000,
        receipt_template_id: null,
        kot_template_id: null,
        report_template_id: null
    });

    const typeLabels = useMemo(() => ({
        NETWORK: t('settings.printing.printers.types.network'),
        USB: t('settings.printing.printers.types.usb'),
        WINDOWS: t('settings.printing.printers.types.windows'),
        PDF: t('settings.printing.printers.types.pdf')
    }), [t]);

    const targetLabels = useMemo(() => ({
        CASHIER: t('settings.printing.printers.targets.cashier'),
        KITCHEN: t('settings.printing.printers.targets.kitchen'),
        BAR: t('settings.printing.printers.targets.bar'),
        LABEL: t('settings.printing.printers.targets.label'),
        HANDOVER: t('settings.printing.printers.targets.handover')
    }), [t]);

    const typeOptions = useMemo(() => (
        TYPE_OPTIONS.map((value) => ({ value, label: typeLabels[value as keyof typeof typeLabels] || value }))
    ), [typeLabels]);

    const targetOptions = useMemo(() => (
        TARGET_OPTIONS.map((value) => ({ value, label: targetLabels[value as keyof typeof targetLabels] || value }))
    ), [targetLabels]);

    const loadPrinters = useCallback(async () => {
        setIsLoading(true);
        setError('');
        try {
            const data = await api<{ items: Printer[] }>('/printing/printers');
            setPrinters(data.items || []);
        } catch (err: any) {
            setError(err?.message || t('errors.printers.loadFailed'));
        } finally {
            setIsLoading(false);
        }
    }, [api, t]);

    const loadBranches = useCallback(async () => {
        try {
            const data = await api<{ items: Branch[] }>('/branches');
            setBranches(data.items || []);
        } catch {
            setBranches([]);
        }
    }, [api]);

    const loadTemplates = useCallback(async () => {
        try {
            const data = await api<{ items: PrintTemplate[] }>('/printing/templates');
            setTemplates(data.items || []);
        } catch {
            setTemplates([]);
        }
    }, [api]);

    const loadCategories = useCallback(async () => {
        try {
            const data = await api<{ items: Array<{ id: number; name: string }> }>('/inventory/categories');
            setCategories(data.items || []);
        } catch {
            setCategories([]);
        }
    }, [api]);

    const loadSystemPrinters = useCallback(async () => {
        if (!isElectron) return;
        const list = await PrinterService.getPrinters();
        setSystemPrinters(list);
        const config = await PrinterService.getConfig();
        setPrinterConfig(config);
        const info = await PrinterService.getDeviceInfo();
        if (info?.deviceKey) {
            setDeviceInfo({ deviceKey: info.deviceKey, name: info.name || info.deviceKey });
        }
        const status = await PrinterService.getPollingStatus();
        setPollingStatus({ isPolling: status.isPolling, isBusy: status.isBusy });
    }, [isElectron]);

    useEffect(() => {
        loadPrinters();
        loadBranches();
        loadTemplates();
        loadCategories();
        loadSystemPrinters();
    }, [loadBranches, loadCategories, loadPrinters, loadSystemPrinters, loadTemplates]);

    useEffect(() => {
        if (!deviceInfo?.deviceKey) return;
        const matchesBranch = (printer: Printer) => (printer.branch_id ?? null) === bindingBranchId;
        const receipt = printers.find(printer =>
            printer.device_id === deviceInfo.deviceKey
            && printer.target === 'CASHIER'
            && (printer.is_active ?? 1) === 1
            && matchesBranch(printer)
        );
        const kitchen = printers.find(printer =>
            printer.device_id === deviceInfo.deviceKey
            && printer.target === 'KITCHEN'
            && (printer.is_active ?? 1) === 1
            && matchesBranch(printer)
        );
        if (receipt?.paper_width === 58) setDevicePaperWidth('58');
        if (kitchen?.paper_width === 58) setKitchenPaperWidth('58');
        setReceiptTemplateId(receipt?.receipt_template_id ?? null);
        setKitchenTemplateId(kitchen?.kot_template_id ?? null);
        setPrinterConfig(previous => ({
            receiptPrinter: previous.receiptPrinter || receipt?.windows_printer_name || null,
            kitchenPrinter: previous.kitchenPrinter || kitchen?.windows_printer_name || null
        }));
    }, [bindingBranchId, deviceInfo?.deviceKey, printers]);

    const handleSaveDeviceBinding = async () => {
        if (!isElectron) return;
        if (!deviceInfo?.deviceKey) {
            toast.error('تعذر التعرف على هذا الجهاز. أعد تشغيل البرنامج وحاول مجدداً.');
            return;
        }
        setIsSavingBinding(true);
        try {
            const savedLocally = await PrinterService.saveConfig(printerConfig);
            if (!savedLocally) {
                throw new Error('تعذر حفظ إعدادات الطابعة على هذا الجهاز.');
            }
            await api('/printing/device-bindings', {
                method: 'POST',
                body: JSON.stringify({
                    deviceKey: deviceInfo.deviceKey,
                    workstationName: deviceInfo.name,
                    branchId: bindingBranchId,
                    receiptPrinterName: printerConfig.receiptPrinter || null,
                    receiptPaperWidth: Number(devicePaperWidth),
                    receiptTemplateId,
                    kitchenPrinterName: printerConfig.kitchenPrinter || null,
                    kitchenPaperWidth: Number(kitchenPaperWidth),
                    kitchenTemplateId
                })
            });
            toast.success('تم حفظ وربط طابعات هذا الجهاز بنجاح.');
            await loadPrinters();
        } catch (err: any) {
            toast.error(err?.message || 'تعذر حفظ ربط الطابعات.');
        } finally {
            setIsSavingBinding(false);
        }
    };

    // «اختبار اتصال طابعة Windows»: direct desktop spool only, no DMS route.
    // Success here means Windows accepted the spool, never physical output.
    const handleTestPrint = async (printerName: string, paperWidth = 80) => {
        setTestingPrinter(printerName);
        try {
            await PrinterService.printTest(printerName, paperWidth);
            toast.success(`تم إرسال اختبار الاتصال إلى قائمة انتظار Windows للطابعة «${printerName}» بعرض ${paperWidth} مم. تحقق من خروج الورق فيزيائياً — القبول في القائمة لا يعني نجاح إعداد الرول.`);
        } catch (err: any) {
            toast.error(err?.message || 'فشل اختبار الاتصال بالطابعة.');
        } finally {
            setTestingPrinter(null);
        }
    };

    // «فحص مقاس الورق في تعريف Windows»: reads the driver default form that
    // DMS actually prints on (usePrinterDefaultPageSize), never the app setting.
    const paperCheckErrorText = (result: PrinterPaperCheckResult): string => {
        switch (result.error) {
            case 'PRINTER_NOT_FOUND':
                return 'لم يعثر Windows على الطابعة المحددة. تحقق من الاسم النظامي للطابعة.';
            case 'PRINTER_NAME_REQUIRED':
                return 'اختر طابعة ويندوز أولاً.';
            case 'TIMEOUT':
                return 'انتهت مهلة قراءة إعداد الطابعة من Windows. أعد المحاولة.';
            case 'WINDOWS_ONLY':
            case 'DESKTOP_ONLY':
                return 'فحص مقاس الورق متاح في تطبيق سطح المكتب على ويندوز فقط.';
            default:
                return result.error
                    ? `تعذر فحص مقاس الورق: ${result.error}`
                    : 'تعذر فحص مقاس الورق من تعريف Windows.';
        }
    };

    const paperCheckSummary = (result: PrinterPaperCheckResult): { icon: string; color: string; text: string } => {
        const assessment = result.assessment;
        if (assessment) {
            const paperLabel = assessment.paperName ? `«${assessment.paperName}»` : 'ورق مخصص';
            if (assessment.status === 'match') {
                return {
                    icon: '✅',
                    color: 'var(--color-success)',
                    text: `تعريف Windows مضبوط على ${paperLabel} بعرض ${assessment.actualWidthMm} مم — متوافق مع إيصال ${assessment.expectedPaperWidthMm} مم.`
                };
            }
            if (assessment.status === 'mismatch') {
                return {
                    icon: '❌',
                    color: 'var(--color-danger)',
                    text: `تعريف Windows مضبوط على ${paperLabel} بعرض ${assessment.actualWidthMm} مم بدلاً من ${assessment.expectedPaperWidthMm} مم. اضبط الرول من Printing Preferences ثم أعد الفحص.`
                };
            }
        }
        if (!result.success) {
            return { icon: '⚠️', color: 'var(--color-danger)', text: paperCheckErrorText(result) };
        }
        const dimensions = result.widthMm && result.heightMm
            ? `${result.widthMm} × ${result.heightMm} مم`
            : 'مقاس غير معروف';
        return {
            icon: 'ℹ️',
            color: 'var(--text-secondary)',
            text: `المقاس الحالي في تعريف Windows: ${result.paperName || 'ورق مخصص'} — ${dimensions}.`
        };
    };

    const handlePaperCheck = async (key: string, printerName: string, expectedPaperWidth?: 58 | 80) => {
        setCheckingPaper(key);
        try {
            const result = await PrinterService.checkPaper(printerName, expectedPaperWidth);
            setPaperChecks(previous => ({ ...previous, [key]: result }));
            const summary = paperCheckSummary(result);
            if (result.success && (!result.assessment || result.assessment.status === 'match')) {
                toast.success(summary.text);
            } else {
                toast.error(summary.text);
            }
        } catch (err: any) {
            const result: PrinterPaperCheckResult = {
                success: false,
                supported: true,
                printerName,
                error: err?.message || 'PAPER_CHECK_FAILED'
            };
            setPaperChecks(previous => ({ ...previous, [key]: result }));
            toast.error(paperCheckErrorText(result));
        } finally {
            setCheckingPaper(null);
        }
    };

    const clearPaperCheck = (key: string) => {
        setPaperChecks(previous => {
            if (!(key in previous)) return previous;
            const next = { ...previous };
            delete next[key];
            return next;
        });
    };

    const renderPaperCheck = (key: string) => {
        const result = paperChecks[key];
        if (!result) return null;
        const summary = paperCheckSummary(result);
        return (
            <div style={{ marginTop: 8, display: 'flex', gap: 6, alignItems: 'flex-start', fontSize: 12, color: summary.color }}>
                <span aria-hidden="true">{summary.icon}</span>
                <span>{summary.text}</span>
            </div>
        );
    };

    const renderSystemPrinterPaperCheck = (printerName: string) => {
        const key = `system:${printerName}`;
        const result = paperChecks[key];
        const summary = result ? paperCheckSummary(result) : null;
        return (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4, alignItems: 'flex-start' }}>
                <Button
                    variant="ghost"
                    size="sm"
                    isLoading={checkingPaper === key}
                    onClick={() => handlePaperCheck(key, printerName)}
                >
                    فحص المقاس
                </Button>
                {summary && <span style={{ fontSize: 11, color: summary.color }}>{summary.icon} {summary.text}</span>}
            </div>
        );
    };

    // «اختبار مسار DMS الكامل»: API → Job → Route → Desktop → Windows with per-stage status.
    const handleFullPathTest = async (key: string, target: 'CASHIER' | 'KITCHEN', printerName: string | null, paperWidth: number) => {
        if (!deviceInfo?.deviceKey) {
            toast.error('تعذر التعرف على هذا الجهاز. أعد تشغيل البرنامج وحاول مجدداً.');
            return;
        }
        if (!printerName) {
            toast.error('اختر طابعة ويندوز أولاً من القائمة.');
            return;
        }
        setTestingFullPath(key);
        try {
            const result = await api<{ jobId: string; stages: Array<{ stage: string; status: string; detail: string }> }>('/printing/jobs/full-path-test', {
                method: 'POST',
                body: JSON.stringify({
                    type: target === 'KITCHEN' ? 'KOT' : 'RECEIPT',
                    workstationKey: deviceInfo.deviceKey,
                    branchId: bindingBranchId,
                    paperWidth
                })
            });
            setFullPathResults(prev => ({ ...prev, [key]: { stages: result.stages || [], jobId: result.jobId } }));
        } catch (err: any) {
            const stages = (err as any)?.data?.stages || (err as any)?.details?.stages;
            setFullPathResults(prev => ({ ...prev, [key]: { error: err?.message || 'فشل اختبار المسار الكامل.', stages } }));
            toast.error(err?.message || 'فشل اختبار المسار الكامل.');
        } finally {
            setTestingFullPath(null);
        }
    };

    const renderStages = (key: string) => {
        const result = fullPathResults[key];
        if (!result) return null;
        const stages = (result as any).stages || [];
        return (
            <div className="printers-page__stages" style={{ marginTop: 8, display: 'flex', flexDirection: 'column', gap: 4 }}>
                {(result as any).jobId && <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>المهمة: <span dir="ltr">{(result as any).jobId}</span></div>}
                {(result as any).error && <div style={{ fontSize: 12, color: 'var(--color-danger)' }}>{(result as any).error}</div>}
                {stages.map((stage: any, index: number) => (
                    <div key={index} style={{ fontSize: 12, display: 'flex', gap: 6, alignItems: 'flex-start' }}>
                        <span aria-hidden="true">{stage.status === 'ok' ? '✅' : stage.status === 'failed' ? '❌' : '⏳'}</span>
                        <span><strong>{stage.stage}</strong>: {stage.detail}</span>
                    </div>
                ))}
            </div>
        );
    };

    const openCreate = () => {
        setPrinterToEditInWizard(null);
        setIsWizardOpen(true);
    };

    const openEdit = (printer: Printer) => {
        setPrinterToEditInWizard(printer);
        setIsWizardOpen(true);
    };

    const applyPaperWidth = (paperWidth: 58 | 80) => {
        setForm(prev => {
            const keepCompatible = (templateId: number | null | undefined) => {
                if (!templateId) return null;
                const selected = templates.find(template => template.id === templateId);
                return selected && templateMatchesPaperWidth(selected, paperWidth) ? templateId : null;
            };
            return {
                ...prev,
                paper_width: paperWidth,
                printable_width_mm: paperWidth === 58 ? 48 : 72,
                receipt_template_id: keepCompatible(prev.receipt_template_id),
                kot_template_id: keepCompatible(prev.kot_template_id),
                report_template_id: keepCompatible(prev.report_template_id)
            };
        });
    };

    const handleSave = async () => {
        if (!form.name.trim()) {
            toast.error(t('errors.printers.nameRequired'));
            return;
        }
        if (form.type === 'NETWORK') {
            if (!String(form.ip_address || '').trim()) {
                toast.error('أدخل عنوان IP لطابعة الشبكة.');
                return;
            }
            const port = Number(form.port);
            if (!Number.isInteger(port) || port < 1 || port > 65535) {
                toast.error('منفذ طابعة الشبكة يجب أن يكون بين 1 و65535.');
                return;
            }
        }
        try {
            if (form.id) {
                await api(`/printing/printers/${form.id}`, {
                    method: 'PUT',
                    body: JSON.stringify(form)
                });
                toast.success(t('toast.printers.updated'));
            } else {
                await api('/printing/printers', {
                    method: 'POST',
                    body: JSON.stringify(form)
                });
                toast.success(t('toast.printers.created'));
            }
            setIsModalOpen(false);
            loadPrinters();
        } catch (err: any) {
            toast.error(err?.message || t('errors.printers.saveFailed'));
        }
    };

    const handleDisable = async (printer: Printer) => {
        if (!await confirm({
            message: t('settings.printing.printers.confirmDisable', { name: printer.name }),
            confirmLabel: t('common.confirm'), cancelLabel: t('common.cancel'), destructive: true
        })) return;
        try {
            await api(`/printing/printers/${printer.id}`, { method: 'DELETE' });
            toast.success(t('toast.printers.disabled'));
            loadPrinters();
        } catch (err: any) {
            toast.error(err?.message || t('errors.printers.disableFailed'));
        }
    };

    const handleEnable = async (printer: Printer) => {
        try {
            await api(`/printing/printers/${printer.id}`, {
                method: 'PUT',
                body: JSON.stringify({ ...printer, is_active: 1 })
            });
            toast.success('تمت إعادة تفعيل الطابعة.');
            loadPrinters();
        } catch (err: any) {
            toast.error(err?.message || t('errors.printers.saveFailed'));
        }
    };

    const handleServerTest = async (printer: Printer) => {
        setTestingServerPrinterId(printer.id);
        try {
            await api(`/printing/printers/${printer.id}/test`, {
                method: 'POST',
                body: JSON.stringify({ processNow: printer.type === 'NETWORK' })
            });
            toast.success('تم إرسال مهمة اختبار إلى الطابعة.');
        } catch (err: any) {
            toast.error(err?.message || 'تعذر اختبار الطابعة.');
        } finally {
            setTestingServerPrinterId(null);
        }
    };

    // «اختبار المسار» لأي طابعة مسجلة (كاشير/مطبخ/بار/ملصقات/استلام): يمر بكل مراحل DMS.
    const handlePrinterRouteTest = async (printer: Printer) => {
        const key = `printer-${printer.id}`;
        const target = String(printer.target || '').toUpperCase();
        setRouteTestPrinter(printer);
        setTestingFullPath(key);
        setFullPathResults(prev => {
            const next = { ...prev };
            delete next[key];
            return next;
        });
        try {
            const result = await api<{ jobId: string; stages: Array<{ stage: string; status: string; detail: string }> }>('/printing/jobs/full-path-test', {
                method: 'POST',
                body: JSON.stringify({
                    type: target === 'CASHIER' || target === 'HANDOVER' ? 'RECEIPT' : 'KOT',
                    printerId: printer.id,
                    workstationKey: deviceInfo?.deviceKey || null,
                    branchId: printer.branch_id ?? null
                })
            });
            setFullPathResults(prev => ({ ...prev, [key]: { stages: result.stages || [], jobId: result.jobId } }));
        } catch (err: any) {
            const stages = (err as any)?.data?.stages || (err as any)?.details?.stages;
            setFullPathResults(prev => ({ ...prev, [key]: { error: err?.message || 'فشل اختبار المسار.', stages } }));
        } finally {
            setTestingFullPath(null);
        }
    };

    const summary = useMemo(() => {
        const online = printers.filter((p) => (p.is_active ?? 1) === 1).length;
        const kitchens = printers.filter((p) => p.target === 'KITCHEN').length;
        return { online, kitchens };
    }, [printers]);

    const columns: Column<Printer>[] = useMemo(
        () => [
            {
                header: t('settings.printing.printers.table.printer'),
                accessorKey: 'name',
                cell: (row: Printer) => (
                    <div className="printers-page__name">
                        <div className="printers-page__title">{row.name}</div>
                        <div className="printers-page__meta">{row.branch_name || t('common.allBranches')}</div>
                    </div>
                )
            },
            {
                header: t('settings.printing.printers.table.target'),
                accessorKey: 'target',
                cell: (row: Printer) => targetLabels[row.target as keyof typeof targetLabels] || row.target
            },
            {
                header: t('settings.printing.printers.table.type'),
                accessorKey: 'type',
                cell: (row: Printer) => typeLabels[row.type as keyof typeof typeLabels] || row.type
            },
            {
                header: t('settings.printing.printers.table.address'),
                accessorKey: 'ip_address',
                cell: (row: Printer) => row.type === 'NETWORK'
                    ? (row.ip_address ? `${row.ip_address}:${row.port || 9100}` : t('common.placeholder'))
                    : (row.windows_printer_name || row.display_name || t('common.placeholder'))
            },
            {
                header: 'قوالب الطباعة',
                accessorKey: 'id',
                cell: (row: Printer) => {
                    const assigned = [
                        row.receipt_template_id ? `إيصال: ${row.receipt_template_name || `#${row.receipt_template_id}`}` : null,
                        row.kot_template_id ? `مطبخ: ${row.kot_template_name || `#${row.kot_template_id}`}` : null,
                        row.report_template_id ? `تقرير: ${row.report_template_name || `#${row.report_template_id}`}` : null
                    ].filter(Boolean);
                    return assigned.length
                        ? <div className="printers-page__meta">{assigned.join(' • ')}</div>
                        : <span>{t('common.default')}</span>;
                }
            },
            {
                header: t('settings.printing.printers.table.status'),
                accessorKey: 'is_active',
                cell: (row: Printer) => (
                    <StatusBadge variant={(row.is_active ?? 1) === 1 ? 'success' : 'warning'} size="sm">
                        {(row.is_active ?? 1) === 1 ? t('common.enabled') : t('common.disabled')}
                    </StatusBadge>
                )
            },
            {
                header: t('common.actions'),
                accessorKey: 'id',
                cell: (row: Printer) => (
                    <div className="printers-page__actions">
                        <PermissionGate
                            perm={PERMISSIONS.PRINTER_TEST}
                            tooltip={t('errors.printers.manageDenied')}
                        >
                            <Button variant="secondary" size="sm" isLoading={testingServerPrinterId === row.id} onClick={() => handleServerTest(row)}>
                                اختبار
                            </Button>
                        </PermissionGate>
                        <PermissionGate
                            perm={PERMISSIONS.PRINTER_TEST}
                            tooltip={t('errors.printers.manageDenied')}
                        >
                            <Button
                                variant="secondary"
                                size="sm"
                                disabled={(row.is_active ?? 1) !== 1}
                                isLoading={testingFullPath === `printer-${row.id}`}
                                onClick={() => handlePrinterRouteTest(row)}
                            >
                                اختبار المسار
                            </Button>
                        </PermissionGate>
                        <PermissionGate
                            perm={PERMISSIONS.SET_MANAGE_PRINTERS}
                            tooltip={t('errors.printers.manageDenied')}
                        >
                            <Button variant="ghost" size="sm" onClick={() => openEdit(row)}>
                                {t('common.edit')}
                            </Button>
                        </PermissionGate>
                        {(row.is_active ?? 1) === 1 ? (
                            <PermissionGate
                                perm={PERMISSIONS.SET_MANAGE_PRINTERS}
                                tooltip={t('errors.printers.manageDenied')}
                            >
                                <Button variant="danger" size="sm" onClick={() => handleDisable(row)}>
                                    {t('common.disable')}
                                </Button>
                            </PermissionGate>
                        ) : (
                            <PermissionGate
                                perm={PERMISSIONS.SET_MANAGE_PRINTERS}
                                tooltip={t('errors.printers.manageDenied')}
                            >
                                <Button variant="secondary" size="sm" onClick={() => handleEnable(row)}>تفعيل</Button>
                            </PermissionGate>
                        )}
                    </div>
                )
            }
        ],
        [t, targetLabels, testingServerPrinterId, typeLabels]
    );

    return (
        <div className="printers-page">
            {confirmationDialog}
            <PageHeader
                title={t('settings.printing.printers.title')}
                subtitle={t('settings.printing.printers.subtitle')}
                backButton={<BackButton />}
                actions={(
                    <PermissionGate
                        perm={PERMISSIONS.SET_MANAGE_PRINTERS}
                        tooltip={t('errors.printers.manageDenied')}
                    >
                        <Button variant="primary" onClick={openCreate}>
                            {t('settings.printing.printers.actions.add')}
                        </Button>
                    </PermissionGate>
                )}
            />

            {error && <div className="printers-page__error">{error}</div>}

            {isElectron && (
                <Card className="printers-page__device-card">
                    <CardHeader>
                        <div className="printers-page__device-header">
                            <div>
                                <CardTitle>طابعات هذا الجهاز</CardTitle>
                                <p>اختر طابعة الإيصال والمطبخ مرة واحدة، وسيستخدمهما زر الطباعة في نقطة البيع تلقائياً.</p>
                            </div>
                            <Button variant="secondary" size="sm" onClick={loadSystemPrinters}>تحديث القائمة</Button>
                        </div>
                    </CardHeader>
                    <CardContent>
                        <div className="printers-page__device-meta">
                            <div>
                                <span>الجهاز</span>
                                <strong>{deviceInfo?.name || 'جارٍ التعرف على الجهاز...'}</strong>
                            </div>
                            <div>
                                <span>معرّف محطة العمل</span>
                                <strong dir="ltr">{deviceInfo?.deviceKey || '—'}</strong>
                            </div>
                            <div>
                                <span>خدمة مهام الطباعة</span>
                                <strong className={`printers-page__agent-status ${pollingStatus?.isPolling ? 'printers-page__agent-status--online' : ''}`}>
                                    {pollingStatus?.isPolling ? (pollingStatus.isBusy ? 'تطبع الآن' : 'متصلة وجاهزة') : 'غير متصلة'}
                                </strong>
                            </div>
                            <div>
                                <label htmlFor="printing-device-branch">الفرع</label>
                                <Select
                                    id="printing-device-branch"
                                    value={bindingBranchId ? String(bindingBranchId) : ''}
                                    onChange={(event) => setBindingBranchId(event.target.value ? Number(event.target.value) : null)}
                                >
                                    <option value="">كل الفروع</option>
                                    {branches.map(branch => <option key={branch.id} value={branch.id}>{branch.name}</option>)}
                                </Select>
                            </div>
                        </div>

                        <div className="printers-page__device-grid">
                            <section className="printers-page__device-printer">
                                <div className="printers-page__device-printer-title">
                                    <span aria-hidden="true">🧾</span>
                                    <div>
                                        <h3>طابعة إيصالات البيع</h3>
                                        <p>تُستخدم عند الضغط على طباعة في نقطة البيع.</p>
                                    </div>
                                </div>
                                <Select
                                    aria-label="طابعة إيصالات البيع (الاسم النظامي في ويندوز)"
                                    value={printerConfig.receiptPrinter || ''}
                                    onChange={(e) => {
                                        setPrinterConfig(prev => ({ ...prev, receiptPrinter: e.target.value || null }));
                                        clearPaperCheck('receipt');
                                    }}
                                >
                                    <option value="">بدون طابعة إيصالات</option>
                                    {systemPrinters.map(p => (
                                        <option key={p.name} value={p.name}>{systemPrinterLabel(p)}</option>
                                    ))}
                                </Select>
                                <div className="printers-page__device-controls">
                                    <Select
                                        aria-label="عرض ورق الإيصال (يصل فعلياً إلى محرك الطباعة الموحد)"
                                        value={devicePaperWidth}
                                        onChange={(e) => {
                                            const nextWidth = e.target.value as '58' | '80';
                                            setDevicePaperWidth(nextWidth);
                                            clearPaperCheck('receipt');
                                            setReceiptTemplateId(currentId => {
                                                if (!currentId) return null;
                                                const selected = templates.find(template => template.id === currentId);
                                                return selected && templateMatchesPaperWidth(selected, nextWidth) ? currentId : null;
                                            });
                                        }}
                                    >
                                        <option value="58">ورق 58 مم</option>
                                        <option value="80">ورق 80 مم</option>
                                    </Select>
                                    <Select
                                        aria-label="قالب إيصال البيع المخصص لهذه الطابعة"
                                        value={receiptTemplateId ? String(receiptTemplateId) : ''}
                                        onChange={(e) => setReceiptTemplateId(e.target.value ? Number(e.target.value) : null)}
                                    >
                                        <option value="">القالب الافتراضي للإيصالات</option>
                                        {templates.filter(template => template.type === 'RECEIPT' && templateMatchesPaperWidth(template, devicePaperWidth)).map(template => (
                                            <option key={template.id} value={template.id}>
                                                {template.name}{template.paper_width ? ` (${template.paper_width} مم)` : ''}
                                            </option>
                                        ))}
                                    </Select>
                                </div>
                                {printerConfig.receiptPrinter && (
                                    <div className="printers-page__device-actions">
                                        <Button
                                            variant="ghost"
                                            size="sm"
                                            isLoading={testingPrinter === printerConfig.receiptPrinter}
                                            onClick={() => handleTestPrint(printerConfig.receiptPrinter!, Number(devicePaperWidth))}
                                        >
                                            اختبار اتصال طابعة Windows
                                        </Button>
                                        <Button
                                            variant="secondary"
                                            size="sm"
                                            isLoading={testingFullPath === 'receipt'}
                                            onClick={() => handleFullPathTest('receipt', 'CASHIER', printerConfig.receiptPrinter, Number(devicePaperWidth))}
                                        >
                                            اختبار مسار DMS الكامل
                                        </Button>
                                        <Button
                                            variant="ghost"
                                            size="sm"
                                            isLoading={checkingPaper === 'receipt'}
                                            onClick={() => handlePaperCheck('receipt', printerConfig.receiptPrinter!, Number(devicePaperWidth) === 58 ? 58 : 80)}
                                        >
                                            فحص مقاس الورق في Windows
                                        </Button>
                                    </div>
                                )}
                                {renderPaperCheck('receipt')}
                                {renderStages('receipt')}
                            </section>

                            <section className="printers-page__device-printer">
                                <div className="printers-page__device-printer-title">
                                    <span aria-hidden="true">🍳</span>
                                    <div>
                                        <h3>طابعة تذاكر المطبخ</h3>
                                        <p>تستقبل تذكرة التحضير والملاحظات الخاصة بالأصناف.</p>
                                    </div>
                                </div>
                                <Select
                                    aria-label="طابعة تذاكر المطبخ (الاسم النظامي في ويندوز)"
                                    value={printerConfig.kitchenPrinter || ''}
                                    onChange={(e) => {
                                        setPrinterConfig(prev => ({ ...prev, kitchenPrinter: e.target.value || null }));
                                        clearPaperCheck('kitchen');
                                    }}
                                >
                                    <option value="">بدون طابعة مطبخ</option>
                                    {systemPrinters.map(p => (
                                        <option key={p.name} value={p.name}>{systemPrinterLabel(p)}</option>
                                    ))}
                                </Select>
                                <div className="printers-page__device-controls">
                                    <Select
                                        aria-label="عرض ورق تذكرة المطبخ (يصل فعلياً إلى محرك الطباعة الموحد)"
                                        value={kitchenPaperWidth}
                                        onChange={(e) => {
                                            const nextWidth = e.target.value as '58' | '80';
                                            setKitchenPaperWidth(nextWidth);
                                            clearPaperCheck('kitchen');
                                            setKitchenTemplateId(currentId => {
                                                if (!currentId) return null;
                                                const selected = templates.find(template => template.id === currentId);
                                                return selected && templateMatchesPaperWidth(selected, nextWidth) ? currentId : null;
                                            });
                                        }}
                                    >
                                        <option value="58">ورق 58 مم</option>
                                        <option value="80">ورق 80 مم</option>
                                    </Select>
                                    <Select
                                        aria-label="قالب تذكرة المطبخ المخصص لهذه الطابعة"
                                        value={kitchenTemplateId ? String(kitchenTemplateId) : ''}
                                        onChange={(e) => setKitchenTemplateId(e.target.value ? Number(e.target.value) : null)}
                                    >
                                        <option value="">القالب الافتراضي لتذاكر المطبخ</option>
                                        {templates.filter(template => template.type === 'KOT' && templateMatchesPaperWidth(template, kitchenPaperWidth)).map(template => (
                                            <option key={template.id} value={template.id}>
                                                {template.name}{template.paper_width ? ` (${template.paper_width} مم)` : ''}
                                            </option>
                                        ))}
                                    </Select>
                                </div>
                                {printerConfig.kitchenPrinter && (
                                    <div className="printers-page__device-actions">
                                        <Button
                                            variant="ghost"
                                            size="sm"
                                            isLoading={testingPrinter === printerConfig.kitchenPrinter}
                                            onClick={() => handleTestPrint(printerConfig.kitchenPrinter!, Number(kitchenPaperWidth))}
                                        >
                                            اختبار اتصال طابعة Windows
                                        </Button>
                                        <Button
                                            variant="secondary"
                                            size="sm"
                                            isLoading={testingFullPath === 'kitchen'}
                                            onClick={() => handleFullPathTest('kitchen', 'KITCHEN', printerConfig.kitchenPrinter, Number(kitchenPaperWidth))}
                                        >
                                            اختبار مسار DMS الكامل
                                        </Button>
                                        <Button
                                            variant="ghost"
                                            size="sm"
                                            isLoading={checkingPaper === 'kitchen'}
                                            onClick={() => handlePaperCheck('kitchen', printerConfig.kitchenPrinter!, Number(kitchenPaperWidth) === 58 ? 58 : 80)}
                                        >
                                            فحص مقاس الورق في Windows
                                        </Button>
                                    </div>
                                )}
                                {renderPaperCheck('kitchen')}
                                {renderStages('kitchen')}
                            </section>
                        </div>

                        <div className="printers-page__device-save">
                            <p>يمكنك اختيار «بدون طابعة» لفصل الطابعة الحالية عن هذا الجهاز.</p>
                            <Button onClick={handleSaveDeviceBinding} isLoading={isSavingBinding}>
                                حفظ وربط طابعات الجهاز
                            </Button>
                        </div>

                        <div className="printers-page__roll-guidance" style={{ marginTop: 12, padding: 12, border: '1px dashed var(--border-default)', borderRadius: 8, fontSize: 12, lineHeight: 1.8 }}>
                            <strong>تنبيه مقاس الرول (80/58 مم):</strong> اختيار العرض هنا يصل فعلياً إلى محرك الطباعة الموحد، لكنه لا يغيّر تعريف الورق داخل Windows تلقائياً.
                            إذا خرجت الطباعة بمقاس A4 رغم اختيار 80 مم، افتح <bdi dir="ltr">Control Panel → Devices and Printers</bdi> ثم كليك يمين على الطابعة ←
                            <bdi dir="ltr">Printing Preferences</bdi> واختر <bdi dir="ltr">80mm Receipt</bdi>، أو عرّف نموذج ورق مخصص
                            (<bdi dir="ltr">Print Server Properties → Forms → 80mm roll</bdi>) بالهوامش صفر، ثم اضغط «فحص مقاس الورق في Windows» للتأكد من أن التعريف يعرض المقاس الصحيح.
                            قبول المهمة في قائمة الانتظار لا يعني أن إعداد الرول صحيح فيزيائياً.
                        </div>

                        <div className="printers-page__detected">
                            <h3>الطابعات المكتشفة في ويندوز</h3>
                            <Table
                                data={systemPrinters}
                                emptyMessage="لم يعثر ويندوز على طابعات. ثبّت تعريف الطابعة ثم حدّث القائمة."
                                columns={[
                                    { header: 'اسم الطابعة النظامي', accessorKey: 'name', cell: (p: any) => <span dir="ltr">{p.name}</span> },
                                    { header: 'الاسم المعروض', accessorKey: 'displayName', cell: (p: any) => p.displayName || '—' },
                                    { header: 'الحالة', accessorKey: 'status', cell: (p: any) => p.status === 0 ? 'جاهزة' : 'تحتاج تحقق' },
                                    { header: 'الافتراضية', accessorKey: 'isDefault', cell: (p: any) => p.isDefault ? 'نعم' : 'لا' },
                                    { header: 'مقاس ورق التعريف', accessorKey: 'name', cell: (p: any) => renderSystemPrinterPaperCheck(p.name) },
                                    { header: 'اختبار اتصال Windows', accessorKey: 'name', cell: (p: any) => <Button variant="ghost" size="sm" isLoading={testingPrinter === p.name} onClick={() => handleTestPrint(p.name, 80)}>اختبار اتصال</Button> }
                                ]}
                            />
                        </div>
                    </CardContent>
                </Card>
            )}

            {isLoading && <div className="printers-page__loading">{t('settings.printing.printers.loading')}</div>}

            {/* Existing Layout for Network Printers */}
            <div className="printers-page__summary">
                <Card>
                    <CardHeader>
                        <CardTitle>{t('settings.printing.printers.summary.title')}</CardTitle>
                    </CardHeader>
                    <CardContent>
                        <div className="printers-page__summary-grid">
                            <div>
                                <div className="printers-page__summary-label">{t('settings.printing.printers.summary.enabled')}</div>
                                <div className="printers-page__summary-value">{summary.online}</div>
                            </div>
                            <div>
                                <div className="printers-page__summary-label">{t('settings.printing.printers.summary.kitchen')}</div>
                                <div className="printers-page__summary-value">{summary.kitchens}</div>
                            </div>
                            <div>
                                <div className="printers-page__summary-label">{t('common.total')}</div>
                                <div className="printers-page__summary-value">{printers.length}</div>
                            </div>
                        </div>
                    </CardContent>
                </Card>
            </div>

            <Card>
                <CardHeader>
                    <CardTitle>{t('settings.printing.printers.table.title')}</CardTitle>
                </CardHeader>
                <CardContent>
                    <Table
                        data={printers}
                        columns={columns}
                        isLoading={isLoading}
                        loadingMessage={t('settings.printing.printers.loading')}
                        emptyMessage={t('settings.printing.printers.empty')}
                    />
                </CardContent>
            </Card>

            <Modal
                isOpen={Boolean(routeTestPrinter)}
                onClose={() => setRouteTestPrinter(null)}
                title={`اختبار مسار الطابعة ${routeTestPrinter?.name || ''}`}
                subtitle="تُرسل ورقة اختبار عبر المسار الكامل: API ← المهمة ← الطابعة ← محطة الطباعة ← Windows."
                closeLabel={t('common.close')}
                footer={(
                    <div className="printers-page__modal-actions">
                        <Button variant="secondary" onClick={() => setRouteTestPrinter(null)}>{t('common.close')}</Button>
                        {routeTestPrinter && (
                            <Button isLoading={testingFullPath === `printer-${routeTestPrinter.id}`} onClick={() => handlePrinterRouteTest(routeTestPrinter)}>
                                إعادة الاختبار
                            </Button>
                        )}
                    </div>
                )}
            >
                {routeTestPrinter && (
                    testingFullPath === `printer-${routeTestPrinter.id}` && !fullPathResults[`printer-${routeTestPrinter.id}`]
                        ? <div>جارٍ تنفيذ الاختبار...</div>
                        : renderStages(`printer-${routeTestPrinter.id}`)
                )}
            </Modal>

            <Modal
                isOpen={isModalOpen}
                onClose={() => setIsModalOpen(false)}
                title={form.id ? t('settings.printing.printers.modal.editTitle') : t('settings.printing.printers.modal.addTitle')}
                closeLabel={t('common.close')}
                footer={(
                    <div className="printers-page__modal-actions">
                        <Button variant="secondary" onClick={() => setIsModalOpen(false)}>
                            {t('common.cancel')}
                        </Button>
                        <Button onClick={handleSave}>
                            {form.id ? t('common.saveChanges') : t('settings.printing.printers.actions.create')}
                        </Button>
                    </div>
                )}
            >
                <div className="printers-page__modal">
                    <Input
                        label={t('settings.printing.printers.form.name')}
                        value={form.name}
                        onChange={(event) => setForm(prev => ({ ...prev, name: event.target.value }))}
                    />
                    <Select
                        label={t('common.branch')}
                        value={form.branch_id ? String(form.branch_id) : ''}
                        onChange={(event) => setForm(prev => ({ ...prev, branch_id: event.target.value ? Number(event.target.value) : null }))}
                    >
                        <option value="">{t('common.allBranches')}</option>
                        {branches.map((branch) => (
                            <option key={branch.id} value={branch.id}>{branch.name}</option>
                        ))}
                    </Select>
                    <Select
                        label={t('settings.printing.printers.form.type')}
                        value={form.type}
                        onChange={(event) => setForm(prev => ({ ...prev, type: event.target.value }))}
                    >
                        {typeOptions.map((type) => (
                            <option key={type.value} value={type.value}>{type.label}</option>
                        ))}
                    </Select>
                    <Select
                        label={t('settings.printing.printers.form.target')}
                        value={form.target}
                        onChange={(event) => setForm(prev => ({ ...prev, target: event.target.value }))}
                    >
                        {targetOptions.map((target) => (
                            <option key={target.value} value={target.value}>{target.label}</option>
                        ))}
                    </Select>

                    {form.type === 'NETWORK' && (
                        <Select
                            label="عرض الورق (مم)"
                            value={String(form.paper_width ?? 80)}
                            onChange={(event) => applyPaperWidth(Number(event.target.value) === 58 ? 58 : 80)}
                        >
                            <option value="80">80 مم</option>
                            <option value="58">58 مم</option>
                        </Select>
                    )}

                    <div className="printers-page__usb-fields">
                        <div className="printers-page__switch-title">قوالب الطباعة الخاصة بهذه الطابعة</div>
                        <div className="printers-page__switch-subtitle">
                            القالب المختار هنا يُستخدم لهذه الطابعة عندما لا يحدد مسار الطباعة قالباً آخر.
                        </div>
                        <Select
                            label="قالب إيصال البيع"
                            value={form.receipt_template_id ? String(form.receipt_template_id) : ''}
                            onChange={(event) => setForm(prev => ({
                                ...prev,
                                receipt_template_id: event.target.value ? Number(event.target.value) : null
                            }))}
                        >
                            <option value="">القالب الافتراضي للإيصالات</option>
                            {templates.filter(template => template.type === 'RECEIPT' && templateMatchesPaperWidth(template, form.paper_width)).map(template => (
                                <option key={template.id} value={template.id}>
                                    {template.name}{template.paper_width ? ` (${template.paper_width} مم)` : ''}
                                </option>
                            ))}
                        </Select>
                        <Select
                            label="قالب تذكرة المطبخ"
                            value={form.kot_template_id ? String(form.kot_template_id) : ''}
                            onChange={(event) => setForm(prev => ({
                                ...prev,
                                kot_template_id: event.target.value ? Number(event.target.value) : null
                            }))}
                        >
                            <option value="">القالب الافتراضي لتذاكر المطبخ</option>
                            {templates.filter(template => template.type === 'KOT' && templateMatchesPaperWidth(template, form.paper_width)).map(template => (
                                <option key={template.id} value={template.id}>{template.name}</option>
                            ))}
                        </Select>
                        <Select
                            label="قالب تقرير الإغلاق Z"
                            value={form.report_template_id ? String(form.report_template_id) : ''}
                            onChange={(event) => setForm(prev => ({
                                ...prev,
                                report_template_id: event.target.value ? Number(event.target.value) : null
                            }))}
                        >
                            <option value="">القالب الافتراضي لتقارير الإغلاق</option>
                            {templates.filter(template => template.type === 'Z_REPORT' && templateMatchesPaperWidth(template, form.paper_width)).map(template => (
                                <option key={template.id} value={template.id}>{template.name}</option>
                            ))}
                        </Select>
                    </div>

                    {(form.type === 'USB' || form.type === 'WINDOWS') && (
                        <div className="printers-page__usb-fields">
                            {isElectron ? (
                                <Select
                                    label="اسم طابعة ويندوز (النظامي)"
                                    value={form.windows_printer_name || ''}
                                    onChange={(event) => setForm(prev => ({
                                        ...prev,
                                        windows_printer_name: event.target.value || '',
                                        name: prev.name || event.target.value || ''
                                    }))}
                                >
                                    <option value="">اختر طابعة ويندوز</option>
                                    {systemPrinters.map(p => (
                                        <option key={p.name} value={p.name}>{systemPrinterLabel(p)}</option>
                                    ))}
                                </Select>
                            ) : (
                                <Input
                                    label="اسم طابعة ويندوز"
                                    value={form.windows_printer_name || ''}
                                    onChange={(event) => setForm(prev => ({ ...prev, windows_printer_name: event.target.value }))}
                                    placeholder="مثال: POS-80"
                                />
                            )}
                            <Input
                                label="معرّف محطة العمل"
                                value={form.device_id || ''}
                                onChange={(event) => setForm(prev => ({ ...prev, device_id: event.target.value }))}
                                placeholder="مثال: CASHIER-PC-01"
                            />
                            {isElectron && !form.device_id && (
                                <Button variant="ghost" size="sm" onClick={async () => {
                                    const info = await PrinterService.getDeviceInfo();
                                    if (info?.deviceKey) {
                                        setForm(prev => ({ ...prev, device_id: info.deviceKey }));
                                    }
                                }}>
                                    تعبئة معرّف هذا الجهاز
                                </Button>
                            )}
                            <Select
                                label="عرض الورق (مم)"
                                value={String(form.paper_width ?? 80)}
                                onChange={(event) => {
                                    const paperWidth = Number(event.target.value) === 58 ? 58 : 80;
                                    applyPaperWidth(paperWidth);
                                }}
                            >
                                <option value="80">80 مم</option>
                                <option value="58">58 مم</option>
                            </Select>
                            <Input
                                label="عرض منطقة الطباعة الفعلي (مم)"
                                type="number"
                                min="30"
                                max={String(form.paper_width ?? 80)}
                                step="0.1"
                                value={String(form.printable_width_mm ?? (form.paper_width === 58 ? 48 : 72))}
                                onChange={(event) => setForm(prev => ({ ...prev, printable_width_mm: Number(event.target.value) }))}
                            />
                            <Input
                                label="الهامش العلوي (مم)"
                                type="number"
                                min="0"
                                max="10"
                                step="0.1"
                                value={String(form.margin_top_mm ?? 1)}
                                onChange={(event) => setForm(prev => ({ ...prev, margin_top_mm: Number(event.target.value) }))}
                            />
                            <Input
                                label="الهامش السفلي (مم)"
                                type="number"
                                min="0"
                                max="10"
                                step="0.1"
                                value={String(form.margin_bottom_mm ?? 1)}
                                onChange={(event) => setForm(prev => ({ ...prev, margin_bottom_mm: Number(event.target.value) }))}
                            />
                            <Input
                                label="مسافة القص بعد الإيصال (مم)"
                                type="number"
                                min="0"
                                max="20"
                                step="0.1"
                                value={String(form.cut_margin_mm ?? 4)}
                                onChange={(event) => setForm(prev => ({ ...prev, cut_margin_mm: Number(event.target.value) }))}
                            />
                            <Input
                                label="أقصى طول صفحة يدعمه التعريف (مم)"
                                type="number"
                                min="100"
                                max="3000"
                                step="1"
                                value={String(form.max_page_height_mm ?? 2000)}
                                onChange={(event) => setForm(prev => ({ ...prev, max_page_height_mm: Number(event.target.value) }))}
                            />
                            {!isElectron && (
                                <div className="printers-page__usb-notice">
                                    إعداد طابعات USB يحتاج تشغيل نسخة سطح المكتب.
                                </div>
                            )}
                        </div>
                    )}

                    {(form.type === 'NETWORK') && (
                        <>
                            <Input
                                label={t('settings.printing.printers.form.ipAddress')}
                                placeholder="192.168.1.10"
                                value={form.ip_address || ''}
                                onChange={(event) => setForm(prev => ({ ...prev, ip_address: event.target.value }))}
                            />
                            <Input
                                label={t('settings.printing.printers.form.port')}
                                type="number"
                                value={String(form.port ?? 9100)}
                                onChange={(event) => setForm(prev => ({ ...prev, port: Number(event.target.value) }))}
                            />
                        </>
                    )}

                    <div className="printers-page__switch">
                        <div>
                            <div className="printers-page__switch-title">{t('common.enabled')}</div>
                            <div className="printers-page__switch-subtitle">{t('settings.printing.printers.form.enabledHint')}</div>
                        </div>
                        <Switch
                            checked={(form.is_active ?? 1) === 1}
                            onCheckedChange={(checked) => setForm(prev => ({ ...prev, is_active: checked ? 1 : 0 }))}
                        />
                    </div>
                </div>
            </Modal>

            <PrinterSetupWizard
                isOpen={isWizardOpen}
                onClose={() => {
                    setIsWizardOpen(false);
                    setPrinterToEditInWizard(null);
                }}
                onSuccess={() => {
                    loadPrinters();
                }}
                printerToEdit={printerToEditInWizard}
                branches={branches}
                templates={templates}
                categories={categories}
                systemPrinters={systemPrinters}
                isElectron={isElectron}
            />
        </div>
    );
};

export default PrintersPage;
