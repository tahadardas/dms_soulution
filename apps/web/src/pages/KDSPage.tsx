import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Button, useToast } from '@dms/ui';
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

const statusLabels: Record<TicketStatus, string> = {
    PENDING: 'بانتظار التحضير',
    PREPARING: 'قيد التحضير',
    READY: 'جاهز',
    SERVED: 'تم التسليم',
    CANCELLED: 'ملغى'
};

const filters: Array<{ value: '' | TicketStatus; label: string }> = [
    { value: '', label: 'كل التذاكر' },
    { value: 'PENDING', label: 'بانتظار التحضير' },
    { value: 'PREPARING', label: 'قيد التحضير' },
    { value: 'READY', label: 'جاهزة' }
];

const waitMinutes = (createdAt: string) => {
    const diff = Date.now() - new Date(createdAt).getTime();
    return Math.max(0, Math.floor(diff / 60000));
};

const KDSPage: React.FC = () => {
    const api = useApi();
    const toast = useToast();
    const [tickets, setTickets] = useState<Ticket[]>([]);
    const [statusFilter, setStatusFilter] = useState<'' | TicketStatus>('');
    const [loading, setLoading] = useState(false);
    const eventTypes = useMemo(() => ['kitchen.ticket.created', 'kitchen.ticket.updated'], []);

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

    const handleRealtimeEvent = useCallback(() => {
        loadTickets().catch(() => undefined);
    }, [loadTickets]);

    useRealtimeEvents('/kds/events', eventTypes, handleRealtimeEvent);

    const updateTicket = async (ticketId: string, status: TicketStatus) => {
        try {
            await api(`/kds/tickets/${ticketId}/status`, {
                method: 'PATCH',
                body: JSON.stringify({ status })
            });
            await loadTickets();
        } catch (err: any) {
            toast.error(err?.message || 'تعذر تحديث حالة التذكرة.');
        }
    };

    const serveTicket = async (ticketId: string) => {
        try {
            await api(`/kds/tickets/${ticketId}/serve`, { method: 'POST' });
            await loadTickets();
        } catch (err: any) {
            toast.error(err?.message || 'تعذر تسليم التذكرة.');
        }
    };

    return (
        <div className="kds-page" dir="rtl">
            <div className="kds-page__header">
                <div>
                    <h1>شاشة المطبخ</h1>
                    <p>متابعة تذاكر التحضير حسب الحالة والمحطة</p>
                </div>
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
            </div>

            {loading && tickets.length === 0 ? (
                <div className="kds-page__empty">جاري تحميل تذاكر المطبخ...</div>
            ) : tickets.length === 0 ? (
                <div className="kds-page__empty">لا توجد تذاكر مطبخ حالياً.</div>
            ) : (
                <div className="kds-page__grid">
                    {tickets.map(ticket => (
                        <article key={ticket.id} className={`kds-ticket kds-ticket--${ticket.status.toLowerCase()}`}>
                            <header className="kds-ticket__header">
                                <div>
                                    <strong>{ticket.ticket_number}</strong>
                                    <span>طلب {ticket.order_number || '-'}</span>
                                </div>
                                <span className="kds-ticket__status">{statusLabels[ticket.status]}</span>
                            </header>

                            <div className="kds-ticket__meta">
                                <span>{ticket.station_name || 'محطة عامة'}</span>
                                <span>{ticket.table_number ? `طاولة ${ticket.table_number}` : 'بدون طاولة'}</span>
                                <span>{waitMinutes(ticket.created_at)} دقيقة</span>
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
                                    <Button size="sm" onClick={() => updateTicket(ticket.id, 'PREPARING')}>بدء التحضير</Button>
                                )}
                                {(ticket.status === 'PENDING' || ticket.status === 'PREPARING') && (
                                    <Button size="sm" variant="secondary" onClick={() => updateTicket(ticket.id, 'READY')}>جاهز</Button>
                                )}
                                {ticket.status === 'READY' && (
                                    <Button size="sm" onClick={() => serveTicket(ticket.id)}>تم التسليم</Button>
                                )}
                            </footer>
                        </article>
                    ))}
                </div>
            )}
        </div>
    );
};

export default KDSPage;
