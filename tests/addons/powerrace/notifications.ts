import { expect, Page } from '@playwright/test';
import { assertGlobalAppNotificationVisible, openGlobalAppNotification } from '../../shared/app-notifications';

// Contract: Simplicity powerrace/service/notifications.py and the API's
// risk/app_notification_service.py. reference_id is the proposal ID, not id.
export type PowerRaceNotification = {
  id: number;
  user_id: number;
  reference_id: number;
  module: string;
  action: string;
  title: string;
  message: string;
  url: string;
  is_read: boolean;
  is_need_action: boolean;
};

export type PowerRaceNotificationMatcher = {
  proposalId: number;
  action: string | RegExp;
  title?: string | RegExp;
  message?: string | RegExp;
  needsAction: boolean;
  ignoredIds?: number[];
};

const opened = new WeakMap<Page, PowerRaceNotification>();
const completed = new WeakMap<Page, Set<number>>();

export async function getPowerRaceNotifications(page: Page): Promise<PowerRaceNotification[]> {
  const notifications: PowerRaceNotification[] = [];
  let currentPage = 1;
  let totalPages = 1;
  do {
    let response: Awaited<ReturnType<typeof page.request.get>> | undefined;
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      try {
        response = await page.request.get('/powerrace/notifications/api', {
          params: { module: 'risk', tab: 'all', sort: 'latest', per_page: 50, page: currentPage },
          timeout: 15_000
        });
        break;
      } catch (error) {
        if (attempt === 3) throw error;
        await page.waitForTimeout(500 * attempt);
      }
    }
    expect(response, `PowerRace notification page ${currentPage} must load`).toBeTruthy();
    expect(response!.ok(), 'PowerRace notification API must succeed').toBeTruthy();
    const payload = await response!.json();
    expect(Array.isArray(payload.notifications), 'PowerRace notifications array').toBeTruthy();
    notifications.push(...payload.notifications);
    totalPages = Number(payload.pagination.total_pages);
    currentPage += 1;
  } while (currentPage <= totalPages);
  return notifications;
}

function matchesText(value: string, expected?: string | RegExp): boolean {
  return expected === undefined || (typeof expected === 'string' ? value.includes(expected) : expected.test(value));
}

function matches(notification: PowerRaceNotification, matcher: PowerRaceNotificationMatcher): boolean {
  return Number(notification.reference_id) === matcher.proposalId &&
    notification.module === 'risk' &&
    (typeof matcher.action === 'string' ? notification.action === matcher.action : matcher.action.test(notification.action)) &&
    matchesText(notification.title, matcher.title) &&
    matchesText(notification.message, matcher.message) &&
    notification.is_need_action === matcher.needsAction &&
    !matcher.ignoredIds?.includes(notification.id);
}

export async function assertPowerRaceNotification(
  page: Page,
  matcher: PowerRaceNotificationMatcher
): Promise<PowerRaceNotification> {
  let match: PowerRaceNotification | undefined;
  let recent: PowerRaceNotification[] = [];
  await expect.poll(async () => {
    recent = await getPowerRaceNotifications(page);
    match = recent.find(item => !item.is_read && !completed.get(page)?.has(item.id) && matches(item, matcher));
    return Boolean(match);
  }, {
    timeout: 45_000,
    intervals: [500, 1_000, 2_000],
    message: `Expected unread PowerRace notification for proposal ${matcher.proposalId}, action ${matcher.action}, title ${matcher.title}`
  }).toBe(true).catch(error => {
    throw new Error(`${String(error)}\nProposal notifications: ${JSON.stringify(recent.filter(item => Number(item.reference_id) === matcher.proposalId))}`);
  });
  const item = await assertGlobalAppNotificationVisible(page, 'powerrace', match!);
  await expect(item).toHaveAttribute('data-notification-id', String(match!.id));
  await expect(item).toHaveAttribute('data-app-path', 'powerrace');
  return match!;
}

export async function openPowerRaceNotification(
  page: Page,
  notification: PowerRaceNotification,
  expectedPath: string
): Promise<void> {
  const target = new URL(notification.url, page.url());
  expect(target.pathname.replace(/\/$/, '')).toBe(expectedPath);
  expect(target.searchParams.get('id')).toBe(String(notification.reference_id));
  await Promise.all([
    page.waitForURL(url => url.pathname.replace(/\/$/, '') === expectedPath &&
      url.searchParams.get('id') === String(notification.reference_id), { timeout: 45_000 }),
    openGlobalAppNotification(page, 'powerrace', notification)
  ]);
  if (notification.is_need_action) opened.set(page, notification);
}

export async function assertPowerRaceOpenedNotificationCompleted(page: Page, proposalId: number): Promise<void> {
  const notification = opened.get(page);
  expect(notification, 'Workflow actions must be opened from their incoming notification').toBeTruthy();
  expect(Number(notification!.reference_id)).toBe(proposalId);
  await expect.poll(async () => {
    const item = (await getPowerRaceNotifications(page)).find(candidate => candidate.id === notification!.id);
    // Simplicity derives is_need_action from the action even for read items.
    // is_read is the completion contract exposed by this frontend endpoint.
    return item?.is_read ?? null;
  }, { timeout: 30_000, intervals: [500, 1_000, 2_000], message: `Notification ${notification!.id} must be completed after the proposal action` })
    .toBe(true);
  const ids = completed.get(page) ?? new Set<number>();
  ids.add(notification!.id);
  completed.set(page, ids);
  opened.delete(page);
}

export async function assertPowerRaceNoPendingNotification(page: Page, matcher: PowerRaceNotificationMatcher): Promise<void> {
  // Sample repeatedly: a delayed notification must not let a premature transition pass.
  const deadline = Date.now() + 3_000;
  do {
    const pending = (await getPowerRaceNotifications(page)).filter(item => !item.is_read && matches(item, matcher));
    expect(pending, `Unexpected actionable notification for proposal ${matcher.proposalId}`).toEqual([]);
    await page.waitForTimeout(500);
  } while (Date.now() < deadline);
}
