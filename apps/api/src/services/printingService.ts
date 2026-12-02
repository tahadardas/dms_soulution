import Database, { Database as DatabaseType } from 'better-sqlite3';
import net from 'net';
import crypto from 'crypto';
import { PrintJob, Printer, PrinterRoute, PrintTemplate } from '@dms/shared/src/schemas/printing';
import { PRINT_TEMPLATE_SYSTEM_KEYS } from '../config/defaultPrintTemplates';
import { encodeEscPosText } from './escposEncoding';

type JobType = 'RECEIPT' | 'KOT' | 'REPORT' | 'TEST';
type PrintJobStatus = 'PENDING' | 'LOCKED' | 'PRINTING' | 'UNKNOWN_OUTCOME' | 'SUCCESS' | 'FAILED' | 'CANCELLED';
type PrintOutcomeStatus = 'PENDING' | 'DISPATCHED' | 'DISPATCHED_TO_SPOOLER' | 'CONFIRMED' | 'FAILED' | 'UNKNOWN_OUTCOME';

interface EnqueueInput {
    type: JobType;
    payload: Record<string, any>;
    templateId?: number | null;
    branchId?: number | null;
    station?: string;
    categoryIds?: number[];
    reportName?: string;
    workstationKey?: string;
    dedupKey?: string;
}

interface WorkstationInput {
    deviceKey: string;
    name: string;
    branchId?: number | null;
}

interface LocalJobActionInput {
    jobId: string;
    deviceKey: string;
}

interface TemplatePreviewInput {
    type: 'RECEIPT' | 'KOT' | 'Z_REPORT';
    content: string;
    payload: Record<string, any>;
    restaurant_name?: string | null;
    receipt_header?: string | null;
    receipt_phone?: string | null;
    receipt_address?: string | null;
    receipt_footer?: string | null;
    paper_width?: 58 | 80 | null;
    show_phone?: boolean | number;
    show_address?: boolean | number;
    show_zero_tax?: boolean | number;
    show_zero_service?: boolean | number;
}

export class PrintingService {
    private db: DatabaseType;
    private maxRetries = 3;

    constructor(db: DatabaseType) {
        this.db = db;
    }

    private hasPrintColumn(columnName: string): boolean {
        const cols = this.db.prepare('PRAGMA table_info(print_jobs)').all() as Array<{ name: string }>;
        return cols.some(col => col.name === columnName);
    }

    private syncOutcomeStatus(jobId: string, outcome: PrintOutcomeStatus): void {
        if (!this.hasPrintColumn('outcome_status')) return;
        this.db.prepare("UPDATE print_jobs SET outcome_status = ?, updated_at = datetime('now') WHERE id = ?").run(outcome, jobId);
    }

    private normalizeLimit(raw: unknown, fallback: number, maximum: number): number {
        const value = Number(raw);
        if (!Number.isFinite(value)) return fallback;
        return Math.min(Math.max(Math.floor(value), 1), maximum);
    }

    // --- Printers ---

    listPrinters() {
        return this.db.prepare(`
            SELECT p.*, b.name as branch_name,
                   rt.name as receipt_template_name,
                   kt.name as kot_template_name,
                   zt.name as report_template_name
            FROM printers p
            LEFT JOIN branches b ON b.id = p.branch_id
            LEFT JOIN print_templates rt ON rt.id = p.receipt_template_id
            LEFT JOIN print_templates kt ON kt.id = p.kot_template_id
            LEFT JOIN print_templates zt ON zt.id = p.report_template_id
            ORDER BY p.name
        `).all();
    }

    createPrinter(printer: Omit<Printer, 'id'> & {
        branch_id?: number | null;
        display_name?: string;
        windows_printer_name?: string;
        device_id?: string;
        paper_width?: number;
        receipt_template_id?: number | null;
        kot_template_id?: number | null;
        report_template_id?: number | null;
        routes?: Array<{
            job_type: JobType;
            scope_type?: string;
            scope_value?: string | null;
            template_id?: number | null;
            is_active?: number | boolean;
        }>;
    }) {
        const normalized = this.normalizePrinter(printer);
        const insertTx = this.db.transaction(() => {
            const stmt = this.db.prepare(
                `INSERT INTO printers (
                    name, branch_id, type, target, ip_address, port, is_active,
                    display_name, windows_printer_name, device_id, paper_width,
                    printable_width_mm, margin_top_mm, margin_bottom_mm, cut_margin_mm, max_page_height_mm,
                    receipt_template_id, kot_template_id, report_template_id
                ) VALUES (
                    @name, @branch_id, @type, @target, @ip_address, @port, @is_active,
                    @display_name, @windows_printer_name, @device_id, @paper_width,
                    @printable_width_mm, @margin_top_mm, @margin_bottom_mm, @cut_margin_mm, @max_page_height_mm,
                    @receipt_template_id, @kot_template_id, @report_template_id
                )`
            );
            const info = stmt.run({
                ...normalized,
                branch_id: normalized.branch_id ?? null,
                is_active: normalized.is_active,
                display_name: normalized.display_name ?? null,
                windows_printer_name: normalized.windows_printer_name ?? null,
                device_id: normalized.device_id ?? null,
                paper_width: normalized.paper_width,
                printable_width_mm: normalized.printable_width_mm,
                margin_top_mm: normalized.margin_top_mm,
                margin_bottom_mm: normalized.margin_bottom_mm,
                cut_margin_mm: normalized.cut_margin_mm,
                max_page_height_mm: normalized.max_page_height_mm,
                receipt_template_id: normalized.receipt_template_id,
                kot_template_id: normalized.kot_template_id,
                report_template_id: normalized.report_template_id
            });
            const newPrinterId = Number(info.lastInsertRowid);

            // If explicit routes were chosen in the wizard, create them!
            if (Array.isArray(printer.routes) && printer.routes.length > 0) {
                for (const route of printer.routes) {
                    try {
                        this.createRoute({
                            scope_type: (route.scope_type as any) || 'DEFAULT',
                            scope_value: route.scope_value ?? undefined,
                            job_type: route.job_type,
                            branch_id: normalized.branch_id ?? undefined,
                            printer_id: newPrinterId,
                            template_id: route.template_id ?? undefined,
                            is_active: Boolean(route.is_active ?? 1)
                        });
                    } catch (routeErr: any) {
                        console.warn(`[createPrinter] Route creation warning: ${routeErr.message}`);
                    }
                }
            }

            return this.db.prepare('SELECT * FROM printers WHERE id = ?').get(newPrinterId);
        });

        return insertTx();
    }

    updatePrinter(id: number, updates: Partial<Printer & { branch_id?: number | null; display_name?: string; windows_printer_name?: string; device_id?: string; paper_width?: number; receipt_template_id?: number | null; kot_template_id?: number | null; report_template_id?: number | null }>) {
        const current = this.db.prepare('SELECT * FROM printers WHERE id = ?').get(id) as any;
        if (!current) throw new Error('Printer not found');
        const nextInput = { ...current, ...updates } as any;
        const oldPaperWidth = Number(current.paper_width) === 58 ? 58 : 80;
        const newPaperWidth = Number(nextInput.paper_width) === 58 ? 58 : 80;
        const oldDefaultPrintableWidth = oldPaperWidth === 58 ? 48 : 72;
        if (
            oldPaperWidth !== newPaperWidth
            && !Object.prototype.hasOwnProperty.call(updates, 'printable_width_mm')
            && Number(current.printable_width_mm) === oldDefaultPrintableWidth
        ) {
            nextInput.printable_width_mm = newPaperWidth === 58 ? 48 : 72;
        }
        const next = this.normalizePrinter(nextInput);
        this.db.prepare(`
            UPDATE printers
            SET name = @name,
                branch_id = @branch_id,
                type = @type,
                target = @target,
                ip_address = @ip_address,
                port = @port,
                is_active = @is_active,
                display_name = @display_name,
                windows_printer_name = @windows_printer_name,
                device_id = @device_id,
                paper_width = @paper_width,
                printable_width_mm = @printable_width_mm,
                margin_top_mm = @margin_top_mm,
                margin_bottom_mm = @margin_bottom_mm,
                cut_margin_mm = @cut_margin_mm,
                max_page_height_mm = @max_page_height_mm,
                receipt_template_id = @receipt_template_id,
                kot_template_id = @kot_template_id,
                report_template_id = @report_template_id
            WHERE id = @id
        `).run({
            id,
            name: next.name,
            branch_id: next.branch_id ?? null,
            type: next.type,
            target: next.target,
            ip_address: next.ip_address ?? null,
            port: next.port ?? 9100,
            is_active: typeof next.is_active === 'boolean' ? (next.is_active ? 1 : 0) : (next.is_active ?? 1),
            display_name: next.display_name ?? null,
            windows_printer_name: next.windows_printer_name ?? null,
            device_id: next.device_id ?? null,
            paper_width: next.paper_width ?? 80,
            printable_width_mm: next.printable_width_mm,
            margin_top_mm: next.margin_top_mm,
            margin_bottom_mm: next.margin_bottom_mm,
            cut_margin_mm: next.cut_margin_mm,
            max_page_height_mm: next.max_page_height_mm,
            receipt_template_id: next.receipt_template_id ?? null,
            kot_template_id: next.kot_template_id ?? null,
            report_template_id: next.report_template_id ?? null
        });
        return this.db.prepare('SELECT * FROM printers WHERE id = ?').get(id);
    }

    deletePrinter(id: number) {
        const disable = this.db.transaction(() => {
            this.db.prepare('UPDATE printers SET is_active = 0 WHERE id = ?').run(id);
            this.db.prepare('UPDATE printer_routes SET is_active = 0 WHERE printer_id = ?').run(id);
        });
        disable();
        return { success: true };
    }

    private normalizePrinter(printer: any) {
        const name = String(printer.name || '').trim();
        if (!name) throw new Error('اسم الطابعة مطلوب.');
        const type = String(printer.type || '').toUpperCase();
        if (!['NETWORK', 'USB', 'WINDOWS'].includes(type)) {
            throw new Error('نوع الطابعة غير مدعوم. استخدم طابعة شبكة أو طابعة ويندوز.');
        }
        const target = String(printer.target || '').toUpperCase();
        if (!['CASHIER', 'KITCHEN', 'BAR', 'LABEL', 'HANDOVER'].includes(target)) {
            throw new Error('وجهة الطابعة غير صالحة.');
        }
        const port = Number(printer.port ?? 9100);
        if (!Number.isInteger(port) || port < 1 || port > 65535) {
            throw new Error('منفذ طابعة الشبكة يجب أن يكون بين 1 و65535.');
        }
        const ipAddress = String(printer.ip_address || '').trim();
        if (type === 'NETWORK' && !ipAddress) {
            throw new Error('عنوان IP مطلوب لطابعة الشبكة.');
        }
        const windowsPrinterName = String(printer.windows_printer_name || '').trim();
        const deviceId = String(printer.device_id || '').trim();
        if ((type === 'USB' || type === 'WINDOWS') && (!windowsPrinterName || !deviceId)) {
            throw new Error('اسم طابعة ويندوز ومعرّف محطة العمل مطلوبان للطابعة المحلية.');
        }
        const paperWidth = Number(printer.paper_width) === 58 ? 58 : 80;
        const normalizeMillimetres = (
            rawValue: unknown,
            fallback: number,
            minimum: number,
            maximum: number,
            label: string
        ) => {
            const value = rawValue === null || rawValue === undefined || rawValue === ''
                ? fallback
                : Number(rawValue);
            if (!Number.isFinite(value) || value < minimum || value > maximum) {
                throw new Error(`${label} يجب أن يكون بين ${minimum} و${maximum} مم.`);
            }
            return Math.round(value * 10) / 10;
        };
        const printableWidthMm = normalizeMillimetres(
            printer.printable_width_mm,
            paperWidth === 58 ? 48 : 72,
            30,
            paperWidth,
            'عرض منطقة الطباعة'
        );
        const marginTopMm = normalizeMillimetres(printer.margin_top_mm, 1, 0, 10, 'الهامش العلوي');
        const marginBottomMm = normalizeMillimetres(printer.margin_bottom_mm, 1, 0, 10, 'الهامش السفلي');
        const cutMarginMm = normalizeMillimetres(printer.cut_margin_mm, 4, 0, 20, 'هامش القص');
        const maxPageHeightMm = normalizeMillimetres(
            printer.max_page_height_mm,
            2000,
            100,
            3000,
            'أقصى طول للصفحة'
        );
        const activeValue = printer.is_active;
        const isActive = typeof activeValue === 'boolean' ? (activeValue ? 1 : 0) : Number(activeValue ?? 1) === 0 ? 0 : 1;
        const receiptTemplateId = this.normalizeTemplateBinding(printer.receipt_template_id, 'RECEIPT', paperWidth);
        const kotTemplateId = this.normalizeTemplateBinding(printer.kot_template_id, 'KOT', paperWidth);
        const reportTemplateId = this.normalizeTemplateBinding(printer.report_template_id, 'Z_REPORT', paperWidth);
        return {
            ...printer,
            name,
            type,
            target,
            ip_address: type === 'NETWORK' ? ipAddress : null,
            port,
            windows_printer_name: type === 'NETWORK' ? null : windowsPrinterName,
            device_id: type === 'NETWORK' ? null : deviceId,
            paper_width: paperWidth,
            printable_width_mm: printableWidthMm,
            margin_top_mm: marginTopMm,
            margin_bottom_mm: marginBottomMm,
            cut_margin_mm: cutMarginMm,
            max_page_height_mm: maxPageHeightMm,
            receipt_template_id: receiptTemplateId,
            kot_template_id: kotTemplateId,
            report_template_id: reportTemplateId,
            is_active: isActive
        };
    }

    private normalizeTemplateBinding(
        value: unknown,
        expectedType: 'RECEIPT' | 'KOT' | 'Z_REPORT',
        printerPaperWidth: 58 | 80
    ): number | null {
        if (value === null || value === undefined || value === '') return null;
        const templateId = Number(value);
        if (!Number.isInteger(templateId) || templateId <= 0) {
            throw new Error('القالب المخصص للطابعة غير صالح.');
        }
        const template = this.db.prepare('SELECT id, type, paper_width, is_active FROM print_templates WHERE id = ?')
            .get(templateId) as { id: number; type: string; paper_width: number | null; is_active: number } | undefined;
        if (!template) {
            throw new Error('القالب المخصص للطابعة غير موجود.');
        }
        if (template.type !== expectedType) {
            throw new Error('نوع القالب لا يطابق نوع المستند لهذه الطابعة.');
        }
        if (Number(template.is_active) !== 1) {
            throw new Error('القالب المخصص للطابعة معطّل. فعّله أولاً ثم اربطه.');
        }
        this.assertTemplatePaperWidth(template, printerPaperWidth);
        return Number(template.id);
    }

