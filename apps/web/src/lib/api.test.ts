import { describe, expect, it } from 'vitest';
import { buildApiUrl } from './api';

describe('buildApiUrl', () => {
    it('supports basic relative api prefixing and prevents duplication', () => {
        expect(buildApiUrl('/api', '/health')).toBe('/api/health');
        expect(buildApiUrl('/api', '/api/health')).toBe('/api/health');
    });

    it('supports absolute URLs without api prefix in base', () => {
        expect(buildApiUrl('http://localhost:3000', '/health')).toBe('http://localhost:3000/api/health');
    });

    it('supports absolute URLs with api prefix in base', () => {
        expect(buildApiUrl('http://localhost:3000/api', '/health')).toBe('http://localhost:3000/api/health');
    });

    it('keeps query string completely unchanged and prevents percent encoding of question mark', () => {
        expect(buildApiUrl('http://localhost:3000', '/pos/sessions/active?stationId=abc'))
            .toBe('http://localhost:3000/api/pos/sessions/active?stationId=abc');
    });

    it('supports LAN API URLs and correctly adds api prefix', () => {
        expect(buildApiUrl('http://192.168.1.10:3000', 'pos/orders')).toBe('http://192.168.1.10:3000/api/pos/orders');
    });

    it('supports the Electron production API URL and correctly adds api prefix', () => {
        expect(buildApiUrl('http://127.0.0.1:4780', '/health')).toBe('http://127.0.0.1:4780/api/health');
    });
});
