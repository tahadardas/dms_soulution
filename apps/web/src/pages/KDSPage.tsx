import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { parseServerDate } from '../lib/serverDate';
import { Button, useToast } from '@dms/ui';
import { AlertTriangle, Maximize2, Minimize2, RefreshCw, Volume2, VolumeX } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useApi } from '../hooks/useApi';
import { useAppConfig } from '../context/AppConfigContext';
import { useAuth } from '../context/AuthContext';
import { useRealtimeEvents, type RealtimeConnectionState } from '../hooks/useRealtimeEvents';
import './KDSPage.css';

type TicketStatus = 'PENDING' | 'PREPARING' | 'READY' | 'SERVED' | 'CANCELLED';

type TicketLine = {
    id: number;
    product_name: string;
    quantity: number;
    note?: string | null;
    status: TicketStatus | 'CANCELLED';
};

type Ticket = {
    id: string;
    ticket_number: string;
    order_number?: string | null;
    table_number?: string | null;
    station_name?: string | null;
    status: TicketStatus;
    priority?: string;
    created_at: string;
    started_at?: string | null;
    ready_at?: string | null;
    lines: TicketLine[];
};

type KDSConnectionState = 'LOADING' | 'RECONNECTING' | 'LIVE' | 'STALE' | 'DISCONNECTED' | 'ERROR';

const waitMinutes = (createdAt: string) => {
    const diff = Date.now() - parseServerDate(createdAt).getTime();
    return Math.max(0, Math.floor(diff / 60000));
};