    private assertTemplatePaperWidth(
        template: { paper_width?: number | null },
        printerPaperWidth: 58 | 80
    ): void {
        if (template.paper_width === null || template.paper_width === undefined) return;
        const templateWidth = Number(template.paper_width) === 58 ? 58 : 80;
        if (templateWidth !== printerPaperWidth) {
            throw new Error(
                `عرض ورق القالب (${templateWidth} مم) لا يطابق عرض ورق الطابعة (${printerPaperWidth} مم). `
                + 'اختر قالباً بنفس العرض أو غيّر عرض ورق الطابعة أولاً.'
            );
        }
    }

    private templateColumnFor(type: string): 'receipt_template_id' | 'kot_template_id' | 'report_template_id' | null {
        if (type === 'RECEIPT') return 'receipt_template_id';
        if (type === 'KOT') return 'kot_template_id';
        if (type === 'Z_REPORT') return 'report_template_id';
        return null;
    }

    private getPrinterTemplateId(
        printerId: number | null | undefined,
        expectedType: string,
        paperWidth?: 58 | 80
    ): number | null {
        const column = this.templateColumnFor(expectedType);
        if (!column || !printerId) return null;
        const printer = this.db.prepare(`SELECT ${column} AS template_id FROM printers WHERE id = ?`)
            .get(printerId) as { template_id?: number | null } | undefined;
        if (!printer?.template_id) return null;
        const template = this.db.prepare(`
            SELECT id, paper_width FROM print_templates
            WHERE id = ? AND type = ? AND is_active = 1
        `).get(printer.template_id, expectedType) as { id: number; paper_width: number | null } | undefined;
        if (!template) return null;
        if (paperWidth && !this.templateMatchesWidth(template, paperWidth)) return null;
        return Number(template.id);
    }

    private templateMatchesWidth(template: { paper_width?: number | null }, paperWidth: 58 | 80): boolean {
        if (template.paper_width === null || template.paper_width === undefined) return true;
        return (Number(template.paper_width) === 58 ? 58 : 80) === paperWidth;
    }

    private resolveUsableTemplate(
        templateId: number | null | undefined,
        expectedType: string,
        paperWidth?: 58 | 80
    ): number | null {
        if (templateId === null || templateId === undefined) return null;
        const template = this.db.prepare(`
            SELECT id, paper_width FROM print_templates
            WHERE id = ? AND type = ? AND is_active = 1
        `).get(templateId, expectedType) as { id: number; paper_width: number | null } | undefined;
        if (!template) return null;
        if (paperWidth && !this.templateMatchesWidth(template, paperWidth)) return null;
        return Number(template.id);
    }

    private assertUsableTemplate(templateId: number, expectedType: string, paperWidth?: 58 | 80): number {
        const resolved = this.resolveUsableTemplate(templateId, expectedType, paperWidth);
        if (!resolved) {
            throw new Error('القالب المحدد لمهمة الطباعة غير موجود أو معطل أو لا يطابق نوع المستند أو عرض الورق.');
        }
        return resolved;
    }

    private assertTemplateNotInUse(templateId: number) {
        const route = this.db.prepare(`
            SELECT id FROM printer_routes
            WHERE template_id = ? AND is_active = 1
            LIMIT 1
        `).get(templateId);
        const printer = this.db.prepare(`
            SELECT id FROM printers
            WHERE is_active = 1
              AND (receipt_template_id = ? OR kot_template_id = ? OR report_template_id = ?)
            LIMIT 1
        `).get(templateId, templateId, templateId);
        if (route || printer) {
            throw new Error('لا يمكن تعطيل قالب مرتبط بطابعة أو مسار طباعة نشط. أزل الربط أولاً ثم أعد المحاولة.');
        }
    }

    // --- Routes ---

    listRoutes() {
        return this.db.prepare(`
            SELECT pr.*, p.name as printer_name, t.name as template_name
            FROM printer_routes pr
            LEFT JOIN printers p ON p.id = pr.printer_id
            LEFT JOIN print_templates t ON t.id = pr.template_id
            ORDER BY pr.job_type, pr.scope_type
        `).all();
    }

    createRoute(route: Omit<PrinterRoute, 'id'> & {
        scope_type: string;
        scope_value?: string | null;
        job_type: JobType;
        branch_id?: number | null;
        template_id?: number | null;
        is_active?: number | boolean;
    }) {
        this.normalizeAndValidateRoute(route);
        this.ensureUniqueRoute(route);
        const info = this.db.prepare(`
            INSERT INTO printer_routes (scope_type, scope_value, job_type, branch_id, printer_id, template_id, is_active)
            VALUES (@scope_type, @scope_value, @job_type, @branch_id, @printer_id, @template_id, @is_active)
        `).run({
            scope_type: route.scope_type,
            scope_value: route.scope_value ?? null,
            job_type: route.job_type,
            branch_id: route.branch_id ?? null,
            printer_id: route.printer_id,
            template_id: route.template_id ?? null,
            is_active: typeof route.is_active === 'boolean' ? (route.is_active ? 1 : 0) : (route.is_active ?? 1)
        });
        return { ...route, id: info.lastInsertRowid };
    }

    updateRoute(id: number, updates: any) {
        const current = this.db.prepare('SELECT * FROM printer_routes WHERE id = ?').get(id) as any;
        if (!current) throw new Error('Route not found');
        const next = { ...current, ...updates };
        if (
            updates.scope_type !== undefined
            && String(updates.scope_type).trim().toUpperCase() !== String(current.scope_type).trim().toUpperCase()
        ) {
            // A value from the old scope must never leak into the new one.
            next.scope_value = updates.scope_value ?? null;
        }
        this.normalizeAndValidateRoute(next);
        this.ensureUniqueRoute(next, id);
        this.db.prepare(`
            UPDATE printer_routes
            SET scope_type = @scope_type,
                scope_value = @scope_value,
                job_type = @job_type,
                branch_id = @branch_id,
                printer_id = @printer_id,
                template_id = @template_id,
                is_active = @is_active
            WHERE id = @id
        `).run({
            id,
            scope_type: next.scope_type,
            scope_value: next.scope_value ?? null,
            job_type: next.job_type,
            branch_id: next.branch_id ?? null,
            printer_id: next.printer_id,
            template_id: next.template_id ?? null,
            is_active: typeof next.is_active === 'boolean' ? (next.is_active ? 1 : 0) : (next.is_active ?? 1)
        });
        return this.db.prepare('SELECT * FROM printer_routes WHERE id = ?').get(id);
    }

    deleteRoute(id: number) {
        this.db.prepare('DELETE FROM printer_routes WHERE id = ?').run(id);
        return { success: true };
    }

    private normalizeAndValidateRoute(route: any) {
        const printer = this.db.prepare(
            'SELECT id, paper_width FROM printers WHERE id = ? AND is_active = 1'
        ).get(route.printer_id) as { id: number; paper_width: number | null } | undefined;
        if (!printer) throw new Error('الطابعة المحددة غير موجودة أو غير مفعلة.');
        if (!['RECEIPT', 'KOT', 'REPORT'].includes(route.job_type)) {
            throw new Error('نوع مهمة الطباعة غير صالح.');
        }

        const normalizedScope = this.normalizeRouteScope(route.scope_type, route.scope_value, route.job_type);
        route.scope_type = normalizedScope.scope_type;
        route.scope_value = normalizedScope.scope_value;

        if (route.template_id) {
            const expectedType = this.mapTemplateType(route.job_type);
            const template = this.db.prepare(`
                SELECT id, paper_width
                FROM print_templates
                WHERE id = ? AND type = ? AND is_active = 1
            `).get(route.template_id, expectedType) as { id: number; paper_width: number | null } | undefined;
            if (!template) throw new Error('القالب المحدد لا يطابق نوع مهمة الطباعة أو أنه غير مفعل.');
            this.assertTemplatePaperWidth(template, Number(printer.paper_width) === 58 ? 58 : 80);
        }
    }

    private normalizeRouteScope(
        rawScopeType: unknown,
        rawScopeValue: unknown,
        jobType: string
    ): { scope_type: string; scope_value: string | null } {
        const scopeType = String(rawScopeType ?? '').trim().toUpperCase();
        if (!['CATEGORY', 'STATION', 'WORKSTATION', 'REPORT', 'DEFAULT'].includes(scopeType)) {
            throw new Error('نطاق مسار الطباعة غير صالح.');
        }
        if (jobType === 'REPORT' && !['REPORT', 'DEFAULT'].includes(scopeType)) {
            throw new Error('مسار تقرير الإغلاق يجب أن يكون بنطاق تقرير أو افتراضي.');
        }
        if (jobType !== 'REPORT' && scopeType === 'REPORT') {
            throw new Error('نطاق التقرير مخصص لمهام تقارير الإغلاق فقط.');
        }
        if (scopeType === 'DEFAULT') {
            // DEFAULT has no value; clearing it here fixes stale values left
            // behind when a route is switched back to the default scope.
            return { scope_type: scopeType, scope_value: null };
        }

        const scopeValue = String(rawScopeValue ?? '').trim();
        if (!scopeValue) {
            throw new Error('قيمة نطاق مسار الطباعة مطلوبة لهذا النوع من النطاق.');
        }
        if (scopeValue.length > 200) {
            throw new Error('قيمة نطاق مسار الطباعة طويلة جداً.');
        }
        if (scopeType === 'CATEGORY') {
            if (!/^\d+$/.test(scopeValue)) {
                throw new Error('نطاق الفئة يجب أن يكون معرّف فئة صالحاً.');
            }
            const categoryId = Number(scopeValue);
            const category = this.db.prepare('SELECT id FROM categories WHERE id = ?').get(categoryId);
            if (!category) {
                throw new Error('الفئة المحددة في مسار الطباعة غير موجودة.');
            }
            return { scope_type: scopeType, scope_value: String(categoryId) };
        }
        if (scopeType === 'STATION') {
            return { scope_type: scopeType, scope_value: scopeValue.toUpperCase() };
        }
        return { scope_type: scopeType, scope_value: scopeValue };
    }

    private ensureUniqueRoute(route: any, excludedId?: number) {
        const existing = this.db.prepare(`
            SELECT id
            FROM printer_routes
            WHERE job_type = ?
              AND scope_type = ?
              AND COALESCE(scope_value, '') = COALESCE(?, '')
              AND (branch_id = ? OR (branch_id IS NULL AND ? IS NULL))
              AND id != COALESCE(?, -1)
              AND is_active = 1
            LIMIT 1
        `).get(
            route.job_type,
            route.scope_type,
            route.scope_value ?? null,
            route.branch_id ?? null,
            route.branch_id ?? null,
            excludedId ?? null
        );
        if (existing) {
            throw new Error('يوجد مسار طباعة نشط لنفس النوع والنطاق والفرع. عدّل المسار الحالي بدلاً من إنشاء مسار مكرر.');
        }
    }

    // --- Templates ---

    listTemplates(includeInactive = false) {
        const whereClause = includeInactive ? '' : 'WHERE is_active = 1';
        return this.db.prepare(`
            SELECT *
            FROM print_templates
            ${whereClause}
            ORDER BY type, is_default DESC, is_active DESC, name
        `).all();
    }

    createTemplate(template: Omit<PrintTemplate, 'id'>) {
        const create = this.db.transaction(() => {
            const paperWidth = template.type === 'RECEIPT'
                ? (Number(template.paper_width) === 58 ? 58 : 80)
                : (template.paper_width == null ? null : (Number(template.paper_width) === 58 ? 58 : 80));
            const activeCount = this.db.prepare(`
                SELECT COUNT(*) AS count
                FROM print_templates
                WHERE type = ? AND is_active = 1
                  AND (type != 'RECEIPT' OR COALESCE(paper_width, 80) = ?)
            `).get(template.type, paperWidth ?? 80) as { count: number };
            const isActive = template.is_active === false ? 0 : 1;
            const isDefault = isActive === 1 && (Boolean(template.is_default) || activeCount.count === 0) ? 1 : 0;
            const info = this.db.prepare(`
                INSERT INTO print_templates (
                    name, type, content, paper_width,
                    restaurant_name, receipt_header, receipt_phone, receipt_address, receipt_footer,
                    show_phone, show_address, show_zero_tax, show_zero_service,
                    is_default, is_active, updated_at
                )
                VALUES (
                    @name, @type, @content, @paper_width,
                    @restaurant_name, @receipt_header, @receipt_phone, @receipt_address, @receipt_footer,
                    @show_phone, @show_address, @show_zero_tax, @show_zero_service,
                    @is_default, @is_active, datetime('now')
                )
            `).run({
                name: template.name.trim(),
                type: template.type,
                content: this.normalizeTemplateContent(template.content),
                paper_width: paperWidth,
                restaurant_name: template.restaurant_name ?? null,
                receipt_header: template.receipt_header ?? null,
                receipt_phone: template.receipt_phone ?? null,
                receipt_address: template.receipt_address ?? null,
                receipt_footer: template.receipt_footer ?? null,
                show_phone: this.toFlag(template.show_phone, 1),
                show_address: this.toFlag(template.show_address, 1),
                show_zero_tax: this.toFlag(template.show_zero_tax, 0),
                show_zero_service: this.toFlag(template.show_zero_service, 0),
                is_default: isDefault,
                is_active: isActive
            });
            if (isDefault === 1) {
                this.clearDefaultTemplates(template.type, paperWidth, Number(info.lastInsertRowid));
            }
            return this.db.prepare('SELECT * FROM print_templates WHERE id = ?').get(info.lastInsertRowid);
        });

        return create();
    }

