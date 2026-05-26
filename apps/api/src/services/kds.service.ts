import { randomUUID } from 'crypto';
import type { Database } from 'better-sqlite3';
import { RealtimeService } from './realtime.service';

type KitchenTicketStatus = 'PENDING' | 'PREPARING' | 'READY' | 'SERVED' | 'CANCELLED';
type KitchenTicketLineStatus = 'PENDING' | 'PREPARING' | 'READY' | 'CANCELLED';
type KitchenTicketPriority = 'LOW' | 'NORMAL' | 'HIGH' | 'URGENT';

type StationInput = {
    name: string;
    code?: string | null;
    isActive?: boolean;
    sortOrder?: number;
};

type TicketQuery = {
    status?: KitchenTicketStatus;
    stationId?: number;
    date?: string;
};

export class KDSService {
    constructor(private db: Database) {}

    listStations(includeInactive = false) {
        const rows = this.db.prepare(`
            SELECT id, name, code, is_active, sort_order
            FROM kitchen_stations
            ${includeInactive ? '' : 'WHERE is_active = 1'}
            ORDER BY sort_order, name
        `).all();
        return { items: rows };
    }

    createStation(input: StationInput) {
        const name = String(input.name || '').trim();
        if (!name) throw new Error('اسم محطة المطبخ مطلوب.');
        const result = this.db.prepare(`
            INSERT INTO kitchen_stations (name, code, is_active, sort_order)
            VALUES (?, ?, ?, ?)
        `).run(
            name,
            input.code ? String(input.code).trim() : null,
            input.isActive === false ? 0 : 1,
            Number(input.sortOrder || 0)
        );
        return this.getStation(Number(result.lastInsertRowid));
    }

    updateStation(id: number, input: Partial<StationInput>) {
        const existing = this.getStation(id);
        if (!existing) throw new Error('محطة المطبخ غير موجودة.');
        const name = input.name !== undefined ? String(input.name || '').trim() : existing.name;
        if (!name) throw new Error('اسم محطة المطبخ مطلوب.');
        this.db.prepare(`
            UPDATE kitchen_stations
            SET name = ?, code = ?, is_active = ?, sort_order = ?
            WHERE id = ?
        `).run(
            name,
            input.code !== undefined ? (input.code ? String(input.code).trim() : null) : existing.code,
            input.isActive !== undefined ? (input.isActive ? 1 : 0) : existing.is_active,
            input.sortOrder !== undefined ? Number(input.sortOrder || 0) : existing.sort_order,
            id
        );
        return this.getStation(id);
    }

    archiveStation(id: number) {
        this.db.prepare('UPDATE kitchen_stations SET is_active = 0 WHERE id = ?').run(id);
        return { success: true };
    }

    listTickets(query: TicketQuery = {}) {
        const where: string[] = [];
        const params: unknown[] = [];

        if (query.status) {
            where.push('kt.status = ?');
            params.push(query.status);
        }
        if (query.stationId) {
            where.push('kt.station_id = ?');
            params.push(query.stationId);
        }
        if (query.date) {
            where.push("date(kt.created_at) = date(?)");
            params.push(query.date);
        }

        const rows = this.db.prepare(`
            SELECT
                kt.*,
                ks.name as station_name,
                ks.code as station_code,
                o.order_number,
                o.table_number,
                o.order_type,
                o.status as order_status,
                COUNT(ktl.id) as lines_count
            FROM kitchen_tickets kt
            LEFT JOIN kitchen_stations ks ON ks.id = kt.station_id
            LEFT JOIN orders o ON o.id = kt.order_id
            LEFT JOIN kitchen_ticket_lines ktl ON ktl.ticket_id = kt.id
            ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
            GROUP BY kt.id
            ORDER BY
                CASE kt.priority
                    WHEN 'URGENT' THEN 1
                    WHEN 'HIGH' THEN 2
                    WHEN 'NORMAL' THEN 3
                    ELSE 4
                END,
                kt.created_at ASC
        `).all(...params);

        return { items: rows.map(row => this.withLines(row as any)) };
    }

