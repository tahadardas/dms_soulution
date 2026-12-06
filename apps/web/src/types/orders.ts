export interface OrderLine {
    id: number;
    product_id: number;
    product_name: string;
    quantity: number;
    unit_price: number;
    total: number;
    notes?: string;
    returned_quantity?: number;
    addons?: Array<{
        addon_id: number | null;
        name: string;
        quantity: number;
        unit_price: number;
        total_price: number;
    }>;
}

export type OrderType = 'DINE_IN' | 'TAKEAWAY' | 'DELIVERY' | 'PHONE_PICKUP';
export type PaymentStatus = 'PAID' | 'UNPAID' | 'REFUNDED';
export type DeliveryStatus = 'OUT_FOR_DELIVERY' | 'DELIVERED' | 'AWAITING_PICKUP' | 'PICKED_UP' | null;
export type OrderStatus = 'COMPLETED' | 'VOID' | 'RETURNED' | 'PENDING_DELIVERY';

export interface Order {
    id: string;
    order_number: string;
    status: OrderStatus;
    total_amount: number;
    created_at: string;
    lines: OrderLine[];
    notes?: string;
    table_number?: string;
    discount_amount?: number;
    discount_type?: 'PERCENTAGE' | 'FIXED';
    order_type?: OrderType;
    payment_status?: PaymentStatus;
    delivery_status?: DeliveryStatus;
    delivery_person_name?: string;
    delivery_phone?: string;
    delivery_address?: string;
    delivery_notes?: string;
    collected_at?: string;
    collected_by?: number;
    items_count?: number;
}

export interface OrderNote {
    content: string;
    created_at: string;
}

export interface OrderDetail extends Omit<Order, 'notes'> {
    notes: OrderNote[] | string;
    branch_id?: number;
    total_before_discount?: number;
    tax_amount?: number;
    service_charge?: number;
    tips_amount?: number;
    payment_method?: 'CASH' | 'CARD' | 'TRANSFER' | 'CREDIT' | string;
    customer_name_snapshot?: string;
    customer_phone_snapshot?: string;
    currency_code?: string;
    session_id?: string;
    discount_input_value?: number | null;
    discount_rule_id?: number | null;
    coupon_id?: number | null;
    delivery_courier_id?: number | null;
    delivery_commission_type?: string | null;
    delivery_commission_value?: number | null;
    delivery_commission_amount?: number | null;
    edit?: { editable: boolean; windowMinutes: number; remainingSeconds: number; reason: string | null };
}

export interface PendingDeliveryOrder {
    id: string;
    order_number: string;
    created_at: string;
    total: number;
    order_type: OrderType;
    payment_status: PaymentStatus;
    delivery_status: DeliveryStatus;
    delivery_person_name?: string;
    delivery_phone?: string;
    delivery_address?: string;
    customer_name?: string;
    customer_phone?: string;
    items_count: number;
    /** What is still owed (order value minus completed payments); absent on older servers. */
    outstanding_amount?: number;
    currency_code?: string;
}

/** A prepaid delivery that has not been handed over yet: nothing is owed, only the handover is pending. */
export interface AwaitingDeliveryOrder {
    id: string;
    order_number: string;
    created_at: string;
    total: number;
    currency_code?: string;
    payment_method?: string;
    customer_name?: string;
    delivery_person_name?: string;
    delivery_address?: string;
}

export interface PendingDeliveryTotal {
    currencyCode: string;
    orderCount: number;
    totalOutstanding: number;
}

export interface PendingDeliverySummary {
    orderCount: number;
    /** Null when the orders span several currencies; those are never added together. */
    totalOutstanding: number | null;
    totalsByCurrency: PendingDeliveryTotal[];
}

export interface BulkDeliveryCollectionResult {
    success: boolean;
    batchId: string;
    collectedCount: number;
    totalCollected: number | null;
    totalsByCurrency: PendingDeliveryTotal[];
    idempotent?: boolean;
}

export interface ReturnRecord {
    id: string;
    original_order_id: string;
    reason: string;
    total_refund: number;
    created_at: string;
    order_number?: string;
    cashier_name?: string;
}
