import { expect } from '@playwright/test';
import { test } from '../addons/pms/fixtures';
import { loginAs } from '../shared/auth';
import { getPmsCredential } from '../shared/credentials';
import { createImplementationProposal, loginPms } from '../addons/pms/helpers';
import { assertGlobalAppNotificationVisible } from '../shared/app-notifications';

test('@auth PMS actors can switch sessions repeatedly in one browser page', async ({ page }) => {
  test.setTimeout(120_000);

  for (const actor of ['applicant', 'applicant_dept_lead', 'eng_manager', 'eng_leader', 'eng_staff']) {
    const credential = getPmsCredential(actor);
    await loginAs(page, credential, '/pms/');

    const sessionResponse = await page.request.get('/session-mgmt/check');
    expect(sessionResponse.status(), `expected an active server session for ${actor}`).toBe(200);
    await expect(page).toHaveURL(/\/pms\/?$/);
  }
});

test('@auth PMS session can switch after Applicant creates an Implementation proposal', async ({ page }) => {
  test.setTimeout(120_000);

  await loginPms(page, 'applicant');
  await createImplementationProposal(page);
  await loginPms(page, 'applicant_dept_lead');

  const sessionResponse = await page.request.get('/session-mgmt/check');
  expect(sessionResponse.status()).toBe(200);
  await expect(page).toHaveURL(/\/pms\/?$/);
});

test('@auth PMS unread notifications are represented in the global notification bell API', async ({ page }) => {
  await loginPms(page, 'eng_leader');

  const pmsResponse = await page.request.get('/pms/notifications?limit=50');
  const globalResponse = await page.request.get('/notifications/apps/unread-flat?limit=50');
  expect(pmsResponse.ok()).toBeTruthy();
  expect(globalResponse.ok()).toBeTruthy();

  const pmsPayload = await pmsResponse.json();
  const globalPayload = await globalResponse.json();
  const unreadPmsIds = (pmsPayload.notifications ?? [])
    .filter((notification: { is_read?: boolean }) => !notification.is_read)
    .map((notification: { id: number }) => notification.id);
  const globalPmsIds = (globalPayload.notifications ?? [])
    .filter((notification: { app_path?: string }) => notification.app_path === 'pms')
    .map((notification: { id: number }) => notification.id);

  expect(globalPmsIds, `global bell omitted unread PMS IDs: ${unreadPmsIds.join(', ')}`)
    .toEqual(expect.arrayContaining(unreadPmsIds));

  const newestUnread = (pmsPayload.notifications ?? [])
    .find((notification: { is_read?: boolean }) => !notification.is_read);
  if (newestUnread) {
    await assertGlobalAppNotificationVisible(page, 'pms', newestUnread);
  }
});
