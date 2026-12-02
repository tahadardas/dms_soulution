import { Database } from 'better-sqlite3';
import { randomUUID } from 'crypto';
import { RealtimeService } from './realtime.service';

export type RestaurantTableStatus = 'FREE' | 'OCCUPIED' | 'RESERVED' | 'CLEANING' | 'DISABLED';
export type TableSessionStatus = 'OPEN' | 'CLOSED' | 'TRANSFERRED' | 'MERGED' | 'CANCELLED';
export type TableSessionEventType = 'OPEN' | 'CLOSE' | 'TRANSFER' | 'MERGE' | 'SPLIT' | 'CLEANING' | 'RESERVE';

type AreaInput = {
    name: string;
    description?: string | null;
    sortOrder?: number;
    isActive?: boolean;
};

type TableInput = {
    areaId?: number | null;
    tableNumber: string;
    displayName?: string | null;
    seats?: number;
    status?: RestaurantTableStatus;
    isActive?: boolean;
    sortOrder?: number;
};

export class TableService {
    constructor(private db: Database) {}

    listAreas(includeInactive = false) {
        const clause = includeInactive ? '' : 'WHERE is_active = 1';
        return {
            items: this.db.prepare(`
                SELECT id, name, description, sort_order, is_active, created_at, updated_at
                FROM restaurant_areas
                ${clause}
                ORDER BY sort_order, name
            `).all()
        };
    }

    createArea(input: AreaInput) {
        const name = String(input.name || '').trim();
        if (!name) throw new Error('اسم المنطقة مطلوب.');

        const result = this.db.prepare(`
            INSERT INTO restaurant_areas (name, description, sort_order, is_active)
            VALUES (?, ?, ?, ?)
        `).run(name, input.description || null, Number(input.sortOrder || 0), input.isActive === false ? 0 : 1);

        return this.getArea(Number(result.lastInsertRowid));
    }

    updateArea(id: number, input: Partial<AreaInput>) {
        const existing = this.getArea(id);
        if (!existing) throw new Error('المنطقة غير موجودة.');

        const name = input.name !== undefined ? String(input.name || '').trim() : existing.name;
        if (!name) throw new Error('اسم المنطقة مطلوب.');

        this.db.prepare(`
            UPDATE restaurant_areas
            SET name = ?, description = ?, sort_order = ?, is_active = ?, updated_at = datetime('now')
            WHERE id = ?
        `).run(
            name,
            input.description !== undefined ? input.description || null : existing.description,
            input.sortOrder !== undefined ? Number(input.sortOrder || 0) : existing.sort_order,
            input.isActive !== undefined ? Number(Boolean(input.isActive)) : existing.is_active,
            id
        );

        return this.getArea(id);
    }

    archiveArea(id: number) {
        const existing = this.getArea(id);
        if (!existing) throw new Error('المنطقة غير موجودة.');
        this.db.prepare(`
            UPDATE restaurant_areas
            SET is_active = 0, updated_at = datetime('now')
            WHERE id = ?
        `).run(id);
        return { success: true };
    }

    listTables(filters: { includeInactive?: boolean; areaId?: number } = {}) {
        const clauses: string[] = [];
        const params: any[] = [];
        if (!filters.includeInactive) clauses.push('t.is_active = 1');
        if (filters.areaId) {
            clauses.push('t.area_id = ?');
            params.push(filters.areaId);
        }
        const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';

        return {
            items: this.db.prepare(`
                SELECT t.*, a.name as area_name
                FROM restaurant_tables t
                LEFT JOIN restaurant_areas a ON a.id = t.area_id
                ${where}
                ORDER BY COALESCE(a.sort_order, 999999), a.name, t.sort_order, t.table_number
            `).all(...params)
        };
    }

