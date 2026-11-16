const DEFAULT_ACCESS_SECRET = 'super-secret-dev-key-change-in-prod';
const DEFAULT_REFRESH_SECRET = 'super-refresh-dev-key-change-in-prod';
const DEFAULT_RECOVERY_CODE = 'dms-recovery-' + Math.random().toString(36).slice(2, 10) + Math.random().toString(36).slice(2, 10);

// Fastify CORS defaults to GET, HEAD and POST only. The desktop renderer uses
// PUT/PATCH/DELETE for settings and onboarding, so those methods must be
// declared explicitly for the trusted origins or Chromium blocks the request
// during preflight before it ever reaches the API.
export const CORS_METHODS = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'];

export const PRIVATE_NETWORK_ORIGIN_PATTERNS: RegExp[] = [
    /^https?:\/\/192\.168\.\d{1,3}\.\d{1,3}(?::\d+)?$/,
    /^https?:\/\/10\.\d{1,3}\.\d{1,3}\.\d{1,3}(?::\d+)?$/,
    /^https?:\/\/172\.(1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}(?::\d+)?$/
];

export function isProduction(): boolean {
    return process.env.NODE_ENV === 'production';
}

function requireProductionSecret(name: string, value: string | undefined, defaultValue: string): string {
    if (isProduction() && (!value || value === defaultValue)) {
        throw new Error(`${name} must be set to a strong non-default value in production.`);
    }
    return value || defaultValue;
}

export function getJwtSecret(): string {
    return requireProductionSecret('JWT_SECRET', process.env.JWT_SECRET, DEFAULT_ACCESS_SECRET);
}

export function getRefreshSecret(): string {
    return requireProductionSecret('REFRESH_SECRET', process.env.REFRESH_SECRET, DEFAULT_REFRESH_SECRET);
}

let _printedRecoveryCode = false;
export function getRecoveryCode(): string {
    const envCode = process.env.DMS_RECOVERY_CODE;
    if (envCode) return envCode;
    if (!_printedRecoveryCode) {
        console.log('═══════════════════════════════════════════════════');
        console.log('  DMS_RECOVERY_CODE not set. Using auto-generated:');
        console.log(`  ${DEFAULT_RECOVERY_CODE}`);
        console.log('  Set DMS_RECOVERY_CODE env var for a custom code.');
        console.log('═══════════════════════════════════════════════════');
        _printedRecoveryCode = true;
    }
    return DEFAULT_RECOVERY_CODE;
}

export function getCorsOrigins(): boolean | (string | RegExp)[] {
    const isDesktop = process.env.DMS_DESKTOP === 'true';
    const installationMode = process.env.DMS_INSTALLATION_MODE || 'SINGLE_PC';

    const raw = process.env.DMS_CORS_ORIGINS;
    if (!raw) {
        if (isProduction()) {
            if (isDesktop && installationMode === 'SINGLE_PC') {
                return ['dms-app://bundle', 'http://127.0.0.1:4780', 'http://localhost:4780'];
            }
            throw new Error('DMS_CORS_ORIGINS must be set in production.');
        }
        return true;
    }

    const origins = raw
        .split(',')
        .map(origin => origin.trim())
        .filter(Boolean);

    if (isProduction() && origins.includes('*')) {
        throw new Error('DMS_CORS_ORIGINS cannot contain * in production.');
    }

    if (isProduction() && origins.includes('null')) {
        throw new Error('DMS_CORS_ORIGINS cannot trust the generic null/file origin in production.');
    }

    if (origins.includes('*')) {
        return true;
    }

    const resolved: (string | RegExp)[] = [];
    for (const origin of origins) {
        if (origin === 'lan' || origin === 'lan-rfc1918' || origin === 'private-network') {
            resolved.push(...PRIVATE_NETWORK_ORIGIN_PATTERNS);
        } else {
            resolved.push(origin);
        }
    }

    return resolved;
}
