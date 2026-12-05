import type { Database } from 'better-sqlite3';
import { AppError } from '../errors/errorContract';
import { SettingsService } from './settingsService';

type ManualLinkActor = {
    userId: number;
    roleId: string;
    branchId?: number | null;
};

type OrderContactRow = {
    id: string;
    order_number: string | null;
    branch_id: number | null;
    session_user_id: number;
    customer_name: string | null;
    customer_phone: string | null;
};

const DIGIT_REPLACEMENTS: Record<string, string> = {
    '٠': '0', '١': '1', '٢': '2', '٣': '3', '٤': '4',
    '٥': '5', '٦': '6', '٧': '7', '٨': '8', '٩': '9',
    '۰': '0', '۱': '1', '۲': '2', '۳': '3', '۴': '4',
    '۵': '5', '۶': '6', '۷': '7', '۸': '8', '۹': '9'
};

export const normalizeWhatsAppPhone = (value: string, defaultCountryCode: string): string => {
    const ascii = [...String(value || '')].map(char => DIGIT_REPLACEMENTS[char] || char).join('');
    let digits = ascii.replace(/\D/g, '');
    if (digits.startsWith('00')) digits = digits.slice(2);
    if (digits.startsWith('0')) digits = `${defaultCountryCode}${digits.slice(1)}`;
    if (digits.length < 8 || digits.length > 15) throw new AppError('WHATSAPP_PHONE_INVALID', 422);
    return digits;
};

const renderTemplate = (template: string, values: Record<string, string>): string => template.replace(
    /{{\s*(business_name|order_number|customer_name)\s*}}/g,
    (_match, key: string) => values[key] || ''
);

export class WhatsAppManualService {
    private readonly settings: SettingsService;

    constructor(private readonly db: Database) {
        this.settings = new SettingsService(db);
    }

    getManualLink(orderId: string, actor: ManualLinkActor) {
        const pos = this.settings.getSettings('pos') || {};
        if (pos.whatsappManualEnabled !== true) throw new AppError('WHATSAPP_DISABLED', 409);

        const order = this.db.prepare(`
            SELECT o.id, o.order_number, o.branch_id, ps.user_id AS session_user_id,
                   COALESCE(NULLIF(o.customer_name_snapshot, ''), c.name) AS customer_name,
                   COALESCE(
                       NULLIF(c.phone, ''),
                       CASE
                           WHEN NULLIF(o.delivery_phone, '') IS NOT NULL
                                AND NULLIF(o.delivery_phone, '') <> COALESCE(NULLIF(o.delivery_courier_phone, ''), '')
                           THEN o.delivery_phone
                           ELSE NULL
                       END,
                       NULLIF(o.customer_phone_snapshot, '')
                   ) AS customer_phone
            FROM orders o
            JOIN pos_sessions ps ON ps.id = o.session_id
            LEFT JOIN customers c ON c.id = o.customer_id
            WHERE o.id = ?
        `).get(orderId) as OrderContactRow | undefined;
        if (!order) throw new AppError('ORDER_NOT_FOUND', 404);

        const isAdmin = actor.roleId === 'admin';
        if (!isAdmin && actor.branchId != null && Number(order.branch_id) !== Number(actor.branchId)) {
            throw new AppError('ORDER_BRANCH_FORBIDDEN', 403);
        }
        if (!isAdmin && actor.branchId == null && Number(order.session_user_id) !== Number(actor.userId)) {
            throw new AppError('ORDER_OWNERSHIP_REQUIRED', 403);
        }

        if (!order.customer_phone?.trim()) throw new AppError('WHATSAPP_PHONE_REQUIRED', 422);
        const phone = normalizeWhatsAppPhone(
            order.customer_phone,
            String(pos.whatsappDefaultCountryCode || '963').replace(/\D/g, '') || '963'
        );
        const business = this.settings.getSettings('business') || {};
        const message = renderTemplate(
            String(pos.whatsappConfirmationTemplate || 'تم استلام طلبك رقم {{order_number}} من {{business_name}}.'),
            {
                business_name: String(business.name || 'DMS Restaurant'),
                order_number: String(order.order_number || order.id),
                customer_name: String(order.customer_name || '').trim()
            }
        ).trim();

        return {
            url: `https://wa.me/${phone}?text=${encodeURIComponent(message)}`,
            phone,
            message,
            deliveryState: 'NOT_SENT' as const
        };
    }
}