    createTable(input: TableInput) {
        const tableNumber = String(input.tableNumber || '').trim();
        if (!tableNumber) throw new Error('رقم الطاولة مطلوب.');
        const seats = Number(input.seats ?? 4);
        if (!Number.isFinite(seats) || seats <= 0) throw new Error('عدد المقاعد يجب أن يكون أكبر من صفر.');

        const result = this.db.prepare(`
            INSERT INTO restaurant_tables (
                area_id, table_number, display_name, seats, status, is_active, sort_order
            )
            VALUES (?, ?, ?, ?, ?, ?, ?)
        `).run(
            input.areaId ?? null,
            tableNumber,
            input.displayName || null,
            seats,
            input.status || 'FREE',
            input.isActive === false ? 0 : 1,
            Number(input.sortOrder || 0)
        );

        return this.getTable(Number(result.lastInsertRowid));
    }

    updateTable(id: number, input: Partial<TableInput>) {
        const existing = this.getTable(id);
        if (!existing) throw new Error('الطاولة غير موجودة.');

        const tableNumber = input.tableNumber !== undefined ? String(input.tableNumber || '').trim() : existing.table_number;
        if (!tableNumber) throw new Error('رقم الطاولة مطلوب.');
        const seats = input.seats !== undefined ? Number(input.seats) : Number(existing.seats || 4);
        if (!Number.isFinite(seats) || seats <= 0) throw new Error('عدد المقاعد يجب أن يكون أكبر من صفر.');

        this.db.prepare(`
            UPDATE restaurant_tables
            SET area_id = ?, table_number = ?, display_name = ?, seats = ?, status = ?,
                is_active = ?, sort_order = ?, updated_at = datetime('now')
            WHERE id = ?
        `).run(
            input.areaId !== undefined ? input.areaId : existing.area_id,
            tableNumber,
            input.displayName !== undefined ? input.displayName || null : existing.display_name,
            seats,
            input.status || existing.status,
            input.isActive !== undefined ? Number(Boolean(input.isActive)) : existing.is_active,
            input.sortOrder !== undefined ? Number(input.sortOrder || 0) : existing.sort_order,
            id
        );

        return this.getTable(id);
    }

    archiveTable(id: number) {
        const openSession = this.getOpenSessionByTable(id);
        if (openSession) throw new Error('لا يمكن أرشفة طاولة عليها جلسة مفتوحة.');

        const existing = this.getTable(id);
        if (!existing) throw new Error('الطاولة غير موجودة.');

        this.db.prepare(`
            UPDATE restaurant_tables
            SET is_active = 0, status = 'DISABLED', updated_at = datetime('now')
            WHERE id = ?
        `).run(id);

        return { success: true };
    }

    getBoard() {
        const areas = this.listAreas(false).items as any[];
        const tables = this.db.prepare(`
            SELECT t.*, a.name as area_name,
                   s.id as session_id, s.order_id, s.opened_at,
                   o.order_number, o.status as order_status, o.payment_status, o.total_amount
            FROM restaurant_tables t
            LEFT JOIN restaurant_areas a ON a.id = t.area_id
            LEFT JOIN table_sessions s ON s.table_id = t.id AND s.status = 'OPEN'
            LEFT JOIN orders o ON o.id = s.order_id
            WHERE t.is_active = 1
            ORDER BY COALESCE(a.sort_order, 999999), a.name, t.sort_order, t.table_number
        `).all() as any[];

        const byArea = new Map<number, any[]>();
        const unassignedTables: any[] = [];
        for (const table of tables) {
            const bills = table.order_id ? this.getOrderFamilyBills(String(table.order_id)) : [];
            const openBills = bills.filter(bill => bill.status === 'OPEN_CHECK' && bill.payment_status === 'UNPAID');
            const item = this.toBoardTable({
                ...table,
                family_bills: bills,
                family_total_amount: openBills.reduce((sum, bill) => sum + Number(bill.total_amount || 0), 0),
                family_payment_status: openBills.length > 0 ? 'UNPAID' : table.payment_status,
                family_order_status: openBills.length > 0 ? 'OPEN_CHECK' : table.order_status
            });
            if (table.area_id) {
                const list = byArea.get(table.area_id) || [];
                list.push(item);
                byArea.set(table.area_id, list);
            } else {
                unassignedTables.push(item);
            }
        }

        return {
            areas: areas.map(area => ({
                ...area,
                tables: byArea.get(area.id) || []
            })),
            unassignedTables
        };
    }

