const fs = require('fs');
const path = require('path');
const { listTrackedSensitiveFiles } = require('./check-sensitive-files');

const root = path.resolve(__dirname, '..');
const apps = path.join(root, 'apps');

const checks = [
  { name: 'API Dist', path: path.join(apps, 'api', 'dist', 'index.js') },
  { name: 'API Migrations', path: path.join(apps, 'api', 'src', 'db', 'migrations') },
  { name: 'Web Dist', path: path.join(apps, 'web', 'dist', 'index.html') },
  { name: 'Desktop Dist', path: path.join(apps, 'desktop', 'dist', 'main.js') },
  { name: 'Latest LAN Migration', path: path.join(apps, 'api', 'src', 'db', 'migrations', '0065_host_lifecycle.ts') },
  { name: 'Host Firewall Script', path: path.join(apps, 'desktop', 'scripts', 'configure-lan-host.ps1') },
  { name: 'Host Boot Launcher', path: path.join(apps, 'desktop', 'scripts', 'start-dms-host.ps1') },
  { name: 'Host Node Bootstrap', path: path.join(apps, 'desktop', 'scripts', 'host-bootstrap.cjs') },
  { name: 'LAN Installation Guide', path: path.join(root, 'docs', 'DMS_LAN_INSTALL.md') },
  { name: 'Electron Builder Config', path: path.join(apps, 'desktop', 'electron-builder.json5') }
];

console.log('--- DMS SOULUTION Package Verification ---');

let failed = false;

const trackedSensitiveFiles = listTrackedSensitiveFiles(root);
if (trackedSensitiveFiles.length > 0) {
  console.log(`[FAIL] Git tracks runtime data or secret-bearing files: ${trackedSensitiveFiles.join(', ')}`);
  failed = true;
} else {
  console.log('[PASS] Git does not track runtime databases, backups, or environment files');
}

checks.forEach(check => {
  if (fs.existsSync(check.path)) {
    console.log(`[PASS] ${check.name}`);
  } else {
    console.log(`[FAIL] ${check.name} - Missing at: ${check.path}`);
    failed = true;
  }
});

const assertContent = (name, filePath, patterns) => {
  const content = fs.readFileSync(filePath, 'utf8');
  const missing = patterns.filter(pattern => !pattern.test(content));
  if (missing.length === 0) console.log(`[PASS] ${name}`);
  else {
    console.log(`[FAIL] ${name} - Missing invariants: ${missing.map(String).join(', ')}`);
    failed = true;
  }
};

assertContent('NSIS upgrade identity and retained data', path.join(apps, 'desktop', 'electron-builder.json5'), [
  /"appId"\s*:\s*"com\.dms\.soulution\.pos"/,
  /"deleteAppDataOnUninstall"\s*:\s*false/,
  /web-dist/,
  /configure-lan-host\.ps1/,
  /host-bootstrap\.cjs/
]);

assertContent('Desktop runtime contains isolated Host and Client policies', path.join(apps, 'desktop', 'dist', 'main.js'), [
  /--dms-host-service/,
  /START_SINGLE_PC_API/,
  /CONNECT_WORKSTATION/,
  /DMS-Agent/,
  /serverInstallationId/
]);
assertContent('Desktop main process wires the complete LAN setup contract', path.join(apps, 'desktop', 'src', 'main.ts'), [
  /runtime:testServer/,
  /runtime:pairWorkstation/,
  /runtime:configureLocal/,
  /runtime:getStatus/,
  /runtime:requestModeSelection/,
  /runtime:switchToSingle/,
  /decideRuntimeStartup\(runtimeConfig, isHostServiceProcess\)/,
  /safeStorage\.encryptString/,
  /DMS-Agent/,
  /\/lan\/pair/
]);
assertContent('Upgraded Single PC installs receive the one-time LAN role selector', path.join(apps, 'desktop', 'src', 'runtimeConfig.ts'), [
  /lanModeSelectionVersion/,
  /modeSelectionVersion < LAN_MODE_SELECTION_VERSION/,
  /installationMode === 'SINGLE_PC'/,
  /networkSetupCompleted: false/,
  /requestRuntimeModeSelection/
]);
assertContent('LAN role selector exposes all three deployment modes', path.join(apps, 'web', 'src', 'components', 'LanSetupGate.tsx'), [
  /id: 'SINGLE_PC'/,
  /id: 'HOST'/,
  /id: 'WORKSTATION'/
]);

