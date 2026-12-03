const { test, expect } = require('@playwright/test');
const AxeBuilder = require('@axe-core/playwright').default;
const fs = require('fs');
const path = require('path');

const FINAL_DIR = path.join(process.cwd(), 'output', 'playwright', 'final');
const A11Y_DIR = path.join(process.cwd(), 'output', 'playwright', 'accessibility');
const PERF_DIR = path.join(process.cwd(), 'output', 'playwright', 'performance');

async function login(page) {
    await page.goto('/login');
    await page.getByLabel('اسم المستخدم').fill('admin');
    await page.getByLabel('كلمة المرور').fill('DmsE2E!2026');
    await page.getByRole('button', { name: 'تسجيل الدخول' }).click();
    await expect(page).not.toHaveURL(/\/login$/);
    await page.evaluate(() => {
        const session = JSON.parse(sessionStorage.getItem('dms-auth') || '{}');
        const userId = session.user?.id;
        if (!userId) return;
        for (const tour of ['pos', 'inventory', 'kds', 'dashboard', 'printing']) {
            localStorage.setItem(`dms:tour:${userId}:${tour}:v1`, JSON.stringify({ status: 'completed', version: 1, at: new Date().toISOString() }));
        }
    });
}

async function setSurface(page, { language, theme }) {
    await page.evaluate(({ language, theme }) => {
        localStorage.setItem('dms-language', language);
        localStorage.setItem('dms-theme', theme);
    }, { language, theme });
    await page.reload();
    await expect.poll(() => page.evaluate(() => ({
        lang: document.documentElement.lang,
        dir: document.documentElement.dir,
        theme: document.documentElement.dataset.theme
    }))).toEqual({
        lang: language,
        dir: language === 'ar' ? 'rtl' : 'ltr',
        theme
    });
}

async function assertNoHorizontalOverflow(page, label) {
    const dims = await page.evaluate(() => ({
        scrollWidth: document.documentElement.scrollWidth,
        clientWidth: document.documentElement.clientWidth
    }));
    expect(dims.scrollWidth, `${label} overflow: ${dims.scrollWidth} > ${dims.clientWidth}`).toBeLessThanOrEqual(dims.clientWidth + 2);
}

test.beforeAll(() => {
    fs.mkdirSync(FINAL_DIR, { recursive: true });
    fs.mkdirSync(A11Y_DIR, { recursive: true });
    fs.mkdirSync(PERF_DIR, { recursive: true });
});