    openTable(tableId: number, userId?: number | null, notes?: string | null) {
        const txn = this.db.transaction(() => {
            const table = this.getTable(tableId);
            if (!table || Number(table.is_active) === 0) throw new Error('الطاولة غير موجودة أو غير نشطة.');
            if (this.getOpenSessionByTable(tableId)) {
                throw new Error('توجد جلسة مفتوحة مسبقاً على هذه الطاولة.');
            }
            if (table.status === 'OCCUPIED' || table.status === 'DISABLED') {
                throw new Error('لا يمكن فتح جلسة على طاولة مشغولة أو معطلة.');
            }

            const sessionId = randomUUID();
            this.db.prepare(`
                INSERT INTO table_sessions (id, table_id, status, opened_by, notes)
                VALUES (?, ?, 'OPEN', ?, ?)
            `).run(sessionId, tableId, userId || null, notes || null);
            this.setTableStatus(tableId, 'OCCUPIED');
            this.recordEvent(sessionId, 'OPEN', {
                newTableId: tableId,
                userId,
                notes
            });
            return this.getTableSession(sessionId);
        });
        try {
            return txn();
        } catch (error: any) {
            // Partial unique index uq_table_sessions_open_table: a concurrent
            // open won the race after our check read. Report the business rule.
            if (String(error?.message || '').includes('uq_table_sessions_open_table')) {
                throw new Error('توجد جلسة مفتوحة مسبقاً على هذه الطاولة.');
            }
            throw error;
        }
    }

    closeSession(sessionId: string, userId?: number | null, notes?: string | null) {
        const txn = this.db.transaction(() => {
            const session = this.getOpenSession(sessionId);
            if (!session) throw new Error('جلسة الطاولة غير موجودة أو مغلقة.');

            // Never free a table while its check is unpaid: settle it first, or
            // void it through the authorized (audited, reasoned) void flow.
            if (session.order_id) {
                const unpaidBills = this.getOrderFamilyBills(String(session.order_id))
                    .filter(order => order.payment_status === 'UNPAID' && order.status === 'OPEN_CHECK');
                if (unpaidBills.length > 0) {
                    const total = unpaidBills.reduce((sum, order) => sum + Number(order.total_amount || 0), 0);
                    throw new Error(
                        `لا يمكن إغلاق الطاولة: يوجد ${unpaidBills.length} حساب غير مدفوع بإجمالي ${total}. حصّل الحساب أولاً أو اعتمد إلغاءً مصرحًا به.`
                    );
                }
            }

            this.db.prepare(`
                UPDATE table_sessions
                SET status = 'CLOSED', closed_by = ?, closed_at = datetime('now'),
                    notes = COALESCE(?, notes)
                WHERE id = ? AND status = 'OPEN'
            `).run(userId || null, notes || null, sessionId);
            this.setTableStatus(session.table_id, 'FREE');
            this.recordEvent(sessionId, 'CLOSE', {
                oldTableId: session.table_id,
                orderId: session.order_id,
                userId,
                notes
            });
            return { success: true };
        });
        return txn();
    }

    transferSession(sessionId: string, newTableId: number, userId?: number | null, notes?: string | null) {
        const txn = this.db.transaction(() => {
            const session = this.getOpenSession(sessionId);
            if (!session) throw new Error('جلسة الطاولة غير موجودة أو مغلقة.');
            const target = this.getTable(newTableId);
            if (!target || Number(target.is_active) === 0) throw new Error('الطاولة الهدف غير موجودة أو غير نشطة.');
            if (target.status === 'OCCUPIED') throw new Error('لا يمكن النقل إلى طاولة مشغولة إلا عبر الدمج.');
            if (target.status === 'DISABLED') throw new Error('لا يمكن النقل إلى طاولة معطلة.');

            const oldTableId = Number(session.table_id);
            this.setTableStatus(oldTableId, 'FREE');
            this.setTableStatus(newTableId, 'OCCUPIED');
            this.db.prepare('UPDATE table_sessions SET table_id = ? WHERE id = ?').run(newTableId, sessionId);
            this.recordEvent(sessionId, 'TRANSFER', {
                oldTableId,
                newTableId,
                orderId: session.order_id,
                userId,
                notes
            });
            return this.getTableSession(sessionId);
        });
        return txn();
    }

