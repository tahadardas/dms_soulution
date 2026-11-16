const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Fastify = require('fastify');
const jwt = require('jsonwebtoken');

const temporaryRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dms-host-restore-'));
process.env.DMS_DB_PATH = path.join(temporaryRoot, 'dms.db');
process.env.DMS_BACKUP_DIR = path.join(temporaryRoot, 'backups');
process.env.DMS_INSTALLATION_MODE = 'HOST';
process.env.NODE_ENV = 'test';

const { getDB, resetDB } = require('../src/database');
const { getJwtSecret } = require('../src/config/security');
const { backupRoutes } = require('../src/routes/backup.routes');
const { BackupService } = require('../src/services/backupService');
const { LanIdentityService } = require('../src/services/lanIdentityService');

test('HOST restore is blocked outside maintenance and succeeds after maintenance is enabled', async () => {
    const db = getDB();
    const app = Fastify({ logger: false });
    app.decorate('db', db);
    try {
        db.prepare(`
            UPDATE users
            SET is_active = 1, must_change_password = 0, token_version = 0
            WHERE username = 'admin'
        `).run();
        const admin = db.prepare("SELECT id, username, role_id, branch_id FROM users WHERE username = 'admin'").get();
        assert.ok(admin);
        const token = jwt.sign({
            userId: admin.id,
            username: admin.username,
            role: admin.role_id,
            branchId: admin.branch_id,
            tokenVersion: 0
        }, getJwtSecret(), { expiresIn: '5m' });
        const authorization = { authorization: `Bearer ${token}` };

        db.prepare(`
            INSERT INTO settings (key, value, version, updated_at)
            VALUES ('host-restore-probe', '"before"', 1, CURRENT_TIMESTAMP)
        `).run();
        const backupName = await new BackupService(db).createBackup();
        db.prepare("UPDATE settings SET value = '\"after\"' WHERE key = 'host-restore-probe'").run();

        await app.register(backupRoutes);
        const blocked = await app.inject({
            method: 'POST',
            url: '/admin/backups/restore',
            headers: authorization,
            payload: { filename: backupName }
        });
        assert.equal(blocked.statusCode, 409);
        assert.match(blocked.json().error, /وضع صيانة/);

        new LanIdentityService(db).setMaintenanceMode(true, 'اختبار استعادة نسخة HOST', admin.id);
        const restoredResponse = await app.inject({
            method: 'POST',
            url: '/admin/backups/restore',
            headers: authorization,
            payload: { filename: backupName }
        });
        assert.equal(restoredResponse.statusCode, 200);
        assert.equal(restoredResponse.json().success, true);

        const restored = getDB();
        assert.equal(restored.prepare("SELECT value FROM settings WHERE key = 'host-restore-probe'").get().value, '"before"');
        assert.equal(restored.pragma('integrity_check', { simple: true }), 'ok');
        assert.equal(restored.pragma('foreign_key_check').length, 0);
    } finally {
        await app.close();
        resetDB();
        fs.rmSync(temporaryRoot, { recursive: true, force: true });
    }
});
