import { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import { POSLayout, POSLayoutSchema } from '@dms/shared';
import { useApi } from './useApi';
import { createPOSLayoutService } from '../services/posLayoutService';

const STATION_ID_KEY = 'pos_station_id';

function getStationId(): string | null {
    try {
        return localStorage.getItem(STATION_ID_KEY);
    } catch {
        return null;
    }
}

interface UsePOSLayoutResult {
    layout: POSLayout | null;
    source: string | null;
    loading: boolean;
    error: string | null;
    refresh: () => Promise<void>;
}

const FALLBACK_LAYOUT: POSLayout = {
    version: 1,
    grid: { columns: 12, rowHeight: 72, gap: 8, breakpoints: { desktop: 1200, tablet: 768 } },
    widgets: [
        { id: 'top-bar', type: 'POS_TOP_BAR', x: 0, y: 0, w: 12, h: 1, locked: true, required: true, visible: true, props: {} },
        { id: 'product-grid', type: 'PRODUCT_GRID', x: 0, y: 1, w: 8, h: 6, locked: false, required: true, visible: true, props: {} },
        { id: 'cart-panel', type: 'CART_PANEL', x: 8, y: 1, w: 4, h: 6, locked: false, required: true, visible: true, props: {} },
        { id: 'payment-actions', type: 'PAYMENT_ACTIONS', x: 8, y: 7, w: 4, h: 1, locked: true, required: true, visible: true, props: {} },
        { id: 'pending-sync', type: 'PENDING_SYNC_STATUS', x: 0, y: 7, w: 8, h: 1, locked: true, required: true, visible: true, props: {} }
    ]
};

export function usePOSLayout(): UsePOSLayoutResult {
    const api = useApi();
    const service = useMemo(() => createPOSLayoutService(api), [api]);
    const [layout, setLayout] = useState<POSLayout | null>(null);
    const [source, setSource] = useState<string | null>(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const mountedRef = useRef(true);

    const resolveLayout = useCallback(async () => {
        const stationId = getStationId();
        if (!stationId) {
            setLayout(FALLBACK_LAYOUT);
            setSource('builtin_default');
            setLoading(false);
            return;
        }

        try {
            const resolved = await service.getResolvedStationLayout(stationId);
            const parsed = POSLayoutSchema.parse(resolved.layout);
            if (!mountedRef.current) return;
            setLayout(parsed);
            setSource(resolved.source);
        } catch (err: any) {
            console.warn('[POSLayout] Failed to load layout, using fallback:', err);
            setLayout(FALLBACK_LAYOUT);
            setSource('builtin_default');
            setError(err?.message || 'فشل تحميل التخطيط');
        }
        if (mountedRef.current) setLoading(false);
    }, [service]);

    useEffect(() => {
        mountedRef.current = true;
        setLoading(true);
        resolveLayout();
        return () => { mountedRef.current = false; };
    }, [resolveLayout]);

    return { layout, source, loading, error, refresh: resolveLayout };
}
