import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import GridLayout, { verticalCompactor } from 'react-grid-layout';
import type { LayoutItem } from 'react-grid-layout';
import type { POSLayout, POSLayoutWidget } from '@dms/shared';
import { renderWidget, WidgetContext } from './POSWidgetRegistry';
import 'react-grid-layout/css/styles.css';
import 'react-resizable/css/styles.css';

interface POSLayoutRendererProps {
    layout: POSLayout;
    widgetCtx: WidgetContext;
    isDraggable?: boolean;
    isResizable?: boolean;
    onLayoutChange?: (widgets: POSLayoutWidget[]) => void;
    compactType?: 'vertical' | 'horizontal' | null;
}

export const POSLayoutRenderer: React.FC<POSLayoutRendererProps> = ({
    layout,
    widgetCtx,
    isDraggable = false,
    isResizable = false,
    onLayoutChange,
    compactType = 'vertical'
}) => {
    const { i18n } = useTranslation();
    const contentDir = i18n.dir();
    const containerRef = useRef<HTMLDivElement>(null);
    const [containerWidth, setContainerWidth] = useState(1200);
    useEffect(() => {
        const element = containerRef.current;
        if (!element) return;
        const update = () => setContainerWidth(Math.max(320, Math.floor(element.clientWidth)));
        update();
        const observer = new ResizeObserver(update);
        observer.observe(element);
        return () => observer.disconnect();
    }, []);
    const visibleWidgets = useMemo(
        () => layout.widgets.filter(w => w.visible !== false),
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
            static: widget.locked || (!isDraggable && !isResizable),
            isDraggable: isDraggable && !widget.locked,
            isResizable: isResizable && !widget.locked
        })),
        [visibleWidgets, isDraggable, isResizable]
    );

    const handleLayoutChange = (newLayout: readonly LayoutItem[]) => {
        if (!onLayoutChange) return;
        const updated = layout.widgets.map(w => {
            const found = newLayout.find((l: LayoutItem) => l.i === w.id);
            if (found) {
                return { ...w, x: found.x, y: found.y, w: found.w, h: found.h };
            }
            return w;
        });
        onLayoutChange(updated);
    };

    if (visibleWidgets.length === 0) {
        return (
            <div className="pos-layout-empty" style={{
                display: 'flex', alignItems: 'center', justifyContent: 'center',
                height: '100%', color: 'var(--pos-text-secondary)', fontSize: 14
            }}>
                لا توجد عناصر مرئية في التخطيط
            </div>
        );
    }

    return (
        <div ref={containerRef} className="pos-layout-renderer" dir="ltr" style={{ width: '100%', height: '100%', overflow: 'auto' }}>
            <GridLayout
                layout={gridLayout}
                gridConfig={gridConfig}
                width={containerWidth}
                autoSize={true}
                compactor={compactType === 'vertical' ? verticalCompactor : undefined}
                onLayoutChange={handleLayoutChange}
                dragConfig={{ handle: '.pos-widget-drag-handle' }}
            >
                {visibleWidgets.map(widget => (
                    <div key={widget.id} className="pos-widget-frame" dir={contentDir} data-widget-id={widget.id} data-widget-type={widget.type}>
                        {renderWidget(widget, widgetCtx)}
                    </div>
                ))}
            </GridLayout>
        </div>
    );
};
