import type { Database } from 'better-sqlite3';
import { tableExists } from '../introspect';
import type { Migration } from '../migrate';

function defaultRestaurantLayout(): string {
    return JSON.stringify({
        version: 1,
        grid: { columns: 12, rowHeight: 72, gap: 8 },
        widgets: [
            { id: 'top-bar', type: 'POS_TOP_BAR', x: 0, y: 0, w: 12, h: 1, locked: true, required: true, visible: true, props: {} },
            { id: 'status-bar', type: 'POS_STATUS_BAR', x: 0, y: 1, w: 12, h: 1, locked: false, required: false, visible: true, props: {} },
            { id: 'category-bar', type: 'CATEGORY_BAR', x: 0, y: 2, w: 12, h: 1, locked: false, required: false, visible: true, props: {} },
            { id: 'product-grid', type: 'PRODUCT_GRID', x: 0, y: 3, w: 8, h: 5, locked: false, required: true, visible: true, props: {} },
            { id: 'cart-panel', type: 'CART_PANEL', x: 8, y: 3, w: 4, h: 5, locked: false, required: true, visible: true, props: {} },
            { id: 'payment-actions', type: 'PAYMENT_ACTIONS', x: 8, y: 8, w: 4, h: 1, locked: true, required: true, visible: true, props: {} },
            { id: 'pending-sync', type: 'PENDING_SYNC_STATUS', x: 0, y: 8, w: 8, h: 1, locked: true, required: true, visible: true, props: {} }
        ]
    });
}

function defaultFastFoodLayout(): string {
    return JSON.stringify({
        version: 1,
        grid: { columns: 12, rowHeight: 72, gap: 8 },
        widgets: [
            { id: 'top-bar', type: 'POS_TOP_BAR', x: 0, y: 0, w: 12, h: 1, locked: true, required: true, visible: true, props: {} },
            { id: 'category-bar', type: 'CATEGORY_BAR', x: 0, y: 1, w: 12, h: 1, locked: false, required: false, visible: true, props: {} },
            { id: 'search-box', type: 'SEARCH_BOX', x: 0, y: 2, w: 12, h: 1, locked: false, required: false, visible: true, props: {} },
            { id: 'product-grid', type: 'PRODUCT_GRID', x: 0, y: 3, w: 7, h: 6, locked: false, required: true, visible: true, props: {} },
            { id: 'cart-panel', type: 'CART_PANEL', x: 7, y: 3, w: 5, h: 5, locked: false, required: true, visible: true, props: {} },
            { id: 'quick-actions', type: 'QUICK_ACTIONS', x: 7, y: 8, w: 5, h: 1, locked: false, required: false, visible: true, props: {} },
            { id: 'payment-actions', type: 'PAYMENT_ACTIONS', x: 7, y: 9, w: 5, h: 1, locked: true, required: true, visible: true, props: {} },
            { id: 'pending-sync', type: 'PENDING_SYNC_STATUS', x: 0, y: 9, w: 7, h: 1, locked: true, required: true, visible: true, props: {} }
        ]
    });
}

function defaultCafeLayout(): string {
    return JSON.stringify({
        version: 1,
        grid: { columns: 12, rowHeight: 72, gap: 8 },
        widgets: [
            { id: 'top-bar', type: 'POS_TOP_BAR', x: 0, y: 0, w: 12, h: 1, locked: true, required: true, visible: true, props: {} },
            { id: 'search-box', type: 'SEARCH_BOX', x: 0, y: 1, w: 12, h: 1, locked: false, required: false, visible: true, props: {} },
            { id: 'product-grid', type: 'PRODUCT_GRID', x: 0, y: 2, w: 12, h: 4, locked: false, required: true, visible: true, props: {} },
            { id: 'cart-panel', type: 'CART_PANEL', x: 0, y: 6, w: 7, h: 3, locked: false, required: true, visible: true, props: {} },
            { id: 'customer-selector', type: 'CUSTOMER_SELECTOR', x: 7, y: 6, w: 5, h: 2, locked: false, required: false, visible: true, props: {} },
            { id: 'payment-actions', type: 'PAYMENT_ACTIONS', x: 7, y: 8, w: 5, h: 1, locked: true, required: true, visible: true, props: {} },
            { id: 'pending-sync', type: 'PENDING_SYNC_STATUS', x: 0, y: 9, w: 12, h: 1, locked: true, required: true, visible: true, props: {} }
        ]
    });
}

function defaultDeliveryLayout(): string {
    return JSON.stringify({
        version: 1,
        grid: { columns: 12, rowHeight: 72, gap: 8 },
        widgets: [
            { id: 'top-bar', type: 'POS_TOP_BAR', x: 0, y: 0, w: 12, h: 1, locked: true, required: true, visible: true, props: {} },
            { id: 'delivery-panel', type: 'DELIVERY_PANEL', x: 0, y: 1, w: 4, h: 7, locked: false, required: false, visible: true, props: {} },
            { id: 'customer-selector', type: 'CUSTOMER_SELECTOR', x: 4, y: 1, w: 4, h: 2, locked: false, required: false, visible: true, props: {} },
            { id: 'search-box', type: 'SEARCH_BOX', x: 8, y: 1, w: 4, h: 1, locked: false, required: false, visible: true, props: {} },
            { id: 'product-grid', type: 'PRODUCT_GRID', x: 4, y: 3, w: 4, h: 5, locked: false, required: true, visible: true, props: {} },
            { id: 'cart-panel', type: 'CART_PANEL', x: 8, y: 2, w: 4, h: 5, locked: false, required: true, visible: true, props: {} },
            { id: 'payment-actions', type: 'PAYMENT_ACTIONS', x: 8, y: 7, w: 4, h: 1, locked: true, required: true, visible: true, props: {} },
            { id: 'pending-sync', type: 'PENDING_SYNC_STATUS', x: 0, y: 8, w: 12, h: 1, locked: true, required: true, visible: true, props: {} }
        ]
    });
}

