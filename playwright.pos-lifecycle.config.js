const path = require('path');

module.exports = {
    testDir: '.',
    testMatch: 'playwright_pos_lifecycle.spec.js',
    outputDir: path.join('output', 'playwright', 'traces'),
    timeout: 180000,
    expect: { timeout: 15000 },
    fullyParallel: false,
    workers: 1,
    webServer: [
        {
            command: 'npm run build --workspace=@dms/api && node scripts/start-ui-hardening-e2e.cjs',
            url: 'http://127.0.0.1:3111/api/health',
            reuseExistingServer: false,
            timeout: 180000
        }
    ],
    use: {
        baseURL: 'http://127.0.0.1:3111',
        viewport: { width: 1366, height: 768 },
        colorScheme: 'light',
        trace: 'retain-on-failure',
        screenshot: 'only-on-failure',
        video: 'off'
    }
};
