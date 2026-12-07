const path = require('path');

/** Runs the real web modules against Chromium's IndexedDB; no API server is needed. */
module.exports = {
    testDir: '.',
    testMatch: 'playwright_financial_state.spec.js',
    outputDir: path.join('output', 'playwright', 'traces'),
    timeout: 120000,
    expect: { timeout: 15000 },
    fullyParallel: false,
    workers: 1,
    webServer: [
        {
            command: 'npx vite --host 127.0.0.1 --port 5199 --strictPort',
            cwd: path.join(__dirname, 'apps', 'web'),
            url: 'http://127.0.0.1:5199',
            reuseExistingServer: false,
            timeout: 120000
        }
    ],
    use: { baseURL: 'http://127.0.0.1:5199', trace: 'retain-on-failure' }
};
