import { FastifyReply } from 'fastify';
import { z, ZodError, ZodTypeAny } from 'zod';

export type ValidationDetail = {
    field: string;
    message: string;
};

export function formatValidationError(error: ZodError): ValidationDetail[] {
    return error.issues.map((issue) => ({
        field: issue.path.length > 0 ? issue.path.join('.') : 'body',
        message: issue.message
    }));
}

export function sendValidationError(reply: FastifyReply, error: ZodError) {
    return reply.status(400).send({
        message: 'البيانات المرسلة غير صحيحة. يرجى مراجعة الحقول المطلوبة.',
        code: 'VALIDATION_ERROR',
        details: formatValidationError(error)
    });
}

export function parseBody<TSchema extends ZodTypeAny>(
    schema: TSchema,
    body: unknown,
    reply: FastifyReply
): z.infer<TSchema> | null {
    const result = schema.safeParse(body ?? {});
    if (!result.success) {
        sendValidationError(reply, result.error);
        return null;
    }
    return result.data;
}
