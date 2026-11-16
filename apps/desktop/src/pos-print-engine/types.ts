/**
 * POS Print Engine - Core Types & Contracts
 * Supporting TYSSO PRP-250C (USB via Windows RAW Spooler) & Xprinter XP-Q838L (LAN via TCP)
 */

export type PrinterTransportType = 'tcp' | 'winspool';

export type CutType = 'full' | 'partial' | 'none';

export interface PrinterProfile {
    /** Unique profile identifier, e.g. 'ty-sso-usb' or 'xprinter-lan' */
    id: string;
    /** Display name */
    name: string;
    /** Transport protocol: 'tcp' for LAN / Network or 'winspool' for Windows Print Spooler RAW */
    transport: PrinterTransportType;
    /** Target: IP address (e.g. '192.168.1.80') for TCP, or Windows Printer Queue name for WinSpool */
    target: string;
    /** TCP port, typically 9100 */
    port?: number;
    /** Printable dots per line: standard 80mm is 576 dots; 512 dots for compact / 58mm / compatibility */
    dotsPerLine: number;
    /** Number of line feeds before cutting */
    feedLinesBeforeCut?: number;
    /** Paper cut mode */
    cutType?: CutType;
    /** Whether to trigger cash drawer pulse (pin 2/5) on cashier receipts */
    openCashDrawer?: boolean;
    /** Whether to beep/buzzer (useful for kitchen KOT alerts) */
    buzzer?: boolean;
    /** Socket or spooler write timeout in milliseconds */
    timeoutMs?: number;
}

export interface ReceiptItem {
    id?: string | number;
    name: string;
    qty: number;
    unitPrice: number;
    totalPrice: number;
    notes?: string;
    category?: string;
    modifiers?: string[];
}

export interface ReceiptTax {
    name: string;
    rate?: number;
    amount: number;
}

export interface ReceiptPayment {
    method: 'cash' | 'card' | 'online' | string;
    amount: number;
}

export interface ReceiptHeader {
    restaurantName: string;
    branchName?: string;
    address?: string;
    phone?: string;
    taxNumber?: string;
    crNumber?: string;
    logoUrl?: string;
}

export interface ReceiptOrder {
    orderNumber: string;
    invoiceNumber?: string;
    date: string;
    time: string;
    cashierName?: string;
    serverName?: string;
    tableNumber?: string | number;
    orderType?: 'dine_in' | 'takeaway' | 'delivery';
}

export interface ReceiptCustomer {
    name?: string;
    phone?: string;
    address?: string;
}

export interface ReceiptFooter {
    notes?: string;
    qrCodeData?: string;
    barcode?: string;
    wifiPassword?: string;
}

export interface ReprintInfo {
    actorName: string;
    reason: string;
    reprintAt: string;
}

export interface ReceiptData {
    header: ReceiptHeader;
    order: ReceiptOrder;
    customer?: ReceiptCustomer;
    items: ReceiptItem[];
    subtotal: number;
    discount?: {
        amount: number;
        label?: string;
    };
    serviceCharge?: number;
    taxes: ReceiptTax[];
    total: number;
    payments: ReceiptPayment[];
    change?: number;
    footer?: ReceiptFooter;
    isReprint?: boolean;
    reprintInfo?: ReprintInfo;
}

export interface KitchenReceiptItem {
    name: string;
    qty: number;
    notes?: string;
    modifiers?: string[];
}

export interface KitchenReceiptData {
    order: ReceiptOrder;
    station?: string;
    items: KitchenReceiptItem[];
    notes?: string;
    isReprint?: boolean;
    reprintInfo?: ReprintInfo;
}

/**
 * Print Job Lifecycle States:
 * - queued: Job saved locally, dispatch has not started.
 * - rendering: Raster/HTML conversion in progress; recoverable upon app restart.
 * - dispatching: Transmission started or about to start. Network drop transitions to review_required.
 * - accepted_not_confirmed: Transmission delivered to TCP socket or WinSpool buffer.
 * - review_required: Communication interrupted after send started. User/manager must inspect physical paper before retrying.
 * - failed_before_send: Failed before data dispatch started (e.g. raster failure, offline host unreachable).
 */
export type PrintJobState =
    | 'queued'
    | 'rendering'
    | 'dispatching'
    | 'accepted_not_confirmed'
    | 'review_required'
    | 'failed_before_send';

export type PrintJobType = 'RECEIPT' | 'KOT' | 'REPORT' | 'TEST';

export interface PrintJob {
    id: string;
    idempotencyKey: string;
    documentId: string;
    printerId: string;
    jobType: PrintJobType;
    jobState: PrintJobState;
    payload: ReceiptData | KitchenReceiptData | Record<string, any>;
    attempts: number;
    lastError?: string;
    createdAt: string;
    updatedAt: string;
}

export interface PrintAudit {
    id: string;
    printJobId: string;
    actorId?: string;
    action: string;
    reason?: string;
    createdAt: string;
}

export interface IPrintJobStore {
    saveJob(job: PrintJob): Promise<void>;
    getJobByIdempotencyKey(key: string): Promise<PrintJob | null>;
    getJobById(id: string): Promise<PrintJob | null>;
    updateJobState(id: string, state: PrintJobState, error?: string): Promise<void>;
    incrementAttempts(id: string): Promise<number>;
    recordAudit(audit: PrintAudit): Promise<void>;
    listPendingJobs(printerId?: string): Promise<PrintJob[]>;
}

export interface PrintOptions {
    openDrawer?: boolean;
    buzzer?: boolean;
    reprintReason?: string;
    actorId?: string;
    actorName?: string;
}
