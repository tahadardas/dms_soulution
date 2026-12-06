import type { Database } from 'better-sqlite3';
import { randomUUID } from 'crypto';
import {
    POSLayoutSchema,
    CreatePOSLayoutTemplateSchema,
    UpdatePOSLayoutTemplateSchema,
    POSStationLayoutSchema,
    POSUserLayoutPreferenceSchema,
    REQUIRED_WIDGET_TYPES
} from '@dms/shared';
import type { POSLayoutWidgetType, POSLayout } from '@dms/shared';
import { AuditService } from './audit';

interface TemplateRow {
    id: string;
    name: string;
    description: string | null;
    layout_json: string;
    screen_type: string;
    mode: string;
    is_system: number;
    is_active: number;
    created_at: string;
    updated_at: string;
    created_by: number | null;
}

interface StationLayoutRow {
    id: number;
    station_id: string;
    layout_template_id: string | null;
    layout_json: string | null;
    is_active: number;
    created_at: string;
    updated_at: string;
    assigned_by: number | null;
}

interface UserPreferenceRow {
    id: number;
    user_id: number;
    station_id: string | null;
    layout_template_id: string | null;
    preferences_json: string | null;
    created_at: string;
    updated_at: string;
}

const DEFAULT_RESTAURANT_LAYOUT: POSLayout = {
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

export function getDefaultLayout(): POSLayout {
    return JSON.parse(JSON.stringify(DEFAULT_RESTAURANT_LAYOUT));
}

export class POSLayoutService {
    private db: Database;

    constructor(db: Database) {
        this.db = db;
    }

    listTemplates(options?: { includeInactive?: boolean }): TemplateRow[] {
        let query = 'SELECT * FROM pos_layout_templates';
        const params: any[] = [];
        if (!options?.includeInactive) {
            query += ' WHERE is_active = 1';
        }
        query += ' ORDER BY is_system DESC, name ASC';
        return this.db.prepare(query).all(...params) as TemplateRow[];
    }

    getTemplate(id: string): TemplateRow | null {
        const row = this.db.prepare('SELECT * FROM pos_layout_templates WHERE id = ?').get(id) as TemplateRow | null;
        return row || null;
    }

    createTemplate(data: unknown, userId: number): TemplateRow {
        const parsed = CreatePOSLayoutTemplateSchema.parse(data);
        const readableSlug = parsed.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '').slice(0, 40);
        const id = `layout-${readableSlug ? `${readableSlug}-` : ''}${randomUUID()}`;
        const layoutStr = JSON.stringify(parsed.layout_json);

        this.db.prepare(`
            INSERT INTO pos_layout_templates (id, name, description, layout_json, screen_type, mode, is_system, is_active, created_by)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(id, parsed.name, parsed.description || null, layoutStr, parsed.screen_type, parsed.mode, parsed.is_system ? 1 : 0, parsed.is_active ? 1 : 0, userId);

        AuditService.log({
            userId,
            action: 'POS.LAYOUT_TEMPLATE_CREATE',
            details: { templateId: id, name: parsed.name }
        });

        return this.getTemplate(id)!;
    }

    updateTemplate(id: string, data: unknown, userId: number): TemplateRow {
        const existing = this.getTemplate(id);
        if (!existing) {
            throw new Error('القالب غير موجود.');
        }
        if (existing.is_system) {
            throw new Error('لا يمكن تعديل القالب النظامي. يمكنك نسخه بدلاً من ذلك.');
        }

        const parsed = UpdatePOSLayoutTemplateSchema.parse(data);

        const updates: string[] = [];
        const params: any[] = [];

        if (parsed.name !== undefined) { updates.push('name = ?'); params.push(parsed.name); }
        if (parsed.description !== undefined) { updates.push('description = ?'); params.push(parsed.description); }
        if (parsed.layout_json !== undefined) { updates.push('layout_json = ?'); params.push(JSON.stringify(parsed.layout_json)); }
        if (parsed.screen_type !== undefined) { updates.push('screen_type = ?'); params.push(parsed.screen_type); }
        if (parsed.mode !== undefined) { updates.push('mode = ?'); params.push(parsed.mode); }
        if (parsed.is_active !== undefined) { updates.push('is_active = ?'); params.push(parsed.is_active ? 1 : 0); }

        if (updates.length > 0) {
            updates.push('updated_at = CURRENT_TIMESTAMP');
            params.push(id);
            this.db.prepare(`UPDATE pos_layout_templates SET ${updates.join(', ')} WHERE id = ?`).run(...params);
        }

        AuditService.log({
            userId,
            action: 'POS.LAYOUT_TEMPLATE_UPDATE',
            details: { templateId: id }
        });

        return this.getTemplate(id)!;
    }

    deleteTemplate(id: string, userId: number): void {
        const existing = this.getTemplate(id);
        if (!existing) {
            throw new Error('القالب غير موجود.');
        }
        if (existing.is_system) {
            throw new Error('لا يمكن حذف القالب النظامي. يمكنك إلغاء تنشيطه بدلاً من ذلك.');
        }

        this.db.prepare('UPDATE pos_layout_templates SET is_active = 0, updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(id);

        AuditService.log({
            userId,
            action: 'POS.LAYOUT_TEMPLATE_ARCHIVE',
            details: { templateId: id, name: existing.name }
        });
    }

    cloneTemplate(id: string, userId: number): TemplateRow {
        const existing = this.getTemplate(id);
        if (!existing) {
            throw new Error('القالب غير موجود.');
        }

        const newId = `layout-clone-${randomUUID()}`;
        const newName = `${existing.name} (نسخة)`;

        this.db.prepare(`
            INSERT INTO pos_layout_templates (id, name, description, layout_json, screen_type, mode, is_system, is_active, created_by)
            VALUES (?, ?, ?, ?, ?, ?, 0, 1, ?)
        `).run(newId, newName, existing.description, existing.layout_json, existing.screen_type, existing.mode, userId);

        AuditService.log({
            userId,
            action: 'POS.LAYOUT_TEMPLATE_CLONE',
            details: { sourceTemplateId: id, newTemplateId: newId }
        });

        return this.getTemplate(newId)!;
    }

    getStationLayout(stationId: string): StationLayoutRow | null {
        return this.db.prepare('SELECT * FROM pos_station_layouts WHERE station_id = ?').get(stationId) as StationLayoutRow | null;
    }

    assignLayoutToStation(stationId: string, data: { layout_template_id?: string | null; layout_json?: object | null }, userId: number): StationLayoutRow {
        const existing = this.getStationLayout(stationId);

        if (data.layout_template_id) {
            const template = this.getTemplate(data.layout_template_id);
            if (!template || !template.is_active) {
                throw new Error('القالب غير موجود أو غير نشط.');
            }
        }

        const layoutJsonStr = data.layout_json ? JSON.stringify(data.layout_json) : null;

        if (existing) {
            this.db.prepare(`
                UPDATE pos_station_layouts
                SET layout_template_id = ?, layout_json = ?, updated_at = CURRENT_TIMESTAMP, assigned_by = ?
                WHERE station_id = ?
            `).run(data.layout_template_id || null, layoutJsonStr, userId, stationId);
        } else {
            this.db.prepare(`
                INSERT INTO pos_station_layouts (station_id, layout_template_id, layout_json, assigned_by)
                VALUES (?, ?, ?, ?)
            `).run(stationId, data.layout_template_id || null, layoutJsonStr, userId);
        }

        AuditService.log({
            userId,
            action: 'POS.LAYOUT_ASSIGN_STATION',
            details: { stationId, templateId: data.layout_template_id }
        });

        return this.getStationLayout(stationId)!;
    }

    resetStationLayout(stationId: string, userId: number): void {
        this.db.prepare('DELETE FROM pos_station_layouts WHERE station_id = ?').run(stationId);

        AuditService.log({
            userId,
            action: 'POS.LAYOUT_RESET_STATION',
            details: { stationId }
        });
    }

    resolveStationLayout(stationId: string): { layout: POSLayout; source: string } {
        const stationLayout = this.getStationLayout(stationId);

        if (stationLayout?.is_active) {
            if (stationLayout.layout_json) {
                try {
                    const layout = POSLayoutSchema.parse(JSON.parse(stationLayout.layout_json));
                    return { layout, source: 'station_custom' };
                } catch {
                    console.warn(`[POSLayout] Invalid station custom layout for station ${String(stationId ?? '').replace(/[\r\n\x00-\x1f\x7f]/g, '_')}, checking template...`);
                }
            }

            if (stationLayout.layout_template_id) {
                const template = this.getTemplate(stationLayout.layout_template_id);
                if (template && template.is_active) {
                    try {
                        const layout = POSLayoutSchema.parse(JSON.parse(template.layout_json));
                    return { layout, source: `template:${template.id}` };
                    } catch {
                        console.warn(`[POSLayout] Invalid template layout ${String(stationLayout.layout_template_id ?? '').replace(/[\r\n\x00-\x1f\x7f]/g, '_')}, falling back to default.`);
                    }
                }
            }
        }

        return { layout: getDefaultLayout(), source: 'builtin_default' };
    }

    getUserPreferences(userId: number, stationId?: string | null): UserPreferenceRow | null {
        if (stationId) {
            const row = this.db.prepare(
                'SELECT * FROM pos_user_layout_preferences WHERE user_id = ? AND station_id = ?'
            ).get(userId, stationId) as UserPreferenceRow | null;
            if (row) return row;
        }
        return this.db.prepare(
            'SELECT * FROM pos_user_layout_preferences WHERE user_id = ? AND station_id IS NULL'
        ).get(userId) as UserPreferenceRow | null;
    }

    updateUserPreferences(userId: number, data: { station_id?: string | null; layout_template_id?: string | null; preferences_json?: object | null }): UserPreferenceRow {
        const existing = this.getUserPreferences(userId, data.station_id || null);

        const prefsStr = data.preferences_json ? JSON.stringify(data.preferences_json) : null;

        if (existing) {
            this.db.prepare(`
                UPDATE pos_user_layout_preferences
                SET station_id = ?, layout_template_id = ?, preferences_json = ?, updated_at = CURRENT_TIMESTAMP
                WHERE id = ?
            `).run(data.station_id || null, data.layout_template_id || null, prefsStr, existing.id);
        } else {
            this.db.prepare(`
                INSERT INTO pos_user_layout_preferences (user_id, station_id, layout_template_id, preferences_json)
                VALUES (?, ?, ?, ?)
            `).run(userId, data.station_id || null, data.layout_template_id || null, prefsStr);
        }

        return this.getUserPreferences(userId, data.station_id || null)!;
    }

    validateLayoutJson(json: unknown): { valid: boolean; errors?: string[] } {
        const result = POSLayoutSchema.safeParse(json);
        if (result.success) {
            return { valid: true };
        }
        return {
            valid: false,
            errors: result.error.issues.map(i => i.message)
        };
    }
}
