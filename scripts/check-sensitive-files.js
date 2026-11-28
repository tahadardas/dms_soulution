const path = require('path');
const { execFileSync } = require('child_process');

const normalizePath = (filePath) => filePath.replace(/\\/g, '/');

const isSensitiveTrackedFile = (filePath) => {
  const normalized = normalizePath(filePath);
  if (/^\.env\.example$/i.test(normalized)) return false;
  return /(^|\/)(?:backups?|legacy-db-backups)(?:\/|$)/i.test(normalized)
    || /(?:^|\/)(?:\.env|[^/]+\.(?:db|sqlite|sqlite3|bak|backup))$/i.test(normalized);
};

const listTrackedSensitiveFiles = (workspaceRoot) => {
  const output = execFileSync('git', ['ls-files', '-z'], {
    cwd: workspaceRoot,
    encoding: 'utf8'
  });
  return output.split('\0').filter(Boolean).filter(isSensitiveTrackedFile);
};

if (require.main === module) {
  const workspaceRoot = path.resolve(__dirname, '..');
  const sensitiveFiles = listTrackedSensitiveFiles(workspaceRoot);
  if (sensitiveFiles.length > 0) {
    console.error('Sensitive runtime files are tracked by Git:');
    for (const file of sensitiveFiles) console.error(`- ${file}`);
    process.exit(1);
  }
  console.log('PASS: Git does not track runtime databases, backups, or environment files.');
}

module.exports = {
  isSensitiveTrackedFile,
  listTrackedSensitiveFiles
};
