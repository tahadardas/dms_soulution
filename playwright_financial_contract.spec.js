const { test, expect } = require('@playwright/test');

async function login(page) {
    await page.goto('/login');
    await page.getByLabel('اسم المستخدم').fill('admin');
    await page.getByLabel('كلمة المرور').fill('DmsE2E!2026');
    await page.getByRole('button', { name: 'تسجيل الدخول' }).click();
    await expect(page).not.toHaveURL(/\/login$/);
    await page.evaluate(() => {
        const userId = JSON.parse(sessionStorage.getItem('dms-auth') || '{}').user?.id;
        for (const tour of ['pos', 'inventory', 'kds', 'dashboard', 'printing']) {
            localStorage.setItem(`dms:tour:${userId}:${tour}:v1`, JSON.stringify({ status: 'completed', version: 1, at: new Date().toISOString() }));
        }
    });
}

const apiGet = (page, path) => page.evaluate(async path => {
    const { accessToken } = JSON.parse(sessionStorage.getItem('dms-auth') || '{}');
    const response = await fetch(`/api${path}`, { headers: { Authorization: `Bearer ${accessToken}` } });
    if (!response.ok) throw new Error(`${path}: ${response.status}`);
    return response.json();
}, path);

const invoices = async page => (await apiGet(page, '/sales-invoices')).items;
const cell = (page, label, row = 1) => page.getByRole('textbox', { name: `${label} سطر ${row}`, exact: true });
const price = page => cell(page, 'السعر الإفرادي');
const quantity = page => cell(page, 'الكمية');
const prompt = page => page.getByRole('dialog', { name: 'تعديلات غير محفوظة' });
const sidebar = (page, name) => page.getByRole('navigation', { name: 'القائمة الرئيسية' }).getByRole('link', { name, exact: true });

async function fillNewInvoice(page) {
    await page.goto('/sales-invoices/new');
    const customer = page.getByRole('combobox', { name: 'العميل / الزبون' });
    await expect(customer).toHaveValue(/عميل اختبار/);
    const product = page.getByRole('combobox', { name: 'المادة سطر 1' });
    await product.click();
    await product.fill('بطاطا');
    await page.getByRole('option', { name: /بطاطا مقرمشة/ }).first().click();
    await expect(price(page)).toHaveValue('50000');
}

test('Ctrl+S sends the value still being typed, and navigation never drops it', async ({ page }) => {
    await login(page);
    await fillNewInvoice(page);
    await quantity(page).fill('3');
    await price(page).fill('41000');
    await price(page).press('Control+s');
    await expect(page).toHaveURL(/\/sales-invoices\/[0-9a-f-]+$/);
    const invoicePath = new URL(page.url()).pathname;
    const id = invoicePath.split('/').pop();
    let saved = await apiGet(page, `/sales-invoices/${id}`);
    expect(saved.status).toBe('DRAFT');
    expect(Number(saved.lines[0].unit_price)).toBe(41000);
    expect(Number(saved.lines[0].quantity)).toBe(3);

    // Invalid raw text blocks the save and nothing changes on the server
    await price(page).fill('12abc');
    await price(page).press('Control+s');
    await expect(price(page)).toHaveAttribute('aria-invalid', 'true');
    saved = await apiGet(page, `/sales-invoices/${id}`);
    expect(Number(saved.lines[0].unit_price)).toBe(41000);
    await price(page).press('Escape');
    await expect(price(page)).toHaveValue('41000');

    // A link is held while a value is still being edited; cancelling keeps it
    await price(page).fill('42000');
    await sidebar(page, 'الزبائن').click();
    await expect(prompt(page)).toBeVisible();
    await prompt(page).getByRole('button', { name: 'البقاء في الفاتورة' }).click();
    expect(new URL(page.url()).pathname).toBe(invoicePath);
    await expect(price(page)).toHaveValue('42000');

    // Save and continue persists it and navigates once
    await sidebar(page, 'الزبائن').click();
    const historyBefore = await page.evaluate(() => history.length);
    await prompt(page).getByRole('button', { name: 'حفظ مسودة والمتابعة' }).click();
    await expect(page).toHaveURL(/\/customers$/);
    expect(await page.evaluate(() => history.length)).toBeLessThanOrEqual(historyBefore + 1);
    saved = await apiGet(page, `/sales-invoices/${id}`);
    expect(Number(saved.lines[0].unit_price)).toBe(42000);

    // Back and forward are held too; build in-app history on both sides of the document
    await sidebar(page, 'فواتير المبيعات').click();
    await page.getByText(saved.invoice_number, { exact: true }).first().click();
    await expect(page).toHaveURL(new RegExp(`${invoicePath}$`));
    await expect(price(page)).toHaveValue('42000');
    await sidebar(page, 'الزبائن').click();
    await expect(page).toHaveURL(/\/customers$/);
    await page.goBack();
    await expect(page).toHaveURL(new RegExp(`${invoicePath}$`));
    await expect(price(page)).toHaveValue('42000');
    await price(page).fill('43000');
    await price(page).press('Tab');
    await page.goBack();
    await expect(prompt(page)).toBeVisible();
    await prompt(page).getByRole('button', { name: 'البقاء في الفاتورة' }).click();
    await expect(page).toHaveURL(new RegExp(`${invoicePath}$`));
    await expect(price(page)).toHaveValue('43000');

    await page.goForward();
    await expect(prompt(page)).toBeVisible();

    // A failed save keeps the user on the document with the value intact
    await page.route(`**/api/sales-invoices/${id}`, route => route.request().method() === 'PUT'
        ? route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ code: 'INTERNAL_ERROR', message: 'boom' }) })
        : route.continue());
    await prompt(page).getByRole('button', { name: 'حفظ مسودة والمتابعة' }).click();
    await expect(prompt(page).getByRole('button', { name: 'حفظ مسودة والمتابعة' })).toBeEnabled();
    await expect(prompt(page)).toBeVisible();
    expect(new URL(page.url()).pathname).toBe(invoicePath);
    await page.unroute(`**/api/sales-invoices/${id}`);

    // Discard performs the held navigation and leaves the saved value alone
    await prompt(page).getByRole('button', { name: 'تجاهل التعديلات' }).click();
    await expect(page).toHaveURL(/\/customers$/);
    saved = await apiGet(page, `/sales-invoices/${id}`);
    expect(Number(saved.lines[0].unit_price)).toBe(42000);
});

