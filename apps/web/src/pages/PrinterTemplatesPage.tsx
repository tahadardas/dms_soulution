import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
    Button, Card, CardContent, CardHeader, CardTitle, Column, Input, Modal,
    PageHeader, Select, StatusBadge, Switch, Table, useConfirmDialog, useToast
} from '@dms/ui';
import { BackButton } from '../components/BackButton';
import PermissionGate from '../components/PermissionGate';
import { useApi } from '../hooks/useApi';
import { PERMISSIONS } from '../lib/permissions';
import type { PrintJob, PrintTemplate } from '../types/printing';
import {
    buildPreviewDocument,
    buildRealisticSamplePayload,
    inferPreset,
    PaperWidth,
    PLACEHOLDER_GROUPS,
    presetsForType,
    RECEIPT_80_PRESET,
    TemplatePresetKey,
    TemplateType,
    toPrintTemplatePayload,
    validateTemplateMarkup
} from './printTemplatePayload';
import '../styles/PrinterTemplatesPage.css';

interface ReceiptProfile {
    restaurant_name: string;
    receipt_header: string;
    receipt_phone: string;
    receipt_address: string;
    receipt_footer: string;
}

interface PreviewResponse {
    html: string;
    paperWidth: PaperWidth;
    printableWidthMm: number;
}

interface TemplateTestResponse {
    jobId: string;
    status: string;
    printer: { id: number; name: string; type: string; paperWidth: PaperWidth; printableWidthMm: number };
}

const TYPE_LABELS: Record<TemplateType, string> = {
    RECEIPT: 'إيصال مبيعات',
    KOT: 'تذكرة مطبخ',
    Z_REPORT: 'تقرير إغلاق Z'
};

const DEFAULT_PROFILE: ReceiptProfile = {
    restaurant_name: 'DMS Restaurant', receipt_header: '', receipt_phone: '', receipt_address: '', receipt_footer: 'شكراً لزيارتكم'
};

const asFlag = (value: boolean | number | undefined, fallback: boolean): boolean => (
    value === undefined ? fallback : value === true || Number(value) === 1
);

const profileFromSettings = (settings: any): ReceiptProfile => ({
    restaurant_name: String(settings?.businessName ?? DEFAULT_PROFILE.restaurant_name),
    receipt_header: String(settings?.receiptHeader ?? ''),
    receipt_phone: String(settings?.receiptPhone ?? ''),
    receipt_address: String(settings?.receiptAddress ?? ''),
    receipt_footer: String(settings?.receiptFooter ?? DEFAULT_PROFILE.receipt_footer)
});

const newTemplate = (profile: ReceiptProfile): PrintTemplate => ({
    id: 0,
    name: 'إيصال حراري 80 مم',
    type: 'RECEIPT',
    content: RECEIPT_80_PRESET,
    paper_width: 80,
    ...profile,
    show_phone: 1,
    show_address: 1,
    show_zero_tax: 0,
    show_zero_service: 0,
    is_default: 0,
    is_active: 1
});

