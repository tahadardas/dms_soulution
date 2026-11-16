const { test, expect } = require('@playwright/test');
const AxeBuilder = require('@axe-core/playwright').default;
const fs = require('fs');
const path = require('path');

const artifacts = path.join(process.cwd(), 'output', 'playwright', 'ux-regression');
const surfaces = [
    { language: 'ar', theme: 'light' },
    { language: 'ar', theme: 'dark' },
    { language: 'en', theme: 'light' },
    { language: 'en', theme: 'dark' }
];
const authenticatedPages = [
    { path: '/dashboard', name: 'dashboard' },
    { path: '/pos', name: 'pos' },
    { path: '/kds', name: 'kds' },
    { path: '/restaurant/table-board', name: 'tables' },
    { path: '/inventory', name: 'inventory' },
    { path: '/sales-invoices', name: 'sales-invoices' },
    { path: '/reports', name: 'reports' },
    { path: '/settings', name: 'settings' }
];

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

async function configureSurface(page, { language, theme }) {
    const currentLanguage = await page.locator('html').getAttribute('lang');
    if (currentLanguage !== language) {
        await page.getByRole('button', { name: language === 'ar' ? 'AR' : 'EN', exact: true }).click();
        await expect(page.locator('html')).toHaveAttribute('lang', language);
    }
    await page.evaluate(({ theme }) => {
        localStorage.setItem('dms-theme', theme);
    }, { theme });
    await page.reload();
    await expect.poll(() => page.evaluate(() => ({
        lang: document.documentElement.lang,
        dir: document.documentElement.dir,
        theme: document.documentElement.dataset.theme
    }))).toEqual({ lang: language, dir: language === 'ar' ? 'rtl' : 'ltr', theme });
}

async function audit(page, label) {
    const result = await new AxeBuilder({ page }).analyze();
    const blocking = result.violations.filter(violation => violation.impact === 'critical' || violation.impact === 'serious');
    expect(blocking, `${label}: ${blocking.map(item => `${item.id} (${item.nodes.length})`).join(', ')}`).toEqual([]);
}

test.beforeAll(() => fs.mkdirSync(artifacts, { recursive: true }));

test('login is accessible in Arabic/light and English/dark', async ({ page }) => {
    for (const surface of [surfaces[0], surfaces[3]]) {
        await page.goto('/login');
        await page.evaluate(({ language, theme }) => {
            localStorage.setItem('dms-language', language);
            localStorage.setItem('dms-theme', theme);
        }, surface);
        await page.reload();
        await expect(page.locator('html')).toHaveAttribute('dir', surface.language === 'ar' ? 'rtl' : 'ltr');
        await audit(page, `login/${surface.language}/${surface.theme}`);
    }
});

test('primary restaurant workflows have no serious axe violations in RTL/LTR and light/dark', async ({ page }) => {
    await login(page);
    for (const surface of surfaces) {
        await configureSurface(page, surface);
        for (const target of authenticatedPages) {
            await page.goto(target.path);
            await expect(page.locator('html')).toHaveAttribute('dir', surface.language === 'ar' ? 'rtl' : 'ltr');
            await page.waitForTimeout(300);
            await audit(page, `${target.name}/${surface.language}/${surface.theme}`);
        }
    }
});

test('visual regression evidence covers desktop and tablet without horizontal page overflow', async ({ page }) => {
    await login(page);
    const captures = [
        { language: 'ar', theme: 'light', width: 1366, height: 768, page: '/pos', name: 'pos-ar-light-desktop' },
        { language: 'ar', theme: 'dark', width: 1024, height: 768, page: '/pos', name: 'pos-ar-dark-tablet' },
        { language: 'en', theme: 'light', width: 1366, height: 768, page: '/settings', name: 'settings-en-light-desktop' },
        { language: 'en', theme: 'dark', width: 1024, height: 768, page: '/inventory', name: 'inventory-en-dark-tablet' }
    ];
    for (const capture of captures) {
        await page.setViewportSize({ width: capture.width, height: capture.height });
        await page.goto('/dashboard');
        await configureSurface(page, capture);
        await page.goto(capture.page);
        await page.waitForTimeout(500);
        await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
        await page.screenshot({ path: path.join(artifacts, `${capture.name}.png`), fullPage: true });
    }
});