function defaultCompactTabletLayout(): string {
    return JSON.stringify({
        version: 1,
        grid: { columns: 8, rowHeight: 64, gap: 6 },
        widgets: [
            { id: 'top-bar', type: 'POS_TOP_BAR', x: 0, y: 0, w: 8, h: 1, locked: true, required: true, visible: true, props: {} },
            { id: 'category-bar', type: 'CATEGORY_BAR', x: 0, y: 1, w: 8, h: 1, locked: false, required: false, visible: true, props: {} },
            { id: 'product-grid', type: 'PRODUCT_GRID', x: 0, y: 2, w: 8, h: 4, locked: false, required: true, visible: true, props: {} },
            { id: 'cart-panel', type: 'CART_PANEL', x: 0, y: 6, w: 8, h: 3, locked: false, required: true, visible: true, props: {} },
            { id: 'payment-actions', type: 'PAYMENT_ACTIONS', x: 0, y: 9, w: 5, h: 1, locked: true, required: true, visible: true, props: {} },
            { id: 'pending-sync', type: 'PENDING_SYNC_STATUS', x: 5, y: 9, w: 3, h: 1, locked: true, required: true, visible: true, props: {} }
        ]
    });
}

export const migration: Migration = {
    version: '0036',
    name: 'pos_layout_builder',
    up(db: Database): void {
        db.exec(`
            CREATE TABLE IF NOT EXISTS pos_layout_templates (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                description TEXT,
                layout_json TEXT NOT NULL,
                screen_type TEXT NOT NULL DEFAULT 'DESKTOP',
                mode TEXT NOT NULL DEFAULT 'RESTAURANT',
                is_system INTEGER NOT NULL DEFAULT 0,
                is_active INTEGER NOT NULL DEFAULT 1,
                created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                created_by INTEGER REFERENCES users(id)
            );

            CREATE TABLE IF NOT EXISTS pos_station_layouts (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                station_id TEXT NOT NULL UNIQUE,
                layout_template_id TEXT REFERENCES pos_layout_templates(id),
                layout_json TEXT,
                is_active INTEGER NOT NULL DEFAULT 1,
                created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                assigned_by INTEGER REFERENCES users(id)
            );

            CREATE TABLE IF NOT EXISTS pos_user_layout_preferences (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                user_id INTEGER NOT NULL REFERENCES users(id),
                station_id TEXT,
                layout_template_id TEXT REFERENCES pos_layout_templates(id),
                preferences_json TEXT,
                created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
            );

            CREATE UNIQUE INDEX IF NOT EXISTS idx_pos_user_prefs_unique
                ON pos_user_layout_preferences(user_id, COALESCE(station_id, '__global__'));

            CREATE INDEX IF NOT EXISTS idx_pos_station_layouts_station
                ON pos_station_layouts(station_id);
        `);

        if (!db.prepare("SELECT id FROM pos_layout_templates WHERE id = 'restaurant-default'").get()) {
            db.prepare(`
                INSERT INTO pos_layout_templates (id, name, description, layout_json, screen_type, mode, is_system, is_active)
                VALUES ('restaurant-default', 'Restaurant Default', 'تخطيط المطعم الافتراضي', ?, 'DESKTOP', 'RESTAURANT', 1, 1)
            `).run(defaultRestaurantLayout());
        }

        if (!db.prepare("SELECT id FROM pos_layout_templates WHERE id = 'fast-food-default'").get()) {
            db.prepare(`
                INSERT INTO pos_layout_templates (id, name, description, layout_json, screen_type, mode, is_system, is_active)
                VALUES ('fast-food-default', 'Fast Food Default', 'تخطيط الوجبات السريعة الافتراضي', ?, 'DESKTOP', 'FAST_FOOD', 1, 1)
            `).run(defaultFastFoodLayout());
        }

        if (!db.prepare("SELECT id FROM pos_layout_templates WHERE id = 'cafe-default'").get()) {
            db.prepare(`
                INSERT INTO pos_layout_templates (id, name, description, layout_json, screen_type, mode, is_system, is_active)
                VALUES ('cafe-default', 'Cafe Default', 'تخطيط الكافيه الافتراضي', ?, 'DESKTOP', 'CAFE', 1, 1)
            `).run(defaultCafeLayout());
        }

        if (!db.prepare("SELECT id FROM pos_layout_templates WHERE id = 'delivery-default'").get()) {
            db.prepare(`
                INSERT INTO pos_layout_templates (id, name, description, layout_json, screen_type, mode, is_system, is_active)
                VALUES ('delivery-default', 'Delivery Default', 'تخطيط التوصيل الافتراضي', ?, 'DESKTOP', 'DELIVERY', 1, 1)
            `).run(defaultDeliveryLayout());
        }

        if (!db.prepare("SELECT id FROM pos_layout_templates WHERE id = 'compact-tablet-default'").get()) {
            db.prepare(`
                INSERT INTO pos_layout_templates (id, name, description, layout_json, screen_type, mode, is_system, is_active)
                VALUES ('compact-tablet-default', 'Compact Tablet Default', 'تخطيط التابلت المدمج الافتراضي', ?, 'TABLET', 'CUSTOM', 1, 1)
            `).run(defaultCompactTabletLayout());
        }
    }
};
