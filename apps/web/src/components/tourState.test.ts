import { describe, expect, it } from 'vitest';
import { hasSeenTour, markTourSeen } from './tourState';

const memoryStorage = () => {
    const values = new Map<string, string>();
    return {
        get length() { return values.size; },
        key: (index: number) => Array.from(values.keys())[index] ?? null,
        setItem: (key: string, value: string) => { values.set(key, value); }
    };
};

const dashboard = { id: 'dashboard', version: 1 };

describe('guided tour state', () => {
    it('offers a tour that was never shown on this installation', () => {
        expect(hasSeenTour(memoryStorage(), dashboard)).toBe(false);
    });

    it('remembers a tour as soon as it is shown, without waiting for skip or finish', () => {
        const storage = memoryStorage();
        markTourSeen(storage, dashboard);
        expect(hasSeenTour(storage, dashboard)).toBe(true);
    });

    it('keeps each screen tour and each tour version separate', () => {
        const storage = memoryStorage();
        markTourSeen(storage, dashboard);
        expect(hasSeenTour(storage, { id: 'pos', version: 1 })).toBe(false);
        expect(hasSeenTour(storage, { id: 'dashboard', version: 2 })).toBe(false);
    });

    it('honours the per-user records written by earlier releases', () => {
        const storage = memoryStorage();
        storage.setItem('dms:tour:7:dashboard:v1', '{"status":"skipped"}');
        expect(hasSeenTour(storage, dashboard)).toBe(true);
    });
});
