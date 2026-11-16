import { useApi } from '../hooks/useApi';
import type { POSLayout } from '@dms/shared';

export interface LayoutTemplate {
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

export interface StationLayout {
    id: number;
    station_id: string;
    layout_template_id: string | null;
    layout_json: string | null;
    is_active: number;
    created_at: string;
    updated_at: string;
    assigned_by: number | null;
}

interface UserPreferences {
    id?: number;
    user_id?: number;
    station_id?: string | null;
    layout_template_id?: string | null;
    preferences_json?: string | null;
}

export function createPOSLayoutService(api: ReturnType<typeof useApi>) {
    const listTemplates = async (includeInactive = false): Promise<LayoutTemplate[]> => {
        return api<LayoutTemplate[]>(`/pos-layouts/templates?includeInactive=${includeInactive}`);
    };

    const getTemplate = async (id: string): Promise<LayoutTemplate> => {
        return api<LayoutTemplate>(`/pos-layouts/templates/${id}`);
    };

    const createTemplate = async (data: unknown): Promise<LayoutTemplate> => {
        return api<LayoutTemplate>('/pos-layouts/templates', {
            method: 'POST',
            body: JSON.stringify(data)
        });
    };

    const updateTemplate = async (id: string, data: unknown): Promise<LayoutTemplate> => {
        return api<LayoutTemplate>(`/pos-layouts/templates/${id}`, {
            method: 'PUT',
            body: JSON.stringify(data)
        });
    };

    const deleteTemplate = async (id: string): Promise<void> => {
        await api(`/pos-layouts/templates/${id}`, { method: 'DELETE' });
    };

    const cloneTemplate = async (id: string): Promise<LayoutTemplate> => {
        return api<LayoutTemplate>(`/pos-layouts/templates/${id}/clone`, { method: 'POST' });
    };

    const getStationLayout = async (stationId: string): Promise<StationLayout | null> => {
        return api<StationLayout | null>(`/pos-layouts/stations/${stationId}`);
    };

    const getResolvedStationLayout = async (stationId: string): Promise<{ layout: POSLayout; source: string }> => {
        return api<{ layout: POSLayout; source: string }>(`/pos-layouts/stations/${encodeURIComponent(stationId)}/resolved`);
    };

    const assignLayoutToStation = async (stationId: string, data: { layout_template_id?: string | null; layout_json?: object | null }): Promise<StationLayout> => {
        return api<StationLayout>(`/pos-layouts/stations/${stationId}`, {
            method: 'PUT',
            body: JSON.stringify(data)
        });
    };

    const resetStationLayout = async (stationId: string): Promise<void> => {
        await api(`/pos-layouts/stations/${stationId}/reset`, { method: 'DELETE' });
    };

    const getUserPreferences = async (stationId?: string | null): Promise<UserPreferences> => {
        const qs = stationId ? `?stationId=${encodeURIComponent(stationId)}` : '';
        return api<UserPreferences>(`/pos-layouts/preferences${qs}`);
    };

    const updateUserPreferences = async (data: { station_id?: string | null; layout_template_id?: string | null; preferences_json?: object | null }): Promise<UserPreferences> => {
        return api<UserPreferences>('/pos-layouts/preferences', {
            method: 'PUT',
            body: JSON.stringify(data)
        });
    };

    const validateLayout = async (layout: unknown): Promise<{ valid: boolean; errors?: string[] }> => {
        return api('/pos-layouts/validate', {
            method: 'POST',
            body: JSON.stringify(layout)
        });
    };

    return {
        listTemplates, getTemplate, createTemplate, updateTemplate, deleteTemplate,
        cloneTemplate, getStationLayout, getResolvedStationLayout, assignLayoutToStation, resetStationLayout,
        getUserPreferences, updateUserPreferences, validateLayout
    };
}

export type POSLayoutService = ReturnType<typeof createPOSLayoutService>;