    updateTemplate(id: number, updates: Partial<PrintTemplate>) {
        const current = this.db.prepare('SELECT * FROM print_templates WHERE id = ?').get(id) as any;
        if (!current) throw new Error('Template not found');
        if (updates.type && updates.type !== current.type) {
            throw new Error('لا يمكن تغيير نوع القالب بعد إنشائه. أنشئ قالباً جديداً للنوع المطلوب.');
        }
        const next = { ...current, ...updates };
        const update = this.db.transaction(() => {
            const paperWidth = current.type === 'RECEIPT'
                ? (Number(next.paper_width) === 58 ? 58 : 80)
                : (next.paper_width == null ? null : (Number(next.paper_width) === 58 ? 58 : 80));
            const isActive = typeof next.is_active === 'boolean' ? (next.is_active ? 1 : 0) : Number(next.is_active ?? 1);
            const isDefault = isActive === 1 && (typeof next.is_default === 'boolean' ? next.is_default : Number(next.is_default ?? 0) === 1) ? 1 : 0;
            if (Number(current.is_active) === 1 && isActive === 0) {
                this.assertTemplateNotInUse(id);
            }
            if (current.is_default === 1 && (isActive === 0 || isDefault === 0)) {
                const replacement = this.findReplacementDefault(current.type, paperWidth, id);
                if (!replacement) {
                    throw new Error('لا يمكن تعطيل القالب الافتراضي الوحيد. عيّن قالباً آخر كافتراضي أولاً.');
                }
                this.db.prepare('UPDATE print_templates SET is_default = 1 WHERE id = ?').run(replacement.id);
            }

            this.db.prepare(`
                UPDATE print_templates
                SET name = @name,
                    content = @content,
                    paper_width = @paper_width,
                    restaurant_name = @restaurant_name,
                    receipt_header = @receipt_header,
                    receipt_phone = @receipt_phone,
                    receipt_address = @receipt_address,
                    receipt_footer = @receipt_footer,
                    show_phone = @show_phone,
                    show_address = @show_address,
                    show_zero_tax = @show_zero_tax,
                    show_zero_service = @show_zero_service,
                    is_default = @is_default,
                    is_active = @is_active,
                    updated_at = datetime('now')
                WHERE id = @id
            `).run({
                id,
                name: String(next.name).trim(),
                content: this.normalizeTemplateContent(String(next.content)),
                paper_width: paperWidth,
                restaurant_name: next.restaurant_name ?? null,
                receipt_header: next.receipt_header ?? null,
                receipt_phone: next.receipt_phone ?? null,
                receipt_address: next.receipt_address ?? null,
                receipt_footer: next.receipt_footer ?? null,
                show_phone: this.toFlag(next.show_phone, 1),
                show_address: this.toFlag(next.show_address, 1),
                show_zero_tax: this.toFlag(next.show_zero_tax, 0),
                show_zero_service: this.toFlag(next.show_zero_service, 0),
                is_default: isDefault,
                is_active: isActive
            });
            if (isDefault === 1) {
                this.clearDefaultTemplates(current.type, paperWidth, id);
            }
            return this.db.prepare('SELECT * FROM print_templates WHERE id = ?').get(id);
        });

        return update();
    }

    deleteTemplate(id: number) {
        const current = this.db.prepare('SELECT * FROM print_templates WHERE id = ?').get(id) as any;
        if (!current) throw new Error('Template not found');
        return this.updateTemplate(id, { is_active: false, is_default: false });
    }

    private clearDefaultTemplates(type: string, paperWidth: number | null, keepId: number) {
        if (type === 'RECEIPT') {
            this.db.prepare(`
                UPDATE print_templates
                SET is_default = 0
                WHERE type = ? AND COALESCE(paper_width, 80) = ? AND id != ?
            `).run(type, paperWidth ?? 80, keepId);
            return;
        }
        this.db.prepare('UPDATE print_templates SET is_default = 0 WHERE type = ? AND id != ?').run(type, keepId);
    }

    private findReplacementDefault(type: string, paperWidth: number | null, excludedId: number) {
        return this.db.prepare(`
            SELECT id
            FROM print_templates
            WHERE type = ? AND id != ? AND is_active = 1
              AND (type != 'RECEIPT' OR COALESCE(paper_width, 80) = ?)
            ORDER BY updated_at DESC, id DESC
            LIMIT 1
        `).get(type, excludedId, paperWidth ?? 80) as { id: number } | undefined;
    }

    private normalizeTemplateContent(content: string) {
        const normalized = content.replace(/\r\n?/g, '\n').trim();
        this.assertSafeTemplateMarkup(normalized);
        return normalized;
    }

