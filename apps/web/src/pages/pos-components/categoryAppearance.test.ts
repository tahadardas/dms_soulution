import { describe, expect, it } from 'vitest';
import { getCategoryAppearance, normalizeCategoryColor } from './categoryAppearance';

describe('POS category appearance', () => {
    it('normalizes valid category colors and rejects unsafe CSS values', () => {
        expect(normalizeCategoryColor(' #Dc2626 ')).toBe('#dc2626');
        expect(normalizeCategoryColor('#0f8')).toBe('#00ff88');
        expect(normalizeCategoryColor('url(javascript:alert(1))')).toBeNull();
        expect(normalizeCategoryColor(null)).toBeNull();
    });

    it('uses readable text on light and dark category colors', () => {
        expect(getCategoryAppearance('#111827')).toEqual({
            backgroundColor: '#111827',
            textColor: '#ffffff'
        });
        expect(getCategoryAppearance('#facc15')).toEqual({
            backgroundColor: '#facc15',
            textColor: '#111827'
        });
    });
});
