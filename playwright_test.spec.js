const { test, expect } = require('@playwright/test');
test('login should not throw', async ({ page }) => {
  page.on('console', msg => console.log('BROWSER CONSOLE:', msg.text()));
  page.on('pageerror', err => console.log('PAGEERROR:', err.message, err.stack));
  await page.goto('http://localhost:5173');
  await page.waitForTimeout(2000);
  // Try to find login form
  const username = page.locator('input[autocomplete="username"], input[placeholder*="اسم المستخدم"]').first();
  const password = page.locator('input[type="password"]').first();
  const button = page.locator('button:has-text("تسجيل الدخول")').first();
  console.log('username count', await username.count());
  console.log('password count', await password.count());
  console.log('button count', await button.count());
  if (await username.count() > 0) {
    await username.fill('admin');
    await password.fill('admin123');
    await button.click();
    await page.waitForTimeout(3000);
    console.log('URL after login', page.url());
    const bodyText = await page.locator('body').innerText();
    console.log('Body after login:', bodyText.slice(0, 2000));
    const hasError = await page.locator('text=Something went wrong').count();
    console.log('hasError', hasError);
    expect(hasError).toBe(0);
  }
});
