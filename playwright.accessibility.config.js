const path = require('path');

module.exports = {
    testDir: '.',
    testMatch: 'playwright_accessibility.spec.js',
    outputDir: path.join('output', 'playwright', 'accessibility-results'),
    timeout: 180000,
    expect: { timeout: 15000 },
    fullyParallel: false,
    workers: 1,
    webServer: [
        {
            command: 'npm run build --workspace=@dms/shared && npm run build --workspace=@dms/ui && npm run build --workspace=@dms/api && node scripts/start-sales-e2e-api.cjs',
            url: 'http://127.0.0.1:3000/api/health',
            reuseExistingServer: false,
            timeout: 180000
        },
        {
            command: 'npm run dev --workspace=@dms/web -- --host 127.0.0.1',
            url: 'http://127.0.0.1:5173',
            reuseExistingServer: false,
            timeout: 120000
        }
    ],
    use: {
        baseURL: 'http://127.0.0.1:5173',
        viewport: { width: 1366, height: 768 },
        colorScheme: 'light',
        trace: 'retain-on-failure',
        screenshot: 'only-on-failure',
        video: 'off'
    }
};
