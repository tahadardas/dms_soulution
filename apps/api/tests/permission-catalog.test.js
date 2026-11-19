const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

process.env.DMS_DB_PATH = ':memory:';
process.env.NODE_ENV = 'test';

const { initDB } = require('../src/database');
const { PERMISSIONS } = require('../src/config/permissions');
const { PermissionService } = require('../src/services/permissionService');

test('permission catalog is seeded completely and active admin effective permissions are canonical', () => {
    const db = initDB();
    try {
        const admin = db.prepare("SELECT id, role_id FROM users WHERE username = 'admin'").get();
        db.prepare("DELETE FROM role_permissions WHERE role_id = 'admin' AND permission_code = ?")
            .run(PERMISSIONS.POS_SESSION_CLOSE_APPROVE);

        const service = new PermissionService(db);
        const expected = Object.values(PERMISSIONS).sort();
        assert.deepEqual(service.getEffectivePermissions(admin.id, admin.role_id), expected);
        assert.equal(service.hasPermission(admin.id, admin.role_id, PERMISSIONS.POS_SESSION_CLOSE_APPROVE), true);

        const missingCatalogRows = db.prepare(`
            SELECT value.value AS code
            FROM json_each(?) AS value
            LEFT JOIN permissions p ON p.code = value.value
            WHERE p.code IS NULL
        `).all(JSON.stringify(expected));
        assert.deepEqual(missingCatalogRows, []);
        assert.deepEqual(db.pragma('foreign_key_check'), []);
    } finally {
        db.close();
    }
});

test('runtime source does not use deprecated approval permission aliases', () => {
    const sourceRoot = path.resolve(__dirname, '../src');
    const forbidden = [
        /['"]MANAGER_APPROVAL['"]/,
        /['"]POS_(?:SESSION_CLOSE|RETURN|ORDER_VOID|REPRINT|DISCOUNT|CASH_OUT)_APPROVE['"]/,
        /['"]ALL_ACCESS['"]/,
    ];
    const violations = [];
    const visit = (directory) => {
        for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
            const fullPath = path.join(directory, entry.name);
            if (entry.isDirectory()) {
                if (entry.name !== 'migrations') visit(fullPath);
                continue;
            }
            if (!/\.ts$/.test(entry.name)) continue;
            const content = fs.readFileSync(fullPath, 'utf8');
            if (forbidden.some(pattern => pattern.test(content))) {
                violations.push(path.relative(sourceRoot, fullPath));
            }
        }
    };
    visit(sourceRoot);
    assert.deepEqual(violations, []);
});