    getTicket(id: string) {
        const ticket = this.db.prepare(`
            SELECT
                kt.*,
                ks.name as station_name,
                ks.code as station_code,
                o.order_number,
                o.table_number,
                o.order_type,
                o.status as order_status
            FROM kitchen_tickets kt
            LEFT JOIN kitchen_stations ks ON ks.id = kt.station_id
            LEFT JOIN orders o ON o.id = kt.order_id
            WHERE kt.id = ?
        `).get(id) as any;
        if (!ticket) return null;
        return this.withLines(ticket);
    }

    createTicketsForOrder(orderId: string) {
        const existing = this.db.prepare('SELECT id FROM kitchen_tickets WHERE order_id = ?').all(orderId) as Array<{ id: string }>;
        if (existing.length > 0) {
            return { ticketIds: existing.map(row => row.id), created: 0 };
        }

        const order = this.db.prepare('SELECT id, order_number FROM orders WHERE id = ?').get(orderId) as { id: string; order_number?: string } | undefined;
        if (!order) throw new Error('الطلب غير موجود لإنشاء تذكرة مطبخ.');

        const rows = this.db.prepare(`
            SELECT
                ol.id as order_line_id,
                ol.product_id,
                ol.quantity,
                ol.notes as note,
                p.name as product_name,
                p.kitchen_station_id
            FROM order_lines ol
            JOIN products p ON p.id = ol.product_id
            WHERE ol.order_id = ?
              AND COALESCE(p.requires_kitchen, 1) = 1
        `).all(orderId) as Array<{
            order_line_id: number;
            product_id: number;
            quantity: number;
            note?: string | null;
            product_name: string;
            kitchen_station_id?: number | null;
        }>;

        if (rows.length === 0) return { ticketIds: [], created: 0 };

        const byStation = new Map<number | null, typeof rows>();
        for (const row of rows) {
            const stationId = row.kitchen_station_id ? Number(row.kitchen_station_id) : null;
            const group = byStation.get(stationId) || [];
            group.push(row);
            byStation.set(stationId, group);
        }

        const ticketIds: string[] = [];
        let sequence = 0;
        for (const [stationId, lines] of byStation.entries()) {
            sequence += 1;
            const ticketId = randomUUID();
            const ticketNumber = `${order.order_number || orderId.slice(0, 8)}-${String(sequence).padStart(2, '0')}`;
            this.db.prepare(`
                INSERT INTO kitchen_tickets (id, order_id, ticket_number, station_id, status, priority)
                VALUES (?, ?, ?, ?, 'PENDING', 'NORMAL')
            `).run(ticketId, orderId, ticketNumber, stationId);

            const insertLine = this.db.prepare(`
                INSERT INTO kitchen_ticket_lines (
                    ticket_id, order_line_id, product_id, product_name, quantity, note, status
                )
                VALUES (?, ?, ?, ?, ?, ?, 'PENDING')
            `);
            for (const line of lines) {
                insertLine.run(
                    ticketId,
                    line.order_line_id,
                    line.product_id,
                    line.product_name,
                    line.quantity,
                    line.note || null
                );
            }

            ticketIds.push(ticketId);
            RealtimeService.emit('kitchen.ticket.created', { ticketId, orderId, ticketNumber, stationId });
        }

        return { ticketIds, created: ticketIds.length };
    }