    mergeSessions(sessionIds: string[], targetSessionId?: string, userId?: number | null, notes?: string | null) {
        const uniqueIds = Array.from(new Set(sessionIds.filter(Boolean)));
        if (uniqueIds.length < 2) throw new Error('يجب اختيار جلستين على الأقل للدمج.');
        const targetId = targetSessionId || uniqueIds[0];
        if (!uniqueIds.includes(targetId)) throw new Error('جلسة الدمج الرئيسية يجب أن تكون ضمن الجلسات المحددة.');

        const txn = this.db.transaction(() => {
            const target = this.getOpenSession(targetId);
            if (!target) throw new Error('جلسة الدمج الرئيسية غير مفتوحة.');

            for (const sessionId of uniqueIds) {
                if (sessionId === targetId) continue;
                const session = this.getOpenSession(sessionId);
                if (!session) throw new Error('كل الجلسات المحددة يجب أن تكون مفتوحة.');
                if (session.order_id && target.order_id && session.order_id !== target.order_id) {
                    const sourceOrder = this.db.prepare(
                        'SELECT merged_into_order_id FROM orders WHERE id = ?'
                    ).get(session.order_id) as { merged_into_order_id?: string | null } | undefined;
                    if (sourceOrder?.merged_into_order_id !== target.order_id) {
                        throw new Error('ادمج فواتير الطاولات أولاً قبل دمج الجلسات، حتى لا يضيع حساب مفتوح.');
                    }
                }
                this.db.prepare(`
                    UPDATE table_sessions
                    SET status = 'MERGED', closed_by = ?, closed_at = datetime('now'),
                        notes = COALESCE(?, notes)
                    WHERE id = ? AND status = 'OPEN'
                `).run(userId || null, notes || null, sessionId);
                this.setTableStatus(session.table_id, 'FREE');
                this.recordEvent(sessionId, 'MERGE', {
                    oldTableId: session.table_id,
                    newTableId: target.table_id,
                    orderId: session.order_id || target.order_id,
                    userId,
                    notes
                });
            }

            this.setTableStatus(target.table_id, 'OCCUPIED');
            return this.getTableSession(targetId);
        });
        return txn();
    }

    assignOrderToTable(orderId: string, tableId: number, userId?: number | null, notes?: string | null) {
        const txn = this.db.transaction(() => {
            const order = this.db.prepare('SELECT id, order_number FROM orders WHERE id = ?').get(orderId) as any;
            if (!order) throw new Error('الطلب غير موجود.');
            const table = this.getTable(tableId);
            if (!table || Number(table.is_active) === 0) throw new Error('الطاولة غير موجودة أو غير نشطة.');
            if (table.status === 'DISABLED') throw new Error('لا يمكن ربط طلب بطاولة معطلة.');

            let session = this.getOpenSessionByTable(tableId) as any;
            if (session && session.order_id && session.order_id !== orderId) {
                throw new Error('الطاولة مرتبطة بطلب مفتوح آخر.');
            }
            const createdSession = !session;
            if (!session) {
                const sessionId = randomUUID();
                this.db.prepare(`
                    INSERT INTO table_sessions (id, table_id, order_id, status, opened_by, notes)
                    VALUES (?, ?, ?, 'OPEN', ?, ?)
                `).run(sessionId, tableId, orderId, userId || null, notes || null);
                this.setTableStatus(tableId, 'OCCUPIED');
                this.recordEvent(sessionId, 'OPEN', {
                    newTableId: tableId,
                    orderId,
                    userId,
                    notes
                });
                session = this.getTableSession(sessionId);
            }
            this.db.prepare('UPDATE table_sessions SET order_id = ? WHERE id = ?').run(orderId, session.id);
            this.db.prepare('UPDATE orders SET table_number = ? WHERE id = ?').run(table.table_number, orderId);
            this.setTableStatus(tableId, 'OCCUPIED');
            if (!createdSession) {
                this.recordEvent(session.id, 'OPEN', {
                    newTableId: tableId,
                    orderId,
                    userId,
                    notes: notes || 'ربط الطلب بالطاولة'
                });
            }

            return this.getTableSession(session.id);
        });
        return txn();
    }

