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

async function openPos(page) {
    await page.goto('/pos');
    const start = page.locator('button.pos-session-start__submit');
    await page.locator('.pos-products__grid, button.pos-session-start__submit').first().waitFor({ state: 'visible' });
    if (await start.isVisible()) await start.click();
    await expect(page.locator('.pos-products__grid')).toBeVisible();
}

// Calls the API with the signed-in session, adding the database identity headers the app itself sends.
const api = (page, method, path, body) => page.evaluate(async ({ method, path, body }) => {
    const { accessToken } = JSON.parse(sessionStorage.getItem('dms-auth') || '{}');
    const first = (key) => {
        try { return Object.values(JSON.parse(localStorage.getItem(key) || '{}'))[0]; } catch { return undefined; }
    };
    const headers = { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' };
    const epoch = first('dms-outbox-epoch-map');
    const installation = first('dms-outbox-installation-map');
    if (epoch) headers['X-DMS-Database-Epoch'] = epoch;
    if (installation) headers['X-DMS-Installation-Id'] = installation;
    const response = await fetch(`/api${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
    const text = await response.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch { /* not json */ }
    if (!response.ok) throw new Error(`${method} ${path}: ${response.status} ${text.slice(0, 300)}`);
    return json;
}, { method, path, body });

const get = (page, path) => api(page, 'GET', path);
const post = (page, path, body) => api(page, 'POST', path, body);

async function seed(page) {
    const session = await get(page, '/pos/sessions/active');
    const products = (await get(page, '/pos/products?pageSize=20')).items;
    const byName = (needle) => products.find(p => String(p.name).includes(needle));
    return { sessionId: session.id, shawarma: byName('شاورما'), potato: byName('بطاطا') };
}

const delivery = (ctx, paymentMode, items, extra = {}) => ({
    sessionId: ctx.sessionId,
    orderType: 'DELIVERY',
    paymentMode,
    paymentMethod: 'CASH',
    deliveryPersonName: 'سائق الاختبار',
    deliveryPhone: '0911111111',
    deliveryAddress: 'عنوان اختبار',
    printNow: false,
    items,
    ...extra
});

const openPendingDrawer = async (page) => {
    await page.getByRole('button', { name: 'طلبات معلقة' }).first().click();
    await expect(page.getByRole('heading', { name: /الطلبات المعلقة/ }).first()).toBeVisible();
};

test.describe.configure({ mode: 'serial' });

test('product tile shows status, name and price as separate rows, never overlapping', async ({ page }) => {
    await login(page);
    await openPos(page);
    const tiles = page.locator('.pos-product-tile');
    await expect(tiles.first()).toBeVisible();
    const count = Math.min(await tiles.count(), 8);
    expect(count).toBeGreaterThan(0);
    for (let index = 0; index < count; index += 1) {
        const tile = tiles.nth(index);
        const tileBox = await tile.boundingBox();
        const name = await tile.locator('.pos-product-tile__name').boundingBox();
        const price = await tile.locator('.pos-product-tile__price').boundingBox();
        expect(name.y + name.height, `tile ${index}: name ends before price`).toBeLessThanOrEqual(price.y + 1);
        const status = tile.locator('.pos-product-tile__status');
        if (await status.count()) {
            const statusBox = await status.boundingBox();
            expect(statusBox.y + statusBox.height, `tile ${index}: status ends before name`).toBeLessThanOrEqual(name.y + 1);
        }
        for (const badge of await tile.locator('.pos-product-tile__badge, .pos-product-tile__in-cart-badge').all()) {
            expect(await badge.evaluate(el => getComputedStyle(el).position), 'badges are in normal flow').not.toBe('absolute');
        }
        // Everything stays inside the tile, with no horizontal overflow of the text.
        expect(name.x).toBeGreaterThanOrEqual(tileBox.x - 1);
        expect(name.x + name.width).toBeLessThanOrEqual(tileBox.x + tileBox.width + 1);
        expect(price.x + price.width).toBeLessThanOrEqual(tileBox.x + tileBox.width + 1);
        expect(await tile.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    }
    const page1 = await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 2);
    expect(page1).toBe(true);
});

test('a long Arabic product name wraps inside its tile and keeps the price visible', async ({ page }) => {
    await login(page);
    await openPos(page);
    const longTile = page.locator('.pos-product-tile', { hasText: 'شاورما عربي دجاج خاصة بحجم عائلي كبير' }).first();
    await expect(longTile).toBeVisible();
    const tileBox = await longTile.boundingBox();
    const name = await longTile.locator('.pos-product-tile__name').boundingBox();
    const price = await longTile.locator('.pos-product-tile__price').boundingBox();
    expect(name.height, 'a long name wraps onto several lines').toBeGreaterThan(20);
    expect(name.y + name.height).toBeLessThanOrEqual(price.y + 1);
    expect(price.y + price.height).toBeLessThanOrEqual(tileBox.y + tileBox.height + 1);
});

test('cart: delivery saved for later hides payment methods and is labelled as a pending delivery', async ({ page }) => {
    await login(page);
    await openPos(page);
    await page.locator('.pos-product-tile').first().click();
    const typeButton = page.locator('.order-type-btn', { hasText: 'ديلفري' }).first();
    if (!(await typeButton.isVisible())) {
        await page.getByRole('button', { name: /نوع الطلب/ }).first().click();
    }
    await typeButton.click();
    await expect(page.locator('.pos-cart__payment-deferred')).toBeVisible();
    await expect(page.locator('.pos-cart__payment-method')).toBeHidden();
    const save = page.locator('button[data-tour="pos-submit"]');
    await expect(save).toContainText('ديلفري معلق');
    // Re-clicking the selected type keeps the state; choosing pay now is an explicit cashier choice.
    await typeButton.click();
    await expect(page.locator('.pos-cart__payment-deferred')).toBeVisible();
    await page.locator('.payment-mode-btn').first().click();
    await expect(page.locator('.pos-cart__payment-method')).toBeVisible();
    await expect(save).toContainText('تسجيل الدفع');
    await page.locator('.payment-mode-btn').nth(1).click();
    await expect(save).toContainText('ديلفري معلق');
});

test('editing a pending delivery: preview, one replacement even on double click, replacement shown at once', async ({ page }) => {
    await login(page);
    await openPos(page);
    const ctx = await seed(page);
    const created = await post(page, '/pos/orders', delivery(ctx, 'PAY_LATER', [{ productId: ctx.potato.id, quantity: 2 }]));
    const knownIds = new Set((await get(page, '/pos/orders/pending-delivery')).items.map(o => o.id));
    await page.reload();
    await openPos(page);
    await openPendingDrawer(page);

    const card = page.locator('.pos-order-card', { hasText: created.orderNumber });
    await expect(card).toBeVisible();
    await card.getByRole('button', { name: 'عرض الطلب' }).click();
    await page.getByRole('button', { name: 'تعديل الطلب' }).first().click();
    const dialog = page.getByRole('dialog', { name: new RegExp(`تعديل الطلب ${created.orderNumber}`) });
    await expect(dialog).toBeVisible();

    // The preview shows original total, new total and the difference.
    await dialog.getByRole('button', { name: '+', exact: true }).first().click();
    await expect(dialog.getByText('الإجمالي الأصلي')).toBeVisible();
    await expect(dialog.getByText('الإجمالي الجديد (معاينة)')).toBeVisible();
    const diffRow = dialog.locator('div', { hasText: /^الفرق/ }).last();
    await expect(diffRow).toContainText('+');

    // A double click must not create two replacements.
    await dialog.getByRole('button', { name: 'حفظ التعديل' }).dblclick();
    // Receipt policy ASK: answer once; the kitchen is not part of this question.
    await dialog.getByRole('button', { name: 'بدون طباعة' }).click();
    await expect(dialog).toBeHidden({ timeout: 20000 });

    // The drawer now shows the replacement order, not the cancelled one.
    await expect(page.locator('.pos-order-details')).toBeVisible();
    const pending = (await get(page, '/pos/orders/pending-delivery')).items.filter(o => !knownIds.has(o.id));
    expect(pending, 'exactly one replacement, even after a double click').toHaveLength(1);
    expect(pending[0].order_number).not.toBe(created.orderNumber);
    expect(Number(pending[0].total)).toBe(Number(created.totalAmount) * 1.5);
    const original = await get(page, `/pos/orders/${created.orderId}`);
    expect(original.status).toBe('VOID');
    await expect(page.locator('.pos-order-details')).toContainText(pending[0].order_number);

    // Back in the list the cancelled order is gone and the replacement is collectable.
    await page.getByRole('button', { name: /رجوع|القائمة|عودة/ }).first().click();
    await expect(page.locator('.pos-order-card', { hasText: created.orderNumber })).toHaveCount(0);
    await expect(page.locator('.pos-order-card', { hasText: pending[0].order_number })).toBeVisible();
});

test('a prepaid delivery waits for handover outside the collection list; confirming changes only fulfilment', async ({ page }) => {
    await login(page);
    await openPos(page);
    const ctx = await seed(page);
    const created = await post(page, '/pos/orders', delivery(ctx, 'PAY_NOW', [{ productId: ctx.potato.id, quantity: 1 }], { paymentMethod: 'CASH' }));
    expect(created.deliveryStatus).toBe('OUT_FOR_DELIVERY');
    const before = await get(page, `/pos/sessions/${ctx.sessionId}/stats`);
    await page.reload();
    await openPos(page);
    await openPendingDrawer(page);

    const section = page.locator('.pos-handover');
    await expect(section).toContainText(created.orderNumber);
    // It is paid: it is not an order card in the collection list.
    await expect(page.locator('.pos-order-card', { hasText: created.orderNumber })).toHaveCount(0);

    await section.getByRole('button', { name: 'تأكيد التسليم' }).click();
    await expect(page.locator('.pos-handover')).toHaveCount(0);
    const order = await get(page, `/pos/orders/${created.orderId}`);
    expect(order.delivery_status).toBe('DELIVERED');
    expect(order.payment_status).toBe('PAID');
    const after = await get(page, `/pos/sessions/${ctx.sessionId}/stats`);
    expect(JSON.stringify(after)).toBe(JSON.stringify(before));
});

test('only prepaid orders awaiting handover: they are listed and the empty message is not shown', async ({ page }) => {
    await login(page);
    await openPos(page);
    const ctx = await seed(page);
    const created = await post(page, '/pos/orders', delivery(ctx, 'PAY_NOW', [{ productId: ctx.potato.id, quantity: 1 }], { paymentMethod: 'CASH' }));
    await page.reload();
    await openPos(page);
    // No unpaid order at all: the collection list is empty, the handover list is not.
    await page.route('**/api/pos/orders/pending-delivery', route => route.fulfill({
        status: 200, contentType: 'application/json', body: JSON.stringify({ items: [], summary: null })
    }));
    await openPendingDrawer(page);
    await expect(page.locator('.pos-handover')).toContainText(created.orderNumber);
    await expect(page.getByText('لا توجد طلبات معلقة')).toHaveCount(0);
    await expect(page.locator('.pos-pending-bulkbar')).toHaveCount(0);
    await page.unroute('**/api/pos/orders/pending-delivery');
});

test('a lost edit response is recovered on retry: the same replacement, never a second one', async ({ page }) => {
    await login(page);
    await openPos(page);
    const ctx = await seed(page);
    const created = await post(page, '/pos/orders', delivery(ctx, 'PAY_LATER', [{ productId: ctx.potato.id, quantity: 1 }]));
    // Orders left by earlier tests share this database: only compare what this test changes.
    const knownIds = new Set((await get(page, '/pos/orders/pending-delivery')).items.map(o => o.id));
    await page.reload();
    await openPos(page);

    // The server commits the edit, but the answer never reaches the browser (first attempt only).
    let editRequests = 0;
    await page.route('**/api/pos/orders/*/edit', async (route) => {
        editRequests += 1;
        if (editRequests === 1) {
            await route.fetch();
            await route.abort('failed');
        } else {
            await route.continue();
        }
    });

    await openPendingDrawer(page);
    await page.locator('.pos-order-card', { hasText: created.orderNumber }).getByRole('button', { name: 'عرض الطلب' }).click();
    await page.getByRole('button', { name: 'تعديل الطلب' }).first().click();
    const dialog = page.getByRole('dialog', { name: new RegExp(`تعديل الطلب ${created.orderNumber}`) });
    await dialog.getByRole('button', { name: '+', exact: true }).first().click();
    await dialog.getByRole('button', { name: 'حفظ التعديل' }).click();
    await dialog.getByRole('button', { name: 'بدون طباعة' }).click();

    // The cashier is told the outcome is unconfirmed and the dialog stays open for the retry.
    await expect(dialog.getByRole('alert')).toContainText('لم يتم تأكيد نتيجة التعديل');
    const newOrders = async () => (await get(page, '/pos/orders/pending-delivery')).items.filter(o => !knownIds.has(o.id));
    const afterLoss = await newOrders();
    expect(afterLoss, 'the server did commit exactly one replacement').toHaveLength(1);
    const replacement = afterLoss[0];

    // Recovery asks the server about the ORIGINAL operation; it never sends a second edit.
    await dialog.getByRole('button', { name: 'التحقق من نتيجة التعديل' }).click();
    await expect(dialog).toBeHidden({ timeout: 20000 });
    expect(editRequests, 'checking the result must not send the edit again').toBe(1);

    const finalPending = await newOrders();
    expect(finalPending).toHaveLength(1);
    expect(finalPending[0].id).toBe(replacement.id);
    await expect(page.locator('.pos-order-details')).toContainText(replacement.order_number);
    const original = await get(page, `/pos/orders/${created.orderId}`);
    expect(original.status).toBe('VOID');
});
