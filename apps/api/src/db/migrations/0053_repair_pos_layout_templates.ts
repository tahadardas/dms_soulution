import type { Database } from 'better-sqlite3';
import type { Migration } from '../migrate';

type Widget = {
    id: string;
    type: string;
    x: number;
    y: number;
    w: number;
    h: number;
    locked?: boolean;
    required?: boolean;
    visible?: boolean;
    props?: Record<string, unknown>;
};

const widget = (id: string, type: string, x: number, y: number, w: number, h: number, required = false): Widget => ({
    id, type, x, y, w, h,
    locked: required && ['POS_TOP_BAR', 'PAYMENT_ACTIONS', 'PENDING_SYNC_STATUS'].includes(type),
    required,
    visible: true,
    props: {}
});

const layout = (columns: number, rowHeight: number, widgets: Widget[]) => JSON.stringify({
    version: 1,
    grid: { columns, rowHeight, gap: columns === 8 ? 6 : 8, breakpoints: { desktop: 1200, tablet: 768 } },
    widgets
});

const desktopBase = (productWidth = 8, cartWidth = 4): Widget[] => [
    widget('top-bar', 'POS_TOP_BAR', 0, 0, 12, 1, true),
    widget('product-grid', 'PRODUCT_GRID', 0, 1, productWidth, 7, true),
    widget('cart-panel', 'CART_PANEL', productWidth, 1, cartWidth, 6, true),
    widget('payment-actions', 'PAYMENT_ACTIONS', productWidth, 7, cartWidth, 1, true),
    widget('pending-sync', 'PENDING_SYNC_STATUS', 0, 8, 12, 1, true)
];

export const migration: Migration = {
    version: '0053',
    name: 'repair_pos_layout_templates',
    up(db: Database): void {
        const templates: Array<[string, string]> = [
            ['restaurant-default', layout(12, 72, [
                widget('top-bar', 'POS_TOP_BAR', 0, 0, 12, 1, true),
                widget('status-bar', 'POS_STATUS_BAR', 0, 1, 12, 1),
                widget('product-grid', 'PRODUCT_GRID', 0, 2, 8, 7, true),
                widget('cart-panel', 'CART_PANEL', 8, 2, 4, 6, true),
                widget('payment-actions', 'PAYMENT_ACTIONS', 8, 8, 4, 1, true),
                widget('pending-sync', 'PENDING_SYNC_STATUS', 0, 9, 12, 1, true)
            ])],
            ['fast-food-default', layout(12, 72, desktopBase(7, 5))],
            ['cafe-default', layout(12, 72, [
                widget('top-bar', 'POS_TOP_BAR', 0, 0, 12, 1, true),
                widget('product-grid', 'PRODUCT_GRID', 0, 1, 12, 5, true),
                widget('cart-panel', 'CART_PANEL', 0, 6, 7, 4, true),
                widget('customer-selector', 'CUSTOMER_SELECTOR', 7, 6, 5, 2),
                widget('payment-actions', 'PAYMENT_ACTIONS', 7, 8, 5, 1, true),
                widget('pending-sync', 'PENDING_SYNC_STATUS', 0, 10, 12, 1, true)
            ])],
            ['delivery-default', layout(12, 72, [
                widget('top-bar', 'POS_TOP_BAR', 0, 0, 12, 1, true),
                widget('delivery-panel', 'DELIVERY_PANEL', 0, 1, 4, 7),
                widget('product-grid', 'PRODUCT_GRID', 4, 1, 4, 7, true),
                widget('cart-panel', 'CART_PANEL', 8, 1, 4, 6, true),
                widget('payment-actions', 'PAYMENT_ACTIONS', 8, 7, 4, 1, true),
                widget('pending-sync', 'PENDING_SYNC_STATUS', 0, 8, 12, 1, true)
            ])],
            ['compact-tablet-default', layout(8, 64, [
                widget('top-bar', 'POS_TOP_BAR', 0, 0, 8, 1, true),
                widget('product-grid', 'PRODUCT_GRID', 0, 1, 8, 5, true),
                widget('cart-panel', 'CART_PANEL', 0, 6, 8, 4, true),
                widget('payment-actions', 'PAYMENT_ACTIONS', 0, 10, 8, 1, true),
                widget('pending-sync', 'PENDING_SYNC_STATUS', 0, 11, 8, 1, true)
            ])]
        ];

        const update = db.prepare(`
            UPDATE pos_layout_templates
            SET layout_json = ?, updated_at = CURRENT_TIMESTAMP
            WHERE id = ? AND is_system = 1
        `);
        for (const [id, json] of templates) update.run(json, id);
    }
};

export default migration;
