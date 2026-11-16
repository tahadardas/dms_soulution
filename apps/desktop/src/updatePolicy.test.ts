import { describe, expect, it } from 'vitest';
import { resolveUpdatePolicy } from './updatePolicy';

const readyInput = {
    platform: 'win32',
    isPackaged: true,
    enabled: 'true',
    feedUrl: 'https://updates.example.com/dms/',
    channel: 'stable',
    requiredPublisherName: 'DMS SOULUTION',
    embeddedPublisherNames: ['DMS SOULUTION']
};

describe('desktop update policy', () => {
    it('fails closed unless every production trust requirement is present', () => {
        expect(resolveUpdatePolicy({ ...readyInput, enabled: false }).reasonCode).toBe('DISABLED_BY_POLICY');
        expect(resolveUpdatePolicy({ ...readyInput, feedUrl: 'http://updates.example.com' }).reasonCode).toBe('INVALID_FEED_URL');
        expect(resolveUpdatePolicy({ ...readyInput, feedUrl: 'https://user:secret@updates.example.com' }).reasonCode).toBe('INVALID_FEED_URL');
        expect(resolveUpdatePolicy({ ...readyInput, embeddedPublisherNames: [] }).reasonCode).toBe('PUBLISHER_NOT_VERIFIED');
        expect(resolveUpdatePolicy({ ...readyInput, isPackaged: false }).reasonCode).toBe('DEVELOPMENT_BUILD');
    });

    it('accepts only a HTTPS feed with the expected embedded publisher', () => {
        expect(resolveUpdatePolicy(readyInput)).toEqual({
            enabled: true,
            reasonCode: 'READY',
            feedUrl: 'https://updates.example.com/dms',
            channel: 'stable',
            publisherName: 'DMS SOULUTION'
        });
    });

    it('normalizes unknown channels to stable', () => {
        expect(resolveUpdatePolicy({ ...readyInput, channel: 'nightly' }).channel).toBe('stable');
        expect(resolveUpdatePolicy({ ...readyInput, channel: 'beta' }).channel).toBe('beta');
    });
});
