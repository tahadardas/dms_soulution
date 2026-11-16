import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Button, Input, Select, useToast } from '@dms/ui';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { useApi } from '../../hooks/useApi';
import { SettingSection, SettingRow } from './SettingCommon';

interface PrintingSettingsProps {
    settings: any;
    setSettings: React.Dispatch<React.SetStateAction<any>>;
}

interface PrinterRecord {
    id: number;
    name: string;
    target: string;
    type: string;
    device_id?: string | null;
    branch_id?: number | null;
    branch_name?: string | null;
    paper_width?: number | null;
    is_active?: number | boolean;
}

interface CategoryRecord {
    id: number;
    name: string;
    is_active?: number | boolean;
}

interface PrinterRouteRecord {
    id: number;
    scope_type: string;
    scope_value?: string | null;
    job_type: string;
    branch_id?: number | null;
    printer_id: number;
    is_active?: number | boolean;
}

const isActive = (record: { is_active?: number | boolean }) => Number(record.is_active ?? 1) === 1;

export const PrintingSettings: React.FC<PrintingSettingsProps> = ({ settings, setSettings }) => {
    const { t } = useTranslation();
    const navigate = useNavigate();
    const api = useApi();
    const toast = useToast();
    const [printers, setPrinters] = useState<PrinterRecord[]>([]);
    const [categories, setCategories] = useState<CategoryRecord[]>([]);
    const [routes, setRoutes] = useState<PrinterRouteRecord[]>([]);
    const [workstations, setWorkstations] = useState<Array<{ device_key: string; name: string; is_online?: number }>>([]);
    const [thisDeviceKey, setThisDeviceKey] = useState('');
    const [isLoadingAssets, setIsLoadingAssets] = useState(true);
    const [assetError, setAssetError] = useState('');
    const [savingCategoryId, setSavingCategoryId] = useState<number | null>(null);

    const updatePrinting = (updates: any) => {
        setSettings((prev: any) => ({
            ...prev,
            printing: { ...prev.printing, ...updates }
        }));
    };

    const loadAssets = useCallback(async () => {
        setIsLoadingAssets(true);
        setAssetError('');
        const [printersResult, categoriesResult, routesResult, workstationsResult] = await Promise.allSettled([
            api<{ items: PrinterRecord[] }>('/printing/printers'),
            api<{ items: CategoryRecord[] }>('/inventory/categories'),
            api<{ items: PrinterRouteRecord[] }>('/printing/routes'),
            api<{ items: Array<{ device_key: string; name: string; is_online?: number }> }>('/printing/workstations')
        ]);
        if (workstationsResult.status === 'fulfilled') {
            setWorkstations(workstationsResult.value.items || []);
        }

        if (printersResult.status === 'fulfilled') {
            setPrinters(printersResult.value.items || []);
        } else {
            setPrinters([]);
            setAssetError(printersResult.reason?.message || 'تعذر تحميل قائمة الطابعات.');
        }
        if (categoriesResult.status === 'fulfilled') {
            setCategories(categoriesResult.value.items || []);
        }
        if (routesResult.status === 'fulfilled') {
            setRoutes(routesResult.value.items || []);
        }
        setIsLoadingAssets(false);
    }, [api]);

    useEffect(() => {
        void loadAssets();
    }, [loadAssets]);

    useEffect(() => {
        // When this screen runs on the main computer, offer "this device" explicitly.
        window.electronAPI?.getDeviceInfo?.()
            .then((info: { deviceKey?: string }) => setThisDeviceKey(String(info?.deviceKey || '')))
            .catch(() => undefined);
    }, []);

    const centralDeviceOptions = useMemo(() => {
        const options = new Map<string, string>();
        workstations.forEach(item => {
            options.set(item.device_key, `${item.name}${Number(item.is_online) ? ' — متصل' : ' — غير متصل'}`);
        });
        printers.forEach(printer => {
            const key = String((printer as any).device_id || '');
            if (key && !options.has(key)) options.set(key, key);
        });
        if (thisDeviceKey && !options.has(thisDeviceKey)) options.set(thisDeviceKey, 'هذا الجهاز');
        const current = String(settings.printing.centralPrintDeviceKey || '');
        if (current && !options.has(current)) options.set(current, current);
        return Array.from(options.entries());
    }, [workstations, printers, thisDeviceKey, settings.printing.centralPrintDeviceKey]);

    const receiptPrinters = useMemo(
        () => printers.filter(printer => isActive(printer) && String(printer.target).toUpperCase() === 'CASHIER'),
        [printers]
    );
    const handoverPrinters = useMemo(
        () => printers.filter(printer => isActive(printer) && String(printer.target).toUpperCase() === 'HANDOVER'),
        [printers]
    );
    const departmentPrinters = useMemo(
        () => printers.filter(printer => {
            if (!isActive(printer)) return false;
            const target = String(printer.target).toUpperCase();
            return target === 'KITCHEN' || target === 'BAR';
        }),
        [printers]
    );
    const departmentCategories = useMemo(
        () => categories.filter(category => isActive(category)),
        [categories]
    );

    const selectedReceiptPrinterIds = Array.isArray(settings.printing.receiptPrinterIds)
        ? settings.printing.receiptPrinterIds.map((id: unknown) => Number(id)).filter((id: number) => Number.isInteger(id) && id > 0)
        : [];
    const selectedHandoverPrinterIds = Array.isArray(settings.printing.handoverPrinterIds)
        ? settings.printing.handoverPrinterIds.map((id: unknown) => Number(id)).filter((id: number) => Number.isInteger(id) && id > 0)
        : [];

    const globalCategoryRoutes = useMemo(() => {
        const map = new Map<number, PrinterRouteRecord>();
        for (const route of routes) {
            if (
                String(route.job_type).toUpperCase() === 'KOT'
                && String(route.scope_type).toUpperCase() === 'CATEGORY'
                && (route.branch_id === null || route.branch_id === undefined)
                && isActive(route)
            ) {
                map.set(Number(route.scope_value), route);
            }
        }
        return map;
    }, [routes]);

    const toggleReceiptPrinter = (printerId: number, checked: boolean) => {
        const next = checked
            ? [...selectedReceiptPrinterIds.filter((id: number) => id !== printerId), printerId]
            : selectedReceiptPrinterIds.filter((id: number) => id !== printerId);
        updatePrinting({ receiptPrinterIds: next });
    };

    const toggleHandoverPrinter = (printerId: number, checked: boolean) => {
        const next = checked
            ? [...selectedHandoverPrinterIds.filter((id: number) => id !== printerId), printerId]
            : selectedHandoverPrinterIds.filter((id: number) => id !== printerId);
        updatePrinting({ handoverPrinterIds: next });
    };

    const assignCategoryPrinter = async (categoryId: number, rawPrinterId: string) => {
        const printerId = Number(rawPrinterId);
        const existing = globalCategoryRoutes.get(categoryId);
        setSavingCategoryId(categoryId);
        try {
            if (!printerId) {
                if (existing) {
                    await api(`/printing/routes/${existing.id}`, {
                        method: 'PUT',
                        body: JSON.stringify({ is_active: false })
                    });
                }
            } else if (existing) {
                await api(`/printing/routes/${existing.id}`, {
                    method: 'PUT',
                    body: JSON.stringify({ printer_id: printerId, is_active: true })
                });
            } else {
                await api('/printing/routes', {
                    method: 'POST',
                    body: JSON.stringify({
                        scope_type: 'CATEGORY',
                        scope_value: String(categoryId),
                        job_type: 'KOT',
                        branch_id: null,
                        printer_id: printerId,
                        is_active: true
                    })
                });
            }
            const refreshed = await api<{ items: PrinterRouteRecord[] }>('/printing/routes');
            setRoutes(refreshed.items || []);
            toast.success('تم تحديث طابعة القسم.');
        } catch (error: any) {
            toast.error(error?.message || 'تعذر تحديث طابعة القسم.');
        } finally {
            setSavingCategoryId(null);
        }
    };

    const printerLabel = (printer: PrinterRecord) => {
        const type = String(printer.type).toUpperCase();
        const parts = [type === 'NETWORK' ? 'شبكة' : type === 'USB' ? 'USB' : 'محلي'];
        if (type !== 'NETWORK' && printer.device_id) parts.push(`محطة: ${printer.device_id}`);
        if (printer.branch_name) parts.push(printer.branch_name);
        parts.push(`${Number(printer.paper_width) === 58 ? 58 : 80} مم`);
        return parts.join(' — ');
    };

    return (
        <div className="space-y-6">
            <SettingSection
                title={t('settings.sections.printingShortcuts')}
                description="إدارة الطابعات ومسارات التوجيه والقوالب العربية ومتابعة المهام من مكان واحد."
            >
                <div className="settings-shortcuts">
                    <Button variant="secondary" onClick={() => navigate('/printers')}>{t('settings.shortcuts.printers')}</Button>
                    <Button variant="secondary" onClick={() => navigate('/printers/routes')}>{t('settings.shortcuts.routes')}</Button>
                    <Button variant="secondary" onClick={() => navigate('/printers/templates')}>{t('settings.shortcuts.templates')}</Button>
                    <Button variant="secondary" onClick={() => navigate('/printers/jobs')}>{t('settings.shortcuts.jobs')}</Button>
                </div>
            </SettingSection>

            <SettingSection
                title="طابعات الإيصال والأقسام والاستلام"
                description="اختر طابعات إيصال الزبون، وحدد طابعة كل قسم، وحدد طابعة الاستلام. الترتيب عند الطلب: إيصال الزبون، ثم تذاكر الأقسام، ثم نسخة كاملة لطابعة الاستلام."
            >
                {assetError && <div className="settings-error mb-4">{assetError}</div>}
                {isLoadingAssets ? (
                    <div className="settings-loading">جارٍ تحميل الطابعات والتصنيفات...</div>
                ) : (
                    <div className="printing-roles">
                        <div className="printing-roles__block">
                            <div className="printing-roles__heading">
                                <div>
                                    <strong>طابعة إيصال الزبون</strong>
                                    <small>يمكن اختيار أكثر من طابعة لطباعة نسخ إضافية. إن لم تحدد شيئاً يعتمد النظام على مسار الطباعة الحالي.</small>
                                </div>
                                <span className="printing-roles__count">{selectedReceiptPrinterIds.length} محددة</span>
                            </div>
                            {receiptPrinters.length === 0 ? (
                                <p className="printing-roles__empty">لا توجد طابعات كاشير مفعّلة. أضف طابعة من شاشة الطابعات وحدد هدفها «كاشير».</p>
                            ) : (
                                <div className="printing-roles__grid">
                                    {receiptPrinters.map(printer => {
                                        const checked = selectedReceiptPrinterIds.includes(Number(printer.id));
                                        return (
                                            <label key={printer.id} className={`printing-roles__option ${checked ? 'is-selected' : ''}`}>
                                                <input
                                                    type="checkbox"
                                                    checked={checked}
                                                    onChange={(event) => toggleReceiptPrinter(Number(printer.id), event.target.checked)}
                                                />
                                                <span>
                                                    <strong>{printer.name}</strong>
                                                    <small>{printerLabel(printer)}</small>
                                                </span>
                                            </label>
                                        );
                                    })}
                                </div>
                            )}
                            <p className="printing-roles__hint">لا تنسَ الضغط على «حفظ التغييرات» لاعتماد اختيار طابعات الإيصال.</p>
                        </div>

                        <div className="printing-roles__block">
                            <div className="printing-roles__heading">
                                <div>
                                    <strong>طابعة كل قسم</strong>
                                    <small>يُحفظ فور التغيير. الأصناف التابعة للقسم تُطبع على طابقته وحدها، ويمكن تقسيم الطلب بين أكثر من قسم.</small>
                                </div>
                            </div>
                            {departmentCategories.length === 0 || departmentPrinters.length === 0 ? (
                                <p className="printing-roles__empty">
                                    {departmentPrinters.length === 0
                                        ? 'لا توجد طابعات أقسام مفعّلة. أضف طابعة بهدف «مطبخ» أو «بار» أولاً.'
                                        : 'لا توجد أقسام نشطة. أضف الأقسام من شاشة «الأقسام».'}
                                </p>
                            ) : (
                                <div className="printing-roles__departments">
                                    {departmentCategories.map(category => {
                                        const current = globalCategoryRoutes.get(Number(category.id));
                                        return (
                                            <div key={category.id} className="printing-roles__department">
                                                <span>{category.name}</span>
                                                <Select
                                                    value={current ? String(current.printer_id) : ''}
                                                    disabled={savingCategoryId === Number(category.id)}
                                                    onChange={(event) => void assignCategoryPrinter(Number(category.id), event.target.value)}
                                                >
                                                    <option value="">بدون تخصيص (المسار الافتراضي)</option>
                                                    {departmentPrinters.map(printer => (
                                                        <option key={printer.id} value={printer.id}>{printer.name} — {printerLabel(printer)}</option>
                                                    ))}
                                                </Select>
                                            </div>
                                        );
                                    })}
                                </div>
                            )}
                            <p className="printing-roles__hint">المسارات الخاصة بالفرع أو المحطة في شاشة المسارات تبقى لها الأولوية على هذا التخصيص العام.</p>
                            <div style={{ marginTop: 10 }}>
                                <Button size="sm" variant="secondary" onClick={() => navigate('/settings/departments')}>
                                    إدارة الأقسام والأصناف
                                </Button>
                            </div>
                        </div>

                        <div className="printing-roles__block">
                            <div className="printing-roles__heading">
                                <div>
                                    <strong>طابعة الاستلام والتسليم</strong>
                                    <small>تُطبع نسخة كاملة بكل أصناف الطلب لكل طابعة استلام محددة، بعد إيصال الزبون وتذاكر الأقسام، ليؤكدها موظف التسليم قبل تسليم الطلب للزبون.</small>
                                </div>
                                <span className="printing-roles__count">{selectedHandoverPrinterIds.length} محددة</span>
                            </div>
                            {handoverPrinters.length === 0 ? (
                                <p className="printing-roles__empty">لا توجد طابعات استلام مفعّلة. أضف طابعة من شاشة الطابعات وحدد هدفها «الاستلام والتسليم».</p>
                            ) : (
                                <div className="printing-roles__grid">
                                    {handoverPrinters.map(printer => {
                                        const checked = selectedHandoverPrinterIds.includes(Number(printer.id));
                                        return (
                                            <label key={printer.id} className={`printing-roles__option ${checked ? 'is-selected' : ''}`}>
                                                <input
                                                    type="checkbox"
                                                    checked={checked}
                                                    onChange={(event) => toggleHandoverPrinter(Number(printer.id), event.target.checked)}
                                                />
                                                <span>
                                                    <strong>{printer.name}</strong>
                                                    <small>{printerLabel(printer)}</small>
                                                </span>
                                            </label>
                                        );
                                    })}
                                </div>
                            )}
                            <p className="printing-roles__hint">لا تنسَ الضغط على «حفظ التغييرات» لاعتماد اختيار طابعة الاستلام.</p>
                        </div>

                        <div className="printing-roles__block">
                            <div className="printing-roles__heading">
                                <div>
                                    <strong>جهاز الطباعة المركزي</strong>
                                    <small>عند تحديده، تُنفَّذ كل أوامر الطباعة (طابعات USB/Windows) على هذا الجهاز فقط، مهما كان الجهاز الذي أرسل الطلب. طابعات الشبكة (IP) يرسل إليها الخادم مباشرة ولا تتأثر.</small>
                                </div>
                            </div>
                            <select
                                className="input"
                                style={{ width: '100%', padding: 8 }}
                                value={String(settings.printing.centralPrintDeviceKey || '')}
                                onChange={(event) => updatePrinting({ centralPrintDeviceKey: event.target.value })}
                            >
                                <option value="">كل جهاز يطبع على الطابعات المعرّفة عليه (الوضع الحالي)</option>
                                {centralDeviceOptions.map(([deviceKey, label]) => (
                                    <option key={deviceKey} value={deviceKey}>
                                        {label}{deviceKey === thisDeviceKey ? ' (هذا الجهاز)' : ''}
                                    </option>
                                ))}
                            </select>
                            <p className="printing-roles__hint">اختر الجهاز الرئيسي (الذي عُرّفت عليه طابعات Windows/USB). يجب أن تكون كل الطابعات مثبّتة ومرئية على هذا الجهاز، وأن يكون برنامج الكاشير مفتوحًا عليه. لا تنسَ «حفظ التغييرات».</p>
                        </div>
                    </div>
                )}
            </SettingSection>

            <SettingSection
                title={t('settings.sections.printingAuto')}
                description={t('settings.descriptions.printingAuto')}
            >
                <SettingRow label={t('settings.fields.receiptAfterSale', 'الإيصال بعد البيع')}>
                    <Select value={settings.printing.receiptAfterSale || (settings.printing.autoPrintReceipt ? 'AUTO' : 'ASK')} onChange={(event) => updatePrinting({ receiptAfterSale: event.target.value, autoPrintReceipt: event.target.value === 'AUTO' })}>
                        <option value="NONE">{t('settings.printModes.none', 'لا تطبع')}</option>
                        <option value="ASK">{t('settings.printModes.ask', 'اسألني')}</option>
                        <option value="AUTO">{t('settings.printModes.auto', 'طباعة تلقائية')}</option>
                    </Select>
                </SettingRow>
                <SettingRow label={t('settings.fields.kitchenPrintMode', 'طلب المطبخ الورقي')}>
                    <Select value={settings.printing.kitchenPrintMode || (settings.printing.autoPrintKOT ? 'AUTO' : 'NONE')} onChange={(event) => updatePrinting({ kitchenPrintMode: event.target.value, autoPrintKOT: event.target.value === 'AUTO' })}>
                        <option value="NONE">{t('settings.printModes.none', 'لا تطبع تلقائياً')}</option>
                        <option value="AUTO">{t('settings.printModes.auto', 'طباعة تلقائية')}</option>
                    </Select>
                </SettingRow>
            </SettingSection>

            <SettingSection
                title={t('settings.sections.printingBusiness')}
                description={t('settings.descriptions.printingBusiness')}
            >
                <SettingRow label={t('settings.fields.businessName')}>
                    <Input
                        value={settings.printing.businessName}
                        onChange={(e) => updatePrinting({ businessName: e.target.value })}
                    />
                </SettingRow>
                <SettingRow label={t('settings.fields.receiptPhone')}>
                    <Input
                        value={settings.printing.receiptPhone}
                        onChange={(e) => updatePrinting({ receiptPhone: e.target.value })}
                    />
                </SettingRow>
                <SettingRow label={t('settings.fields.receiptAddress')}>
                    <Input
                        value={settings.printing.receiptAddress}
                        onChange={(e) => updatePrinting({ receiptAddress: e.target.value })}
                    />
                </SettingRow>
                <SettingRow label={t('settings.fields.receiptFooter')}>
                    <Input
                        value={settings.printing.receiptFooter}
                        onChange={(e) => updatePrinting({ receiptFooter: e.target.value })}
                    />
                </SettingRow>
            </SettingSection>
        </div>
    );
};
