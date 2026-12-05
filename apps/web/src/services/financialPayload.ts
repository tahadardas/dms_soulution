/**
 * Pure payload normalisation shared by the pending-operation ledger and the outbox, so both
 * compare the same frozen intent.
 */
import type { FinancialOperationType } from './financialStateEngine';

const FORBIDDEN_CREDENTIAL_KEYS = new Set([
    'managerpassword',
    'managerusername',
    'password',
    'currentpassword',
    'newpassword',
    'accesstoken',
    'refreshtoken',
    'token',
    'authorization',
    'recoverycode',
    'clientsubmittedat',
    'clientorderuuid',
    'clientoperationuuid'
]);

const OPERATION_ALLOWLIST: Record<FinancialOperationType, readonly string[]> = {
    POS_ORDER: [
        'sessionId', 'items', 'tableId', 'tableNumber', 'notes', 'orderType',
        'paymentMode', 'paymentMethod', 'customerId', 'customerName', 'customerPhone',
        'deliveryPersonName', 'deliveryPhone', 'deliveryCourierPhone', 'deliveryAddress',
        'deliveryNotes', 'deliveryCourierId', 'deliveryCourierOneTime',
        'deliveryCommissionAmount', 'deliveryCommissionType',
        'discountAmount', 'discountType', 'discountRuleId', 'couponCode',
        'discountReason', 'serviceCharge', 'tipsAmount',
        'receiptIntent', 'kitchenIntent', 'printNow', 'printTypes'
    ],
    POS_ADD_ITEMS: ['orderId', 'items', 'notes', 'sessionId'],
    POS_CASH_IN: ['sessionId', 'amount', 'reason', 'method'],
    POS_CASH_OUT: ['sessionId', 'amount', 'reason', 'method'],
    POS_RETURN: ['orderId', 'sessionId', 'reason', 'items'],
    POS_TABLE_SETTLEMENT: ['orderId', 'sessionId', 'paymentMethod', 'amount', 'customerId', 'notes'],
    POS_DELIVERY_COLLECTION: ['orderId', 'sessionId', 'paymentMethod', 'amount', 'notes'],
    POS_VOID: ['orderId', 'sessionId', 'reason'],
    INVENTORY_ADJUST: ['type', 'branch_id', 'branchId', 'product_id', 'productId', 'quantity', 'quantityDelta', 'unit_cost', 'unitCost', 'reason', 'reference_id', 'referenceId', 'description'],
    INVENTORY_TRANSFER: ['from_branch_id', 'fromBranchId', 'to_branch_id', 'toBranchId', 'product_id', 'productId', 'quantity', 'items', 'reason', 'reference_id', 'referenceId', 'description'],
    SALES_INVOICE_CREATE: ['customer_id', 'branch_id', 'date', 'notes', 'discount_amount', 'lines'],
    SALES_INVOICE_POST: ['invoiceId'],
    PURCHASE_INVOICE_CREATE: ['supplier_id', 'branch_id', 'invoice_number', 'date', 'notes', 'discount_amount', 'landed_cost_amount', 'lines'],
    PURCHASE_INVOICE_POST: ['invoiceId'],
    SALES_INVOICE_PAYMENT: ['invoiceId', 'account_id', 'amount', 'date', 'payment_method', 'reference_number', 'notes'],
    SALES_INVOICE_RETURN: ['invoiceId', 'reason'],
    PURCHASE_INVOICE_RETURN: ['invoiceId', 'reason'],
    SUPPLIER_PAYMENT: ['supplier_id', 'branch_id', 'account_id', 'amount', 'date', 'payment_method', 'reference_number', 'notes'],
    JOURNAL_POST: ['entryId'],
    INVENTORY_SETTLE: ['product_id', 'branch_id', 'actualQuantity', 'reason'],
    CUSTOMER_RECEIPT: ['customer_id', 'branch_id', 'account_id', 'amount', 'date', 'payment_method', 'reference_number', 'notes'],
    COURIER_COMMISSION_PAY: ['courierId', 'fromDate', 'toDate', 'orderIds'],
    INVENTORY_WASTE: ['branchId', 'productId', 'quantity', 'reasonCode', 'reason', 'referenceId', 'notes'],
    OPENING_BALANCE_POST: ['date', 'description', 'lines']
};

export function sanitizeFinancialOperationPayload(
    operationType: FinancialOperationType,
    rawPayload: Record<string, unknown>
): Record<string, unknown> {
    const allowed = new Set(OPERATION_ALLOWLIST[operationType] || []);
    const clean: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(rawPayload || {})) {
        if (value === undefined) continue;
        if (FORBIDDEN_CREDENTIAL_KEYS.has(key.toLowerCase())) continue;
        if (allowed.size > 0 && !allowed.has(key)) continue;
        clean[key] = stripNestedSecrets(value);
    }
    return clean;
}

function stripNestedSecrets(value: unknown): unknown {
    if (value === null || value === undefined || typeof value !== 'object') return value;
    if (Array.isArray(value)) return value.map(item => stripNestedSecrets(item));
    const result: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
        if (val === undefined) continue;
        if (FORBIDDEN_CREDENTIAL_KEYS.has(key.toLowerCase())) continue;
        result[key] = stripNestedSecrets(val);
    }
    return result;
}

export function canonicalizeFinancialPayload(value: unknown): string {
    if (value === null || value === undefined || typeof value !== 'object') {
        return JSON.stringify(value ?? null);
    }
    if (Array.isArray(value)) {
        return '[' + value.map(v => canonicalizeFinancialPayload(v)).join(',') + ']';
    }
    const entries = Object.entries(value as Record<string, unknown>)
        .filter(([, v]) => v !== undefined)
        .sort(([a], [b]) => a.localeCompare(b));
    return '{' + entries.map(([k, v]) => JSON.stringify(k) + ':' + canonicalizeFinancialPayload(v)).join(',') + '}';
}

export function fingerprintFinancialPayload(
    operationType: FinancialOperationType,
    rawPayload: Record<string, unknown>
): string {
    return canonicalizeFinancialPayload(sanitizeFinancialOperationPayload(operationType, rawPayload));
}
