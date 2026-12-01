import { expect } from '@playwright/test';
import { test } from './fixtures';
import { loginPms, waitForPmsTable } from './helpers';

test.skip(({ browserName }) => browserName !== 'chromium', 'PMS workflow tests mutate data and run once.');
test.describe.configure({ mode: 'serial' });
test.beforeEach(async () => {
  test.setTimeout(600_000);
});

test('PMS list reports a load failure and recovers through Retry', async ({ page }) => {
  await loginPms(page, 'applicant');

  const loadError = page.locator('#pmsTableLoadError');
  const hasLoadErrorElement = await loadError.count().then((c) => c > 0).catch(() => false);
  expect(hasLoadErrorElement, 'Latest PMS must expose list load errors').toBe(true);

  await page.route('**/pms/proposal_data', async (route) => {
    await route.fulfill({
      status: 503,
      contentType: 'application/json',
      body: JSON.stringify({ error: 'E2E simulated list failure' })
    });
  });

  await page.getByRole('button', { name: /refresh/i }).click();

  await expect(loadError).toBeVisible({ timeout: 30_000 });
  await expect(loadError).toContainText(/could not be loaded/i);
  await expect(page.locator('#pmsTable_processing')).toBeHidden();
  await expect(waitForPmsTable(page, 5_000)).rejects.toThrow('HTTP 503');

  await page.unroute('**/pms/proposal_data');
  await page.locator('#pmsTableRetry').click();
  await waitForPmsTable(page, 30_000);
  await expect(loadError).toBeHidden();
});

test('PMS list recovers from one failed network request after actor login', async ({ page }) => {
  let requests = 0;
  await page.route('**/pms/proposal_data', async route => {
    requests += 1;
    if (requests === 1) {
      await route.abort('connectionreset');
      return;
    }
    await route.continue();
  });

  await loginPms(page, 'deputy_station_manager');
  expect(requests).toBe(2);
  await expect(page.locator('#pmsTableLoadError')).toBeHidden();
  await expect(page.locator('#pmsTable > tbody > tr').first()).toBeVisible();
});

test('PMS list signs in again when the session expires during initial loading', async ({ page }) => {
  const sessionChecked = page.waitForResponse(response =>
    new URL(response.url()).pathname === '/session-mgmt/check' && response.status() === 200
  );
  let requests = 0;
  await page.route('**/pms/proposal_data', async route => {
    requests += 1;
    if (requests === 1) {
      await sessionChecked;
      await page.context().clearCookies();
      await route.fulfill({
        status: 401,
        contentType: 'application/json',
        body: JSON.stringify({ error: 'Session expired' })
      });
      return;
    }
    await route.continue();
  });

  await loginPms(page, 'deputy_station_manager');
  expect(requests).toBe(2);
  const session = await page.request.get('/session-mgmt/check');
  expect(session.status()).toBe(200);
  await expect(page.locator('#pmsTableLoadError')).toBeHidden();
  await expect(page.locator('#pmsTable > tbody > tr').first()).toBeVisible();
});
