import { describe, expect, it } from 'vitest';
import { ApiError, NetworkError } from './api';
import { mapErrorToLocalizedMessage } from './errorMessages';

const t = ((key: string, options?: Record<string, string>) => {
    if (key === 'errors.api.validationField') return `FIELD:${options?.field}:${options?.reason}`;
    if (key === 'errors.api.requestReference') return `REF:${options?.requestId}`;
    return key;
}) as any;

describe('mapErrorToLocalizedMessage', () => {
    it.each([
        [400, 'BAD_REQUEST', 'errors.api.codes.badRequest'],
        [401, 'UNAUTHORIZED', 'errors.api.codes.unauthorized'],
        [403, 'FORBIDDEN', 'errors.api.codes.forbidden'],
        [404, 'NOT_FOUND', 'errors.api.codes.notFound'],
        [409, 'CONFLICT', 'errors.api.codes.conflict'],
        [422, 'VALIDATION_ERROR', 'errors.api.codes.validation'],
        [429, 'RATE_LIMITED', 'errors.api.codes.rateLimited'],
        [500, 'INTERNAL_ERROR', 'errors.api.codes.serverError'],
        [409, 'DUPLICATE_REQUEST', 'errors.api.codes.duplicateRequest'],
        [500, 'PRINT_FAILED', 'errors.api.codes.printFailed']
    ])('maps HTTP %s and code %s safely', (status, code, expected) => {
        const error = new ApiError({ status: Number(status), code: String(code), message: 'raw SQLite must not appear', path: '/test', method: 'GET' });
        expect(mapErrorToLocalizedMessage(error, t)).toBe(expected);
    });

    it('localizes Zod field paths without exposing a support reference for a correctable business error', () => {
        const error = new ApiError({
            status: 422,
            code: 'VALIDATION_ERROR',
            message: 'raw',
            path: '/stocktake',
            method: 'POST',
            requestId: 'req-123',
            details: [{ field: 'items.0.quantity', code: 'ZOD_INVALID_TYPE' }]
        });
        expect(mapErrorToLocalizedMessage(error, t)).toBe('FIELD:errors.api.fields.quantity:errors.api.codes.validation');
    });

    it('keeps the request reference for a server failure that support must diagnose', () => {
        const error = new ApiError({
            status: 500,
            code: 'INTERNAL_ERROR',
            message: 'raw',
            path: '/pos/sessions/open',
            method: 'POST',
            requestId: 'req-server'
        });
        expect(mapErrorToLocalizedMessage(error, t)).toBe('errors.api.codes.serverError\nREF:req-server');
    });

    it('maps connection failures without exposing browser exception text', () => {
        expect(mapErrorToLocalizedMessage(new NetworkError({ message: 'fetch failed', path: '/', method: 'GET' }), t))
            .toBe('errors.api.codes.network');
    });
});

