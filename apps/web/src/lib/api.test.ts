import { describe, expect, it } from 'vitest';
import { buildApiUrl, buildAssetUrl } from './api';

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

describe('buildAssetUrl', () => {
    it('keeps browser-hosted uploads on the current origin', () => {
        expect(buildAssetUrl('/api', '/uploads/products/meal.png'))
            .toBe('/uploads/products/meal.png');
    });

    it('uses the configured API origin for Electron and LAN runtimes', () => {
        expect(buildAssetUrl('http://127.0.0.1:4780/api', '/uploads/products/meal.png'))
            .toBe('http://127.0.0.1:4780/uploads/products/meal.png');
        expect(buildAssetUrl('http://192.168.1.10:3000', 'uploads/products/وجبة.png'))
            .toBe('http://192.168.1.10:3000/uploads/products/%D9%88%D8%AC%D8%A8%D8%A9.png');
    });

    it('preserves remote and inline asset URLs', () => {
        expect(buildAssetUrl('/api', 'https://cdn.example.com/meal.png'))
            .toBe('https://cdn.example.com/meal.png');
        expect(buildAssetUrl('/api', 'data:image/png;base64,abc'))
            .toBe('data:image/png;base64,abc');
    });
});