test('Phase 27 & 28: Visual responsive viewports (1920..800), RTL/LTR, Dark/Light, and POS workflow hardening', async ({ page }) => {
    const consoleErrors = [];
    const pageErrors = [];
    page.on('console', msg => { if (msg.type() === 'error') consoleErrors.push(msg.text()); });
    page.on('pageerror', err => pageErrors.push(err.message));

    await login(page);

    // 1. Dashboard Light RTL 1920x1080 + Dark LTR 1366x768
    await page.setViewportSize({ width: 1920, height: 1080 });
    await page.goto('/dashboard');
    await expect(page.locator('.dashboard-kpi').first()).toBeVisible();
    await assertNoHorizontalOverflow(page, 'dashboard-1920-ar-light');
    await page.screenshot({ path: path.join(FINAL_DIR, 'dashboard-1920-ar-light.png'), fullPage: true });

    await setSurface(page, { language: 'en', theme: 'dark' });
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.goto('/dashboard');
    await expect(page.locator('.dashboard-kpi').first()).toBeVisible();
    await assertNoHorizontalOverflow(page, 'dashboard-1366-en-dark');
    await page.screenshot({ path: path.join(FINAL_DIR, 'dashboard-1366-en-dark.png'), fullPage: true });

    // Switch back to AR light for primary POS flow check
    await setSurface(page, { language: 'ar', theme: 'light' });

    // 2. POS Session start & open POS workspace
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.goto('/pos');
    const startBtn = page.locator('button.pos-session-start__submit');
    await page.locator('.pos-products__grid, button.pos-session-start__submit').first().waitFor({ state: 'visible' });
    if (await startBtn.isVisible()) {
        await startBtn.click();
    }
    await expect(page.locator('.pos-products__grid')).toBeVisible();
    await assertNoHorizontalOverflow(page, 'pos-1366-ar-light');
    await page.screenshot({ path: path.join(FINAL_DIR, 'pos-1366-ar-light.png') });

    // Add first product & test 1024x768 + 800x600 sticky cart bar & drawer reachability
    const firstTile = page.locator('.pos-product-tile').first();
    await expect(firstTile).toBeVisible();
    await firstTile.click();

    await page.setViewportSize({ width: 1024, height: 768 });
    await assertNoHorizontalOverflow(page, 'pos-1024-ar-light');
    const mobileCartBtn = page.locator('.pos-mobile-cart-bar__btn');
    await expect(mobileCartBtn).toBeVisible();
    await mobileCartBtn.click();
    await expect(page.locator('.pos-workspace__cart--open')).toBeVisible();
    await page.waitForTimeout(260);
    await page.screenshot({ path: path.join(FINAL_DIR, 'pos-1024-drawer-open.png') });
    await page.locator('.pos-cart-drawer-close__btn').click();
    await expect(page.locator('.pos-workspace__cart--open')).toHaveCount(0);

    await page.setViewportSize({ width: 800, height: 600 });
    await page.waitForTimeout(250);
    await assertNoHorizontalOverflow(page, 'pos-800x600-ar-light');
    await expect(mobileCartBtn).toBeVisible();
    await page.screenshot({ path: path.join(FINAL_DIR, 'pos-800x600-ar-light.png') });

    // Dark POS check at 1600x900
    await setSurface(page, { language: 'ar', theme: 'dark' });
    await page.setViewportSize({ width: 1600, height: 900 });
    await page.goto('/pos');
    await expect(page.locator('.pos-products__grid')).toBeVisible();
    await assertNoHorizontalOverflow(page, 'pos-1600-ar-dark');
    await page.screenshot({ path: path.join(FINAL_DIR, 'pos-1600-ar-dark.png') });

    // 3. Purchase & Sales Invoice Editor: bounded lookup DOM check + screenshots
    await setSurface(page, { language: 'ar', theme: 'light' });
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.goto('/sales-invoices/new');
    await expect(page.locator('.alameen-grid-table')).toBeVisible();
    const optionCount = await page.locator('.alameen-grid-table option').count();
    expect(optionCount, 'Grid should not render raw product <option> lists').toBe(0);
    await assertNoHorizontalOverflow(page, 'sales-invoice-1366');
    await page.screenshot({ path: path.join(FINAL_DIR, 'sales-invoice-1366-ar-light.png') });

    await page.goto('/purchase-invoices/new');
    await expect(page.locator('.alameen-grid-table')).toBeVisible();
    await assertNoHorizontalOverflow(page, 'purchase-invoice-1366');
    await page.screenshot({ path: path.join(FINAL_DIR, 'purchase-invoice-1366-ar-light.png') });

    // 4. KDS, Restaurant Table Board, Backup Management, Printers, Journals
    for (const routeInfo of [
        { route: '/kds', name: 'kds-1366-ar-light' },
        { route: '/restaurant/table-board', name: 'tables-1366-ar-light' },
        { route: '/settings/backups', name: 'backups-1366-ar-light' },
        { route: '/printers/jobs', name: 'printer-jobs-1366-ar-light' }
    ]) {
        await page.goto(routeInfo.route);
        await page.waitForTimeout(300);
        await assertNoHorizontalOverflow(page, routeInfo.name);
        await page.screenshot({ path: path.join(FINAL_DIR, `${routeInfo.name}.png`), fullPage: true });
    }

    expect(pageErrors, `Uncaught page errors: ${pageErrors.join(' | ')}`).toEqual([]);
    const unexpectedConsole = consoleErrors.filter(err => !err.includes('Failed to fetch') && !err.includes('ERR_CONNECTION_REFUSED'));
    expect(unexpectedConsole, `Console errors: ${unexpectedConsole.join(' | ')}`).toEqual([]);
});

test('Phase 29: Accessibility (axe-core) & Performance Metrics across core pages', async ({ page }) => {
    await login(page);
    const routes = [
        '/dashboard',
        '/pos',
        '/kds',
        '/restaurant/table-board',
        '/sales-invoices/new',
        '/purchase-invoices/new',
        '/settings/backups',
        '/printers/jobs',
        '/settings'
    ];
    const perfReport = [];
    const a11yReport = [];

    for (const route of routes) {
        const navStart = Date.now();
        await page.goto(route);
        await page.waitForLoadState('networkidle');
        const elapsedMs = Date.now() - navStart;
        const domNodes = await page.evaluate(() => document.querySelectorAll('*').length);
        const axe = await new AxeBuilder({ page }).analyze();
        const blocking = axe.violations.filter(v => v.impact === 'critical' || v.impact === 'serious');
        a11yReport.push({
            route,
            totalViolations: axe.violations.length,
            blocking: blocking.map(b => ({ id: b.id, impact: b.impact, count: b.nodes.length }))
        });
        perfReport.push({ route, navigationMs: elapsedMs, domNodes });
        expect(blocking, `${route} blocking axe violations: ${JSON.stringify(blocking)}`).toEqual([]);
    }

    fs.writeFileSync(path.join(A11Y_DIR, 'axe-hardening-report.json'), JSON.stringify(a11yReport, null, 2));
    fs.writeFileSync(path.join(PERF_DIR, 'perf-hardening-report.json'), JSON.stringify(perfReport, null, 2));
});