const PrinterTemplatesPage: React.FC = () => {
    const api = useApi();
    const toast = useToast();
    const { confirm, confirmationDialog } = useConfirmDialog();
    const [templates, setTemplates] = useState<PrintTemplate[]>([]);
    const [profileDefaults, setProfileDefaults] = useState<ReceiptProfile>(DEFAULT_PROFILE);
    const [loading, setLoading] = useState(true);
    const [loadError, setLoadError] = useState('');
    const [modalOpen, setModalOpen] = useState(false);
    const [form, setForm] = useState<PrintTemplate>(() => newTemplate(DEFAULT_PROFILE));
    const [preset, setPreset] = useState<TemplatePresetKey>('RECEIPT_80');
    const [paperWidth, setPaperWidth] = useState<PaperWidth>(80);
    const [advancedOpen, setAdvancedOpen] = useState(false);
    const [emptyOptionalFields, setEmptyOptionalFields] = useState(false);
    const [zoom, setZoom] = useState<1 | 1.35>(1);
    const [preview, setPreview] = useState<PreviewResponse | null>(null);
    const [previewLoading, setPreviewLoading] = useState(false);
    const [previewError, setPreviewError] = useState('');
    const [frameHeight, setFrameHeight] = useState(420);
    const [saving, setSaving] = useState(false);
    const [testPrinting, setTestPrinting] = useState(false);
    const [testResult, setTestResult] = useState<TemplateTestResponse | null>(null);
    const [testStatus, setTestStatus] = useState('');
    const textareaRef = useRef<HTMLTextAreaElement | null>(null);
    const iframeRef = useRef<HTMLIFrameElement | null>(null);

    const type = form.type as TemplateType;
    const validationErrors = useMemo(
        () => validateTemplateMarkup(form.content || '', type, paperWidth),
        [form.content, paperWidth, type]
    );
    const samplePayload = useMemo(
        () => buildRealisticSamplePayload(type, { emptyOptionalFields }),
        [emptyOptionalFields, type]
    );

    const requestBody = useMemo(() => ({
        type,
        content: form.content,
        restaurant_name: form.restaurant_name ?? null,
        receipt_header: form.receipt_header ?? null,
        receipt_phone: form.receipt_phone ?? null,
        receipt_address: form.receipt_address ?? null,
        receipt_footer: form.receipt_footer ?? null,
        paper_width: paperWidth,
        show_phone: form.show_phone ?? 1,
        show_address: form.show_address ?? 1,
        show_zero_tax: form.show_zero_tax ?? 0,
        show_zero_service: form.show_zero_service ?? 0,
        payload: samplePayload
    }), [form, paperWidth, samplePayload, type]);

    const loadTemplates = useCallback(async () => {
        setLoading(true);
        setLoadError('');
        try {
            const [templateData, settings] = await Promise.all([
                api<{ items: PrintTemplate[] }>('/printing/templates?includeInactive=true'),
                api<any>('/settings/printing')
            ]);
            setTemplates(templateData.items || []);
            setProfileDefaults(profileFromSettings(settings));
        } catch (error: any) {
            setLoadError(error?.message || 'تعذر تحميل قوالب الطباعة.');
        } finally {
            setLoading(false);
        }
    }, [api]);

    useEffect(() => { loadTemplates(); }, [loadTemplates]);

    useEffect(() => {
        if (!modalOpen || !form.content.trim() || validationErrors.length > 0) {
            setPreview(null);
            setPreviewError('');
            return;
        }
        let cancelled = false;
        const timer = window.setTimeout(async () => {
            setPreviewLoading(true);
            setPreviewError('');
            try {
                const result = await api<PreviewResponse>('/printing/templates/preview', {
                    method: 'POST', body: JSON.stringify(requestBody)
                });
                if (!cancelled) setPreview(result);
            } catch (error: any) {
                if (!cancelled) {
                    setPreview(null);
                    setPreviewError(error?.message || 'تعذر إنشاء المعاينة من الخادم.');
                }
            } finally {
                if (!cancelled) setPreviewLoading(false);
            }
        }, 280);
        return () => { cancelled = true; window.clearTimeout(timer); };
    }, [api, modalOpen, requestBody, validationErrors.length, form.content]);

    const openCreate = () => {
        const created = newTemplate(profileDefaults);
        setForm(created);
        setPreset('RECEIPT_80');
        setPaperWidth(80);
        setAdvancedOpen(false);
        setEmptyOptionalFields(false);
        setTestResult(null);
        setTestStatus('');
        setModalOpen(true);
    };

    const openEdit = (template: PrintTemplate) => {
        const width: PaperWidth = Number(template.paper_width) === 58 ? 58 : 80;
        setForm({
            ...template,
            restaurant_name: template.restaurant_name ?? profileDefaults.restaurant_name,
            receipt_header: template.receipt_header ?? profileDefaults.receipt_header,
            receipt_phone: template.receipt_phone ?? profileDefaults.receipt_phone,
            receipt_address: template.receipt_address ?? profileDefaults.receipt_address,
            receipt_footer: template.receipt_footer ?? profileDefaults.receipt_footer,
            paper_width: width,
            show_phone: template.show_phone ?? 1,
            show_address: template.show_address ?? 1,
            show_zero_tax: template.show_zero_tax ?? 0,
            show_zero_service: template.show_zero_service ?? 0
        });
        setPreset(inferPreset(template));
        setPaperWidth(width);
        setAdvancedOpen(false);
        setEmptyOptionalFields(false);
        setTestResult(null);
        setTestStatus('');
        setModalOpen(true);
    };

    const selectPreset = async (nextKey: TemplatePresetKey) => {
        if (nextKey === 'CUSTOM') {
            setPreset('CUSTOM');
            setAdvancedOpen(true);
            return;
        }
        const next = presetsForType(type).find(item => item.key === nextKey);
        if (!next?.content) return;
        if (form.content.trim() && form.content !== next.content && !await confirm({
            message: 'سيستبدل هذا الإجراء محتوى المحرر الحالي فقط. لن يتغير القالب المحفوظ قبل ضغط «حفظ التغييرات». هل تريد المتابعة؟',
            confirmLabel: 'استخدام القالب الجاهز', cancelLabel: 'إلغاء'
        })) return;
        const nextWidth = next.paperWidth ?? paperWidth;
        setPreset(next.key);
        setPaperWidth(nextWidth);
        setForm(current => ({
            ...current,
            content: next.content || current.content,
            paper_width: nextWidth,
            name: current.id ? current.name : next.label
        }));
    };

    const changeType = async (nextType: TemplateType) => {
        if (nextType === type) return;
        const nextPreset = presetsForType(nextType)[0];
        if (form.content.trim() && !await confirm({
            message: 'تغيير النوع سيحمّل قالباً جاهزاً للنوع الجديد داخل المحرر. هل تريد المتابعة؟',
            confirmLabel: 'تغيير النوع', cancelLabel: 'إلغاء'
        })) return;
        const width = nextPreset.paperWidth ?? paperWidth;
        setPaperWidth(width);
        setPreset(nextPreset.key);
        setForm(current => ({ ...current, type: nextType, content: nextPreset.content || '', paper_width: width, name: nextPreset.label }));
    };

    const changePaperWidth = async (nextWidth: PaperWidth) => {
        if (nextWidth === paperWidth) return;
        if (type === 'RECEIPT' && (preset === 'RECEIPT_58' || preset === 'RECEIPT_80')) {
            await selectPreset(nextWidth === 58 ? 'RECEIPT_58' : 'RECEIPT_80');
            return;
        }
        setPaperWidth(nextWidth);
        setForm(current => ({ ...current, paper_width: nextWidth }));
    };

    const insertPlaceholder = (fieldName: string) => {
        setAdvancedOpen(true);
        window.requestAnimationFrame(() => window.requestAnimationFrame(() => {
            const textarea = textareaRef.current;
            const placeholder = `{{${fieldName}}}`;
            const start = textarea?.selectionStart ?? form.content.length;
            const end = textarea?.selectionEnd ?? start;
            setForm(current => ({
                ...current,
                content: `${current.content.slice(0, start)}${placeholder}${current.content.slice(end)}`
            }));
            window.requestAnimationFrame(() => {
                textareaRef.current?.focus();
                textareaRef.current?.setSelectionRange(start + placeholder.length, start + placeholder.length);
            });
        }));
    };

    const toggleDefault = async (checked: boolean) => {
        if (checked && !asFlag(form.is_default, false)) {
            if (!await confirm({
                message: `سيصبح هذا القالب الافتراضي لـ «${TYPE_LABELS[type]}» بعرض ${paperWidth} مم فقط، ولن تُحذف القوالب الأخرى. هل تريد المتابعة؟`,
                confirmLabel: 'تعيين كافتراضي', cancelLabel: 'إلغاء'
            })) return;
        }
        setForm(current => ({ ...current, is_default: checked ? 1 : 0 }));
    };

    const handleSave = async () => {
        if (!form.name.trim()) return toast.error('اسم القالب مطلوب.');
        if (!form.content.trim()) return toast.error('محتوى القالب مطلوب.');
        if (validationErrors.length) return toast.error('عالج أخطاء القالب الظاهرة قبل الحفظ.');
        setSaving(true);
        try {
            const payload = toPrintTemplatePayload({ ...form, paper_width: paperWidth });
            if (form.id) {
                await api(`/printing/templates/${form.id}`, { method: 'PUT', body: JSON.stringify(payload) });
                toast.success('تم حفظ القالب دون تغيير القوالب الأخرى.');
            } else {
                await api('/printing/templates', { method: 'POST', body: JSON.stringify(payload) });
                toast.success('تم إنشاء القالب الجديد.');
            }
            setModalOpen(false);
            await loadTemplates();
        } catch (error: any) {
            toast.error(error?.message || 'تعذر حفظ القالب.');
        } finally {
            setSaving(false);
        }
    };

    const handleDisable = async (template: PrintTemplate) => {
        if (!await confirm({
            message: `سيتم تعطيل «${template.name}» مع الاحتفاظ به وبكل محتواه.`,
            confirmLabel: 'تعطيل', cancelLabel: 'إلغاء', destructive: true
        })) return;
        try {
            await api(`/printing/templates/${template.id}`, { method: 'DELETE' });
            toast.success('تم تعطيل القالب والاحتفاظ به.');
            await loadTemplates();
        } catch (error: any) { toast.error(error?.message || 'تعذر تعطيل القالب.'); }
    };

    const handleReactivate = async (template: PrintTemplate) => {
        try {
            await api(`/printing/templates/${template.id}`, {
                method: 'PUT', body: JSON.stringify(toPrintTemplatePayload({ ...template, is_active: 1 }))
            });
            toast.success('تمت إعادة تفعيل القالب.');
            await loadTemplates();
        } catch (error: any) { toast.error(error?.message || 'تعذر إعادة تفعيل القالب.'); }
    };

    const pollJob = async (initial: TemplateTestResponse): Promise<string> => {
        let status = initial.status;
        for (let attempt = 0; attempt < 20 && !['SUCCESS', 'FAILED', 'CANCELLED'].includes(status); attempt += 1) {
            await new Promise(resolve => window.setTimeout(resolve, 900));
            const job = await api<PrintJob>(`/printing/jobs/${initial.jobId}`);
            status = job?.status || status;
            setTestStatus(status);
        }
        return status;
    };

    const handleSystemTest = async () => {
        if (validationErrors.length) return toast.error('عالج أخطاء القالب قبل إرسال اختبار حقيقي.');
        setTestPrinting(true);
        setTestResult(null);
        setTestStatus('جاري التحقق من المسار والطابعة...');
        try {
            const device = await window.electronAPI?.getDeviceInfo?.();
            const result = await api<TemplateTestResponse>('/printing/templates/test-print', {
                method: 'POST',
                body: JSON.stringify({ ...requestBody, deviceKey: device?.deviceKey ?? null })
            });
            setTestResult(result);
            setTestStatus(result.status);
            const finalStatus = await pollJob(result);
            if (finalStatus === 'SUCCESS') {
                setTestStatus('ACCEPTED');
                const verificationKey = `dms.printing.verified.${result.printer.id}.${paperWidth}`;
                if (window.localStorage.getItem(verificationKey) !== 'yes') {
                    const printedFully = await confirm({
                        message: `قبل نظام ${result.printer.type === 'NETWORK' ? 'الطابعة الشبكية' : 'Windows/Electron'} مهمة الاختبار. هل خرج الإيصال كاملاً من الطابعة «${result.printer.name}»؟`,
                        confirmLabel: 'نعم، خرج كاملاً', cancelLabel: 'لا، يحتاج ضبطاً'
                    });
                    if (printedFully) window.localStorage.setItem(verificationKey, 'yes');
                    else setTestStatus('NEEDS_CHECK');
                }
            } else if (finalStatus === 'FAILED' || finalStatus === 'CANCELLED') {
                setTestStatus(finalStatus);
            } else {
                setTestStatus('PENDING');
            }
        } catch (error: any) {
            setTestStatus('ERROR');
            toast.error(error?.message || 'تعذر إرسال اختبار الطباعة عبر النظام.');
        } finally {
            setTestPrinting(false);
        }
    };

    const handleFrameLoad = () => {
        const frame = iframeRef.current;
        try {
            const height = frame?.contentDocument?.documentElement?.scrollHeight || frame?.contentDocument?.body?.scrollHeight || 420;
            setFrameHeight(Math.max(160, Math.min(height + 4, 5000)));
        } catch { setFrameHeight(900); }
    };

    const columns: Column<PrintTemplate>[] = useMemo(() => [
        {
            header: 'القالب', accessorKey: 'name', cell: (row: PrintTemplate) => (
                <div className="printer-templates-page__name"><strong>{row.name}</strong><span>{TYPE_LABELS[row.type as TemplateType] || row.type}</span></div>
            )
        },
        { header: 'عرض الرول', accessorKey: 'paper_width', cell: (row: PrintTemplate) => row.paper_width ? `${row.paper_width} مم` : 'تكيفي' },
        {
            header: 'الحالة', accessorKey: 'is_active', cell: (row: PrintTemplate) => (
                <StatusBadge variant={asFlag(row.is_active, true) ? 'success' : 'warning'} size="sm">
                    {asFlag(row.is_active, true) ? 'نشط' : 'معطل'}
                </StatusBadge>
            )
        },
        {
            header: 'افتراضي', accessorKey: 'is_default', cell: (row: PrintTemplate) => (
                asFlag(row.is_default, false) ? <StatusBadge variant="success" size="sm">افتراضي</StatusBadge> : '—'
            )
        },
        {
            header: 'الإجراءات', accessorKey: 'id', cell: (row: PrintTemplate) => (
                <div className="printer-templates-page__actions">
                    <Button variant="ghost" size="sm" onClick={() => openEdit(row)}>تعديل</Button>
                    {asFlag(row.is_active, true)
                        ? <Button variant="danger" size="sm" onClick={() => handleDisable(row)}>تعطيل</Button>
                        : <Button variant="secondary" size="sm" onClick={() => handleReactivate(row)}>إعادة التفعيل</Button>}
                </div>
            )
        }
    ], [templates]);

    const printableWidth = preview?.printableWidthMm ?? (paperWidth === 58 ? 48 : 72);
    const previewDocument = preview ? buildPreviewDocument(preview.html, printableWidth) : '';
    const statusText: Record<string, string> = {
        PENDING: 'تم إنشاء المهمة وهي بانتظار وكيل الطباعة.', LOCKED: 'استلم Electron المهمة ويجهزها.', PRINTING: 'تعالج الطابعة المهمة الآن.',
        ACCEPTED: 'قبل Windows/Electron المهمة. تحقق من الورقة الخارجة.', SUCCESS: 'قبل نظام الطباعة المهمة.',
        FAILED: 'فشلت مهمة الاختبار. راجع مهام الطباعة.', CANCELLED: 'أُلغيت مهمة الاختبار.',
        NEEDS_CHECK: 'قبل النظام المهمة لكن الإيصال لم يخرج كاملاً؛ راجع عرض الطابعة وهوامشها.', ERROR: 'لم يتم إنشاء مهمة الاختبار.'
    };

    return (
        <div className="printer-templates-page">
            {confirmationDialog}
            <PageHeader
                title="قوالب الطباعة الحرارية"
                subtitle="حرر الإيصال أو تذكرة المطبخ وشاهد نفس الناتج الذي سيرسله الخادم للطابعة."
                backButton={<BackButton />}
                actions={<PermissionGate perm={PERMISSIONS.SET_MANAGE_PRINTERS}><Button onClick={openCreate}>إضافة قالب</Button></PermissionGate>}
            />
            {loadError && <div className="printer-templates-page__error" role="alert">{loadError}</div>}
            <div className="printer-templates-page__summary">
                <Card><CardContent><strong>{templates.length}</strong><span>كل القوالب</span></CardContent></Card>
                <Card><CardContent><strong>{templates.filter(item => asFlag(item.is_active, true)).length}</strong><span>قالب نشط</span></CardContent></Card>
                <Card><CardContent><strong>{templates.filter(item => asFlag(item.is_default, false)).length}</strong><span>اختيار افتراضي</span></CardContent></Card>
            </div>
            <Card>
                <CardHeader><CardTitle>القوالب المحفوظة</CardTitle></CardHeader>
                <CardContent><Table data={templates} columns={columns} isLoading={loading} loadingMessage="جارٍ التحميل..." emptyMessage="لا توجد قوالب." /></CardContent>
            </Card>

            <Modal
                isOpen={modalOpen}
                onClose={() => setModalOpen(false)}
                title={form.id ? `تعديل: ${form.name}` : 'إنشاء قالب طباعة'}
                subtitle="لا يُحفظ أي تغيير قبل ضغط زر الحفظ. القوالب الأخرى تبقى كما هي."
                size="xl"
                closeLabel="إغلاق"
                footer={<div className="printer-templates-page__modal-actions"><Button variant="secondary" onClick={() => setModalOpen(false)}>إلغاء</Button><Button onClick={handleSave} disabled={saving || validationErrors.length > 0}>{saving ? 'جارٍ الحفظ...' : 'حفظ التغييرات'}</Button></div>}
            >
                <div className="printer-template-designer">
                    <div className="printer-template-designer__editor">
                        <section className="printer-template-designer__section printer-template-designer__identity">
                            <Input label="اسم القالب" value={form.name} onChange={event => setForm(current => ({ ...current, name: event.target.value }))} />
                            <Select label="نوع المستند" value={type} disabled={Boolean(form.id)} onChange={event => void changeType(event.target.value as TemplateType)}>
                                {Object.entries(TYPE_LABELS).map(([value, label]) => <option value={value} key={value}>{label}</option>)}
                            </Select>
                            <Select label="التصميم الجاهز" value={preset} onChange={event => void selectPreset(event.target.value as TemplatePresetKey)}>
                                {presetsForType(type).map(item => <option value={item.key} key={item.key}>{item.label}</option>)}
                            </Select>
                        </section>

                        {type === 'RECEIPT' && <section className="printer-template-designer__section">
                            <div className="printer-template-designer__section-title"><h3>بيانات الإيصال</h3><p>يُطبع الهاتف والعنوان عند وجود قيمة وعند تفعيل الخيار.</p></div>
                            <div className="printer-template-designer__fields">
                                <Input label="اسم المطعم" value={form.restaurant_name ?? ''} onChange={event => setForm(current => ({ ...current, restaurant_name: event.target.value }))} />
                                <Input label="الهاتف" value={form.receipt_phone ?? ''} onChange={event => setForm(current => ({ ...current, receipt_phone: event.target.value }))} />
                                <Input label="عبارة أعلى الإيصال" value={form.receipt_header ?? ''} onChange={event => setForm(current => ({ ...current, receipt_header: event.target.value }))} />
                                <Input label="العنوان" value={form.receipt_address ?? ''} onChange={event => setForm(current => ({ ...current, receipt_address: event.target.value }))} />
                                <Input label="نص الشكر" value={form.receipt_footer ?? ''} onChange={event => setForm(current => ({ ...current, receipt_footer: event.target.value }))} />
                            </div>
                            <div className="printer-template-designer__switches">
                                <label><Switch checked={asFlag(form.show_phone, true)} onCheckedChange={checked => setForm(current => ({ ...current, show_phone: checked ? 1 : 0 }))} /><span>إظهار الهاتف عند وجوده</span></label>
                                <label><Switch checked={asFlag(form.show_address, true)} onCheckedChange={checked => setForm(current => ({ ...current, show_address: checked ? 1 : 0 }))} /><span>إظهار العنوان عند وجوده</span></label>
                                <label><Switch checked={asFlag(form.show_zero_tax, false)} onCheckedChange={checked => setForm(current => ({ ...current, show_zero_tax: checked ? 1 : 0 }))} /><span>إظهار الضريبة عندما تساوي صفراً</span></label>
                                <label><Switch checked={asFlag(form.show_zero_service, false)} onCheckedChange={checked => setForm(current => ({ ...current, show_zero_service: checked ? 1 : 0 }))} /><span>إظهار الخدمة عندما تساوي صفراً</span></label>
                            </div>
                        </section>}

                        <section className="printer-template-designer__section">
                            <div className="printer-template-designer__section-title"><h3>الحقول الجاهزة</h3><p>اضغط الحقل لإدراجه عند موضع المؤشر. الحقول الباهتة لا تتوفر لهذا النوع.</p></div>
                            <div className="printer-template-designer__placeholder-groups">
                                {PLACEHOLDER_GROUPS.map(group => <div className="printer-template-designer__placeholder-group" key={group.id}>
                                    <h4>{group.label}</h4>
                                    <div>{group.fields.map(item => {
                                        const available = item.types.includes(type);
                                        return <button type="button" key={item.key} disabled={!available} title={available ? `{{${item.key}}}` : 'غير متوفر لهذا النوع'} onClick={() => insertPlaceholder(item.key)}>{item.label}</button>;
                                    })}</div>
                                </div>)}
                            </div>
                        </section>

                        <section className="printer-template-designer__section printer-template-designer__advanced">
                            <button type="button" className="printer-template-designer__advanced-toggle" aria-expanded={advancedOpen} onClick={() => setAdvancedOpen(open => !open)}>
                                <span><strong>Advanced — تعديل HTML</strong><small>للمستخدم المتقدم فقط؛ لا تحتاجه لتعديل البيانات الأساسية.</small></span><span>{advancedOpen ? '−' : '+'}</span>
                            </button>
                            <div hidden={!advancedOpen}>
                                <textarea ref={textareaRef} className="dms-input printer-template-designer__textarea" dir="ltr" value={form.content} onChange={event => { setForm(current => ({ ...current, content: event.target.value })); setPreset('CUSTOM'); }} spellCheck={false} />
                            </div>
                        </section>

                        {validationErrors.length > 0 && <div className="printer-template-designer__errors" role="alert"><strong>لا يمكن حفظ القالب قبل معالجة الآتي:</strong>{validationErrors.map(error => <div key={error}>{error}</div>)}</div>}

                        <section className="printer-template-designer__section printer-template-designer__save-options">
                            <label><Switch checked={asFlag(form.is_default, false)} onCheckedChange={checked => void toggleDefault(checked)} /><span><strong>القالب الافتراضي</strong><small>لهذا النوع وعرض {paperWidth} مم فقط.</small></span></label>
                            <label><Switch checked={asFlag(form.is_active, true)} onCheckedChange={checked => setForm(current => ({ ...current, is_active: checked ? 1 : 0 }))} /><span><strong>القالب نشط</strong><small>يمكن اختياره في مسارات الطباعة.</small></span></label>
                        </section>
                    </div>

                    <aside className="printer-template-designer__preview-panel">
                        <div className="printer-template-designer__preview-toolbar">
                            <div><strong>Browser Preview</strong><span>معاينة من renderer الخادم، وليست مهمة طباعة.</span></div>
                            <div className="printer-template-designer__toolbar-buttons">
                                <Button size="sm" variant={paperWidth === 58 ? 'primary' : 'ghost'} onClick={() => void changePaperWidth(58)}>58 مم</Button>
                                <Button size="sm" variant={paperWidth === 80 ? 'primary' : 'ghost'} onClick={() => void changePaperWidth(80)}>80 مم</Button>
                                <Button size="sm" variant={zoom === 1 ? 'secondary' : 'ghost'} onClick={() => setZoom(1)}>100%</Button>
                                <Button size="sm" variant={zoom === 1.35 ? 'secondary' : 'ghost'} onClick={() => setZoom(1.35)}>تكبير</Button>
                            </div>
                        </div>
                        <div className="printer-template-designer__geometry"><span>عرض الرول: <bdi dir="ltr">{paperWidth} mm</bdi></span><span>منطقة الطباعة: <bdi dir="ltr">{printableWidth} mm</bdi></span><small>التكبير يؤثر في المعاينة على الشاشة فقط ولا يغيّر الورقة المرسلة للطابعة.</small></div>
                        <label className="printer-template-designer__empty-test"><input type="checkbox" checked={emptyOptionalFields} onChange={event => setEmptyOptionalFields(event.target.checked)} />اختبار الحقول الاختيارية الفارغة</label>
                        <div className="printer-template-designer__preview-scroll">
                            {previewLoading && <div className="printer-template-designer__preview-message">يبني الخادم المعاينة...</div>}
                            {previewError && <div className="printer-template-designer__preview-message is-error">{previewError}</div>}
                            {!previewLoading && !previewError && validationErrors.length > 0 && <div className="printer-template-designer__preview-message is-error">المعاينة متوقفة حتى تصحيح أخطاء القالب.</div>}
                            {preview && !previewLoading && <div className="printer-template-designer__zoom-space" style={{ width: `calc(${paperWidth}mm * ${zoom})`, minHeight: frameHeight * zoom }}>
                                <div className="printer-template-designer__roll" style={{ width: `${paperWidth}mm`, paddingInline: `${(paperWidth - printableWidth) / 2}mm`, transform: `scale(${zoom})` }}>
                                    <iframe ref={iframeRef} title="معاينة القالب الحراري" sandbox="allow-same-origin" srcDoc={previewDocument} onLoad={handleFrameLoad} style={{ width: `${printableWidth}mm`, height: frameHeight }} />
                                </div>
                            </div>}
                        </div>
                        <div className="printer-template-designer__real-test">
                            <div><strong>اختبار حقيقي عبر نظام DMS</strong><p>يمر عبر API ثم print_jobs ثم المسار ثم Electron/Windows أو الطابعة الشبكية.</p></div>
                            <Button variant="secondary" onClick={handleSystemTest} disabled={testPrinting || validationErrors.length > 0}>{testPrinting ? 'متابعة حالة المهمة...' : 'طباعة معاينة عبر النظام'}</Button>
                            {(testResult || testStatus) && <div className="printer-template-designer__job-status" role="status">
                                <strong>{statusText[testStatus] || testStatus}</strong>
                                {testResult && <span>الطابعة: {testResult.printer.name} — {testResult.printer.type} — {testResult.printer.paperWidth} مم</span>}
                                {testResult && <span>رقم المهمة: <bdi dir="ltr">{testResult.jobId}</bdi></span>}
                                <Link to="/printers/jobs">فتح مهام الطباعة</Link>
                            </div>}
                        </div>
                    </aside>
                </div>
            </Modal>
        </div>
    );
};

export default PrinterTemplatesPage;
