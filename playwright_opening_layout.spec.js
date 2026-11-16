const { test, expect } = require('@playwright/test');

test('opening balances, supplier opening journal, and Arabic POS layouts work end to end', async ({ page }) => {
  const suffix = String(Date.now()).slice(-7);
  const supplierName = `مورد اختبار الرصيد ${suffix}`;
  const layoutName = `قالب عربي ${suffix}`;
  const pageErrors = [];
  const consoleErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  page.on('console', message => {
    if (message.type() === 'error') consoleErrors.push(message.text());
  });

  await page.goto('http://127.0.0.1:5173/login');
  await page.locator('input[autocomplete="username"]').fill('admin');
  await page.locator('input[autocomplete="current-password"]').fill('admin123');
  await page.getByRole('button', { name: 'تسجيل الدخول' }).click();
  await expect(page).toHaveURL(/#\/dashboard/);

  await page.goto('http://127.0.0.1:5173/#/suppliers/new');
  await page.getByLabel('الاسم').fill(supplierName);
  await page.getByLabel('الهاتف').fill(`09${suffix}`);
  await page.getByLabel('الرصيد الافتتاحي').fill('450000');
  await page.getByRole('button', { name: 'حفظ' }).click();
  await expect(page).toHaveURL(/#\/suppliers$/);
  await expect(page.getByText(supplierName, { exact: true })).toBeVisible();

  await page.goto('http://127.0.0.1:5173/#/opening-balances');
  await expect(page.getByRole('heading', { name: 'قيد الأرصدة الافتتاحية' })).toBeVisible();
  const accountSelect = page.locator('.journal-line-row select').first();
  await accountSelect.selectOption({ index: 1 });
  await page.locator('.journal-line-row input[type="number"]').first().fill('125000');
  await page.getByRole('button', { name: 'حفظ وترحيل القيد' }).click();
  await expect(page).toHaveURL(/#\/journals\/[0-9a-f-]+$/);
  await expect(page.getByText(/OPENING_BALANCE/)).toBeVisible();

  await page.goto('http://127.0.0.1:5173/#/settings/pos-layouts');
  await expect(page.getByRole('heading', { name: 'قوالب تخطيط نقاط البيع' })).toBeVisible();
  await page.getByRole('button', { name: 'إنشاء قالب' }).click();
  await page.getByPlaceholder('اسم القالب').fill(layoutName);
  await page.getByRole('button', { name: 'حفظ' }).click();
  const templateCard = page.locator('.pos-layout-template-card').filter({ hasText: layoutName });
  await expect(templateCard).toBeVisible();
  await templateCard.getByRole('button', { name: 'تعديل' }).click();
  await expect(page.locator('.pos-layout-editor__canvas')).toBeVisible();
  await expect(page.locator('.pos-widget-placeholder')).toHaveCount(0);
  await page.screenshot({ path: 'output/playwright/opening-balances-pos-layout-1.4.0.png', fullPage: true });

  expect(pageErrors).toEqual([]);
  expect(consoleErrors).toEqual([]);
});