    updateTicketStatus(id: string, status: KitchenTicketStatus) {
        const ticket = this.getTicket(id);
        if (!ticket) throw new Error('تذكرة المطبخ غير موجودة.');
        const now = new Date().toISOString();
        const updates: string[] = ['status = ?'];
        const params: unknown[] = [status];

        if (status === 'PREPARING' && !ticket.started_at) {
            updates.push('started_at = ?');
            params.push(now);
        }
        if (status === 'READY' && !ticket.ready_at) {
            updates.push('ready_at = ?');
            params.push(now);
        }
        if (status === 'SERVED' && !ticket.served_at) {
            updates.push('served_at = ?');
            params.push(now);
        }
        if (status === 'CANCELLED' && !ticket.cancelled_at) {
            updates.push('cancelled_at = ?');
            params.push(now);
        }
        params.push(id);

        this.db.prepare(`UPDATE kitchen_tickets SET ${updates.join(', ')} WHERE id = ?`).run(...params);

        if (status === 'PREPARING') {
            this.db.prepare("UPDATE kitchen_ticket_lines SET status = 'PREPARING' WHERE ticket_id = ? AND status = 'PENDING'").run(id);
        } else if (status === 'READY') {
            this.db.prepare("UPDATE kitchen_ticket_lines SET status = 'READY' WHERE ticket_id = ? AND status IN ('PENDING', 'PREPARING')").run(id);
        } else if (status === 'CANCELLED') {
            this.db.prepare("UPDATE kitchen_ticket_lines SET status = 'CANCELLED' WHERE ticket_id = ?").run(id);
        }

        const updated = this.getTicket(id);
        RealtimeService.emit('kitchen.ticket.updated', { ticketId: id, status });
        return updated;
    }

    updateLineStatus(id: number, status: KitchenTicketLineStatus) {
        const line = this.db.prepare('SELECT * FROM kitchen_ticket_lines WHERE id = ?').get(id) as any;
        if (!line) throw new Error('سطر تذكرة المطبخ غير موجود.');
        this.db.prepare('UPDATE kitchen_ticket_lines SET status = ? WHERE id = ?').run(status, id);
        this.recalculateTicketStatus(line.ticket_id);
        const ticket = this.getTicket(line.ticket_id);
        RealtimeService.emit('kitchen.ticket.updated', { ticketId: line.ticket_id, lineId: id, status });
        return ticket;
    }

    serveTicket(id: string) {
        return this.updateTicketStatus(id, 'SERVED');
    }

    cancelTicket(id: string) {
        return this.updateTicketStatus(id, 'CANCELLED');
    }

    cancelOpenTicketsForOrder(orderId: string) {
        const tickets = this.db.prepare(`
            SELECT id
            FROM kitchen_tickets
            WHERE order_id = ?
              AND status NOT IN ('SERVED', 'CANCELLED')
        `).all(orderId) as Array<{ id: string }>;

        for (const ticket of tickets) {
            this.updateTicketStatus(ticket.id, 'CANCELLED');
        }

        return { cancelled: tickets.length };
    }

    private getStation(id: number): any {
        return this.db.prepare(`
            SELECT id, name, code, is_active, sort_order
            FROM kitchen_stations
            WHERE id = ?
        `).get(id);
    }

    private withLines(ticket: any) {
        const lines = this.db.prepare(`
            SELECT id, ticket_id, order_line_id, product_id, product_name, quantity, note, status, created_at
            FROM kitchen_ticket_lines
            WHERE ticket_id = ?
            ORDER BY id
        `).all(ticket.id);
        return { ...ticket, lines };
    }

    private recalculateTicketStatus(ticketId: string) {
        const summary = this.db.prepare(`
            SELECT
                COUNT(*) as total,
                SUM(CASE WHEN status = 'READY' THEN 1 ELSE 0 END) as ready_count,
                SUM(CASE WHEN status = 'PREPARING' THEN 1 ELSE 0 END) as preparing_count,
                SUM(CASE WHEN status = 'CANCELLED' THEN 1 ELSE 0 END) as cancelled_count
            FROM kitchen_ticket_lines
            WHERE ticket_id = ?
        `).get(ticketId) as { total: number; ready_count: number; preparing_count: number; cancelled_count: number };

        if (!summary || summary.total === 0) return;
        if (summary.cancelled_count === summary.total) {
            this.updateTicketStatus(ticketId, 'CANCELLED');
        } else if (summary.ready_count === summary.total) {
            this.updateTicketStatus(ticketId, 'READY');
        } else if (summary.preparing_count > 0 || summary.ready_count > 0) {
            this.updateTicketStatus(ticketId, 'PREPARING');
        }
    }
}
