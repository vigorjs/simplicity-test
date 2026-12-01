import { expect, Locator, Page } from '@playwright/test';

type Notification = { id: number; title: string | null; message: string | null };

export async function assertGlobalAppNotificationVisible(
  page: Page,
  app: string,
  notification: Notification
): Promise<Locator> {
  const bell = page.locator('#notif-btn');
  const dropdown = page.locator('#notif-dropdown');
  await expect(bell).toBeVisible();
  // Alpine adds aria-expanded once its click handlers are ready. Keep an already
  // open bell open; its SSE stream updates the list independently of clicks.
  await expect(bell).toHaveAttribute('aria-expanded', /^(true|false)$/);
  if (await bell.getAttribute('aria-expanded') === 'false') await bell.click();
  await expect(bell).toHaveAttribute('aria-expanded', 'true');
  await expect(dropdown).toBeVisible();
  const item = page.locator(
    `[data-app-notification-detail-item][data-app-path="${app}"][data-notification-id="${notification.id}"]`
  );
  await expect(item).toBeVisible({ timeout: 30_000 });
  if (notification.title) await expect(item).toContainText(notification.title);
  if (notification.message) await expect(item).toContainText(notification.message);
  return item;
}

export async function openGlobalAppNotification(page: Page, app: string, notification: Notification): Promise<void> {
  const item = await assertGlobalAppNotificationVisible(page, app, notification);
  const main = item.locator('.notification-flat-main');
  if (await main.isVisible()) await main.click({ noWaitAfter: true });
  else await item.click({ noWaitAfter: true });
}
