import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { parseServerDate } from '../lib/serverDate';
import { Button, useToast } from '@dms/ui';
import { Maximize2, Minimize2, Volume2, VolumeX } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useApi } from '../hooks/useApi';
import { useRealtimeEvents } from '../hooks/useRealtimeEvents';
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

const waitMinutes = (createdAt: string) => {
    const diff = Date.now() - parseServerDate(createdAt).getTime();
    return Math.max(0, Math.floor(diff / 60000));
};

const KDSPage: React.FC = () => {
    const api = useApi();
    const toast = useToast();
    const { t, i18n } = useTranslation();
    const [tickets, setTickets] = useState<Ticket[]>([]);
    const [statusFilter, setStatusFilter] = useState<'' | TicketStatus>('');
    const [loading, setLoading] = useState(false);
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

    const loadTickets = useCallback(async () => {
        setLoading(true);
        try {
            const params = new URLSearchParams();
            if (statusFilter) params.set('status', statusFilter);
            const data = await api<{ items: Ticket[] }>(`/kds/tickets${params.toString() ? `?${params}` : ''}`);
            setTickets(data.items || []);
        } finally {
            setLoading(false);
        }
    }, [api, statusFilter]);

    useEffect(() => {
        loadTickets().catch(() => undefined);
    }, [loadTickets]);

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

    const handleRealtimeEvent = useCallback((event: { type: string; payload: Record<string, unknown> }) => {
        if (event.type === 'kitchen.ticket.created') {
            playNewTicketSound();
            const ticketId = String(event.payload.ticketId || event.payload.id || '');
            if (ticketId) {
                setNewTicketIds(previous => previous.includes(ticketId) ? previous : [...previous, ticketId]);
                window.setTimeout(() => setNewTicketIds(previous => previous.filter(id => id !== ticketId)), 8_000);
            }
        }
        loadTickets().catch(() => undefined);
    }, [loadTickets, playNewTicketSound]);

    useRealtimeEvents('/kds/events', eventTypes, handleRealtimeEvent);

    const toggleFullscreen = async () => {
        try {
            if (document.fullscreenElement) await document.exitFullscreen();
            else await document.documentElement.requestFullscreen();
        } catch {
            toast.error(t('kds.errors.fullscreen'));
        }
    };

    const updateTicket = async (ticketId: string, status: TicketStatus) => {
        try {
            await api(`/kds/tickets/${ticketId}/status`, {
                method: 'PATCH',
                body: JSON.stringify({ status })
            });
            await loadTickets();
        } catch (err: any) {
            toast.error(err?.message || t('kds.errors.update'));
        }
    };

    const serveTicket = async (ticketId: string) => {
        try {
            await api(`/kds/tickets/${ticketId}/serve`, { method: 'POST' });
            await loadTickets();
        } catch (err: any) {
            toast.error(err?.message || t('kds.errors.serve'));
        }
    };

    return (
        <div className="kds-page" dir={i18n.dir()} data-clock={clockTick} data-tour="kds-page">
            <div className="kds-page__header">
                <div>
                    <h1>{t('kds.title')}</h1>
                    <p>{t('kds.subtitle')}</p>
                </div>
                <div className="kds-page__controls">
                    <div className="kds-page__filters">
                        {filters.map(filter => (
                            <button
                                key={filter.value || 'all'}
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

            {loading && tickets.length === 0 ? (
                <div className="kds-page__empty">{t('kds.loading')}</div>
            ) : tickets.length === 0 ? (
                <div className="kds-page__empty">{t('kds.empty')}</div>
            ) : (
                <div className="kds-page__grid" data-tour="kds-orders">
                    {tickets.map(ticket => {
                        const waiting = waitMinutes(ticket.created_at);
                        const urgencyClass = waiting >= urgency.critical
                            ? 'kds-ticket--critical'
                            : waiting >= urgency.warning ? 'kds-ticket--warning' : '';
                        return (
                        <article key={ticket.id} className={`kds-ticket kds-ticket--${ticket.status.toLowerCase()} ${urgencyClass} ${newTicketIds.includes(ticket.id) ? 'kds-ticket--new' : ''}`}>
                            <header className="kds-ticket__header">
                                <div>
                                    <strong>{ticket.ticket_number}</strong>
                                    <span>{t('kds.order', { number: ticket.order_number || '-' })}</span>
                                </div>
                                <span className="kds-ticket__status">{statusLabels[ticket.status]}</span>
                            </header>

                            <div className="kds-ticket__meta">
                                <span>{ticket.station_name || t('kds.generalStation')}</span>
                                <span>{ticket.table_number ? t('kds.table', { number: ticket.table_number }) : t('kds.noTable')}</span>
                                <span className="kds-ticket__wait">{t('kds.waitMinutes', { count: waiting })}</span>
                            </div>

                            <div className="kds-ticket__lines">
                                {ticket.lines.map(line => (
                                    <div key={line.id} className="kds-ticket__line">
                                        <span className="kds-ticket__qty">{line.quantity}×</span>
                                        <div>
                                            <strong>{line.product_name}</strong>
                                            {line.note && <small>{line.note}</small>}
                                        </div>
                                    </div>
                                ))}
                            </div>

                            <footer className="kds-ticket__actions">
                                {ticket.status === 'PENDING' && (
                                    <Button size="sm" onClick={() => updateTicket(ticket.id, 'PREPARING')}>{t('kds.actions.start')}</Button>
                                )}
                                {(ticket.status === 'PENDING' || ticket.status === 'PREPARING') && (
                                    <Button size="sm" variant="secondary" onClick={() => updateTicket(ticket.id, 'READY')}>{t('kds.actions.ready')}</Button>
                                )}
                                {ticket.status === 'READY' && (
                                    <Button size="sm" onClick={() => serveTicket(ticket.id)}>{t('kds.actions.served')}</Button>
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
