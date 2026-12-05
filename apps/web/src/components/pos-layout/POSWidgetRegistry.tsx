import React from 'react';
import type { POSLayoutWidget } from '@dms/shared';
import type { CartTotalsResult } from '../../lib/posPricing';
import { POSTopBar } from '../../pages/pos-components/POSTopBar';
import { POSQuickActions } from '../../pages/pos-components/POSQuickActions';
import { CartPanel } from '../../pages/pos-components/CartPanel';
import { OrderPad } from '../../pages/pos-components/OrderPad';
import { POSStatusBar, type POSSessionStats } from '../../pages/pos-components/POSStatusBar';
import { DeliveryPanel } from '../../pages/pos-components/DeliveryPanel';
import { CustomerSelector } from '../../pages/pos-components/CustomerSelector';

export interface WidgetContext {
    onSaveOrder: () => void;
    onOpenSales: () => void;
    onOpenReturns: () => void;
    onOpenPending: () => void;
    onPrintLast: () => void;
    onSendKitchen: () => void;
    onCashIn: () => void;
    onCashOut: () => void;
    onEditItemNote: (item: any) => void;
    onAddProduct: (product: any) => void;
    onCloseSession: () => void;
    canCloseSession: boolean;
    isSubmitting: boolean;
    lastOrder: any;
    hasPendingCart?: boolean;
    showExit: boolean;
    onLogout: () => void;
    onExit: () => void;
    session: any;
    formatCurrency: (amount: number) => string;
    sessionStats?: POSSessionStats;
    cartProductIds?: Set<number>;
    cartTotals?: CartTotalsResult;
    inventoryRevision?: number;
    canReorderProducts?: boolean;
    isEditorPreview?: boolean;
}

const PREVIEW_LABELS: Record<string, { icon: string; title: string; description: string }> = {
    POS_TOP_BAR: { icon: '▤', title: 'الشريط العلوي', description: 'الجلسة والمستخدم وحالة الاتصال' },
    POS_STATUS_BAR: { icon: '●', title: 'حالة الجلسة', description: 'ملخص المبيعات والصندوق' },
    PRODUCT_GRID: { icon: '▦', title: 'المنتجات والتصنيفات', description: 'البحث والتصنيفات وبطاقات المنتجات' },
    CART_PANEL: { icon: '🛒', title: 'سلة الطلب', description: 'الأصناف والكميات والملاحظات' },
    PAYMENT_ACTIONS: { icon: '✓', title: 'حفظ ودفع وطباعة', description: 'إجراءات إتمام الطلب' },
    QUICK_ACTIONS: { icon: '⚡', title: 'إجراءات سريعة', description: 'المبيعات والمرتجعات والطباعة' },
    DELIVERY_PANEL: { icon: '🚚', title: 'بيانات التوصيل', description: 'العنوان والهاتف والمندوب' },
    CUSTOMER_SELECTOR: { icon: '👤', title: 'اختيار الزبون', description: 'بحث وربط الزبون بالطلب' },
    PENDING_SYNC_STATUS: { icon: '↻', title: 'حالة المزامنة', description: 'الطلبات المحفوظة دون اتصال' },
    SESSION_SUMMARY: { icon: '▥', title: 'ملخص الجلسة', description: 'إحصاءات الوردية الحالية' }
};

function EditorWidgetPreview({ widget }: { widget: POSLayoutWidget }) {
    const preview = PREVIEW_LABELS[widget.type] || { icon: '□', title: widget.type, description: 'مكوّن مخصص' };
    return (
        <div className="pos-widget-preview">
            <span className="pos-widget-preview__icon">{preview.icon}</span>
            <strong>{preview.title}</strong>
            <small>{preview.description}</small>
        </div>
    );
}

function DefaultWidget({ widget: _widget }: { widget: POSLayoutWidget }) {
    return (
        <div className="pos-widget-placeholder" data-widget-type={_widget.type}>
            <span>{_widget.type}</span>
        </div>
    );
}

