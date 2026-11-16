const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const {
    resolveBackupDirectory,
    resolveUploadsDirectory
} = require('../src/config/storagePaths.ts');

test('desktop storage overrides keep uploads and backups outside the installation directory', () => {
    const env = {
        DMS_UPLOADS_DIR: 'C:\\DMS\\data\\uploads',
        DMS_BACKUP_DIR: 'C:\\DMS\\backups'
    };

    assert.equal(resolveUploadsDirectory(env), path.normalize('C:\\DMS\\data\\uploads'));
    assert.equal(
        resolveBackupDirectory('D:\\fallback\\backups', env),
        path.normalize('C:\\DMS\\backups')
    );
});
