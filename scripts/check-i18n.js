const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const localePath = language => path.join(root, 'apps', 'web', 'src', 'i18n', 'locales', language, 'common.json');
const locales = Object.fromEntries(['ar', 'en'].map(language => [language, JSON.parse(fs.readFileSync(localePath(language), 'utf8'))]));

function flatten(value, prefix = '', target = {}) {
    for (const [key, child] of Object.entries(value)) {
        const fullKey = prefix ? `${prefix}.${key}` : key;
        if (child && typeof child === 'object' && !Array.isArray(child)) flatten(child, fullKey, target);
        else target[fullKey] = child;
    }
    return target;
}

function interpolationTokens(value) {
    if (typeof value !== 'string') return [];
    return [...value.matchAll(/{{\s*([^},\s]+)[^}]*}}/g)].map(match => match[1]).sort();
}

function walk(directory) {
    return fs.readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
        const fullPath = path.join(directory, entry.name);
        if (entry.isDirectory()) return walk(fullPath);
        return /\.(ts|tsx)$/.test(entry.name) ? [fullPath] : [];
    });
}

const flattened = Object.fromEntries(Object.entries(locales).map(([language, value]) => [language, flatten(value)]));
const failures = [];
const allLocaleKeys = new Set([...Object.keys(flattened.ar), ...Object.keys(flattened.en)]);
for (const key of allLocaleKeys) {
    for (const language of ['ar', 'en']) {
        if (!(key in flattened[language])) failures.push(`${language}: missing locale key ${key}`);
    }
    if (key in flattened.ar && key in flattened.en) {
        const arTokens = interpolationTokens(flattened.ar[key]);
        const enTokens = interpolationTokens(flattened.en[key]);
        if (JSON.stringify(arTokens) !== JSON.stringify(enTokens)) {
            failures.push(`interpolation mismatch ${key}: ar=[${arTokens}] en=[${enTokens}]`);
        }
    }
}

const staticKeys = new Set();
const usagePattern = /(?:\bt|i18n\.t)\(\s*['"]([^'"]+)['"]/g;
for (const file of walk(path.join(root, 'apps', 'web', 'src'))) {
    const source = fs.readFileSync(file, 'utf8');
    for (const match of source.matchAll(usagePattern)) staticKeys.add(match[1]);
}
for (const key of staticKeys) {
    for (const language of ['ar', 'en']) {
        if (!(key in flattened[language])) failures.push(`${language}: static translation usage is missing ${key}`);
    }
}

if (failures.length) {
    console.error(failures.join('\n'));
    process.exit(1);
}
console.log(`i18n contract OK: ${allLocaleKeys.size} locale keys and ${staticKeys.size} static usages.`);

