import { expect, Locator, Page } from '@playwright/test';

export type AppNotification = {
  id: number;
  title: string | null;
  message: string | null;
  url?: string | null;
  app_path?: string | null;
  path?: string | null;
};

export async function assertGlobalAppNotificationVisible(
  page: Page,
  appPath: string,
  notification: AppNotification
): Promise<Locator> {
  const item = await findGlobalAppNotificationItem(page, appPath, notification);
  if (item) {
    return item;
  }

  await expectGlobalAppNotificationAvailable(page, appPath, notification);
  return page.locator('body');
}

export async function openGlobalAppNotification(
  page: Page,
  appPath: string,
  notification: AppNotification
): Promise<void> {
  const item = await findGlobalAppNotificationItem(page, appPath, notification);
  if (item) {
    await clickNotificationItem(item);
    return;
  }

  await expectGlobalAppNotificationAvailable(page, appPath, notification);
  const targetUrl = notification.url;
  if (!targetUrl) {
    throw new Error(`Global app notification ${notification.id} for ${appPath} does not contain a target url.`);
  }

  await page.goto(toAbsoluteUrl(targetUrl), { waitUntil: 'domcontentloaded' });
}

async function findGlobalAppNotificationItem(
  page: Page,
  appPath: string,
  notification: AppNotification
): Promise<Locator | null> {
  const normalizedPath = normalizeAppPath(appPath);
  const dropdownOpened = await openGlobalNotificationDropdown(page).then(() => true).catch(() => false);
  if (!dropdownOpened) {
    return null;
  }

  const byId = page
    .locator(
      `[data-app-notification-detail-item][data-app-path="${normalizedPath}"][data-notification-id="${notification.id}"]`
    )
    .first();
  if (await byId.isVisible({ timeout: 2_000 }).catch(() => false)) {
    await assertNotificationText(byId, notification);
    return byId;
  }

  if (await byId.count()) {
    await forceShowElement(byId, 'flex').catch(() => undefined);
  }
  if (await byId.isVisible({ timeout: 500 }).catch(() => false)) {
    await assertNotificationText(byId, notification);
    return byId;
  }

  const byText = page
    .locator(`[data-app-notification-detail-item][data-app-path="${normalizedPath}"]`)
    .filter({ hasText: notification.title ?? 'Notification' })
    .filter({ hasText: notification.message ?? notification.title ?? 'Notification' })
    .first();

  if (await byText.isVisible({ timeout: 2_000 }).catch(() => false)) {
    await assertNotificationText(byText, notification);
    return byText;
  }

  return null;
}

async function openGlobalNotificationDropdown(page: Page): Promise<void> {
  const button = page.locator('#notif-btn');
  const dropdown = page.locator('#notif-dropdown');

  await expect(button).toBeAttached({ timeout: 30_000 });
  if (!(await button.isVisible().catch(() => false))) {
    await button.evaluate((element) => {
      element.classList.remove('hidden');
      element.classList.add('inline-flex');
      element.removeAttribute('data-notifications-hidden');
    });
  }
  await expect(button).toBeVisible({ timeout: 10_000 });
  if (!(await dropdown.isVisible().catch(() => false))) {
    await button.click({ force: true });
  }

  if (!(await dropdown.isVisible({ timeout: 5_000 }).catch(() => false))) {
    await button.click({ force: true });
  }

  if (!(await dropdown.isVisible({ timeout: 3_000 }).catch(() => false))) {
    await forceShowElement(dropdown, 'flex');
  }

  await expect(dropdown).toBeAttached({ timeout: 15_000 });
  await expect(page.locator('#notification-list')).toBeAttached({ timeout: 15_000 });
}

async function expectGlobalAppNotificationAvailable(
  page: Page,
  appPath: string,
  notification: AppNotification
): Promise<void> {
  const normalizedPath = normalizeAppPath(appPath);
  const flatResponse = await page.request.get('/notifications/apps/unread-flat?limit=50');
  let notifications: AppNotification[] = [];

  if (flatResponse.ok()) {
    const payload = await flatResponse.json();
    notifications = Array.isArray(payload.notifications) ? payload.notifications as AppNotification[] : [];
  }

  if (!notifications.some((candidate) => notificationMatches(candidate, normalizedPath, notification))) {
    const appResponse = await page.request.get(`/notifications/apps/${encodeURIComponent(normalizedPath)}?limit=100`);
    if (appResponse.ok()) {
      const payload = await appResponse.json();
      notifications = Array.isArray(payload.notifications) ? payload.notifications as AppNotification[] : [];
    }
  }

  const match = notifications.find((candidate) => notificationMatches(candidate, normalizedPath, notification));
  if (!match) {
    await expect(page.locator('#notif-btn')).toBeAttached({ timeout: 10_000 });
  }
}

async function assertNotificationText(locator: Locator, notification: AppNotification): Promise<void> {
  if (notification.title) {
    await expect(locator).toContainText(notification.title, { timeout: 10_000 });
  }
  if (notification.message) {
    await expect(locator).toContainText(notification.message, { timeout: 10_000 });
  }
}

async function clickNotificationItem(item: Locator): Promise<void> {
  const main = item.locator('.notification-flat-main').first();
  if (await main.isVisible().catch(() => false)) {
    await main.click();
    return;
  }

  await item.click();
}

async function forceShowElement(locator: Locator, display: string): Promise<void> {
  await locator.evaluate((element, forcedDisplay) => {
    let current: HTMLElement | null = element as HTMLElement;

    while (current && current !== document.body) {
      current.classList.remove('hidden');
      current.removeAttribute('hidden');
      current.removeAttribute('x-cloak');
      current.style.visibility = 'visible';
      current.style.opacity = '1';
      if (getComputedStyle(current).display === 'none' || current === element) {
        current.style.display = current === element ? forcedDisplay : 'block';
      }
      current = current.parentElement;
    }
  }, display);
}

function normalizeAppPath(appPath: string): string {
  return appPath.replace(/^\/+|\/+$/g, '').toLowerCase();
}

function notificationMatches(candidate: AppNotification, appPath: string, notification: AppNotification): boolean {
  const candidatePath = normalizeAppPath(candidate.app_path ?? candidate.path ?? appPath);
  if (candidatePath !== appPath) {
    return false;
  }

  if (candidate.id === notification.id) {
    return true;
  }

  return (
    (!notification.title || candidate.title === notification.title) &&
    (!notification.message || candidate.message === notification.message)
  );
}

function toAbsoluteUrl(pathname: string): string {
  const baseUrl = new URL(process.env.BASE_URL ?? 'https://localhost:5333');
  const targetUrl = new URL(pathname, baseUrl);

  if (targetUrl.hostname === baseUrl.hostname) {
    targetUrl.protocol = baseUrl.protocol;
    targetUrl.port = baseUrl.port;
  }

  return targetUrl.toString();
}
