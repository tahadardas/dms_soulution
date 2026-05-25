import { describe, expect, it } from 'vitest';
import { buildApiUrl } from './api';

describe('buildApiUrl', () => {
    it('uses the Vite proxy API base without duplicating the prefix', () => {
        expect(buildApiUrl('/api', '/auth/login')).toBe('/api/auth/login');
        expect(buildApiUrl('/api', '/api/auth/login')).toBe('/api/auth/login');
    });

    it('keeps root-compatible absolute API bases unchanged', () => {
        expect(buildApiUrl('http://localhost:3000', '/auth/login')).toBe('http://localhost:3000/auth/login');
        expect(buildApiUrl('http://localhost:3000/api', '/api/auth/login')).toBe('http://localhost:3000/api/auth/login');
    });

    it('supports LAN API URLs', () => {
        expect(buildApiUrl('http://192.168.1.10:3000', 'pos/orders')).toBe('http://192.168.1.10:3000/pos/orders');
    });

    it('supports the Electron production API URL', () => {
        expect(buildApiUrl('http://127.0.0.1:4780', '/health')).toBe('http://127.0.0.1:4780/health');
    });
});
