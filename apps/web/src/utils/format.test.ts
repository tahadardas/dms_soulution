import { describe, expect, it } from 'vitest';
import { toLocalDateInputValue } from './format';

describe('toLocalDateInputValue', () => {
    it('keeps the local calendar date instead of shifting it through UTC', () => {
        expect(toLocalDateInputValue(new Date(2026, 8, 9, 0, 30))).toBe('2026-09-09');
    });

    it('uses the configured restaurant time zone across UTC midnight', () => {
        const instant = new Date('2026-09-08T22:30:00.000Z');
        expect(toLocalDateInputValue(instant, 'Asia/Damascus')).toBe('2026-09-09');
        expect(toLocalDateInputValue(instant, 'America/Los_Angeles')).toBe('2026-09-08');
    });
});