test('a lost create response never duplicates the document, and posting is confirmed by the server', async ({ page }) => {
    await login(page);
    await fillNewInvoice(page);
    const before = (await invoices(page)).length;

    let lose = true;
    await page.route('**/api/sales-invoices', async route => {
        if (route.request().method() !== 'POST' || !lose) return route.continue();
        lose = false;
        await route.fetch();
        return route.abort('connectionreset');
    });
    await quantity(page).fill('2');
    await quantity(page).press('Control+s');
    await expect(page.getByText('لم يتم تأكيد نتيجة حفظ الفاتورة', { exact: false }).first()).toBeVisible();
    expect((await invoices(page)).length).toBe(before + 1);

    await quantity(page).press('Control+s');
    await expect(page).toHaveURL(/\/sales-invoices\/[0-9a-f-]+$/);
    expect((await invoices(page)).length).toBe(before + 1);
    const id = new URL(page.url()).pathname.split('/').pop();

    await quantity(page).fill('4');
    await page.getByRole('button', { name: 'إضافة وترحيل' }).click();
    await expect.poll(async () => (await apiGet(page, `/sales-invoices/${id}`)).status).toBe('POSTED');
    const posted = await apiGet(page, `/sales-invoices/${id}`);
    expect(Number(posted.lines[0].quantity)).toBe(4);
    expect((await invoices(page)).length).toBe(before + 1);
});

test('offline and lost-response sales are replayed once each, without duplicate orders or payments', async ({ page }) => {
    await login(page);
    await page.goto('/pos');
    const start = page.locator('button.pos-session-start__submit');
    await page.locator('.pos-products__grid, button.pos-session-start__submit').first().waitFor({ state: 'visible' });
    if (await start.isVisible()) await start.click();
    await expect(page.locator('.pos-products__grid')).toBeVisible();

    const orderCount = async () => {
        const listed = await apiGet(page, '/pos/orders?pageSize=100');
        return Number(listed.total ?? (listed.items || listed.orders || listed).length);
    };
    const before = await orderCount();

    // First sale reaches the server but its answer is lost; the second never leaves the device
    let attempts = 0;
    let down = true;
    await page.route('**/api/pos/orders', async route => {
        if (route.request().method() !== 'POST' || !down) return route.continue();
        attempts += 1;
        if (attempts === 1) await route.fetch();
        return route.abort('connectionreset');
    });

    const submit = page.locator('.pos-cart__submit');
    for (const sale of [1, 2]) {
        await page.locator('.pos-product-tile').first().click();
        await expect(submit).toBeEnabled();
        await submit.click();
        await page.getByRole('button', { name: 'لا، بدون إيصال' }).click();
        // The cart is only emptied once the request is durably stored
        await expect(page.locator('.pos-cart-item__qty-value'), `sale ${sale}`).toHaveCount(0);
    }
    expect(await orderCount()).toBe(before + 1);

    down = false;
    await expect.poll(async () => {
        await page.evaluate(() => window.dispatchEvent(new Event('online')));
        return orderCount();
    }, { timeout: 90000, intervals: [2000] }).toBe(before + 2);

    // Further sync cycles change nothing
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await page.waitForTimeout(3000);
    expect(await orderCount()).toBe(before + 2);

    const queue = await page.evaluate(() => new Promise((resolve, reject) => {
        const open = indexedDB.open('dms-outbox');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
            const tx = open.result.transaction(['pending-orders', 'pending-financial-operations']);
            const entries = tx.objectStore('pending-orders').getAll();
            const operations = tx.objectStore('pending-financial-operations').getAll();
            tx.oncomplete = () => resolve({
                entries: entries.result.map(e => e.status),
                operations: operations.result.map(o => o.status)
            });
        };
    }));
    expect(queue.entries.every(status => status === 'synced'), JSON.stringify(queue)).toBe(true);
    expect(queue.operations.every(status => status === 'COMMITTED'), JSON.stringify(queue)).toBe(true);
});
