import { z } from 'zod';

export const InsightTypeSchema = z.enum(['ANOMALY', 'CLASSIFICATION', 'FORECAST']);
export const InsightStatusSchema = z.enum(['PENDING', 'APPLIED', 'DISMISSED']);

export const SmartRecommendationSchema = z.object({
    id: z.string(),
    type: InsightTypeSchema,
    status: InsightStatusSchema,
    sourceType: z.string(),
    sourceId: z.string(),
    sourceName: z.string(),
    title: z.string(),
    reason: z.string(),
    currentValue: z.unknown().nullable(),
    suggestedValue: z.unknown().nullable(),
    estimatedEffect: z.number().nullable(),
    supportingEvidence: z.string(),
    createdAt: z.string()
});

export const SmartRecommendationsResponseSchema = z.object({
    items: z.array(SmartRecommendationSchema)
});

export type SmartRecommendation = z.infer<typeof SmartRecommendationSchema>;
export type SmartRecommendationsResponse = z.infer<typeof SmartRecommendationsResponseSchema>;
