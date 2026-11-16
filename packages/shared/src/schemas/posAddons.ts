import { z } from 'zod';

const normalizedText = (max: number) => z.string().trim().min(1, 'هذا الحقل مطلوب.').max(max);

export const POSAddonInputSchema = z.object({
    name: normalizedText(120),
    description: z.string().trim().max(500).optional().nullable(),
    price: z.coerce.number().min(0, 'سعر الإضافة لا يمكن أن يكون سالباً.'),
    isActive: z.boolean().optional(),
    productIds: z.array(z.coerce.number().int().positive())
        .min(1, 'يجب ربط الإضافة بمنتج واحد على الأقل.')
        .max(1000)
}).strict();

export const POSAddonUpdateSchema = POSAddonInputSchema.partial().refine(
    value => Object.keys(value).length > 0,
    'يجب إرسال حقل واحد على الأقل للتعديل.'
);

export const POSAddonSelectionSchema = z.object({
    addonId: z.coerce.number().int().positive(),
    quantity: z.coerce.number().positive().max(100).default(1)
}).strict();

export type POSAddonInput = z.infer<typeof POSAddonInputSchema>;
export type POSAddonUpdate = z.infer<typeof POSAddonUpdateSchema>;
export type POSAddonSelection = z.infer<typeof POSAddonSelectionSchema>;