assertContent('Host startup uses Windows boot scheduling and the central database path', path.join(apps, 'desktop', 'dist', 'hostRuntime.js'), [
  /BootTrigger/,
  /S-1-5-18/,
  /ONSTART\/SYSTEM/,
  /RestartOnFailure/
]);
assertContent('Elevated HOST configuration preserves paths across the UAC boundary', path.join(apps, 'desktop', 'src', 'hostRuntime.ts'), [
  /-EncodedCommand/,
  /encodePowerShellCommand/,
  /buildElevatedLanConfigurationCommand/
]);
assertContent('Host bootstrap owns only the C:\\DMS central database', path.join(apps, 'desktop', 'scripts', 'host-bootstrap.cjs'), [
  /C:\\\\DMS/,
  /DMS_DB_PATH/,
  /DMS_INSTALLATION_MODE:\s*'HOST'/,
  /DMS_SERVE_WEB:\s*'true'/
]);
assertContent('Host data ACL is mandatory while the Private firewall rule remains optional', path.join(apps, 'desktop', 'scripts', 'configure-lan-host.ps1'), [
  /SkipFirewall/,
  /NetworkCategory -eq 'Private'/,
  /-Profile Private/,
  /icacls\.exe/,
  /\/inheritance:r/,
  /S-1-5-18/,
  /S-1-5-32-544/
]);
assertContent('Packaged Host setup always invokes ACL protection', path.join(apps, 'desktop', 'src', 'main.ts'), [
  /if \(app\.isPackaged\) \{/,
  /configurePrivateLanFirewall\(firewallScript, process\.execPath, selectedPort, Boolean\(input\.configureFirewall\)\)/
]);
assertContent('Desktop CORS permits authenticated mutation methods from trusted origins', path.join(apps, 'api', 'src', 'config', 'security.ts'), [
  /CORS_METHODS/,
  /'PUT'/,
  /'PATCH'/,
  /'DELETE'/
]);
assertContent('API applies the explicit CORS method policy', path.join(apps, 'api', 'src', 'index.ts'), [
  /methods:\s*CORS_METHODS/
]);

assertContent('Web realtime bundle does not put an access JWT in the stream URL', path.join(apps, 'web', 'src', 'hooks', 'useRealtimeEvents.ts'), [
  /events\/ticket/,
  /EventSource/,
  /encodeURIComponent\(data\.ticket\)/
]);
const realtimeSource = fs.readFileSync(path.join(apps, 'web', 'src', 'hooks', 'useRealtimeEvents.ts'), 'utf8');
if (/EventSource[^\n]*(?:accessToken|token=\$\{accessToken\})/.test(realtimeSource)) {
  console.log('[FAIL] Realtime EventSource exposes a long-lived access token');
  failed = true;
} else {
  console.log('[PASS] Realtime EventSource uses a short-lived stream ticket');
}

const forbiddenFiles = [];
for (const base of [path.join(apps, 'desktop', 'dist'), path.join(apps, 'web', 'dist'), path.join(apps, 'api', 'dist')]) {
  if (!fs.existsSync(base)) continue;
  const pending = [base];
  while (pending.length) {
    const current = pending.pop();
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const fullPath = path.join(current, entry.name);
      if (entry.isDirectory()) pending.push(fullPath);
      else if (/\.(?:db|sqlite|sqlite3|env)$/i.test(entry.name)) forbiddenFiles.push(fullPath);
    }
  }
}
if (forbiddenFiles.length) {
  console.log(`[FAIL] Package build contains runtime data or credentials: ${forbiddenFiles.join(', ')}`);
  failed = true;
} else {
  console.log('[PASS] Build outputs contain no restaurant database or environment secret file');
}

if (failed) {
  console.error('\nVerification FAILED. Please ensure all projects are built.');
  process.exit(1);
} else {
  console.log('\nVerification SUCCESS. All assets are ready for packaging.');
}
