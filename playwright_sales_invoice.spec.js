const { test, expect } = require('@playwright/test');
const path = require('path');

const artifacts = path.join(process.cwd(), 'output', 'playwright');

async function selectOptionContaining(select, text) {
    const value = await select.locator('option').filter({ hasText: text }).first().getAttribute('value');
    if (!value) throw new Error(`No select option contains: ${text}`);
    await select.selectOption(value);
}

async function login(page) {
    await page.goto('/login');
    await page.getByLabel('اسم المستخدم').fill('admin');
    await page.getByLabel('كلمة المرور').fill('DmsE2E!2026');
    await page.getByRole('button', { name: 'تسجيل الدخول' }).click();
    await expect(page).not.toHaveURL(/\/login$/);
}

async function readInvoice(page, invoiceId) {
    return page.evaluate(async id => {
        const session = JSON.parse(sessionStorage.getItem('dms-auth') || '{}');
        const response = await fetch(`/api/sales-invoices/${id}`, {
            headers: { Authorization: `Bearer ${session.accessToken}` }
        });
        if (!response.ok) throw new Error(`Unable to read invoice: ${response.status}`);
        return response.json();
    }, invoiceId);
}

test('creates, reloads, posts and fully pays an authoritative two-line sales invoice', async ({ page }) => {
    await login(page);
    await page.goto('/sales-invoices/new');
    await expect(page.getByRole('heading', { name: 'فاتورة مبيعات جديدة' })).toBeVisible();

    const customerSelect = page.locator('.sales-invoice-editor__head-grid select').nth(0);
    await selectOptionContaining(customerSelect, 'عميل اختبار');

    const firstLine = page.locator('.sales-invoice-editor__line').first();
    await selectOptionContaining(firstLine.locator('select'), 'شاورما عربي');
    const firstInputs = firstLine.locator('input');
    await firstInputs.nth(0).fill('2');
    await firstInputs.nth(2).fill('10');
    await firstInputs.nth(3).fill('9000');

    await page.getByRole('button', { name: /\+.*إضافة صنف/ }).click();
    const secondLine = page.locator('.sales-invoice-editor__line').nth(1);
    await selectOptionContaining(secondLine.locator('select'), 'بطاطا مقرمشة');
    const secondInputs = secondLine.locator('input');
    await secondInputs.nth(0).fill('1');
    await secondInputs.nth(3).fill('5000');

    await page.getByLabel('ملاحظات').fill('طلب اختبار بدون ثوم + صوص');
    await page.getByLabel('خصم الفاتورة').fill('10000');
    await page.getByRole('button', { name: 'حفظ كمسودة' }).click();
    await expect(page).toHaveURL(/\/sales-invoices\/[0-9a-f-]+$/);

    const invoiceId = page.url().split('/').pop();
    const draft = await readInvoice(page, invoiceId);
    expect(draft.status).toBe('DRAFT');
    expect(draft.invoice_number).toMatch(/^SI-B\d+-\d{4}-\d+$/);
    expect(Number(draft.total_amount)).toBe(220000);
    expect(Number(draft.tax_amount)).toBe(14000);
    expect(Number(draft.invoice_total)).toBe(234000);
    expect(Number(draft.paid_amount)).toBe(0);
    expect(Number(draft.due_amount)).toBe(234000);
    expect(draft.lines).toHaveLength(2);

    await page.reload();
    await expect(page.getByText(draft.invoice_number, { exact: true })).toBeVisible();
    await expect(page.getByLabel('ملاحظات')).toHaveValue('طلب اختبار بدون ثوم + صوص');

    await page.getByRole('button', { name: 'ترحيل الفاتورة', exact: true }).click();
    const confirmDialog = page.getByRole('alertdialog', { name: 'ترحيل فاتورة المبيعات' });
    const [postResponse] = await Promise.all([
        page.waitForResponse(response => response.url().includes(`/sales-invoices/${invoiceId}/post`) && response.request().method() === 'POST'),
        confirmDialog.getByRole('button', { name: 'ترحيل الفاتورة', exact: true }).click()
    ]);
    expect(postResponse.ok(), await postResponse.text()).toBeTruthy();
    await expect(page.getByText('الفاتورة المرحلة أو الملغاة للعرض فقط حفاظاً على سلامة المخزون والحسابات.')).toBeVisible();

    const posted = await readInvoice(page, invoiceId);
    expect(posted.status).toBe('POSTED');
    expect(Number(posted.invoice_total)).toBe(234000);

    await page.getByRole('button', { name: 'تسجيل دفعة' }).click();
    const paymentDialog = page.getByRole('dialog', { name: 'تسجيل دفعة على الفاتورة' });
    await paymentDialog.getByLabel('المبلغ').fill('100000');
    await paymentDialog.getByRole('button', { name: 'تسجيل دفعة' }).click();
    await expect(paymentDialog).toBeHidden();

    const partial = await readInvoice(page, invoiceId);
    expect(Number(partial.paid_amount)).toBe(100000);
    expect(Number(partial.due_amount)).toBe(134000);

    await page.getByRole('button', { name: 'تسجيل دفعة' }).click();
    const finalPaymentDialog = page.getByRole('dialog', { name: 'تسجيل دفعة على الفاتورة' });
    await expect(finalPaymentDialog.getByLabel('المبلغ')).toHaveValue('134000');
    await finalPaymentDialog.getByRole('button', { name: 'تسجيل دفعة' }).click();

    const paid = await readInvoice(page, invoiceId);
    expect(Number(paid.paid_amount)).toBe(234000);
    expect(Number(paid.due_amount)).toBe(0);

    await page.reload();
    await expect(page.getByText(draft.invoice_number, { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'حفظ كمسودة' })).toHaveCount(0);
    await page.screenshot({
        path: path.join(artifacts, 'sales-invoice-posted-1.4.8-1366.png'),
        fullPage: true
    });

    await page.setViewportSize({ width: 820, height: 1180 });
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
    await page.screenshot({
        path: path.join(artifacts, 'sales-invoice-posted-1.4.8-tablet.png'),
        fullPage: true
    });
});
