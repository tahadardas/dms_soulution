const { test, expect } = require('@playwright/test');
test('logout should not throw', async ({ page }) => {
  page.on('console', msg => console.log('BROWSER CONSOLE:', msg.text()));
  page.on('pageerror', err => console.log('PAGEERROR:', err.message, err.stack));
  await page.goto('http://localhost:5173');
  await page.waitForTimeout(2000);
  const username = page.locator('input[autocomplete="username"], input[placeholder*="اسم المستخدم"]').first();
  const password = page.locator('input[type="password"]').first();
  const button = page.locator('button:has-text("تسجيل الدخول")').first();
  if (await username.count() > 0) {
    await username.fill('admin');
    await password.fill('admin123');
    await button.click();
    await page.waitForTimeout(3000);
    console.log('After login URL', page.url());
    // Find logout button
    const logoutBtn = page.locator('button:has-text("تسجيل الخروج"), button:has-text("خروج")').first();
    console.log('logoutBtn count', await logoutBtn.count());
    if (await logoutBtn.count() > 0) {
      await logoutBtn.click();
      await page.waitForTimeout(2000);
      console.log('After logout URL', page.url());
      console.log(await page.content().then(c => c.slice(0, 2000)));
      const hasError = await page.locator('text=Something went wrong').count();
      console.log('hasError after logout', hasError);
      expect(hasError).toBe(0);
    }
  }
});