const KDSPage: React.FC = () => {
    const api = useApi();
    const { apiUrl } = useAppConfig();
    const { user } = useAuth();
    const scopeKey = `${apiUrl}|${user?.id ?? ''}|${user?.branch_id ?? ''}`;
    const scopeKeyRef = useRef(scopeKey);
    scopeKeyRef.current = scopeKey;
    const toast = useToast();
    const { t, i18n } = useTranslation();
    const [tickets, setTickets] = useState<Ticket[]>([]);
    const [statusFilter, setStatusFilter] = useState<'' | TicketStatus>('');
    const [loading, setLoading] = useState(false);
    const [connectionState, setConnectionState] = useState<KDSConnectionState>('LOADING');
    const [lastUpdatedAt, setLastUpdatedAt] = useState<Date | null>(null);
    const [loadError, setLoadError] = useState('');
    const [busyTicketIds, setBusyTicketIds] = useState<Record<string, boolean>>({});
    const hasLoadedRef = useRef(false);
    const sseWasDisconnectedRef = useRef(false);
    const coalescedRefreshRef = useRef<number | null>(null);
    const loadGenerationRef = useRef(0);
    const mutationGenerationRef = useRef(0);
    const loadAbortRef = useRef<AbortController | null>(null);
    const ticketLockRef = useRef<Set<string>>(new Set());
    const highlightTimersRef = useRef<Map<string, number>>(new Map());
    const statusFilterRef = useRef(statusFilter);
    statusFilterRef.current = statusFilter;
    const [soundEnabled, setSoundEnabled] = useState(() => window.localStorage.getItem('dms_kds_sound_enabled') !== 'false');
    const [isFullscreen, setIsFullscreen] = useState(Boolean(document.fullscreenElement));
    const [newTicketIds, setNewTicketIds] = useState<string[]>([]);
    const [clockTick, setClockTick] = useState(0);
    const [urgency, setUrgency] = useState({ warning: 10, critical: 20 });
    const eventTypes = useMemo(() => ['kitchen.ticket.created', 'kitchen.ticket.updated'], []);
    const statusLabels = useMemo<Record<TicketStatus, string>>(() => ({
        PENDING: t('kds.status.pending'),
        PREPARING: t('kds.status.preparing'),
        READY: t('kds.status.ready'),
        SERVED: t('kds.status.served'),
        CANCELLED: t('kds.status.cancelled')
    }), [t]);
    const filters = useMemo<Array<{ value: '' | TicketStatus; label: string }>>(() => [
        { value: '', label: t('kds.filters.all') },
        { value: 'PENDING', label: t('kds.status.pending') },
        { value: 'PREPARING', label: t('kds.status.preparing') },
        { value: 'READY', label: t('kds.status.ready') }
    ], [t]);

    const playNewTicketSound = useCallback(() => {
        if (!soundEnabled) return;
        try {
            const context = new AudioContext();
            const oscillator = context.createOscillator();
            const gain = context.createGain();
            oscillator.frequency.setValueAtTime(880, context.currentTime);
            gain.gain.setValueAtTime(0.0001, context.currentTime);
            gain.gain.exponentialRampToValueAtTime(0.22, context.currentTime + 0.02);
            gain.gain.exponentialRampToValueAtTime(0.0001, context.currentTime + 0.35);
            oscillator.connect(gain);
            gain.connect(context.destination);
            oscillator.start();
            oscillator.stop(context.currentTime + 0.36);
            oscillator.addEventListener('ended', () => context.close().catch(() => undefined));
        } catch {
            // Browsers may block audio until the operator interacts with the page.
        }
    }, [soundEnabled]);

    const scheduleRefreshRef = useRef<() => void>(() => {});

    const loadTickets = useCallback(async (options: { isReconnect?: boolean } = {}) => {
        loadAbortRef.current?.abort();
        const controller = new AbortController();
        loadAbortRef.current = controller;
        const generation = loadGenerationRef.current + 1;
        loadGenerationRef.current = generation;
        const requestedFilter = statusFilter;
        const requestedScope = scopeKey;

        if (!hasLoadedRef.current) setLoading(true);
        else if (options.isReconnect) setConnectionState('RECONNECTING');

        try {
            const params = new URLSearchParams();
            if (requestedFilter) params.set('status', requestedFilter);
            const data = await api<{ items: Ticket[] }>(
                `/kds/tickets${params.toString() ? `?${params}` : ''}`,
                { signal: controller.signal }
            );
            if (
                controller.signal.aborted
                || loadGenerationRef.current !== generation
                || statusFilterRef.current !== requestedFilter
                || scopeKeyRef.current !== requestedScope
            ) {
                return;
            }
            if (generation < mutationGenerationRef.current) {
                // Do not let a pre-mutation GET overwrite a newer local PATCH/serve state; trigger fresh sync.
                scheduleRefreshRef.current();
                return;
            }
            setTickets(data.items || []);
            hasLoadedRef.current = true;
            setLastUpdatedAt(new Date());
            setLoadError('');
            setConnectionState('LIVE');
        } catch (err: any) {
            if (controller.signal.aborted || err?.name === 'AbortError' || loadGenerationRef.current !== generation) {
                return;
            }
            const msg = err?.message || t('kds.errors.load', 'تعذر تحديث طلبات المطبخ');
            setLoadError(msg);
            setConnectionState(hasLoadedRef.current ? 'STALE' : 'ERROR');
        } finally {
            if (!controller.signal.aborted && loadGenerationRef.current === generation) {
                setLoading(false);
            }
        }
    }, [api, scopeKey, statusFilter, t]);

    useEffect(() => {
        // A new filter, user, branch or server starts empty: nothing from the old scope may linger.
        setTickets([]);
        setLastUpdatedAt(null);
        setLoadError('');
        setConnectionState('LOADING');
        hasLoadedRef.current = false;
        void loadTickets();
        return () => {
            loadAbortRef.current?.abort();
            if (coalescedRefreshRef.current !== null) {
                window.clearTimeout(coalescedRefreshRef.current);
                coalescedRefreshRef.current = null;
            }
        };
    }, [loadTickets]);

    useEffect(() => {
        return () => {
            for (const timerId of highlightTimersRef.current.values()) {
                window.clearTimeout(timerId);
            }
            highlightTimersRef.current.clear();
        };
    }, []);

    useEffect(() => {
        api<{ kdsWarningMinutes?: number; kdsCriticalMinutes?: number }>('/settings/pos')
            .then(settings => setUrgency({
                warning: Math.max(1, Number(settings.kdsWarningMinutes || 10)),
                critical: Math.max(2, Number(settings.kdsCriticalMinutes || 20))
            }))
            .catch(() => undefined);
        const timer = window.setInterval(() => setClockTick(value => value + 1), 30_000);
        const onFullscreenChange = () => setIsFullscreen(Boolean(document.fullscreenElement));
        document.addEventListener('fullscreenchange', onFullscreenChange);
        return () => {
            window.clearInterval(timer);
            document.removeEventListener('fullscreenchange', onFullscreenChange);
        };
    }, [api]);

    useEffect(() => {
        window.localStorage.setItem('dms_kds_sound_enabled', String(soundEnabled));
    }, [soundEnabled]);

    const scheduleCoalescedRefresh = useCallback(() => {
        if (coalescedRefreshRef.current !== null) return;
        coalescedRefreshRef.current = window.setTimeout(() => {
            coalescedRefreshRef.current = null;
            void loadTickets();
        }, 150);
    }, [loadTickets]);
    scheduleRefreshRef.current = scheduleCoalescedRefresh;

    const handleRealtimeEvent = useCallback((event: { type: string; payload: Record<string, unknown> }) => {
        if (event.type === 'kitchen.ticket.created') {
            playNewTicketSound();
            const ticketId = String(event.payload.ticketId || event.payload.id || '');
            if (ticketId) {
                setNewTicketIds(previous => previous.includes(ticketId) ? previous : [...previous, ticketId]);
                const prevTimer = highlightTimersRef.current.get(ticketId);
                if (prevTimer !== undefined) window.clearTimeout(prevTimer);
                const timerId = window.setTimeout(() => {
                    highlightTimersRef.current.delete(ticketId);
                    setNewTicketIds(previous => previous.filter(id => id !== ticketId));
                }, 8_000);
                highlightTimersRef.current.set(ticketId, timerId);
            }
        }
        const ticketId = String(event.payload.ticketId || event.payload.id || '');
        const nextStatus = typeof event.payload.status === 'string' ? (event.payload.status as TicketStatus) : null;
        if (event.type === 'kitchen.ticket.updated' && ticketId && nextStatus) {
            setTickets(prev => {
                const idx = prev.findIndex(item => item.id === ticketId);
                if (idx === -1) {
                    scheduleCoalescedRefresh();
                    return prev;
                }
                const updated = [...prev];
                updated[idx] = { ...updated[idx], status: nextStatus };
                if (statusFilter && updated[idx].status !== statusFilter) {
                    return updated.filter(item => item.id !== ticketId);
                }
                return updated;
            });
            setLastUpdatedAt(new Date());
            return;
        }
        scheduleCoalescedRefresh();
    }, [playNewTicketSound, scheduleCoalescedRefresh, statusFilter]);

    const handleRealtimeConnectionChange = useCallback((state: RealtimeConnectionState) => {
        if (state === 'DISCONNECTED') {
            sseWasDisconnectedRef.current = true;
            setConnectionState(hasLoadedRef.current ? 'DISCONNECTED' : 'ERROR');
        } else if (state === 'CONNECTED') {
            const shouldResync = sseWasDisconnectedRef.current;
            sseWasDisconnectedRef.current = false;
            if (shouldResync) {
                setConnectionState('RECONNECTING');
                void loadTickets({ isReconnect: true });
            } else if (hasLoadedRef.current && !loadError) {
                setConnectionState('LIVE');
            }
        }
    }, [loadError, loadTickets]);

    useRealtimeEvents('/kds/events', eventTypes, handleRealtimeEvent, {
        onConnectionChange: handleRealtimeConnectionChange,
        scopeKey
    });

    const toggleFullscreen = async () => {
        try {
            if (document.fullscreenElement) await document.exitFullscreen();
            else await document.documentElement.requestFullscreen();
        } catch {
            toast.error(t('kds.errors.fullscreen'));
        }
    };

    const updateTicket = async (ticketId: string, status: TicketStatus) => {
        if (ticketLockRef.current.has(ticketId) || busyTicketIds[ticketId]) return;
        ticketLockRef.current.add(ticketId);
        setBusyTicketIds(prev => ({ ...prev, [ticketId]: true }));
        const requestedScope = scopeKeyRef.current;
        try {
            await api(`/kds/tickets/${ticketId}/status`, {
                method: 'PATCH',
                body: JSON.stringify({ status })
            });
            if (scopeKeyRef.current !== requestedScope) return;
            mutationGenerationRef.current = loadGenerationRef.current + 1;
            setTickets(prev => {
                if (statusFilterRef.current && status !== statusFilterRef.current) {
                    return prev.filter(item => item.id !== ticketId);
                }
                return prev.map(item => (item.id === ticketId ? { ...item, status } : item));
            });
            scheduleRefreshRef.current();
        } catch (err: any) {
            if (scopeKeyRef.current !== requestedScope) return;
            toast.error(err?.message || t('kds.errors.update'));
        } finally {
            ticketLockRef.current.delete(ticketId);
            setBusyTicketIds(prev => {
                const next = { ...prev };
                delete next[ticketId];
                return next;
            });
        }
    };

    const serveTicket = async (ticketId: string) => {
        if (ticketLockRef.current.has(ticketId) || busyTicketIds[ticketId]) return;
        ticketLockRef.current.add(ticketId);
        setBusyTicketIds(prev => ({ ...prev, [ticketId]: true }));
        const requestedScope = scopeKeyRef.current;
        try {
            await api(`/kds/tickets/${ticketId}/serve`, { method: 'POST' });
            if (scopeKeyRef.current !== requestedScope) return;
            mutationGenerationRef.current = loadGenerationRef.current + 1;
            setTickets(prev => prev.filter(item => item.id !== ticketId));
            scheduleRefreshRef.current();
        } catch (err: any) {
            if (scopeKeyRef.current !== requestedScope) return;
            toast.error(err?.message || t('kds.errors.serve'));
        } finally {
            ticketLockRef.current.delete(ticketId);
            setBusyTicketIds(prev => {
                const next = { ...prev };
                delete next[ticketId];
                return next;
            });
        }
    };

    const connectionLabels: Record<KDSConnectionState, string> = {
        LOADING: t('kds.connection.loading', 'جاري التحميل...'),
        RECONNECTING: t('kds.connection.reconnecting', 'جاري استعادة الاتصال والتحديث...'),
        LIVE: t('kds.connection.live', 'متصل لحظياً'),
        STALE: t('kds.connection.stale', 'بيانات قديمة — تعذر التحديث'),
        DISCONNECTED: t('kds.connection.disconnected', 'انقطع الاتصال اللحظي'),
        ERROR: t('kds.connection.error', 'خطأ في الاتصال بالخادم')
    };

    return (
        <div className="kds-page" dir={i18n.dir()} data-clock={clockTick} data-tour="kds-page">
            <div className="kds-page__header">
                <div>
                    <h1>{t('kds.title')}</h1>
                    <p>{t('kds.subtitle')}</p>
                </div>
                <div className="kds-page__controls">
                    <span className={`kds-connection-pill kds-connection-pill--${connectionState.toLowerCase()}`} role="status">
                        {connectionLabels[connectionState]}
                        {lastUpdatedAt && (
                            <small>
                                {' · '}
                                <bdi dir="ltr">{lastUpdatedAt.toLocaleTimeString()}</bdi>
                            </small>
                        )}
                    </span>
                    <Button variant="secondary" size="sm" onClick={() => void loadTickets()} disabled={loading}>
                        <RefreshCw size={16} />
                        {t('common.refresh')}
                    </Button>
                    <div className="kds-page__filters">
                        {filters.map(filter => (
                            <button
                                key={filter.value || 'all'}
                                type="button"
                                className={`kds-page__filter ${statusFilter === filter.value ? 'kds-page__filter--active' : ''}`}
                                onClick={() => setStatusFilter(filter.value)}
                            >
                                {filter.label}
                            </button>
                        ))}
                    </div>
                    <Button variant="secondary" size="sm" onClick={() => setSoundEnabled(value => !value)}>
                        {soundEnabled ? <Volume2 size={17} /> : <VolumeX size={17} />}
                        {soundEnabled ? t('kds.sound.on') : t('kds.sound.off')}
                    </Button>
                    <Button variant="secondary" size="sm" onClick={toggleFullscreen}>
                        {isFullscreen ? <Minimize2 size={17} /> : <Maximize2 size={17} />}
                        {isFullscreen ? t('kds.fullscreen.exit') : t('kds.fullscreen.enter')}
                    </Button>
                </div>
            </div>

            {loadError && (
                <div className="kds-page__banner-error" role="alert">
                    <AlertTriangle size={18} />
                    <span>{loadError}</span>
                    <Button variant="secondary" size="sm" onClick={() => void loadTickets()}>
                        {t('common.retry', 'إعادة المحاولة')}
                    </Button>
                </div>
            )}

            {loading && tickets.length === 0 ? (
                <div className="kds-page__empty" role="status">{t('kds.loading')}</div>
            ) : tickets.length === 0 ? (
                <div className="kds-page__empty">{t('kds.empty')}</div>
            ) : (
                <div className="kds-page__grid" data-tour="kds-orders">
                    {tickets.map(ticket => {
                        const waiting = waitMinutes(ticket.created_at);
                        const isCriticalWait = waiting >= urgency.critical;
                        const isWarningWait = !isCriticalWait && waiting >= urgency.warning;
                        const urgencyClass = isCriticalWait
                            ? 'kds-ticket--critical'
                            : isWarningWait ? 'kds-ticket--warning' : '';
                        const isTicketBusy = Boolean(busyTicketIds[ticket.id]);
                        return (
                        <article key={ticket.id} className={`kds-ticket kds-ticket--${ticket.status.toLowerCase()} ${urgencyClass} ${newTicketIds.includes(ticket.id) ? 'kds-ticket--new' : ''}`}>
                            <header className="kds-ticket__header">
                                <div>
                                    <strong><bdi dir="ltr">{ticket.ticket_number}</bdi></strong>
                                    <span>{t('kds.order', { number: ticket.order_number || '-' })}</span>
                                </div>
                                <span className="kds-ticket__status">{statusLabels[ticket.status]}</span>
                            </header>

                            <div className="kds-ticket__meta">
                                <span>{ticket.station_name || t('kds.generalStation')}</span>
                                <span>{ticket.table_number ? t('kds.table', { number: ticket.table_number }) : t('kds.noTable')}</span>
                                <span className={`kds-ticket__wait ${isCriticalWait ? 'kds-ticket__wait--critical' : isWarningWait ? 'kds-ticket__wait--warning' : ''}`}>
                                    {t('kds.waitMinutes', { count: waiting })}
                                    {isCriticalWait ? ` · ${t('kds.urgentLate', 'متأخر جداً')}` : isWarningWait ? ` · ${t('kds.warningLate', 'متأخر')}` : ''}
                                </span>
                            </div>

                            <div className="kds-ticket__lines">
                                {ticket.lines.map(line => (
                                    <div key={line.id} className="kds-ticket__line">
                                        <span className="kds-ticket__qty"><bdi dir="ltr">{line.quantity}×</bdi></span>
                                        <div>
                                            <strong>{line.product_name}</strong>
                                            {line.note && <small className="kds-ticket__note">{line.note}</small>}
                                        </div>
                                    </div>
                                ))}
                            </div>

                            <footer className="kds-ticket__actions">
                                {ticket.status === 'PENDING' && (
                                    <Button
                                        size="sm"
                                        disabled={isTicketBusy}
                                        isLoading={isTicketBusy}
                                        onClick={() => updateTicket(ticket.id, 'PREPARING')}
                                    >
                                        {t('kds.actions.start')}
                                    </Button>
                                )}
                                {(ticket.status === 'PENDING' || ticket.status === 'PREPARING') && (
                                    <Button
                                        size="sm"
                                        variant="secondary"
                                        disabled={isTicketBusy}
                                        isLoading={isTicketBusy}
                                        onClick={() => updateTicket(ticket.id, 'READY')}
                                    >
                                        {t('kds.actions.ready')}
                                    </Button>
                                )}
                                {ticket.status === 'READY' && (
                                    <Button
                                        size="sm"
                                        disabled={isTicketBusy}
                                        isLoading={isTicketBusy}
                                        onClick={() => serveTicket(ticket.id)}
                                    >
                                        {t('kds.actions.served')}
                                    </Button>
                                )}
                            </footer>
                        </article>
                    );})}
                </div>
            )}
        </div>
    );
};

export default KDSPage;
