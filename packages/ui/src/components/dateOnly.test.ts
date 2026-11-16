import { describe, expect, it } from 'vitest';
import { getDatePresetRange, parseDateOnly } from './dateOnly';

describe('date-only ranges', () => {
    it('uses the restaurant time zone across midnight instead of UTC day', () => {
        const nearMidnight = new Date('2026-01-31T21:30:00.000Z');
        expect(getDatePresetRange('today', nearMidnight, 'Asia/Damascus')).toEqual({
            startDate: '2026-02-01',
            endDate: '2026-02-01'
        });
    });

    it('calculates month boundaries and year changes without timestamp conversion', () => {
        const now = new Date('2026-01-15T10:00:00.000Z');
        expect(getDatePresetRange('lastMonth', now, 'UTC')).toEqual({
            startDate: '2025-12-01',
            endDate: '2025-12-31'
        });
        expect(parseDateOnly('2026-02-30')).toBeUndefined();
    });
});
