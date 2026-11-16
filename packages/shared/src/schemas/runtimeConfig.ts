import { z } from 'zod';

export const InstallationModeSchema = z.enum(['SINGLE_PC', 'HOST', 'WORKSTATION']);
export const StationTypeSchema = z.enum(['POS', 'KDS', 'ADMIN', 'MULTI']);

export const RuntimeConfigSchema = z.object({
    installationMode: InstallationModeSchema,
    serverUrl: z.string().url().nullable(),
    serverInstallationId: z.string().uuid().nullable(),
    stationId: z.string().uuid().nullable(),
    stationName: z.string().trim().min(1).max(120).nullable(),
    stationType: StationTypeSchema,
    branchId: z.number().int().positive().nullable(),
    networkSetupCompleted: z.boolean()
}).strict().superRefine((value, context) => {
    if (value.installationMode === 'WORKSTATION' && value.networkSetupCompleted) {
        if (!value.serverUrl) {
            context.addIssue({ code: z.ZodIssueCode.custom, path: ['serverUrl'], message: 'عنوان الخادم مطلوب لمحطة العمل.' });
        }
        if (!value.serverInstallationId) {
            context.addIssue({ code: z.ZodIssueCode.custom, path: ['serverInstallationId'], message: 'هوية الخادم مطلوبة لمحطة العمل.' });
        }
        if (!value.stationId) {
            context.addIssue({ code: z.ZodIssueCode.custom, path: ['stationId'], message: 'يجب ربط محطة العمل بالخادم.' });
        }
    }
});

export type InstallationMode = z.infer<typeof InstallationModeSchema>;
export type StationType = z.infer<typeof StationTypeSchema>;
export type RuntimeConfig = z.infer<typeof RuntimeConfigSchema>;

/**
 * Increment only when a client/server API contract becomes incompatible.
 * Application versions may differ while this value remains compatible.
 */
export const DMS_API_COMPATIBILITY = 1;

export const DEFAULT_RUNTIME_CONFIG: RuntimeConfig = {
    installationMode: 'SINGLE_PC',
    serverUrl: null,
    serverInstallationId: null,
    stationId: null,
    stationName: null,
    stationType: 'MULTI',
    branchId: null,
    networkSetupCompleted: false
};

const isPrivateIpv4 = (hostname: string): boolean => {
    const parts = hostname.split('.').map(Number);
    if (parts.length !== 4 || parts.some(part => !Number.isInteger(part) || part < 0 || part > 255)) return false;
    return parts[0] === 10
        || (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31)
        || (parts[0] === 192 && parts[1] === 168)
        || (parts[0] === 169 && parts[1] === 254)
        || (parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127) // RFC 6598 CGNAT / Tailscale / LAN interconnect
        || parts[0] === 127;
};

const isPrivateLanHost = (hostname: string): boolean => {
    const normalized = hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (normalized === 'localhost' || normalized === '::1') return true;
    if (isPrivateIpv4(normalized)) return true;
    if (/^(?:fc|fd)[0-9a-f]{2}:/i.test(normalized) || /^fe[89ab][0-9a-f]:/i.test(normalized)) return true;
    // Local domains (.local, .lan, .home, .internal, .arpa, .box, .corp) or single-label LAN machine names
    if (/\.(local|lan|home|internal|arpa|corp|box)$/i.test(normalized)) return true;
    return !normalized.includes('.') && /^[a-z0-9-]+$/i.test(normalized);
};

export const normalizeLanServerUrl = (input: string): string => {
    let raw = String(input || '').trim();
    if (!raw) throw new Error('عنوان الخادم مطلوب.');

    // Auto-prefix http:// if user entered IP or hostname without protocol (e.g. "192.168.1.10:4780")
    if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(raw)) {
        raw = `http://${raw}`;
    }

    let parsed: URL;
    try {
        parsed = new URL(raw);
    } catch {
        throw new Error('عنوان الخادم غير صالح. استخدم http://IP:PORT.');
    }

    if (!['http:', 'https:'].includes(parsed.protocol)) {
        throw new Error('يُسمح فقط ببروتوكول HTTP أو HTTPS.');
    }
    if (parsed.username || parsed.password) {
        throw new Error('لا تضع اسم مستخدم أو كلمة مرور داخل عنوان الخادم.');
    }
    if (!isPrivateLanHost(parsed.hostname)) {
        throw new Error('يجب أن يكون الخادم ضمن شبكة LAN خاصة.');
    }
    if (parsed.search || parsed.hash) {
        throw new Error('عنوان الخادم لا يقبل query أو fragment.');
    }

    const normalizedPath = parsed.pathname.replace(/\/+$/, '');
    if (normalizedPath && normalizedPath !== '/api') {
        throw new Error('استخدم أصل الخادم فقط دون مسار إضافي.');
    }
    parsed.pathname = '';
    return parsed.toString().replace(/\/$/, '');
};