function TopBarWidget({ widget: _widget, ctx }: { widget: POSLayoutWidget; ctx: WidgetContext }) {
    return (
        <POSTopBar
            session={ctx.session}
            onLogout={ctx.onLogout}
            onExit={ctx.onExit}
            showExit={ctx.showExit}
            onCloseSession={ctx.onCloseSession}
            canCloseSession={ctx.canCloseSession}
        />
    );
}

function QuickActionsWidget({ widget: _widget, ctx }: { widget: POSLayoutWidget; ctx: WidgetContext }) {
    return (
        <POSQuickActions
            onOpenSales={ctx.onOpenSales}
            onOpenReturns={ctx.onOpenReturns}
            onOpenPending={ctx.onOpenPending}
            onPrintLast={ctx.onPrintLast}
            onSendKitchen={ctx.onSendKitchen}
            onCashIn={ctx.onCashIn}
            onCashOut={ctx.onCashOut}
            isSubmitting={ctx.isSubmitting}
            lastOrder={ctx.lastOrder}
            hasPendingCart={ctx.hasPendingCart}
        />
    );
}

function CartPanelWidget({ widget: _widget, ctx }: { widget: POSLayoutWidget; ctx: WidgetContext }) {
    return (
        <CartPanel
            onEditItemNote={ctx.onEditItemNote}
            isSubmitting={ctx.isSubmitting}
            onSubmit={ctx.onSaveOrder}
        />
    );
}

function ProductGridWidget({ widget: _widget, ctx }: { widget: POSLayoutWidget; ctx: WidgetContext }) {
    return (
        <OrderPad
            onAdd={ctx.onAddProduct}
            formatCurrency={ctx.formatCurrency}
            cartProductIds={ctx.cartProductIds}
            inventoryRevision={ctx.inventoryRevision}
            canReorderProducts={ctx.canReorderProducts}
        />
    );
}

function StatusBarWidget({ widget: _widget, ctx }: { widget: POSLayoutWidget; ctx: WidgetContext }) {
    return <POSStatusBar stats={ctx.sessionStats} />;
}

function DeliveryPanelWidget({ widget: _widget, ctx: _ctx }: { widget: POSLayoutWidget; ctx: WidgetContext }) {
    return <DeliveryPanel />;
}

function CustomerSelectorWidget({ widget: _widget, ctx: _ctx }: { widget: POSLayoutWidget; ctx: WidgetContext }) {
    return <CustomerSelector />;
}

type WidgetComponent = React.ComponentType<{ widget: POSLayoutWidget; ctx: WidgetContext }>;

const WIDGET_REGISTRY: Record<string, WidgetComponent> = {
    POS_TOP_BAR: TopBarWidget,
    POS_STATUS_BAR: StatusBarWidget,
    PRODUCT_GRID: ProductGridWidget,
    CATEGORY_BAR: DefaultWidget,
    SEARCH_BOX: DefaultWidget,
    CART_PANEL: CartPanelWidget,
    PAYMENT_ACTIONS: QuickActionsWidget,
    QUICK_ACTIONS: QuickActionsWidget,
    TABLE_SELECTOR: DefaultWidget,
    DELIVERY_PANEL: DeliveryPanelWidget,
    CUSTOMER_SELECTOR: CustomerSelectorWidget,
    DISCOUNT_COUPON_PANEL: DefaultWidget,
    ORDER_NOTES: DefaultWidget,
    LAST_ORDER_PANEL: DefaultWidget,
    PENDING_SYNC_STATUS: StatusBarWidget,
    PENDING_DELIVERY_PANEL: DefaultWidget,
    KITCHEN_PRINT_ACTIONS: DefaultWidget,
    SESSION_SUMMARY: StatusBarWidget
};

export function getWidgetComponent(type: string): WidgetComponent {
    return WIDGET_REGISTRY[type] || DefaultWidget;
}

export function renderWidget(widget: POSLayoutWidget, ctx: WidgetContext): React.ReactNode {
    if (ctx.isEditorPreview) return <EditorWidgetPreview widget={widget} />;
    const Component = getWidgetComponent(widget.type);
    return <Component widget={widget} ctx={ctx} />;
}