    private assertSafeTemplateMarkup(content: string) {
        const blocked: Array<{ pattern: RegExp; label: string }> = [
            { pattern: /<\s*\/?\s*(?:script|iframe|object|embed|applet|meta|base|form)\b/i, label: 'وسم HTML تنفيذي' },
            { pattern: /\son[a-z]+\s*=/i, label: 'معالج أحداث JavaScript' },
            { pattern: /(?:javascript|vbscript)\s*:/i, label: 'رابط JavaScript' },
            { pattern: /data\s*:\s*text\/html/i, label: 'بيانات HTML مضمّنة' },
            { pattern: /(?:expression\s*\(|@import\b|behavior\s*:|-moz-binding\s*:)/i, label: 'تعليمة CSS غير آمنة' }
        ];
        const violation = blocked.find(item => item.pattern.test(content));
        if (violation) {
            throw new Error(`لا يمكن حفظ أو طباعة القالب: يحتوي على ${violation.label}.`);
        }
    }

    private toFlag(value: unknown, fallback: 0 | 1): 0 | 1 {
        if (value === undefined || value === null) return fallback;
        return value === true || Number(value) === 1 ? 1 : 0;
    }

    previewTemplate(input: TemplatePreviewInput) {
        const content = this.normalizeTemplateContent(input.content);
        const template = {
            type: input.type,
            restaurant_name: input.restaurant_name ?? null,
            receipt_header: input.receipt_header ?? null,
            receipt_phone: input.receipt_phone ?? null,
            receipt_address: input.receipt_address ?? null,
            receipt_footer: input.receipt_footer ?? null,
            paper_width: input.paper_width ?? null,
            show_phone: this.toFlag(input.show_phone, 1),
            show_address: this.toFlag(input.show_address, 1),
            show_zero_tax: this.toFlag(input.show_zero_tax, 0),
            show_zero_service: this.toFlag(input.show_zero_service, 0)
        };
        const jobType: JobType = input.type === 'Z_REPORT' ? 'REPORT' : input.type;
        const payload = this.applyTemplateProfile(template, input.payload || {}, jobType);
        const html = this.renderTemplateForJob(content, payload, jobType);
        this.assertSafeTemplateMarkup(html);
        return {
            html,
            payload,
            paperWidth: Number(input.paper_width) === 58 ? 58 : 80,
            printableWidthMm: Number(input.paper_width) === 58 ? 48 : 72
        };
    }

    async testTemplatePrint(input: TemplatePreviewInput & { deviceKey?: string | null }) {
        const jobType: JobType = input.type === 'Z_REPORT' ? 'REPORT' : input.type;
        const deviceKey = String(input.deviceKey || '').trim() || undefined;
        const workstation = deviceKey
            ? this.db.prepare('SELECT branch_id, last_seen_at FROM workstations WHERE device_key = ? AND is_active = 1').get(deviceKey) as any
            : null;
        const destination = this.resolveDestination({
            type: jobType,
            branchId: workstation?.branch_id ?? null,
            workstationKey: deviceKey
        });
        const printer = this.db.prepare(`
            SELECT p.*, w.last_seen_at AS workstation_last_seen
            FROM printers p
            LEFT JOIN workstations w ON w.device_key = p.device_id AND w.is_active = 1
            WHERE p.id = ? AND p.is_active = 1
        `).get(destination.printerId) as any;
        if (!printer) throw new Error('الطابعة الموجه إليها القالب غير موجودة أو غير مفعلة.');

        const requestedWidth = Number(input.paper_width) === 58 ? 58 : 80;
        const printerWidth = Number(printer.paper_width) === 58 ? 58 : 80;
        if (printerWidth !== requestedWidth) {
            throw new Error(`عرض القالب ${requestedWidth} مم لا يطابق عرض الطابعة «${printer.name}» (${printerWidth} مم).`);
        }
        if (['WINDOWS', 'USB'].includes(String(printer.type))) {
            if (!deviceKey || String(printer.device_id || '') !== deviceKey) {
                throw new Error('هذه الطابعة مرتبطة بمحطة عمل أخرى. افتح المصمم من كمبيوتر الطابعة نفسه.');
            }
            const isOnline = this.db.prepare(`
                SELECT 1 FROM workstations
                WHERE device_key = ? AND is_active = 1
                  AND last_seen_at >= datetime('now', '-2 minutes')
            `).get(deviceKey);
            if (!isOnline) {
                throw new Error('وكيل الطباعة على هذا الكمبيوتر غير متصل حاليًا. افتح تطبيق DMS وانتظر ظهور حالة الاتصال ثم أعد المحاولة.');
            }
        }
        if (printer.type === 'NETWORK' && !String(printer.ip_address || '').trim()) {
            throw new Error('عنوان IP للطابعة الشبكية غير مضبوط.');
        }

        const preview = this.previewTemplate(input);
        const job = this.enqueueDirectJob({
            printerId: Number(printer.id),
            type: jobType,
            payload: preview.payload,
            content: preview.html,
            templateId: null
        });
        if (printer.type === 'NETWORK') {
            await this.processQueue(10);
        }
        const status = this.getJobStatus(job.id) as any;
        return {
            jobId: job.id,
            status: status?.status || 'PENDING',
            printer: {
                id: Number(printer.id),
                name: printer.name,
                type: printer.type,
                paperWidth: printerWidth,
                printableWidthMm: Number(printer.printable_width_mm) || (printerWidth === 58 ? 48 : 72)
            }
        };
    }

    getJobRouteTrace(jobId: string, deviceKey?: string | null) {
        const job = this.db.prepare('SELECT * FROM print_jobs WHERE id = ?').get(jobId) as any;
        if (!job) throw new Error('مهمة الطباعة غير موجودة.');
        const printer = this.db.prepare('SELECT * FROM printers WHERE id = ?').get(job.printer_id) as any;
        const route = job.route_id
            ? this.db.prepare('SELECT * FROM printer_routes WHERE id = ?').get(job.route_id) as any
            : null;
        const template = job.template_id
            ? this.db.prepare('SELECT id, name, type, paper_width, is_active FROM print_templates WHERE id = ?').get(job.template_id) as any
            : null;
        const normalizedDevice = String(deviceKey || '').trim() || null;
        const matchesDevice = normalizedDevice
            ? (job.device_id ? job.device_id === normalizedDevice : printer?.device_id === normalizedDevice)
            : null;
        const pendingVisible = normalizedDevice
            ? this.db.prepare(`
                SELECT 1 FROM print_jobs j
                JOIN printers p ON p.id = j.printer_id
                WHERE j.id = ? AND j.status = 'PENDING'
                  AND p.is_active = 1 AND p.type IN ('USB', 'WINDOWS')
                  AND (j.device_id = ? OR (j.device_id IS NULL AND p.device_id = ?))
            `).get(jobId, normalizedDevice, normalizedDevice) ? true : false
            : null;
        return {
            job: {
                id: job.id, type: job.type, status: job.status,
                printer_id: job.printer_id, template_id: job.template_id,
                device_id: job.device_id ?? null, paper_width: job.paper_width ?? null,
                route_id: job.route_id ?? null, branch_id: job.branch_id ?? null,
                error_message: job.error_message ?? null, created_at: job.created_at ?? null
            },
            printer: printer ? {
                id: Number(printer.id), name: printer.name,
                type: printer.type, target: printer.target,
                windows_printer_name: printer.windows_printer_name ?? null,
                device_id: printer.device_id ?? null,
                paper_width: Number(printer.paper_width) === 58 ? 58 : 80,
                branch_id: printer.branch_id ?? null,
                is_active: Number(printer.is_active ?? 1)
            } : null,
            route: route ? {
                id: Number(route.id), scope_type: route.scope_type,
                scope_value: route.scope_value ?? null, job_type: route.job_type,
                printer_id: Number(route.printer_id), template_id: route.template_id ?? null,
                branch_id: route.branch_id ?? null, is_active: Number(route.is_active ?? 1)
            } : null,
            template: template ? {
                id: Number(template.id), name: template.name, type: template.type,
                paper_width: template.paper_width ?? null, is_active: Number(template.is_active ?? 1)
            } : null,
            desktop: normalizedDevice ? { deviceKey: normalizedDevice, matchesDevice, pendingVisible } : null
        };
    }

    async createRoutedTestPrint(input: {
        type: 'RECEIPT' | 'KOT' | 'REPORT' | 'TEST';
        workstationKey?: string | null;
        branchId?: number | null;
        paperWidth?: number | null;
        payload?: Record<string, any>;
        /** Test one specific printer (any target), regardless of the default route. */
        printerId?: number | null;
        /** Test the printer a department (category) routes its kitchen tickets to. */
        categoryId?: number | null;
    }) {
        type StageStatus = 'ok' | 'failed' | 'pending';
        const stages: Array<{ stage: string; status: StageStatus; detail: string }> = [];
        const fail = (stage: string, detail: string): never => {
            stages.push({ stage, status: 'failed', detail });
            const error = new Error(detail) as Error & { stages: typeof stages };
            error.stages = stages;
            throw error;
        };

        const explicitPrinterId = input.printerId ? Number(input.printerId) : null;
        const explicitCategoryId = !explicitPrinterId && input.categoryId ? Number(input.categoryId) : null;
        const isTargeted = explicitPrinterId !== null || explicitCategoryId !== null;
        const jobType: typeof input.type = explicitCategoryId !== null ? 'KOT' : input.type;
        const workstationKey = String(input.workstationKey || '').trim() || null;
        const branchId = input.branchId ?? null;
        const requestedWidth = input.paperWidth == null ? null : (Number(input.paperWidth) === 58 ? 58 : 80);
        stages.push({ stage: 'api', status: 'ok', detail: 'استُلم طلب اختبار المسار الكامل عبر DMS API.' });

        let destination: any;
        try {
            if (explicitPrinterId !== null) {
                const target = this.db.prepare('SELECT id, paper_width FROM printers WHERE id = ?').get(explicitPrinterId) as any;
                if (!target) throw new Error('الطابعة المحددة غير موجودة.');
                destination = {
                    printerId: Number(target.id),
                    templateId: undefined,
                    routeId: null,
                    paperWidth: Number(target.paper_width) === 58 ? 58 : 80
                };
            } else if (explicitCategoryId !== null) {
                // No workstation filter: a department may route to a printer on another station.
                destination = this.resolveDestination({ type: 'KOT', branchId, station: 'KITCHEN', categoryIds: [explicitCategoryId] });
            } else {
                destination = this.resolveDestination({ type: jobType, branchId, workstationKey: workstationKey ?? undefined });
            }
        } catch (error: any) {
            fail('route', error?.message || 'تعذر حل مسار الطابعة.');
        }
        const printer = this.db.prepare('SELECT * FROM printers WHERE id = ?').get(destination.printerId) as any;
        if (!printer || Number(printer.is_active ?? 1) !== 1) {
            fail('route', 'الطابعة الموجه إليها غير موجودة أو غير مفعلة.');
        }
        stages.push({
            stage: 'route', status: 'ok',
            detail: `المسار #${destination.routeId ?? '—'} → الطابعة «${printer.windows_printer_name || printer.name}» (${printer.type}/${printer.target}) عرض ${destination.paperWidth} مم.`
        });

        // Targeted tests are queued for the station that owns the printer, so they can be
        // started from any computer; the legacy default-route test keeps its strict check.
        const stationKey = isTargeted ? (String(printer.device_id || '').trim() || workstationKey) : workstationKey;
        if (!isTargeted && ['WINDOWS', 'USB'].includes(String(printer.type))) {
            if (workstationKey && String(printer.device_id || '') !== workstationKey) {
                fail('desktop', `الطابعة «${printer.name}» مرتبطة بالمحطة «${printer.device_id || '—'}» وليس «${workstationKey}». افتح الاختبار من كمبيوتر الطابعة نفسه.`);
            }
            if (!workstationKey) {
                fail('desktop', 'اختبار المسار الكامل لطابعة محلية يتطلب deviceKey الخاص بالمحطة.');
            }
        }
        if (requestedWidth != null && destination.paperWidth !== requestedWidth) {
            fail(
                'material',
                `عرض الورق المطلوب ${requestedWidth} مم لا يطابق عرض الطابعة «${printer.name}» (${destination.paperWidth} مم). بدّل عرض الرول في إعدادات الربط أو اختر طابعة ${requestedWidth} مم.`
            );
        }

        const payload = {
            ...(input.payload || {}),
            order_number: input.payload?.order_number || 'DMS-ROUTE-TEST',
            restaurant_name: input.payload?.restaurant_name || 'اختبار مسار DMS',
            receipt_items: input.payload?.receipt_items || 'صنف اختبار المسار × 1',
            kitchen_items: input.payload?.kitchen_items || 'صنف اختبار المسار × 1',
            total: input.payload?.total || '0',
            currency_code: input.payload?.currency_code || 'ل.س'
        };
        const queued = isTargeted
            ? (() => {
                const direct = this.enqueueDirectJob({
                    printerId: destination.printerId,
                    type: jobType,
                    templateId: destination.templateId ?? undefined,
                    payload
                });
                return { id: direct.id, printerId: direct.printerId };
            })()
            : this.enqueueJob({ type: jobType, branchId, workstationKey: workstationKey ?? undefined, payload });
        stages.push({ stage: 'job', status: 'ok', detail: `أُنشئت المهمة ${queued.id} بحالة PENDING على الطابعة #${queued.printerId}.` });

        if (printer.type === 'NETWORK') {
            await this.processQueue(10);
            const status = (this.getJobStatus(queued.id) as any)?.status || 'PENDING';
            stages.push({
                stage: 'windows', status: status === 'SUCCESS' ? 'ok' : status === 'FAILED' ? 'failed' : 'pending',
                detail: status === 'SUCCESS'
                    ? 'أرسل المحرك الموحد المهمة إلى طابعة الشبكة بنجاح.'
                    : `حالة المهمة بعد المعالجة: ${status}. راجع مهام الطباعة للتفاصيل.`
            });
        } else {
            const visible = stationKey
                ? this.listPendingLocalJobs(stationKey, 200).some((item: any) => item.id === queued.id)
                : false;
            stages.push({
                stage: 'desktop',
                status: visible ? 'ok' : 'failed',
                detail: visible
                    ? `المهمة ظاهرة الآن فقط لسطح مكتب المحطة «${stationKey}» بانتظار سحب وكيل الطباعة.`
                    : 'المهمة غير ظاهرة للمحطة المطلوبة. تحقق من تطابق deviceKey وحالة اتصال وكيل الطباعة.'
            });
            stages.push({
                stage: 'windows', status: 'pending',
                detail: `بانتظار تنفيذ Desktop على «${printer.windows_printer_name || printer.name}» بعرض ${destination.paperWidth} مم. قبول المهمة في قائمة الانتظار لا يعني خروج الورق فيزيائياً.`
            });
        }

        const trace = this.getJobRouteTrace(queued.id, stationKey);
        return { jobId: queued.id, stages, trace };
    }

    // --- Jobs ---

    listJobs(filters: { status?: string; type?: string; limit?: number } = {}) {
        const clauses: string[] = [];
        const params: any[] = [];
        if (filters.status) {
            clauses.push('j.status = ?');
            params.push(filters.status);
        }
        if (filters.type) {
            clauses.push('j.type = ?');
            params.push(filters.type);
        }
        const whereClause = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
        const limit = this.normalizeLimit(filters.limit, 200, 500);
        const countRow = this.db.prepare(`
            SELECT COUNT(*) as total
            FROM print_jobs j
            ${whereClause}
        `).get(...params) as { total: number };
        const items = this.db.prepare(`
            SELECT j.*, p.name as printer_name
            FROM print_jobs j
            LEFT JOIN printers p ON p.id = j.printer_id
            ${whereClause}
            ORDER BY j.created_at DESC, j.rowid DESC
            LIMIT ?
        `).all(...params, limit);
        return { items, total: countRow.total || 0 };
    }

    getJobStatus(id: string) {
        return this.db.prepare('SELECT * FROM print_jobs WHERE id = ?').get(id);
    }

    retryJob(id: string, context?: { userId?: number | null; reason?: string | null }) {
        const retryTxn = this.db.transaction(() => {
            const job = this.db.prepare('SELECT status, outcome_status, error_message, last_error FROM print_jobs WHERE id = ?').get(id) as any;
            if (!job) throw new Error('Print job not found');
            if (job.status === 'SUCCESS') throw new Error('المهمة مكتملة بالفعل ولا تحتاج إعادة.');
            if (job.status === 'LOCKED' || job.status === 'PRINTING') {
                throw new Error('المهمة قيد التنفيذ حالياً ولا يمكن إعادتها بالتزامن.');
            }
            const info = this.db.prepare(`
                UPDATE print_jobs
                SET status = 'PENDING',
                    attempts = 0,
                    retries = 0,
                    retry_count = 0,
                    error_message = NULL,
                    last_error = NULL,
                    last_attempt_at = NULL,
                    locked_by = NULL,
                    locked_at = NULL,
                    processed_at = NULL,
                    updated_at = datetime('now')
                WHERE id = ? AND status IN ('FAILED', 'UNKNOWN_OUTCOME', 'CANCELLED', 'PENDING')
            `).run(id);
            if (info.changes === 0) {
                throw new Error('تعذر إعادة جدولة مهمة الطباعة بسبب تغير حالتها.');
            }
            this.syncOutcomeStatus(id, 'PENDING');
            const retryNote = [
                context?.userId ? `user:${context.userId}` : null,
                context?.reason ? `reason:${context.reason}` : null,
                job.error_message || job.last_error || null
            ].filter(Boolean).join(' | ');
            this.logJobAttempt(id, null, job.status === 'UNKNOWN_OUTCOME' ? 'manual_reprint' : 'retry', retryNote || null);
            return {
                success: true,
                originalJobId: id,
                previousStatus: job.status,
                retriedBy: context?.userId ?? null,
                reason: context?.reason ?? null
            };
        });
        return retryTxn();
    }

    enqueueJob(input: EnqueueInput) {
        const hasDedup = Boolean(input.dedupKey) && this.hasPrintColumn('dedup_key');
        const findExistingDedup = (dedupKey: string) => {
            const existing = this.db.prepare(`
                SELECT id, printer_id, template_id, route_id, device_id, paper_width
                FROM print_jobs
                WHERE dedup_key = ? AND status IN ('PENDING', 'LOCKED', 'PRINTING', 'UNKNOWN_OUTCOME', 'SUCCESS')
                LIMIT 1
            `).get(dedupKey) as any;
            if (!existing) return null;
            return {
                id: existing.id,
                printerId: Number(existing.printer_id),
                templateId: existing.template_id ?? undefined,
                routeId: existing.route_id ?? null,
                deviceId: existing.device_id ?? null,
                paperWidth: existing.paper_width ?? null,
                deduplicated: true
            };
        };

        if (hasDedup && input.dedupKey) {
            const existing = findExistingDedup(input.dedupKey);
            if (existing) return existing;
        }
        const destination = this.resolveDestination(input);
        const templateId = destination.templateId;
        const template = templateId ? this.db.prepare('SELECT * FROM print_templates WHERE id = ?').get(templateId) as any : null;
        const effectivePayload = this.applyTemplateProfile(template, input.payload, input.type);
        const content = template
            ? this.renderTemplateForJob(template.content, effectivePayload, input.type)
            : this.renderTemplate('{{payload}}', { payload: JSON.stringify(effectivePayload, null, 2) });
        const id = crypto.randomUUID();
        const payload = JSON.stringify(effectivePayload);
        const jobDeviceId = this.applyCentralPrintDevice(
            destination.printerId,
            destination.deviceId || input.workstationKey?.trim() || null
        );
        const hasOutcome = this.hasPrintColumn('outcome_status');

        try {
            if (hasDedup && hasOutcome) {
                this.db.prepare(`
                    INSERT INTO print_jobs (
                        id, printer_id, status, type, content, payload, template_id,
                        device_id, paper_width, route_id, branch_id,
                        dedup_key, outcome_status,
                        attempts, retries, retry_count, created_at, updated_at
                    )
                    VALUES (?, ?, 'PENDING', ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING', 0, 0, 0, datetime('now'), datetime('now'))
                `).run(
                    id, destination.printerId, input.type, content, payload, templateId ?? null,
                    jobDeviceId, destination.paperWidth ?? null, destination.routeId ?? null,
                    input.branchId ?? destination.branchId ?? null,
                    input.dedupKey ?? null
                );
            } else if (hasDedup) {
                this.db.prepare(`
                    INSERT INTO print_jobs (
                        id, printer_id, status, type, content, payload, template_id,
                        device_id, paper_width, route_id, branch_id,
                        dedup_key,
                        attempts, retries, retry_count, created_at, updated_at
                    )
                    VALUES (?, ?, 'PENDING', ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, 0, datetime('now'), datetime('now'))
                `).run(
                    id, destination.printerId, input.type, content, payload, templateId ?? null,
                    jobDeviceId, destination.paperWidth ?? null, destination.routeId ?? null,
                    input.branchId ?? destination.branchId ?? null,
                    input.dedupKey ?? null
                );
            } else {
                this.db.prepare(`
                    INSERT INTO print_jobs (
                        id, printer_id, status, type, content, payload, template_id,
                        device_id, paper_width, route_id, branch_id,
                        attempts, retries, retry_count, created_at, updated_at
                    )
                    VALUES (?, ?, 'PENDING', ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, 0, datetime('now'), datetime('now'))
                `).run(
                    id, destination.printerId, input.type, content, payload, templateId ?? null,
                    jobDeviceId, destination.paperWidth ?? null, destination.routeId ?? null,
                    input.branchId ?? destination.branchId ?? null
                );
                if (hasOutcome) {
                    this.syncOutcomeStatus(id, 'PENDING');
                }
            }
        } catch (err: any) {
            if (hasDedup && input.dedupKey && String(err?.code || err?.message || '').includes('UNIQUE')) {
                const existing = findExistingDedup(input.dedupKey);
                if (existing) return existing;
            }
            throw err;
        }

        return {
            id,
            printerId: destination.printerId,
            templateId,
            routeId: destination.routeId ?? null,
            deviceId: jobDeviceId,
            paperWidth: destination.paperWidth ?? null
        };
    }

    resolveDestination(input: {
        type: JobType;
        templateId?: number | null;
        branchId?: number | null;
        station?: string;
        categoryIds?: number[];
        reportName?: string;
        workstationKey?: string;
    }) {
        const route = this.resolveRoute({ ...input, payload: {} });
        if (!route?.printer_id) {
            throw new Error('لا توجد طابعة مهيأة لهذا النوع. اربط طابعة من شاشة إعدادات الطباعة أولاً.');
        }
        const printer = this.db.prepare(
            'SELECT id, paper_width, device_id, windows_printer_name, name, type, target, branch_id FROM printers WHERE id = ?'
        ).get(route.printer_id) as any;
        const paperWidth: 58 | 80 = Number(printer?.paper_width) === 58 ? 58 : 80;
        const templateType = this.mapTemplateType(input.type);
        const routeTemplateId = this.resolveUsableTemplate(route.template_id, templateType, paperWidth);
        const explicitTemplateId = input.templateId == null
            ? null
            : this.assertUsableTemplate(Number(input.templateId), templateType, paperWidth);
        return {
            printerId: Number(route.printer_id),
            templateId: explicitTemplateId
                ?? routeTemplateId
                ?? this.getPrinterTemplateId(Number(route.printer_id), templateType, paperWidth)
                ?? this.getDefaultTemplateId(templateType, Number(route.printer_id)),
            routeId: Number(route.id),
            printerTarget: printer?.target ?? route.printer_target ?? null,
            printerType: printer?.type ?? route.printer_type ?? null,
            printerName: printer?.windows_printer_name || printer?.name || null,
            deviceId: printer?.device_id ?? null,
            paperWidth,
            branchId: input.branchId ?? printer?.branch_id ?? null
        };
    }

    enqueueDirectJob(input: {
        printerId: number;
        type: JobType;
        payload: Record<string, any>;
        content?: string;
        templateId?: number | null;
        dedupKey?: string;
    }) {
        const hasDedup = Boolean(input.dedupKey) && this.hasPrintColumn('dedup_key');
        const findExistingDedup = (dedupKey: string) => {
            const existing = this.db.prepare(`
                SELECT id, printer_id, device_id, paper_width
                FROM print_jobs
                WHERE dedup_key = ? AND status IN ('PENDING', 'LOCKED', 'PRINTING', 'UNKNOWN_OUTCOME', 'SUCCESS')
                LIMIT 1
            `).get(dedupKey) as any;
            if (!existing) return null;
            return {
                id: existing.id,
                printerId: Number(existing.printer_id),
                deviceId: existing.device_id ?? null,
                paperWidth: existing.paper_width ?? null,
                deduplicated: true
            };
        };
        if (hasDedup && input.dedupKey) {
            const existing = findExistingDedup(input.dedupKey);
            if (existing) return existing;
        }

        const printer = this.db.prepare(
            'SELECT id, paper_width, device_id, branch_id FROM printers WHERE id = ? AND is_active = 1'
        ).get(input.printerId) as any;
        if (!printer) {
            throw new Error('Printer not available');
        }

        const templateType = this.mapTemplateType(input.type);
        const paperWidth: 58 | 80 = Number(printer.paper_width) === 58 ? 58 : 80;
        const templateId = input.templateId === undefined
            ? (this.getPrinterTemplateId(input.printerId, templateType, paperWidth)
                ?? this.getDefaultTemplateId(templateType, input.printerId))
            : (input.templateId === null
                ? null
                : this.assertUsableTemplate(Number(input.templateId), templateType, paperWidth));
        const template = templateId ? this.db.prepare('SELECT * FROM print_templates WHERE id = ?').get(templateId) as any : null;
        const effectivePayload = this.applyTemplateProfile(template, input.payload, input.type);
        const content = input.content ?? (template
            ? this.renderTemplateForJob(template.content, effectivePayload, input.type)
            : this.renderTemplate('{{payload}}', { payload: JSON.stringify(effectivePayload, null, 2) }));
        const id = crypto.randomUUID();
        const jobDeviceId = this.applyCentralPrintDevice(Number(input.printerId), printer.device_id ?? null);
        const hasOutcome = this.hasPrintColumn('outcome_status');

        try {
            if (hasDedup && hasOutcome) {
                this.db.prepare(`
                    INSERT INTO print_jobs (
                        id, printer_id, status, type, content, payload, template_id,
                        device_id, paper_width, route_id, branch_id,
                        dedup_key, outcome_status,
                        attempts, retries, retry_count, created_at, updated_at
                    )
                    VALUES (?, ?, 'PENDING', ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING', 0, 0, 0, datetime('now'), datetime('now'))
                `).run(
                    id, input.printerId, input.type, content, JSON.stringify(effectivePayload), templateId ?? null,
                    jobDeviceId, paperWidth, null, printer.branch_id ?? null, input.dedupKey ?? null
                );
            } else if (hasDedup) {
                this.db.prepare(`
                    INSERT INTO print_jobs (
                        id, printer_id, status, type, content, payload, template_id,
                        device_id, paper_width, route_id, branch_id,
                        dedup_key,
                        attempts, retries, retry_count, created_at, updated_at
                    )
                    VALUES (?, ?, 'PENDING', ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, 0, datetime('now'), datetime('now'))
                `).run(
                    id, input.printerId, input.type, content, JSON.stringify(effectivePayload), templateId ?? null,
                    jobDeviceId, paperWidth, null, printer.branch_id ?? null, input.dedupKey ?? null
                );
            } else {
                this.db.prepare(`
                    INSERT INTO print_jobs (
                        id, printer_id, status, type, content, payload, template_id,
                        device_id, paper_width, route_id, branch_id,
                        attempts, retries, retry_count, created_at, updated_at
                    )
                    VALUES (?, ?, 'PENDING', ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, 0, datetime('now'), datetime('now'))
                `).run(
                    id, input.printerId, input.type, content, JSON.stringify(effectivePayload), templateId ?? null,
                    jobDeviceId, paperWidth, null, printer.branch_id ?? null
                );
                if (hasOutcome) {
                    this.syncOutcomeStatus(id, 'PENDING');
                }
            }
        } catch (err: any) {
            if (hasDedup && input.dedupKey && String(err?.code || err?.message || '').includes('UNIQUE')) {
                const existing = findExistingDedup(input.dedupKey);
                if (existing) return existing;
            }
            throw err;
        }

        return {
            id,
            printerId: Number(input.printerId),
            deviceId: jobDeviceId,
            paperWidth
        };
    }

    /**
     * Central printing: when printing settings name a central device
     * (`centralPrintDeviceKey`), every USB/WINDOWS job is served by that device's
     * agent, whichever client submitted the order. NETWORK printers are already
     * sent by the server and are never affected.
     */
    private applyCentralPrintDevice(printerId: number | null | undefined, deviceId: string | null): string | null {
        if (!printerId) return deviceId;
        try {
            const row = this.db.prepare("SELECT value FROM settings WHERE key = 'printing'").get() as { value: string } | undefined;
            const central = String(row ? (JSON.parse(row.value)?.centralPrintDeviceKey ?? '') : '').trim();
            if (!central) return deviceId;
            const printer = this.db.prepare('SELECT type FROM printers WHERE id = ?').get(printerId) as { type?: string } | undefined;
            return printer && (printer.type === 'USB' || printer.type === 'WINDOWS') ? central : deviceId;
        } catch {
            return deviceId;
        }
    }

    private failExhaustedNetworkJobs(): number {
        // processQueue only selects jobs below maxRetries, so an exhausted job
        // would otherwise sit in PENDING forever after the printer recovers.
        const info = this.db.prepare(`
            UPDATE print_jobs
            SET status = 'FAILED',
                error_message = COALESCE(error_message, ?),
                last_error = COALESCE(last_error, ?),
                processed_at = COALESCE(processed_at, datetime('now')),
                updated_at = datetime('now')
            WHERE status = 'PENDING'
              AND printer_id IN (SELECT id FROM printers WHERE type = 'NETWORK')
              AND COALESCE(attempts, retries, retry_count, 0) >= ?
        `).run(
            'تجاوزت مهمة الطباعة الحد الأقصى للمحاولات دون تنفيذ. تحقق من الطابعة ثم أعد المحاولة يدوياً.',
            'تجاوزت مهمة الطباعة الحد الأقصى للمحاولات دون تنفيذ. تحقق من الطابعة ثم أعد المحاولة يدوياً.',
            this.maxRetries
        );
        return info.changes;
    }

    async processQueue(limit = 20) {
        const safeLimit = this.normalizeLimit(limit, 20, 100);
        const failed = this.failExhaustedNetworkJobs();
        const pendingJobs = this.db.prepare(`
            SELECT j.*
            FROM print_jobs j
            JOIN printers p ON p.id = j.printer_id
            WHERE j.status = 'PENDING'
              AND p.type = 'NETWORK'
              AND COALESCE(j.attempts, j.retries, j.retry_count, 0) < ?
            ORDER BY j.created_at ASC, j.rowid ASC
            LIMIT ?
        `).all(this.maxRetries, safeLimit) as any[];

        for (const job of pendingJobs) {
            const nextAttempts = (job.attempts ?? job.retries ?? job.retry_count ?? 0) + 1;
            try {
                const lockInfo = this.db.prepare(`
                    UPDATE print_jobs
                    SET status = 'PRINTING',
                        attempts = ?,
                        retries = ?,
                        retry_count = ?,
                        last_attempt_at = datetime('now'),
                        updated_at = datetime('now')
                    WHERE id = ? AND status = 'PENDING'
                `).run(nextAttempts, nextAttempts, nextAttempts, job.id);
                if (lockInfo.changes === 0) {
                    continue;
                }

                const printer = this.db.prepare('SELECT * FROM printers WHERE id = ? AND is_active = 1').get(job.printer_id) as any;
                if (!printer) throw new Error('Printer not available');

                const content = job.content || '';
                await this.sendToNetworkPrinter(printer, content);

                this.db.prepare(`
                    UPDATE print_jobs SET spooler_accepted_at = COALESCE(spooler_accepted_at, datetime('now'))
                    WHERE id = ?
                `).run(job.id);
                // Keep legacy status='SUCCESS' for compatibility, but mark outcome_status='DISPATCHED'
                // because TCP write completion does not prove physical paper exit.
                this.updateJobStatus(job.id, 'SUCCESS', {
                    processedAt: true,
                    clearError: true
                });
                this.syncOutcomeStatus(job.id, 'DISPATCHED');
                this.logJobAttempt(job.id, null, 'dispatched');
            } catch (error: any) {
                const message = String(error?.message || error);
                const stage = error?.printStage as 'CONNECTING' | 'CONNECTED' | 'WRITE_STARTED' | 'WRITE_COMPLETED' | undefined;
                const uncertainByStage = stage === 'WRITE_STARTED' || stage === 'WRITE_COMPLETED';
                const errCode = String(error?.code || '');
                const fallbackUncertain = !stage && (
                    ['ETIMEDOUT', 'ECONNRESET', 'EPIPE'].includes(errCode) || /timeout/i.test(message)
                );
                const uncertainNetworkOutcome = uncertainByStage || fallbackUncertain;
                const finalStatus: PrintJobStatus = uncertainNetworkOutcome
                    ? 'UNKNOWN_OUTCOME'
                    : (nextAttempts >= this.maxRetries ? 'FAILED' : 'PENDING');
                this.db.prepare(`
                    UPDATE print_jobs
                    SET status = ?,
                        attempts = ?,
                        retries = ?,
                        retry_count = ?,
                        error_message = ?,
                        last_error = ?,
                        updated_at = datetime('now')
                    WHERE id = ?
                `).run(finalStatus, nextAttempts, nextAttempts, nextAttempts, message, message, job.id);
                this.syncOutcomeStatus(
                    job.id,
                    finalStatus === 'UNKNOWN_OUTCOME'
                        ? 'UNKNOWN_OUTCOME'
                        : finalStatus === 'FAILED'
                            ? 'FAILED'
                            : 'PENDING'
                );
                this.logJobAttempt(job.id, null, finalStatus === 'UNKNOWN_OUTCOME' ? 'unknown_outcome' : 'failed', message);
            }
        }

        return { processed: pendingJobs.length, failed };
    }

    registerWorkstation(input: WorkstationInput) {
        const deviceKey = String(input.deviceKey || '').trim();
        const name = String(input.name || '').trim();
        if (!deviceKey) throw new Error('deviceKey is required');
        if (!name) throw new Error('name is required');

        const existing = this.db.prepare('SELECT * FROM workstations WHERE device_key = ?').get(deviceKey) as any;
        const id = existing?.id || crypto.randomUUID();
        this.db.prepare(`
            INSERT INTO workstations (id, name, device_key, branch_id, is_active, last_seen_at, created_at)
            VALUES (?, ?, ?, ?, 1, datetime('now'), datetime('now'))
            ON CONFLICT(device_key) DO UPDATE SET
                name = excluded.name,
                branch_id = excluded.branch_id,
                is_active = 1,
                last_seen_at = excluded.last_seen_at
        `).run(id, name, deviceKey, input.branchId ?? null);

        return this.db.prepare('SELECT * FROM workstations WHERE device_key = ?').get(deviceKey);
    }

    listWorkstations() {
        return this.db.prepare(`
            SELECT device_key, name, branch_id, last_seen_at,
                   CASE WHEN last_seen_at >= datetime('now', '-2 minutes') THEN 1 ELSE 0 END AS is_online
            FROM workstations
            WHERE is_active = 1
            ORDER BY name COLLATE NOCASE
        `).all();
    }

    heartbeatWorkstation(deviceKey: string) {
        const info = this.db.prepare(`
            UPDATE workstations
            SET last_seen_at = datetime('now')
            WHERE device_key = ? AND is_active = 1
        `).run(deviceKey);
        if (info.changes === 0) {
            throw new Error('Workstation not registered');
        }
        return { success: true };
    }

    listPendingLocalJobs(deviceKey: string, limit = 20) {
        if (!deviceKey) throw new Error('deviceKey is required');
        const safeLimit = this.normalizeLimit(limit, 20, 200);
        // A job reaches exactly one desktop: the one whose deviceKey matches the
        // routing decision frozen on the job. Legacy jobs without a snapshot fall
        // back to the printer's current binding, so history keeps working.
        return this.db.prepare(`
            SELECT j.*,
                   COALESCE(j.paper_width, p.paper_width) as paper_width,
                   p.name as printer_name,
                   p.windows_printer_name,
                   p.printable_width_mm,
                   p.margin_top_mm,
                   p.margin_bottom_mm,
                   p.cut_margin_mm,
                   p.max_page_height_mm,
                   p.type as printer_type
            FROM print_jobs j
            JOIN printers p ON p.id = j.printer_id
            WHERE j.status = 'PENDING'
              AND p.is_active = 1
              AND p.type IN ('USB', 'WINDOWS')
              AND (j.device_id = ? OR (j.device_id IS NULL AND p.device_id = ?))
            ORDER BY j.created_at ASC, j.rowid ASC
            LIMIT ?
        `).all(deviceKey, deviceKey, safeLimit);
    }

    // Print-job state machine (local/USB/WINDOWS jobs):
    //   PENDING → LOCKED → SUCCESS
    //   PENDING → LOCKED → PRINTING → SUCCESS
    //   LOCKED → PENDING (retryable failure, or fast lease recovery; attempts bounded)
    //   LOCKED/PRINTING → FAILED (attempts exhausted; manual retry only)
    // LOCKED means "claimed, not yet sent to Windows" and auto-recovers after a
    // short kitchen-appropriate lease. PRINTING means "accepted by the Windows
    // spooler, server confirmation pending" and is NEVER auto-recovered or
    // blindly reprinted: it needs human reconciliation to avoid duplicate KOTs.
    // A lock claim is a single atomic UPDATE...WHERE status='PENDING', so two
    // devices racing for the same job produce exactly one winner.
    // Desktop flow: lock → print → markPrintSubmitted (spooler accepted) →
    // complete. A crash before the spooler leaves LOCKED (safe retry); a crash
    // after the spooler leaves PRINTING (confirm before reprint).
    lockLocalJob(input: LocalJobActionInput) {
        const info = this.db.prepare(`
            UPDATE print_jobs
            SET status = 'LOCKED',
                locked_by = ?,
                locked_at = datetime('now'),
                updated_at = datetime('now')
            WHERE id = ?
              AND status = 'PENDING'
              AND EXISTS (
                  SELECT 1
                  FROM printers p
                  WHERE p.id = print_jobs.printer_id
                    AND p.type IN ('USB', 'WINDOWS')
                    AND p.is_active = 1
                    AND (print_jobs.device_id = ? OR (print_jobs.device_id IS NULL AND p.device_id = ?))
              )
        `).run(input.deviceKey, input.jobId, input.deviceKey, input.deviceKey);

        if (info.changes === 0) {
            throw new Error('مهمة الطباعة غير متاحة لمحطة العمل هذه.');
        }

        return this.getJobStatus(input.jobId);
    }

    markPrintSubmitted(input: LocalJobActionInput) {
        const info = this.db.prepare(`
            UPDATE print_jobs
            SET status = 'PRINTING',
                spooler_accepted_at = COALESCE(spooler_accepted_at, datetime('now')),
                updated_at = datetime('now')
            WHERE id = ?
              AND status = 'LOCKED'
              AND locked_by = ?
        `).run(input.jobId, input.deviceKey);

        if (info.changes === 0) {
            throw new Error('مهمة الطباعة غير محجوزة لمحطة العمل هذه.');
        }
        this.syncOutcomeStatus(input.jobId, 'DISPATCHED_TO_SPOOLER');

        return this.getJobStatus(input.jobId);
    }

    markLocalJobUnknownOutcome(input: LocalJobActionInput & { errorMessage?: string }) {
        const message = String(input.errorMessage || 'تم إرسال المهمة لنظام الطباعة لكن نتيجة خروج الورق غير مؤكدة. راجع الطابعة قبل إعادة المحاولة.');
        const info = this.db.prepare(`
            UPDATE print_jobs
            SET status = 'UNKNOWN_OUTCOME',
                error_message = ?,
                last_error = ?,
                locked_by = NULL,
                locked_at = NULL,
                updated_at = datetime('now')
            WHERE id = ?
              AND status IN ('LOCKED', 'PRINTING')
              AND locked_by = ?
        `).run(message, message, input.jobId, input.deviceKey);

        if (info.changes === 0) {
            throw new Error('مهمة الطباعة غير محجوزة لمحطة العمل هذه.');
        }
        this.syncOutcomeStatus(input.jobId, 'UNKNOWN_OUTCOME');
        this.logJobAttempt(input.jobId, input.deviceKey, 'unknown_outcome', message);
        return this.getJobStatus(input.jobId);
    }

    completeLocalJob(input: LocalJobActionInput) {
        const info = this.db.prepare(`
            UPDATE print_jobs
            SET status = 'SUCCESS',
                processed_at = datetime('now'),
                error_message = NULL,
                last_error = NULL,
                updated_at = datetime('now')
            WHERE id = ?
              AND status IN ('LOCKED', 'PRINTING')
              AND locked_by = ?
        `).run(input.jobId, input.deviceKey);

        if (info.changes === 0) {
            throw new Error('مهمة الطباعة غير محجوزة لمحطة العمل هذه.');
        }

        this.syncOutcomeStatus(input.jobId, 'CONFIRMED');
        this.logJobAttempt(input.jobId, input.deviceKey, 'success');
        return { success: true };
    }

    private logJobAttempt(jobId: string, deviceKey: string | null, outcome: string, errorMessage?: string | null) {
        try {
            this.db.prepare(`
                INSERT INTO print_job_attempts (job_id, device_key, outcome, error_message)
                VALUES (?, ?, ?, ?)
            `).run(jobId, deviceKey, outcome, errorMessage ?? null);
        } catch {
            // Diagnostics must never break the print flow itself.
        }
    }

    listJobAttempts(jobId: string) {
        return this.db.prepare(`
            SELECT id, job_id, device_key, outcome, error_message, created_at
            FROM print_job_attempts
            WHERE job_id = ?
            ORDER BY created_at ASC, id ASC
        `).all(jobId);
    }

    failLocalJob(input: LocalJobActionInput & { errorMessage: string }) {
        const errorMessage = String(input.errorMessage || 'Local printer failed');
        const info = this.db.prepare(`
            UPDATE print_jobs
            SET status = CASE
                    WHEN COALESCE(attempts, 0) + 1 >= ? THEN 'FAILED'
                    ELSE 'PENDING'
                END,
                attempts = COALESCE(attempts, 0) + 1,
                retries = COALESCE(retries, 0) + 1,
                retry_count = COALESCE(retry_count, 0) + 1,
                error_message = ?,
                last_error = ?,
                last_attempt_at = datetime('now'),
                locked_by = NULL,
                locked_at = NULL,
                processed_at = CASE
                    WHEN COALESCE(attempts, 0) + 1 >= ? THEN datetime('now')
                    ELSE processed_at
                END,
                updated_at = datetime('now')
            WHERE id = ?
              AND status IN ('LOCKED', 'PRINTING')
              AND locked_by = ?
        `).run(this.maxRetries, errorMessage, errorMessage, this.maxRetries, input.jobId, input.deviceKey);

        if (info.changes === 0) {
            throw new Error('مهمة الطباعة غير محجوزة لمحطة العمل هذه.');
        }

        const updatedRow = this.db.prepare('SELECT status FROM print_jobs WHERE id = ?').get(input.jobId) as { status?: PrintJobStatus } | undefined;
        const nextOutcome: PrintOutcomeStatus = updatedRow?.status === 'FAILED' ? 'FAILED' : 'PENDING';
        this.syncOutcomeStatus(input.jobId, nextOutcome);
        this.logJobAttempt(input.jobId, input.deviceKey, 'failed', errorMessage);
        return { success: true, failed: updatedRow?.status === 'FAILED' };
    }

    recoverStaleLocks(staleMinutes = 5) {
        // Fast, kitchen-appropriate lease for LOCKED jobs only (claimed but never
        // sent to Windows). PRINTING jobs (spooler accepted, confirmation pending)
        // are deliberately excluded: reprinting them blindly risks duplicate KOTs,
        // so they wait for human reconciliation in the jobs manager.
        const safeMinutes = Math.min(Math.max(Math.floor(staleMinutes), 1), 1440);
        const exhaustedMessage = 'تجاوزت مهمة الطباعة الحد الأقصى للمحاولات دون تنفيذ. تحقق من الطابعة ثم أعد المحاولة يدوياً.';
        const info = this.db.prepare(`
            UPDATE print_jobs
            SET status = CASE
                    WHEN COALESCE(attempts, 0) + 1 >= ? THEN 'FAILED'
                    ELSE 'PENDING'
                END,
                locked_by = NULL,
                locked_at = NULL,
                attempts = COALESCE(attempts, 0) + 1,
                error_message = CASE
                    WHEN COALESCE(attempts, 0) + 1 >= ? THEN COALESCE(error_message, ?)
                    ELSE error_message
                END,
                last_error = CASE
                    WHEN COALESCE(attempts, 0) + 1 >= ? THEN COALESCE(last_error, ?)
                    ELSE last_error
                END,
                processed_at = CASE
                    WHEN COALESCE(attempts, 0) + 1 >= ? THEN datetime('now')
                    ELSE processed_at
                END,
                updated_at = datetime('now')
            WHERE status = 'LOCKED'
              AND locked_at IS NOT NULL
              AND locked_at < datetime('now', ?)
        `).run(
            this.maxRetries,
            this.maxRetries, exhaustedMessage,
            this.maxRetries, exhaustedMessage,
            this.maxRetries,
            `-${safeMinutes} minutes`
        );
        const unknownInfo = this.db.prepare(`
            UPDATE print_jobs
            SET status = 'UNKNOWN_OUTCOME',
                error_message = COALESCE(error_message, 'انقطع التأكيد بعد قبول نظام الطباعة للمهمة. تحقق من الورق قبل الإعادة.'),
                last_error = COALESCE(last_error, 'انقطع التأكيد بعد قبول نظام الطباعة للمهمة. تحقق من الورق قبل الإعادة.'),
                locked_by = NULL,
                locked_at = NULL,
                updated_at = datetime('now')
            WHERE status = 'PRINTING'
              AND COALESCE(spooler_accepted_at, updated_at, created_at) < datetime('now', ?)
        `).run(`-${Math.max(safeMinutes, 10)} minutes`);
        if (unknownInfo.changes > 0 && this.hasPrintColumn('outcome_status')) {
            this.db.prepare(`
                UPDATE print_jobs SET outcome_status = 'UNKNOWN_OUTCOME' WHERE status = 'UNKNOWN_OUTCOME' AND COALESCE(outcome_status, '') <> 'UNKNOWN_OUTCOME'
            `).run();
        }
        const failed = this.failExhaustedNetworkJobs();
        return { recovered: info.changes, unknownOutcome: unknownInfo.changes, failed };
    }

    upsertDeviceBinding(input: {
        deviceKey: string;
        workstationName: string;
        branchId?: number | null;
        receiptPrinterName?: string | null;
        receiptPaperWidth?: number;
        receiptTemplateId?: number | null;
        kitchenPrinterName?: string | null;
        kitchenPaperWidth?: number;
        kitchenTemplateId?: number | null;
    }) {
        const deviceKey = String(input.deviceKey || '').trim();
        const workstationName = String(input.workstationName || '').trim();
        if (!deviceKey) throw new Error('deviceKey is required');
        if (!workstationName) throw new Error('workstationName is required');

        const branchId = input.branchId ?? null;
        const saveBinding = this.db.transaction(() => {
            this.registerWorkstation({ deviceKey, name: workstationName, branchId });
            return {
                receipt: this.upsertWindowsPrinterBinding({
                    deviceKey,
                    branchId,
                    printerName: input.receiptPrinterName,
                    paperWidth: input.receiptPaperWidth,
                    templateId: input.receiptTemplateId,
                    target: 'CASHIER'
                }),
                kitchen: this.upsertWindowsPrinterBinding({
                    deviceKey,
                    branchId,
                    printerName: input.kitchenPrinterName,
                    paperWidth: input.kitchenPaperWidth,
                    templateId: input.kitchenTemplateId,
                    target: 'KITCHEN'
                })
            };
        });

        return saveBinding();
    }

    private upsertWindowsPrinterBinding(input: {
        deviceKey: string;
        branchId: number | null;
        printerName?: string | null;
        paperWidth?: number;
        templateId?: number | null;
        target: 'CASHIER' | 'KITCHEN';
    }) {
        // Stable upsert: one active printer per (device, target). The match ignores
        // the branch so re-saving, returning to the Wizard, or moving the station
        // between branches updates the same record instead of creating duplicates.
        // Queued jobs keep their own printer_id snapshot and are never retargeted.
        const printerName = String(input.printerName || '').trim();
        const bindingJobType = input.target === 'KITCHEN' ? 'KOT' : 'RECEIPT';
        // The binding owns ONE printer per (device, target): the one its WORKSTATION route
        // points to. Any other printer the operator defined (shawarma, broasted, bar...)
        // must never be renamed, re-targeted or deactivated by saving the binding.
        let existing = this.db.prepare(`
            SELECT p.*
            FROM printer_routes r
            JOIN printers p ON p.id = r.printer_id
            WHERE r.scope_type = 'WORKSTATION'
              AND r.scope_value = ?
              AND r.job_type = ?
              AND p.device_id = ?
              AND p.target = ?
            ORDER BY r.is_active DESC,
                     CASE WHEN (r.branch_id = ? OR (r.branch_id IS NULL AND ? IS NULL)) THEN 0 ELSE 1 END,
                     r.id DESC
            LIMIT 1
        `).get(input.deviceKey, bindingJobType, input.deviceKey, input.target, input.branchId, input.branchId) as any;
        if (!existing) {
            // Legacy data without a binding route: adopt a printer only when unambiguous.
            const candidates = this.db.prepare(`
                SELECT *
                FROM printers
                WHERE device_id = ?
                  AND target = ?
                ORDER BY CASE WHEN (branch_id = ? OR (branch_id IS NULL AND ? IS NULL)) THEN 0 ELSE 1 END,
                         is_active DESC, id DESC
            `).all(input.deviceKey, input.target, input.branchId, input.branchId) as any[];
            existing = candidates.find(item =>
                String(item.windows_printer_name || item.name || '').trim() === printerName
            ) ?? (candidates.length === 1 ? candidates[0] : undefined);
        }

        if (!printerName) {
            // Clearing the binding disables only the printer it owns, never the station's
            // other kitchen/cashier printers.
            if (existing) {
                this.db.prepare('UPDATE printers SET is_active = 0 WHERE id = ?').run(Number(existing.id));
            }
            this.db.prepare(`
                UPDATE printer_routes
                SET is_active = 0
                WHERE job_type = ?
                  AND scope_type = 'WORKSTATION'
                  AND scope_value = ?
            `).run(input.target === 'KITCHEN' ? 'KOT' : 'RECEIPT', input.deviceKey);
            return null;
        }

        const paperWidth = input.paperWidth === 58 ? 58 : 80;
        const templateColumn = input.target === 'KITCHEN' ? 'kot_template_id' : 'receipt_template_id';
        const templateBinding = input.templateId === undefined
            ? {}
            : { [templateColumn]: input.templateId };
        const printer = existing
            ? this.updatePrinter(existing.id, {
                name: printerName,
                display_name: printerName,
                windows_printer_name: printerName,
                type: 'WINDOWS',
                target: input.target,
                device_id: input.deviceKey,
                branch_id: input.branchId as any,
                port: 9100,
                paper_width: paperWidth,
                is_active: 1 as any,
                ...templateBinding
            }) as any
            : this.createPrinter({
                name: printerName,
                display_name: printerName,
                windows_printer_name: printerName,
                type: 'WINDOWS',
                target: input.target,
                device_id: input.deviceKey,
                branch_id: input.branchId as any,
                port: 9100,
                paper_width: paperWidth,
                is_active: 1 as any,
                ...templateBinding
            } as any) as any;

        // Deactivate only true duplicates of this binding (same Windows printer name).
        // Differently named printers on the same station are independent and stay active.
        this.db.prepare(`
            UPDATE printers SET is_active = 0
            WHERE device_id = ? AND target = ? AND id != ? AND is_active = 1
              AND COALESCE(NULLIF(windows_printer_name, ''), name) = ?
        `).run(input.deviceKey, input.target, Number(printer.id), printerName);

        this.ensureDeviceRoute(Number(printer.id), input.target, input.branchId, input.deviceKey);
        return printer;
    }

    private ensureDeviceRoute(printerId: number, target: string, branchId: number | null, deviceKey: string) {
        const jobType = target === 'KITCHEN' ? 'KOT' : 'RECEIPT';
        const existing = this.db.prepare(`
            SELECT * FROM printer_routes
            WHERE job_type = ?
              AND scope_type = 'WORKSTATION'
              AND scope_value = ?
              AND (branch_id = ? OR (branch_id IS NULL AND ? IS NULL))
            ORDER BY is_active DESC, id DESC
            LIMIT 1
        `).get(jobType, deviceKey, branchId, branchId) as any;

        if (existing) {
            this.updateRoute(existing.id, { printer_id: printerId, is_active: 1 });
            return;
        }

        this.createRoute({
            scope_type: 'WORKSTATION',
            scope_value: deviceKey,
            job_type: jobType as JobType,
            branch_id: branchId as any,
            printer_id: printerId,
            is_active: 1 as any
        });
    }

    async testPrinter(printerId: number, processNow = true) {
        const printer = this.db.prepare('SELECT * FROM printers WHERE id = ? AND is_active = 1').get(printerId) as any;
        if (!printer) throw new Error('Printer not found');

        const content = [
            'اختبار طباعة',
            'DMS SOULUTION',
            `الطابعة: ${printer.name}`,
            `الوقت: ${new Date().toLocaleString('ar-SY')}`
        ].join('\n');

        const job = this.enqueueDirectJob({
            printerId,
            type: 'TEST',
            payload: {
                printer_name: printer.name,
                time: new Date().toISOString()
            },
            content
        });

        const processResult = printer.type === 'NETWORK' && processNow
            ? await this.processQueue(10)
            : undefined;

        if (printer.type === 'NETWORK' && processNow) {
            const processedJob = this.getJobStatus(job.id) as any;
            if (processedJob?.error_message) {
                throw new Error(`فشل الاتصال بالطابعة: ${processedJob.error_message}`);
            }
        }

        return { success: true, job, processResult };
    }

    private validateNetworkTarget(rawHost?: string, rawPort?: number, emptyMessage = 'يرجى إدخال عنوان IP الخاص بالطابعة'): { host: string; port: number } {
        const host = String(rawHost || '').trim();
        if (!host) throw new Error(emptyMessage);
        if (/[\s\r\n/\\?#]/.test(host) || host.includes('://')) {
            throw new Error('عنوان الطابعة الشبكية غير صالح');
        }
        const normalizedHost = host.toLowerCase();
        if (normalizedHost === '0.0.0.0' || normalizedHost === '::' || normalizedHost === '169.254.169.254') {
            throw new Error('عنوان الطابعة الشبكية غير مسموح به');
        }
        const port = rawPort === undefined || rawPort === null ? 9100 : Number(rawPort);
        if (!Number.isInteger(port) || port < 1 || port > 65535) {
            throw new Error('رقم منفذ الطابعة غير صالح (1-65535)');
        }
        return { host, port };
    }

    async testConnection(input: { type: string; ip_address?: string; port?: number; windows_printer_name?: string }) {
        if (input.type === 'NETWORK') {
            const { host, port } = this.validateNetworkTarget(input.ip_address, input.port, 'يرجى إدخال عنوان IP الخاص بالطابعة');

            const start = Date.now();
            return new Promise((resolve, reject) => {
                const socket = new net.Socket();
                socket.setTimeout(4000);
                socket.on('connect', () => {
                    const latencyMs = Date.now() - start;
                    socket.destroy();
                    resolve({
                        success: true,
                        latencyMs,
                        message: `تم الاتصال بنجاح بالطابعة عبر المنفذ ${port} (زمن الاستجابة: ${latencyMs} مللي ثانية)`
                    });
                });
                socket.on('timeout', () => {
                    socket.destroy();
                    reject(new Error(`انتهت مهلة الاتصال (4000ms) بـ ${host}:${port}. تأكد من توصيل الكابل وتشغيل الطابعة.`));
                });
                socket.on('error', (err: any) => {
                    socket.destroy();
                    const code = err.code || err.message;
                    reject(new Error(`فشل الاتصال بـ ${host}:${port} (${code}). تحقق من الـ IP وتواجد الطابعة على نفس الشبكة.`));
                });
                socket.connect(port, host);
            });
        }

        if (input.type === 'USB' || input.type === 'WINDOWS') {
            const name = String(input.windows_printer_name || '').trim();
            if (!name) throw new Error('يرجى اختيار أو إدخال اسم طابعة Windows');
            return {
                success: true,
                message: `طابعة Windows «${name}» محددة وجاهزة للإرسال عبر خدمة الطباعة.`
            };
        }

        return { success: true, message: 'نوع الطابعة محدد وجاهز' };
    }

    async testUnsavedPrinter(input: {
        type: string;
        ip_address?: string;
        port?: number;
        windows_printer_name?: string;
        paper_width?: number;
        testType: 'mechanic' | 'receipt';
        openDrawer?: boolean;
        buzzer?: boolean;
        cut?: boolean;
    }) {
        if (input.type === 'NETWORK') {
            const { host, port } = this.validateNetworkTarget(input.ip_address, input.port, 'يرجى إدخال عنوان IP الخاص بطابعة الشبكة');

            let contentBuffer: Buffer;
            if (input.testType === 'mechanic') {
                const lines = [
                    '\n',
                    '================================',
                    '  DMS POS - اختبار ميكانيكا الطابعة',
                    '================================',
                    `الوقت: ${new Date().toLocaleTimeString('ar-EG')}`,
                    'فحص القاطع الآلي ونبضة الدرج/الجرس...',
                    '--------------------------------',
                    '\n\n\n'
                ].join('\n');
                const encoded = encodeEscPosText(lines);
                const bufs: Buffer[] = [
                    Buffer.from([0x1B, 0x40]) // ESC @ Init
                ];
                if (input.openDrawer) {
                    bufs.push(Buffer.from([0x1B, 0x70, 0x00, 0x19, 0xFA])); // Drawer kick
                }
                if (input.buzzer) {
                    bufs.push(Buffer.from([0x1B, 0x42, 0x03, 0x02])); // Kitchen buzzer
                }
                bufs.push(encoded.buffer);
                if (input.cut !== false) {
                    bufs.push(Buffer.from([0x1D, 0x56, 0x42, 0x00])); // Partial cut
                }
                contentBuffer = Buffer.concat(bufs);
            } else {
                const lines = [
                    '\n',
                    '================================',
                    '     مطعم تجريبي - DMS POS      ',
                    '================================',
                    `التاريخ: ${new Date().toLocaleDateString('ar-EG')}`,
                    `الوقت: ${new Date().toLocaleTimeString('ar-EG')}`,
                    '--------------------------------',
                    'الصنف            الكمية   السعر',
                    '--------------------------------',
                    'شاورما عربي دجاج    2    56.00',
                    'مشاوي مشكل عائلي   1   145.00',
                    'عصير رمان طبيعي    2    32.00',
                    '--------------------------------',
                    'المجموع الفرعي:         233.00',
                    'ضريبة القيمة المضافة 15%: 34.95',
                    'الإجمالي النهائي:       267.95 ر.س',
                    '================================',
                    '      شكراً لكم - فحص ناجح      ',
                    '\n\n\n\n'
                ].join('\n');
                const encoded = encodeEscPosText(lines);
                contentBuffer = Buffer.concat([
                    Buffer.from([0x1B, 0x40]),
                    encoded.buffer,
                    Buffer.from([0x1D, 0x56, 0x42, 0x00])
                ]);
            }

            return new Promise((resolve, reject) => {
                const socket = new net.Socket();
                socket.setTimeout(6000);
                socket.on('error', (err: any) => {
                    socket.destroy();
                    reject(new Error(`فشل الاتصال بالطابعة لإجراء الاختبار: ${err.message}`));
                });
                socket.on('timeout', () => {
                    socket.destroy();
                    reject(new Error('انتهت مهلة إرسال الاختبار إلى الطابعة'));
                });
                socket.connect(port, host, () => {
                    socket.write(contentBuffer, () => {
                        socket.end(() => {
                            resolve({
                                success: true,
                                message: input.testType === 'mechanic'
                                    ? 'تم إرسال أمر فحص الميكانيكا والقص إلى الطابعة بنجاح'
                                    : 'تم إرسال الفاتورة التجريبية إلى الطابعة بنجاح'
                            });
                        });
                    });
                });
            });
        }

        return { success: true, message: 'جاهز للإرسال عبر خدمة طباعة Windows' };
    }

    private updateJobStatus(id: string, status: PrintJobStatus, options: { processedAt?: boolean; clearError?: boolean } = {}) {
        this.db.prepare(`
            UPDATE print_jobs
            SET status = ?,
                processed_at = CASE WHEN ? THEN datetime('now') ELSE processed_at END,
                error_message = CASE WHEN ? THEN NULL ELSE error_message END,
                last_error = CASE WHEN ? THEN NULL ELSE last_error END,
                updated_at = datetime('now')
            WHERE id = ?
        `).run(status, options.processedAt ? 1 : 0, options.clearError ? 1 : 0, options.clearError ? 1 : 0, id);
    }

    private resolveRoute(input: EnqueueInput) {
        const allRoutes = this.db.prepare(`
            SELECT pr.*,
                   p.target AS printer_target, p.type AS printer_type,
                   p.device_id AS printer_device_id, p.paper_width AS printer_paper_width
            FROM printer_routes pr
            JOIN printers p ON p.id = pr.printer_id AND p.is_active = 1
            WHERE pr.is_active = 1
              AND pr.job_type = ?
              AND (pr.branch_id IS NULL OR pr.branch_id = ?)
            ORDER BY CASE WHEN pr.branch_id IS NULL THEN 2 ELSE 1 END,
            CASE scope_type
                WHEN 'CATEGORY' THEN 1
                WHEN 'STATION' THEN 2
                WHEN 'REPORT' THEN 3
                WHEN 'WORKSTATION' THEN 4
                WHEN 'DEFAULT' THEN 5
                ELSE 6
            END
        `).all(
            input.type,
            input.branchId ?? null
        ) as any[];

        // A station reaches network printers and its own local printers through its
        // generic routes (DEFAULT/STATION/WORKSTATION/REPORT). Department (CATEGORY)
        // routes are an explicit operator choice and may point to ANY printer: a local
        // printer owned by another station is served by that station's print agent.
        const stationKey = String(input.workstationKey ?? '').trim();
        const stationCanReach = (route: any) => !stationKey
            || String(route.printer_type) === 'NETWORK'
            || String(route.printer_device_id || '') === stationKey;
        const categoryRoutes = allRoutes;
        const routes = allRoutes.filter(stationCanReach);

        const kitchenCapable = (route: any) => ['KITCHEN', 'BAR'].includes(String(route.printer_target || '').toUpperCase());

        if (input.type === 'KOT') {
            // A CATEGORY route is an explicit operator choice (Departments page), so it
            // may target ANY active printer (shawarma, broasted, bar, label...).
            // Kitchen paper prefers CATEGORY, then STATION, then this station's
            // own WORKSTATION route, then DEFAULT — but strictly on kitchen-capable
            // printers (KITCHEN/BAR). A KOT route pointing at a CASHIER/LABEL printer
            // is skipped so kitchen paper can never hijack the revenue printer.
            if (input.categoryIds && input.categoryIds.length > 0) {
                const match = categoryRoutes.find(route => route.scope_type === 'CATEGORY' && input.categoryIds!.includes(Number(route.scope_value)));
                if (match) return match;
            }
            if (input.station) {
                const match = routes.find(route => route.scope_type === 'STATION' && kitchenCapable(route) && String(route.scope_value).toUpperCase() === input.station!.toUpperCase());
                if (match) return match;
            }
            if (input.workstationKey) {
                const normalizedKey = input.workstationKey.trim();
                const match = routes.find(route => route.scope_type === 'WORKSTATION' && kitchenCapable(route) && String(route.scope_value) === normalizedKey);
                if (match) return match;
            }
            const defaultRoute = routes.find(route => route.scope_type === 'DEFAULT' && kitchenCapable(route));
            if (defaultRoute) return defaultRoute;
            // Deliberately no silent fallback to a CASHIER printer: resolveFallbackPrinter
            // for KOT only considers KITCHEN targets, otherwise it throws.
            return this.resolveFallbackPrinter(input.type, input.branchId ?? null, input.workstationKey);
        }

        // RECEIPT / REPORT / TEST: a cashier station always prefers its own
        // WORKSTATION route before any branch fallback. CATEGORY/STATION scopes
        // are kitchen semantics and are never consulted for receipt paper.
        // Legacy NETWORK printers keep working through the shared pre-filter above.
        if (input.workstationKey) {
            const normalizedKey = input.workstationKey.trim();
            const match = routes.find(route => route.scope_type === 'WORKSTATION' && String(route.scope_value) === normalizedKey);
            if (match) return match;
        }
        if (input.reportName && input.type === 'REPORT') {
            const match = routes.find(route => route.scope_type === 'REPORT' && String(route.scope_value) === input.reportName);
            if (match) return match;
        }
        const defaultRoute = routes.find(route => route.scope_type === 'DEFAULT');
        if (defaultRoute) return defaultRoute;

        return this.resolveFallbackPrinter(input.type, input.branchId ?? null, input.workstationKey);
    }

    private resolveFallbackPrinter(type: JobType, branchId: number | null, workstationKey?: string) {
        const targetMap: Record<JobType, string> = {
            KOT: 'KITCHEN',
            RECEIPT: 'CASHIER',
            REPORT: 'CASHIER',
            TEST: 'CASHIER'
        };
        const target = targetMap[type];
        const printer = this.db.prepare(`
            SELECT *
            FROM printers
            WHERE is_active = 1
              AND target = ?
              AND (branch_id IS NULL OR branch_id = ?)
              AND (? IS NULL OR type = 'NETWORK' OR device_id = ?)
            ORDER BY CASE WHEN branch_id = ? THEN 1 ELSE 2 END, id ASC
            LIMIT 1
        `).get(target, branchId ?? null, workstationKey ?? null, workstationKey ?? null, branchId ?? null) as any;
        return printer ? { printer_id: printer.id } : null;
    }

    private getDefaultTemplateId(type: string, printerId?: number | null) {
        const printerWidth = printerId
            ? Number((this.db.prepare('SELECT paper_width FROM printers WHERE id = ?').get(printerId) as any)?.paper_width) === 58 ? 58 : 80
            : null;
        if (type === 'RECEIPT' && printerWidth) {
            const widthDefault = this.db.prepare(`
                SELECT id, system_key
                FROM print_templates
                WHERE type = 'RECEIPT' AND is_default = 1 AND is_active = 1
                  AND (paper_width = ? OR paper_width IS NULL)
                ORDER BY CASE WHEN paper_width = ? THEN 0 ELSE 1 END, id DESC
                LIMIT 1
            `).get(printerWidth, printerWidth) as { id: number; system_key?: string | null } | undefined;
            if (widthDefault && !widthDefault.system_key) return widthDefault.id;
            if (widthDefault?.system_key) {
                const expectedKey = printerWidth === 58
                    ? PRINT_TEMPLATE_SYSTEM_KEYS.receipt58
                    : PRINT_TEMPLATE_SYSTEM_KEYS.receipt80;
                const widthPreset = this.db.prepare(`
                    SELECT id FROM print_templates
                    WHERE system_key = ? AND type = 'RECEIPT' AND is_active = 1
                    LIMIT 1
                `).get(expectedKey) as { id: number } | undefined;
                return widthPreset?.id ?? widthDefault.id;
            }
        }
        const currentDefault = this.db.prepare(`
            SELECT id, system_key
            FROM print_templates
            WHERE type = ? AND is_default = 1 AND is_active = 1
            ORDER BY id
            LIMIT 1
        `).get(type) as { id: number; system_key?: string | null } | undefined;
        if (!currentDefault) return null;

        // A user-created/customized default has no system key and must always win.
        // System presets may safely follow the physical paper width of the printer.
        if (!currentDefault.system_key || !printerId) return currentDefault.id;
        let systemKey: string | null = null;
        if (type === 'RECEIPT') {
            systemKey = printerWidth === 58
                ? PRINT_TEMPLATE_SYSTEM_KEYS.receipt58
                : PRINT_TEMPLATE_SYSTEM_KEYS.receipt80;
        } else if (type === 'KOT') {
            systemKey = PRINT_TEMPLATE_SYSTEM_KEYS.kitchenAdaptive;
        }
        if (!systemKey) return currentDefault.id;

        const matchingPreset = this.db.prepare(`
            SELECT id FROM print_templates
            WHERE system_key = ? AND type = ? AND is_active = 1
            LIMIT 1
        `).get(systemKey, type) as { id: number } | undefined;
        return matchingPreset?.id ?? currentDefault.id;
    }

    private applyTemplateProfile(template: any, payload: Record<string, any>, jobType?: JobType): Record<string, any> {
        const effectivePayload = { ...(payload || {}) };
        const effectiveType = jobType ? this.mapTemplateType(jobType) : template?.type;

        // Keep upgraded Arabic templates compatible with jobs or customized
        // templates created by earlier releases, which used the generic
        // `items`/`receipt_items` fields rather than `receipt_items_table`.
        if (effectiveType === 'KOT') {
            if (effectivePayload.kitchen_items == null && effectivePayload.items != null) {
                effectivePayload.kitchen_items = effectivePayload.items;
            }
            if (effectivePayload.items == null && effectivePayload.kitchen_items != null) {
                effectivePayload.items = effectivePayload.kitchen_items;
            }
            return this.sanitizeKitchenPayload(effectivePayload);
        }

        if (!template || effectiveType !== 'RECEIPT') return effectivePayload;

        const receiptItems = effectivePayload.receipt_items ?? effectivePayload.items;
        if (effectivePayload.receipt_items == null && receiptItems != null) {
            effectivePayload.receipt_items = receiptItems;
        }
        if (effectivePayload.items == null && receiptItems != null) {
            effectivePayload.items = receiptItems;
        }
        if (effectivePayload.receipt_items_table == null && receiptItems != null) {
            const escapedItems = String(receiptItems)
                .replace(/&/g, '&amp;')
                .replace(/</g, '&lt;')
                .replace(/>/g, '&gt;')
                .replace(/"/g, '&quot;')
                .replace(/\r?\n/g, '<br>');
            effectivePayload.receipt_items_table = `<tr><td colspan="4" style="border:1px solid #000; padding:5px; text-align:right;">${escapedItems}</td></tr>`;
        }

        const profileFields: Array<[string, string]> = [
            ['restaurant_name', 'restaurant_name'],
            ['receipt_header', 'receipt_header'],
            ['receipt_phone', 'receipt_phone'],
            ['receipt_address', 'receipt_address'],
            ['receipt_footer', 'footer_message']
        ];

        for (const [column, payloadKey] of profileFields) {
            if (template[column] !== null && template[column] !== undefined) {
                effectivePayload[payloadKey] = this.escapePrintHtml(String(template[column]));
            }
        }
        if (this.toFlag(template.show_phone, 1) === 0) effectivePayload.receipt_phone = '';
        if (this.toFlag(template.show_address, 1) === 0) effectivePayload.receipt_address = '';
        const line = (value: unknown, style = '') => {
            const text = String(value || '').trim();
            return text
                ? `<div style="text-align:center; overflow-wrap:anywhere; unicode-bidi:plaintext;${style}">${text}</div>`
                : '';
        };
        const hasTemplateProfile = profileFields.some(([column]) => template[column] !== null && template[column] !== undefined);
        const safeProfileValue = (column: string, payloadKey: string) => (
            template[column] !== null && template[column] !== undefined
                ? String(effectivePayload[payloadKey] || '')
                : this.escapePrintHtml(effectivePayload[payloadKey])
        );
        if (hasTemplateProfile || effectivePayload.receipt_identity_block == null) {
            effectivePayload.receipt_identity_block = [
                line(safeProfileValue('restaurant_name', 'restaurant_name'), 'font-size:14pt; font-weight:900;'),
                line(safeProfileValue('receipt_header', 'receipt_header'), 'font-size:9pt;'),
                line(this.escapePrintHtml(effectivePayload.branch_name), 'font-size:9pt; font-weight:700;'),
                line(safeProfileValue('receipt_address', 'receipt_address'), 'font-size:8.5pt;'),
                effectivePayload.receipt_phone
                    ? line(`هاتف: ${safeProfileValue('receipt_phone', 'receipt_phone')}`, 'font-size:8.5pt; direction:rtl;')
                    : ''
            ].filter(Boolean).join('');
        }
        if (hasTemplateProfile || effectivePayload.receipt_footer_block == null) {
            effectivePayload.receipt_footer_block = effectivePayload.footer_message
                ? line(safeProfileValue('receipt_footer', 'footer_message'), 'font-size:9pt; white-space:pre-wrap;')
                : '';
        }
        if (effectivePayload.receipt_meta_block == null) {
            const metaRow = (label: string, value: unknown, ltr = false) => {
                const text = String(value || '').trim();
                if (!text) return '';
                return `<div style="display:flex; flex-wrap:wrap; justify-content:space-between; gap:0.5mm 1.5mm;"><span>${label}</span><bdi${ltr ? ' dir="ltr"' : ''} style="font-weight:700; unicode-bidi:${ltr ? 'isolate' : 'plaintext'}; overflow-wrap:anywhere;">${this.escapePrintHtml(text)}</bdi></div>`;
            };
            effectivePayload.receipt_meta_block = [
                metaRow('رقم الطلب:', effectivePayload.order_number, true),
                metaRow('التاريخ:', effectivePayload.order_date || effectivePayload.created_at, true),
                metaRow('الوقت:', effectivePayload.order_time, true),
                metaRow('الكاشير:', effectivePayload.cashier),
                metaRow('نوع الطلب:', effectivePayload.order_type),
                metaRow('الطاولة:', effectivePayload.table_number, true),
                effectivePayload.customer_name ? metaRow('الزبون:', effectivePayload.customer_name) : '',
                (effectivePayload.customer_phone || effectivePayload.delivery_phone) ? metaRow('الهاتف:', effectivePayload.customer_phone || effectivePayload.delivery_phone, true) : '',
                effectivePayload.delivery_address ? metaRow('العنوان:', effectivePayload.delivery_address) : ''
            ].filter(Boolean).join('');
        }
        if (effectivePayload.receipt_items_80 == null || effectivePayload.receipt_items_58 == null) {
            const escapedItems = this.escapePrintHtml(receiptItems ?? '').replace(/\r?\n/g, '<br>');
            const fallbackItems = `<div style="box-sizing:border-box; width:100%; border:0.25mm solid #000; padding:1mm; white-space:normal; overflow-wrap:anywhere; unicode-bidi:plaintext;">${escapedItems}</div>`;
            effectivePayload.receipt_items_80 ??= fallbackItems;
            effectivePayload.receipt_items_58 ??= fallbackItems;
        }
        const currency = this.escapePrintHtml(effectivePayload.currency_code || '');
        const numericAmount = (value: unknown) => {
            const normalized = String(value ?? '').replace(/,/g, '').replace(/[^0-9.-]/g, '');
            const parsed = Number(normalized);
            return Number.isFinite(parsed) ? parsed : 0;
        };
        const amountText = (value: unknown) => {
            const escaped = this.escapePrintHtml(value ?? '0');
            const alreadyHasCurrency = currency && String(value ?? '').includes(String(effectivePayload.currency_code || ''));
            return `${escaped}${currency && !alreadyHasCurrency ? ` ${currency}` : ''}`;
        };
        const amountRow = (label: string, value: unknown, options: { force?: boolean; showZero?: boolean; strong?: boolean } = {}) => {
            const raw = String(value ?? '').trim();
            if (!options.force && !raw) return '';
            if (!options.force && numericAmount(value) === 0 && !options.showZero) return '';
            return `<div style="display:flex; flex-wrap:wrap; justify-content:space-between; gap:0.5mm 1mm;${options.strong ? 'font-size:11.5pt;font-weight:900;border-top:0.25mm solid #000;margin-top:0.8mm;padding-top:0.8mm;' : ''}"><span>${label}</span><bdi dir="ltr" style="white-space:nowrap;unicode-bidi:isolate;">${amountText(raw || '0')}</bdi></div>`;
        };
        effectivePayload.receipt_totals_block = [
            amountRow('المجموع الفرعي:', effectivePayload.subtotal, { force: true }),
            amountRow('الخصم:', effectivePayload.discount),
            amountRow('الخدمة:', effectivePayload.service_charge, { showZero: this.toFlag(template.show_zero_service, 0) === 1 }),
            amountRow('الضريبة:', effectivePayload.tax ?? effectivePayload.tax_amount, { showZero: this.toFlag(template.show_zero_tax, 0) === 1 }),
            amountRow('الإكرامية:', effectivePayload.tips),
            amountRow('الإجمالي النهائي:', effectivePayload.total ?? '0', { force: true, strong: true })
        ].filter(Boolean).join('');
        if (effectivePayload.receipt_payment_block == null) {
            const status = String(effectivePayload.payment_status || '').trim();
            const method = String(effectivePayload.payment_method || '').trim();
            effectivePayload.receipt_payment_block = [
                status ? `<div>حالة الدفع: ${this.escapePrintHtml(status)}</div>` : '',
                method ? `<div>طريقة الدفع: ${this.escapePrintHtml(method)}</div>` : ''
            ].filter(Boolean).join('');
        }
        return effectivePayload;
    }

    private sanitizeKitchenPayload(payload: Record<string, any>): Record<string, any> {
        const allowedKeys = new Set([
            'restaurant_name', 'branch_name', 'order_id', 'order_number',
            'created_at', 'order_date', 'order_time', 'cashier',
            'table_number', 'order_type', 'order_type_code',
            'delivery_status', 'delivery_phone', 'delivery_address',
            'customer_name', 'customer_phone',
            'items', 'kitchen_items', 'kitchen_items_table', 'kitchen_items_compact',
            'kitchen_section', 'kitchen_section_block',
            'shared_items', 'shared_items_table', 'shared_items_block',
            'shared_sections_block', 'shared_order', 'notes',
            'kot_header_block', 'kot_meta_block', 'kot_order_notes_block'
        ]);
        const sanitized: Record<string, any> = {};
        for (const [key, value] of Object.entries(payload)) {
            if (allowedKeys.has(key)) sanitized[key] = value;
        }

        const kitchenItems = sanitized.kitchen_items ?? sanitized.items ?? '';
        sanitized.kitchen_items = kitchenItems;
        sanitized.items = kitchenItems;
        return sanitized;
    }

    private escapePrintHtml(value: unknown): string {
        return String(value ?? '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;');
    }

    private mapTemplateType(type: JobType) {
        if (type === 'REPORT') return 'Z_REPORT';
        return type;
    }

    private renderTemplate(template: string, payload: Record<string, any>) {
        const rendered = template.replace(/\{\{\s*([\w.]+)\s*\}\}/g, (_match, key) => {
            const value = key.split('.').reduce((acc: any, part: string) => acc?.[part], payload);
            if (value === undefined || value === null) return '';
            return String(value);
        });
        // Drop header lines left empty (no address / phone configured in settings).
        return rendered
            .replace(/<div[^>]*>\s*هاتف:\s*<\/div>\s*/g, '')
            .replace(/<div style="font-size:9pt;">\s*<\/div>\s*/g, '');
    }

    /**
     * Historical and user-authored receipt templates may predate order notes.
     * Preserve their content, but never silently discard a persisted operational
     * note: append the already escaped block only when the template has no notes
     * placeholder of its own. This keeps customized layouts intact and avoids
     * duplicating notes in modern presets.
     */
    private renderTemplateForJob(template: string, payload: Record<string, any>, jobType: JobType) {
        const rendered = this.renderTemplate(template, payload);
        if (jobType !== 'RECEIPT') return rendered;

        const notesBlock = String(payload.receipt_order_notes_block || '').trim();
        if (!notesBlock) return rendered;
        if (/\{\{\s*(?:receipt_order_notes_block|notes)\s*\}\}/i.test(template)) return rendered;

        const sectionClose = rendered.lastIndexOf('</section>');
        if (sectionClose >= 0) {
            return `${rendered.slice(0, sectionClose)}${notesBlock}${rendered.slice(sectionClose)}`;
        }
        const divClose = rendered.lastIndexOf('</div>');
        if (divClose >= 0) {
            return `${rendered.slice(0, divClose)}${notesBlock}${rendered.slice(divClose)}`;
        }
        return `${rendered}\n${notesBlock}`;
    }

    private stripHtmlForNetwork(content: string): string {
        if (!/<[^>]+>/.test(content)) return content;
        // Convert HTML table to plain text table
        let text = content;
        // Replace table rows with newlines and separators
        text = text.replace(/<tr[^>]*>/gi, '\n| ');
        text = text.replace(/<\/tr>/gi, ' |');
        text = text.replace(/<\/td>\s*<td[^>]*>/gi, ' | ');
        text = text.replace(/<td[^>]*>/gi, '');
        text = text.replace(/<\/td>/gi, '');
        text = text.replace(/<th[^>]*>/gi, '');
        text = text.replace(/<\/th>/gi, ' | ');
        text = text.replace(/<\/thead>/gi, '\n');
        text = text.replace(/<\/tbody>/gi, '');
        text = text.replace(/<table[^>]*>/gi, '\n');
        text = text.replace(/<\/table>/gi, '\n');
        text = text.replace(/<div[^>]*>/gi, '\n');
        text = text.replace(/<\/div>/gi, '');
        let prev: string;
        do {
            prev = text;
            text = text.replace(/<[^>]*>/g, '');
        } while (text !== prev);
        const entityMap: Record<string, string> = {
            '&amp;': '&',
            '&lt;': '<',
            '&gt;': '>',
            '&quot;': '"'
        };
        text = text.replace(/&(amp|lt|gt|quot);/g, (entity) => entityMap[entity] ?? entity);
        // Collapse multiple newlines and trim
        text = text.replace(/\n\s*\n/g, '\n').replace(/[ \t]+/g, ' ').trim();
        return text;
    }

    private sendToNetworkPrinter(printer: any, content: string) {
        if (!printer.ip_address) {
            throw new Error('Printer IP address is missing');
        }
        const plainText = this.stripHtmlForNetwork(content);
        const port = printer.port || 9100;
        const socket = new net.Socket();
        const encoded = encodeEscPosText(plainText);
        const init = Buffer.from([0x1b, 0x40]);
        // ESC t 23 selects Windows-1256. Only sent for non-ASCII content so
        // pure-English jobs keep their previous byte stream unchanged.
        const arabicCodePage = encoded.needsArabicCodePage
            ? Buffer.from([0x1b, 0x74, 0x17])
            : Buffer.alloc(0);
        const cut = Buffer.from([0x1d, 0x56, 0x41, 0x00]);
        const output = Buffer.concat([init, arabicCodePage, encoded.buffer, Buffer.from('\n\n'), cut]);

        return new Promise<void>((resolve, reject) => {
            let stage: 'CONNECTING' | 'CONNECTED' | 'WRITE_STARTED' | 'WRITE_COMPLETED' = 'CONNECTING';
            let settled = false;

            const failWithStage = (err: unknown) => {
                if (settled) return;
                settled = true;
                clearTimeout(timeout);
                const enriched = err instanceof Error ? err : new Error(String(err));
                (enriched as any).printStage = stage;
                reject(enriched);
            };

            const timeout = setTimeout(() => {
                socket.destroy();
                failWithStage(new Error('Print timeout'));
            }, 5000);

            socket.once('error', (err) => {
                failWithStage(err);
            });
            socket.connect(port, printer.ip_address, () => {
                stage = 'CONNECTED';
                stage = 'WRITE_STARTED';
                socket.write(output, (writeErr) => {
                    if (writeErr) {
                        failWithStage(writeErr);
                        return;
                    }
                    stage = 'WRITE_COMPLETED';
                    socket.end();
                });
            });
            socket.on('close', () => {
                if (settled) return;
                clearTimeout(timeout);
                if (stage === 'WRITE_COMPLETED') {
                    settled = true;
                    resolve();
                } else {
                    failWithStage(new Error(`Socket closed at stage ${stage}`));
                }
            });
        });
    }
}