    private getArea(id: number): any {
        return this.db.prepare('SELECT * FROM restaurant_areas WHERE id = ?').get(id);
    }

    private getTable(id: number): any {
        return this.db.prepare(`
            SELECT t.*, a.name as area_name
            FROM restaurant_tables t
            LEFT JOIN restaurant_areas a ON a.id = t.area_id
            WHERE t.id = ?
        `).get(id);
    }

    private getTableSession(id: string): any {
        return this.db.prepare(`
            SELECT s.*, t.table_number, t.display_name, t.status as table_status
            FROM table_sessions s
            JOIN restaurant_tables t ON t.id = s.table_id
            WHERE s.id = ?
        `).get(id);
    }

    private getOpenSession(id: string): any {
        return this.db.prepare('SELECT * FROM table_sessions WHERE id = ? AND status = \'OPEN\'').get(id);
    }

    private getOpenSessionByTable(tableId: number): any {
        return this.db.prepare('SELECT * FROM table_sessions WHERE table_id = ? AND status = \'OPEN\'').get(tableId);
    }

    private setTableStatus(tableId: number, status: RestaurantTableStatus): void {
        this.db.prepare('UPDATE restaurant_tables SET status = ?, updated_at = datetime(\'now\') WHERE id = ?')
            .run(status, tableId);
        try {
            RealtimeService.emitAfterCommit(this.db, 'table.status.changed', { tableId, status });
        } catch (err) {
            console.error('[RealtimeService] Failed to emit table.status.changed:', err);
        }
    }

    private getOrderFamilyBills(rootOrderId: string): any[] {
        return this.db.prepare(`
            WITH RECURSIVE order_family(id) AS (
                SELECT id FROM orders WHERE id = ?
                UNION ALL
                SELECT child.id
                FROM orders child
                JOIN order_family parent ON child.split_from_order_id = parent.id
            )
            SELECT id, order_number, status, payment_status, total_amount,
                   total_before_discount, discount_amount, service_charge,
                   tips_amount, split_from_order_id, created_at
            FROM orders
            WHERE id IN (SELECT id FROM order_family)
            ORDER BY created_at, id
        `).all(rootOrderId) as any[];
    }

    private recordEvent(sessionId: string, eventType: TableSessionEventType, input: {
        oldTableId?: number | null;
        newTableId?: number | null;
        orderId?: string | null;
        userId?: number | null;
        notes?: string | null;
    }): void {
        this.db.prepare(`
            INSERT INTO table_session_events (
                table_session_id, event_type, old_table_id, new_table_id, order_id, user_id, notes
            )
            VALUES (?, ?, ?, ?, ?, ?, ?)
        `).run(
            sessionId,
            eventType,
            input.oldTableId || null,
            input.newTableId || null,
            input.orderId || null,
            input.userId || null,
            input.notes || null
        );
    }

    private toBoardTable(row: any) {
        return {
            id: row.id,
            area_id: row.area_id,
            table_number: row.table_number,
            display_name: row.display_name,
            seats: row.seats,
            status: row.status,
            sort_order: row.sort_order,
            session: row.session_id ? {
                id: row.session_id,
                opened_at: row.opened_at,
                order_id: row.order_id,
                order_number: row.order_number,
                order_status: row.family_order_status ?? row.order_status,
                payment_status: row.family_payment_status ?? row.payment_status,
                total_amount: row.family_total_amount ?? row.total_amount,
                bills: row.family_bills || []
            } : null
        };
    }
}
