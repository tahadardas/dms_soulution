const { test, expect } = require('@playwright/test');

test('desktop-style local server works when navigator reports offline and product cards are text only', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window.navigator, 'onLine', {
      configurable: true,
      get: () => false,
    });
  });

  const pageErrors = [];
  const submittedOrders = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  page.on('request', request => {
    if (request.method() === 'POST' && request.url().endsWith('/api/pos/orders')) {
      submittedOrders.push(request.postDataJSON());
    }
  });

  await page.goto('http://localhost:5173/login');
  await page.locator('input[autocomplete="username"]').fill('admin');
  await page.locator('input[autocomplete="current-password"]').fill('admin123');
  await page.getByRole('button', { name: 'تسجيل الدخول' }).click();
  await expect(page).toHaveURL(/#\/dashboard/);

  const fixtureResult = await page.evaluate(async () => {
    const auth = JSON.parse(sessionStorage.getItem('dms-auth') || '{}');
    const headers = {
      Authorization: `Bearer ${auth.accessToken}`,
      'Content-Type': 'application/json',
    };
    const productResponse = await fetch('/api/inventory/products', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        name: `منتج تجريبي ذو اسم طويل يجب أن يظهر بالكامل ${Date.now()}`,
        type: 'SERVICE',
        price: 125000,
        is_active: true,
      }),
    });
    const printingResponse = await fetch('/api/settings/printing', {
      method: 'PUT',
      headers,
      body: JSON.stringify({ receiptAfterSale: 'ASK', kitchenPrintMode: 'AUTO' }),
    });
    return { product: productResponse.status, printing: printingResponse.status };
  });
  expect(fixtureResult).toEqual({ product: 200, printing: 200 });

  await page.goto('http://localhost:5173/#/pos');
  const openSessionButton = page.getByRole('button', { name: /فتح الجلسة|بدء جلسة/ });
  const productCard = page.locator('.pos-product-tile').first();
  await expect(openSessionButton.or(productCard)).toBeVisible();
  if (await openSessionButton.isVisible()) {
    await openSessionButton.click();
  }

  await expect(productCard).toBeVisible();
  await expect(productCard.locator('img')).toHaveCount(0);
  await expect(productCard.locator('.pos-product-tile__image')).toHaveCount(0);

  const productName = productCard.locator('.pos-product-tile__name');
  const productPrice = productCard.locator('.pos-product-tile__price');
  await expect(productName).toBeVisible();
  await expect(productPrice).toBeVisible();
  await expect(productName).toHaveCSS('white-space', 'normal');

  await productCard.click();
  await page.locator('.pos-cart__submit').click();
  await expect(page.getByText('هل تريد طباعة إيصال الزبون وطلب المطبخ؟')).toBeVisible();
  await page.screenshot({ path: 'output/playwright/pos-text-cards-print-prompt-1.4.1.png', fullPage: true });
  await page.locator('.pos-print-confirm__actions').getByRole('button', { name: /نعم/ }).click();

  await expect(page.locator('.pos-topbar__sync-status')).toHaveCount(0);
  await expect(page.getByText(/تم حفظ الطلب|تم إرسال الطلب/)).toBeVisible();
  expect(submittedOrders).toHaveLength(1);
  expect(submittedOrders[0].printNow).toBe(true);
  expect(submittedOrders[0].printTypes).toEqual(['RECEIPT', 'KOT']);
  expect(pageErrors).toEqual([]);
});
