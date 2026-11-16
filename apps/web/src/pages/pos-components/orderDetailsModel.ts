import type { OrderDetail } from '../../types/orders';

export type OrderFinancialRowKey = 'subtotal' | 'discount' | 'tax' | 'service' | 'tips' | 'total';

export interface OrderFinancialRow {
    key: OrderFinancialRowKey;
    value: number;
}

const finiteNumber = (value: unknown): number | null => {
    const number = Number(value);
    return Number.isFinite(number) ? number : null;
};

export const normalizeOrderNotes = (notes: unknown): string[] => {
    if (typeof notes === 'string') {
        const content = notes.trim();
        return content ? [content] : [];
    }

    if (!Array.isArray(notes)) return [];

    return notes
        .map((note) => {
            if (typeof note === 'string') return note.trim();
            if (!note || typeof note !== 'object') return '';
            const content = (note as { content?: unknown }).content;
            return typeof content === 'string' ? content.trim() : '';
        })
        .filter(Boolean);
};

export const getOrderFinancialRows = (
    order: Pick<OrderDetail,
        | 'total_amount'
        | 'total_before_discount'
        | 'discount_amount'
        | 'tax_amount'
        | 'service_charge'
        | 'tips_amount'>
): OrderFinancialRow[] => {
    const rows: OrderFinancialRow[] = [];
    const subtotal = finiteNumber(order.total_before_discount);

    if (subtotal !== null && (subtotal !== 0 || Number(order.total_amount) === 0)) {
        rows.push({ key: 'subtotal', value: subtotal });
    }

    const optionalRows: Array<[OrderFinancialRowKey, unknown]> = [
        ['discount', order.discount_amount],
        ['tax', order.tax_amount],
        ['service', order.service_charge],
        ['tips', order.tips_amount]
    ];

    optionalRows.forEach(([key, rawValue]) => {
        const value = finiteNumber(rawValue);
        if (value !== null && value !== 0) rows.push({ key, value });
    });

    rows.push({ key: 'total', value: finiteNumber(order.total_amount) ?? 0 });
    return rows;
};
