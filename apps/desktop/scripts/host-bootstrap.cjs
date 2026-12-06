'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');

const resourcesRoot = path.resolve(__dirname, '..');
const dataRoot = 'C:\\DMS';
const configDirectory = path.join(dataRoot, 'config');
const runtimeConfigPath = path.join(configDirectory, 'host-runtime.json');
const secretsPath = path.join(configDirectory, 'secrets.json');

const fail = (message) => {
    process.stderr.write(`[DMS HOST] ${message}\n`);
    process.exit(1);
};

if (!fs.existsSync(runtimeConfigPath)) fail(`Missing host runtime configuration: ${runtimeConfigPath}`);
const runtime = JSON.parse(fs.readFileSync(runtimeConfigPath, 'utf8'));
const port = Number(runtime.port);
if (runtime.installationMode !== 'HOST' || !Number.isInteger(port) || port < 1024 || port > 65535) {
    fail('Host runtime configuration is invalid.');
}

for (const directory of ['data', 'backups', 'logs', 'config', path.join('data', 'uploads')]) {
    fs.mkdirSync(path.join(dataRoot, directory), { recursive: true });
}

let secrets;
try {
    secrets = JSON.parse(fs.readFileSync(secretsPath, 'utf8'));
} catch {
    secrets = {
        jwtSecret: crypto.randomBytes(64).toString('hex'),
        refreshSecret: crypto.randomBytes(64).toString('hex')
    };
    const temporary = `${secretsPath}.${process.pid}.tmp`;
    fs.writeFileSync(temporary, JSON.stringify(secrets), { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    fs.renameSync(temporary, secretsPath);
}
if (!secrets?.jwtSecret || !secrets?.refreshSecret) fail('Host secret storage is incomplete.');

const unpackedModules = path.join(resourcesRoot, 'app.asar.unpacked', 'node_modules');
const packedModules = path.join(resourcesRoot, 'app.asar', 'node_modules');
process.env.NODE_PATH = [unpackedModules, packedModules].join(path.delimiter);
Module._initPaths();

const tlsEnabled = runtime.tlsEnabled === true || process.env.DMS_TLS_ENABLED === 'true';
const tlsHost = String(runtime.tlsHost || process.env.DMS_TLS_HOST || '127.0.0.1').trim() || '127.0.0.1';
const tlsKeyPath = String(runtime.tlsKeyPath || process.env.DMS_TLS_KEY_PATH || '').trim();
const tlsCertPath = String(runtime.tlsCertPath || process.env.DMS_TLS_CERT_PATH || '').trim();
const tlsCaPath = String(runtime.tlsCaPath || process.env.DMS_TLS_CA_PATH || '').trim();
if (tlsEnabled && (!tlsKeyPath || !tlsCertPath || !fs.existsSync(tlsKeyPath) || !fs.existsSync(tlsCertPath))) {
    fail('DMS HOST TLS is enabled but valid TLS key/certificate files were not found.');
}
const protocol = tlsEnabled ? 'https' : 'http';
const corsOrigins = new Set([
    'dms-app://bundle',
    `${protocol}://127.0.0.1:${port}`,
    `${protocol}://localhost:${port}`,
    `${protocol}://${tlsHost}:${port}`
]);

Object.assign(process.env, {
    DMS_PORT: String(port),
    DMS_HOST: '0.0.0.0',
    DMS_DB_PATH: path.join(dataRoot, 'data', 'dms.db'),
    DMS_UPLOADS_DIR: path.join(dataRoot, 'data', 'uploads'),
    DMS_BACKUP_DIR: path.join(dataRoot, 'backups'),
    NODE_ENV: 'production',
    JWT_SECRET: secrets.jwtSecret,
    REFRESH_SECRET: secrets.refreshSecret,
    DMS_CORS_ORIGINS: Array.from(corsOrigins).join(','),
    DMS_DESKTOP: 'true',
    DMS_APP_VERSION: String(runtime.version || '0.0.0'),
    DMS_INSTALLATION_MODE: 'HOST',
    DMS_SERVE_WEB: 'true',
    DMS_ENABLE_LEGACY_ROOT_ROUTES: 'false',
    DMS_WEB_DIST: path.join(resourcesRoot, 'web-dist'),
    DMS_TLS_ENABLED: tlsEnabled ? 'true' : 'false',
    ...(tlsKeyPath ? { DMS_TLS_KEY_PATH: tlsKeyPath } : {}),
    ...(tlsCertPath ? { DMS_TLS_CERT_PATH: tlsCertPath } : {}),
    ...(tlsCaPath ? { DMS_TLS_CA_PATH: tlsCaPath } : {})
});

require(path.join(resourcesRoot, 'api', 'dist', 'index.js'));
