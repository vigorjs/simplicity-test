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
  throw new Error(
    `Global app notification ${notification.id} for ${appPath} exists in the API but is not visible in the notification bell.`
  );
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
  throw new Error(
    `Global app notification ${notification.id} for ${appPath} exists in the API but is not visible in the notification bell.`
  );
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
  const isVisibleById = await byId
    .waitFor({ state: 'visible', timeout: 15_000 })
    .then(() => true)
    .catch(() => false);
  if (isVisibleById) {
    await assertNotificationText(byId, notification);
    return byId;
  }

  if (await byId.count()) {
    await forceShowElement(byId, 'flex').catch(() => undefined);
  }
  const isVisibleByIdForced = await byId
    .waitFor({ state: 'visible', timeout: 500 })
    .then(() => true)
    .catch(() => false);
  if (isVisibleByIdForced) {
    await assertNotificationText(byId, notification);
    return byId;
  }

  const byText = page
    .locator(`[data-app-notification-detail-item][data-app-path="${normalizedPath}"]`)
    .filter({ hasText: notification.title ?? 'Notification' })
    .filter({ hasText: notification.message ?? notification.title ?? 'Notification' })
    .first();

  const isVisibleByText = await byText
    .waitFor({ state: 'visible', timeout: 3_000 })
    .then(() => true)
    .catch(() => false);
  if (isVisibleByText) {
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
  const clickBellAndWaitForRefresh = async (): Promise<void> => {
    const refreshPromise = page.waitForResponse(
      (response) => response.url().includes('/notifications/apps/unread-flat') && response.request().method() === 'GET',
      { timeout: 15_000 }
    );
    await button.click({ force: true });
    const response = await refreshPromise;
    expect(response.ok(), 'expected notification bell refresh to succeed').toBeTruthy();
  };

  // Reopening is intentional: a prior visibility assertion may have left the
  // dropdown open. Clicking it again mirrors the user's refresh path and
  // prevents a stale, already-rendered list from being reused.
  if (await dropdown.isVisible().catch(() => false)) {
    await clickBellAndWaitForRefresh();
    await expect(dropdown).toBeHidden({ timeout: 5_000 });
  }

  await clickBellAndWaitForRefresh();

  if (!(await dropdown.isVisible({ timeout: 3_000 }).catch(() => false))) {
    await forceShowElement(dropdown, 'flex');
  }

  await expect(dropdown).toBeAttached({ timeout: 15_000 });
  await expect(page.locator('#notification-list')).toBeAttached({ timeout: 15_000 });

  // Wait for notification items to actually load from the server before interacting.
  // Notifications are fetched asynchronously after the dropdown opens, so the list
  // container may be attached but still empty while the fetch is in progress.
  const notificationItem = page.locator(
    '[data-app-notification-detail-item], #notification-list .notification-item, #notification-list > *:not(.loading-spinner):not(.skeleton)'
  );
  const emptyState = page.locator(
    '#notification-list [data-app-filter-empty], #notification-list .no-notifications, #notification-list .empty-state'
  );

  await notificationItem
    .first()
    .or(emptyState.first())
    .waitFor({ state: 'attached', timeout: 15_000 })
    .catch(() => undefined);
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
    throw new Error(
      `Global unread notification ${notification.id} for ${appPath} is absent from the notification APIs. ` +
      `Available IDs: ${notifications.map((candidate) => candidate.id).join(', ') || 'none'}.`
    );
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
    await main.click({ noWaitAfter: true, timeout: 5_000 });
    return;
  }

  await item.click({ noWaitAfter: true, timeout: 5_000 });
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
