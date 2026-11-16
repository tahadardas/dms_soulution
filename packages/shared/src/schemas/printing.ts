import { z } from 'zod';

export const PrinterTypeEnum = z.enum(['NETWORK', 'USB', 'WINDOWS', 'PDF']);
export const PrinterTargetEnum = z.enum(['CASHIER', 'KITCHEN', 'BAR', 'LABEL', 'HANDOVER']);

export const PrinterSchema = z.object({
    id: z.number().optional(),
    name: z.string(),
    type: PrinterTypeEnum,
    target: PrinterTargetEnum,
    ip_address: z.string().optional(),
    port: z.number().default(9100),
    is_active: z.boolean().default(true),
    branch_id: z.number().optional(),
    display_name: z.string().optional(),
    windows_printer_name: z.string().optional(),
    device_id: z.string().optional(),
    paper_width: z.number().default(80),
    printable_width_mm: z.number().optional(),
    margin_top_mm: z.number().optional(),
    margin_bottom_mm: z.number().optional(),
    cut_margin_mm: z.number().optional(),
    max_page_height_mm: z.number().optional(),
    receipt_template_id: z.number().nullable().optional(),
    kot_template_id: z.number().nullable().optional(),
    report_template_id: z.number().nullable().optional(),
});

export type Printer = z.infer<typeof PrinterSchema>;

export const PrintJobStatusEnum = z.enum(['PENDING', 'LOCKED', 'PRINTING', 'SUCCESS', 'FAILED', 'CANCELLED']);
export const PrintJobTypeEnum = z.enum(['RECEIPT', 'KOT', 'REPORT', 'TEST']);

export const PrinterRouteSchema = z.object({
    id: z.number().optional(),
    scope_type: z.enum(['CATEGORY', 'STATION', 'REPORT', 'DEFAULT', 'WORKSTATION']),
    scope_value: z.string().optional(),
    job_type: PrintJobTypeEnum,
    branch_id: z.number().optional(),
    printer_id: z.number(),
    template_id: z.number().optional(),
    is_active: z.boolean().default(true),
});

export type PrinterRoute = z.infer<typeof PrinterRouteSchema>;

export const PrintJobSchema = z.object({
    id: z.string().optional(), // UUID
    printer_id: z.number(),
    status: PrintJobStatusEnum.default('PENDING'),
    type: PrintJobTypeEnum,
    content: z.string().optional(), // Rendered ESC/POS/text payload
    payload: z.string().optional(), // JSON string payload for template rendering
    template_id: z.number().optional(),
    attempts: z.number().default(0),
    error_message: z.string().optional(),
    device_id: z.string().optional(),
    locked_by: z.string().optional(),
    locked_at: z.string().optional(),
    created_at: z.string().optional(),
    updated_at: z.string().optional(),
    processed_at: z.string().optional(),
    retries: z.number().default(0),
    retry_count: z.number().default(0),
    last_error: z.string().optional(),
    last_attempt_at: z.string().optional(),
});

export type PrintJob = z.infer<typeof PrintJobSchema>;

export const PrintTemplateTypeEnum = z.enum(['RECEIPT', 'KOT', 'Z_REPORT']);

export const PrintTemplateSchema = z.object({
    id: z.number().optional(),
    name: z.string(),
    type: PrintTemplateTypeEnum,
    content: z.string(),
    restaurant_name: z.string().nullable().optional(),
    receipt_header: z.string().nullable().optional(),
    receipt_phone: z.string().nullable().optional(),
    receipt_address: z.string().nullable().optional(),
    receipt_footer: z.string().nullable().optional(),
    system_key: z.string().nullable().optional(),
    paper_width: z.union([z.literal(58), z.literal(80)]).nullable().optional(),
    show_phone: z.boolean().default(true),
    show_address: z.boolean().default(true),
    show_zero_tax: z.boolean().default(false),
    show_zero_service: z.boolean().default(false),
    is_default: z.boolean().default(false),
    is_active: z.boolean().default(true),
    created_at: z.string().optional(),
    updated_at: z.string().optional(),
});

export type PrintTemplate = z.infer<typeof PrintTemplateSchema>;
