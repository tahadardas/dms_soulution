import React, { useState, useMemo, useCallback, useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import GridLayout, { verticalCompactor } from 'react-grid-layout';
import type { LayoutItem } from 'react-grid-layout';
import type { POSLayout, POSLayoutWidget, POSLayoutWidgetType } from '@dms/shared';
import { REQUIRED_WIDGET_TYPES, LOCKED_WIDGET_TYPES } from '@dms/shared';
import { POSWidgetPalette } from './POSWidgetPalette';
import { POSLayoutToolbar } from './POSLayoutToolbar';
import { renderWidget } from './POSWidgetRegistry';
import type { WidgetContext } from './POSWidgetRegistry';

interface POSLayoutEditorProps {
    initialLayout: POSLayout;
    templateName: string;
    isSaving: boolean;
    onSave: (layout: POSLayout) => void;
    onCancel: () => void;
    onReset: () => void;
}

let widgetIdCounter = 0;
function generateWidgetId(type: string): string {
    widgetIdCounter += 1;
    return `${type.toLowerCase()}-${Date.now()}-${widgetIdCounter}`;
}

const EDITOR_WIDGET_CTX: WidgetContext = {
    onSaveOrder: () => {},
    onOpenSales: () => {},
    onOpenReturns: () => {},
    onOpenPending: () => {},
    onPrintLast: () => {},
    onSendKitchen: () => {},
    onCashIn: () => {},
    onCashOut: () => {},
    onEditItemNote: () => {},
    onAddProduct: () => {},
    onCloseSession: () => {},
    canCloseSession: false,
    isSubmitting: false,
    lastOrder: null,
    showExit: false,
    onLogout: () => {},
    onExit: () => {},
    session: null,
    formatCurrency: (v: number) => `${v.toFixed(2)}`,
    isEditorPreview: true
};

export const POSLayoutEditor: React.FC<POSLayoutEditorProps> = ({
    initialLayout,
    templateName,
    isSaving,
    onSave,
    onCancel,
    onReset
}) => {
    const { t, i18n } = useTranslation();
    const contentDir = i18n.dir();
    const [layout, setLayout] = useState<POSLayout>(() => JSON.parse(JSON.stringify(initialLayout)));
    const [showGrid, setShowGrid] = useState(true);
    const canvasRef = useRef<HTMLDivElement>(null);
    const [canvasWidth, setCanvasWidth] = useState(1200);

    useEffect(() => {
        const element = canvasRef.current;
        if (!element) return;
        const update = () => setCanvasWidth(Math.max(320, Math.floor(element.clientWidth)));
        update();
        const observer = new ResizeObserver(update);
        observer.observe(element);
        return () => observer.disconnect();
    }, []);

    const hasUnsavedChanges = useMemo(() =>
        JSON.stringify(layout) !== JSON.stringify(initialLayout),
        [layout, initialLayout]
    );

    const visibleWidgets = useMemo(
        () => layout.widgets.filter(w => w.visible !== false),
        [layout.widgets]
    );

    const existingTypes = useMemo(
        () => layout.widgets.map(w => w.type),
        [layout.widgets]
    );

    const gridConfig = useMemo(() => ({
        cols: layout.grid?.columns || 12,
        rowHeight: layout.grid?.rowHeight || 72,
        margin: [layout.grid?.gap || 8, layout.grid?.gap || 8] as [number, number],
        containerPadding: [layout.grid?.gap || 8, layout.grid?.gap || 8] as [number, number],
        maxRows: Infinity
    }), [layout.grid]);

    const gridLayout: readonly LayoutItem[] = useMemo(() =>
        visibleWidgets.map(widget => ({
            i: widget.id,
            x: widget.x,
            y: widget.y,
            w: widget.w,
            h: widget.h,
            static: widget.locked,
            isDraggable: !widget.locked,
            isResizable: !widget.locked
        })),
        [visibleWidgets]
    );

    const handleLayoutChange = useCallback((newGridLayout: readonly LayoutItem[]) => {
        setLayout(prev => ({
            ...prev,
            widgets: prev.widgets.map(w => {
                const found = newGridLayout.find((l: LayoutItem) => l.i === w.id);
                if (found) {
                    return { ...w, x: found.x, y: found.y, w: found.w, h: found.h };
                }
                return w;
            })
        }));
    }, []);

    const handleAddWidget = useCallback((type: POSLayoutWidgetType) => {
        const maxY = Math.max(0, ...layout.widgets.map(w => w.y + w.h));
        const newWidget: POSLayoutWidget = {
            id: generateWidgetId(type),
            type,
            x: 0,
            y: maxY,
            w: 3,
            h: 3,
            locked: LOCKED_WIDGET_TYPES.includes(type),
            required: REQUIRED_WIDGET_TYPES.includes(type),
            visible: true,
            props: {}
        };
        setLayout(prev => ({
            ...prev,
            widgets: [...prev.widgets, newWidget]
        }));
    }, [layout.widgets]);

    const handleRemoveWidget = useCallback((widgetId: string) => {
        setLayout(prev => {
            const widget = prev.widgets.find(w => w.id === widgetId);
            if (widget?.required) return prev;
            return {
                ...prev,
                widgets: prev.widgets.filter(w => w.id !== widgetId && !w.required)
            };
        });
    }, []);

    const handleSave = useCallback(() => {
        const missingRequired = REQUIRED_WIDGET_TYPES.filter(
            (reqType) => !layout.widgets.some((w) => w.type === reqType && w.visible !== false && w.w > 0 && w.h > 0)
        );
        if (missingRequired.length > 0) {
            setLayout(prev => {
                const patched = prev.widgets.map(w =>
                    REQUIRED_WIDGET_TYPES.includes(w.type)
                        ? { ...w, visible: true, w: Math.max(2, w.w), h: Math.max(2, w.h) }
                        : w
                );
                const nextLayout = { ...prev, widgets: patched };
                onSave(nextLayout);
                return nextLayout;
            });
            return;
        }
        onSave(layout);
    }, [layout, onSave]);

    return (
        <div className="pos-layout-editor">
            <POSLayoutToolbar
                templateName={templateName}
                isSaving={isSaving}
                hasUnsavedChanges={hasUnsavedChanges}
                onSave={handleSave}
                onCancel={onCancel}
                onReset={onReset}
                onToggleGrid={() => setShowGrid(prev => !prev)}
                showGrid={showGrid}
            />
            <div className="pos-layout-editor__body">
                <POSWidgetPalette
                    onAddWidget={handleAddWidget}
                    existingTypes={existingTypes}
                />
                <div ref={canvasRef} className="pos-layout-editor__canvas" dir="ltr" style={{ position: 'relative' }}>
                    <GridLayout
                        layout={gridLayout}
                        gridConfig={gridConfig}
                        width={canvasWidth}
                        autoSize={true}
                        compactor={verticalCompactor}
                        onLayoutChange={handleLayoutChange}
                        dragConfig={{ handle: '.pos-widget-drag-handle' }}
                    >
                        {visibleWidgets.map(widget => (
                            <div
                                key={widget.id}
                                className="pos-widget-frame"
                                dir={contentDir}
                                data-widget-id={widget.id}
                                data-widget-type={widget.type}
                                style={{ position: 'relative', overflow: 'visible' }}
                            >
                                <div
                                    className="pos-widget-drag-handle"
                                    style={{
                                        position: 'absolute', top: 0, left: 0, right: 0,
                                        height: 24, background: 'rgba(0,0,0,0.05)',
                                        zIndex: 5, cursor: widget.locked ? 'not-allowed' : 'grab',
                                        display: 'flex', alignItems: 'center', padding: '0 8px',
                                        fontSize: 11, color: '#666', gap: 6
                                    }}
                                >
                                    <span>{widget.type}</span>
                                    {widget.required && (
                                        <span style={{ color: 'var(--pos-danger)', fontSize: 10 }}>
                                            ({t('posLayout.required', 'required')})
                                        </span>
                                    )}
                                    <div style={{ flex: 1 }} />
                                    {!widget.required && (
                                        <button
                                            onClick={(e) => { e.stopPropagation(); handleRemoveWidget(widget.id); }}
                                            style={{ background: 'none', border: 'none', cursor: 'pointer', fontSize: 14, color: 'var(--pos-danger)', padding: 0, lineHeight: 1 }}
                                            title={t('posLayout.removeWidget', 'Remove')}
                                        >
                                            ✕
                                        </button>
                                    )}
                                </div>
                                {renderWidget(widget, EDITOR_WIDGET_CTX)}
                            </div>
                        ))}
                    </GridLayout>
                </div>
            </div>
        </div>
    );
};
