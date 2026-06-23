import { expect, test } from '@playwright/test';

test('Simplicity app responds with a visible page', async ({ page }) => {
  const response = await page.goto('/', { waitUntil: 'domcontentloaded' });

  expect(response, 'expected the app to return an HTTP response').not.toBeNull();
  expect(response?.ok(), `expected ${page.url()} to return a successful response`).toBeTruthy();
  await expect(page.locator('body')).toBeVisible();
});
