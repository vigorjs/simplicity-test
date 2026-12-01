import { expect, Locator, Page, Response } from '@playwright/test';
import { loginAs } from '../../shared/auth';
import { getItTicketingCredential } from '../../shared/credentials';

export type ItTicketingCredentialKey = 'admin' | 'technician' | 'technician_2' | 'member';
export type TicketStatus = 'open' | 'assigned' | 'in progress' | 'pending' | 'closed' | 'cancel';

export type TicketActivity = {
  activity_type: string;
  description: string;
  old_value?: string | null;
  new_value?: string | null;
  performed_by_name?: string | null;
  note?: string | null;
};

export type TicketDetail = {
  request_id: string;
  subject?: string | null;
  description: string;
  resolution?: string | null;
  status: { id: number; name: string };
  technician?: { id: number; name?: string; username?: string } | null;
  requester?: { id: number; name?: string; username?: string } | null;
  category?: { id: number; name: string } | null;
  subcategory?: { id: number; name: string } | null;
  priority?: { id: number; name: string } | null;
  is_request?: boolean;
  required_date?: string | null;
  activity_log?: TicketActivity[];
};

type CreatedTicket = {
  requestId: string;
  marker: string;
};

type MasterCategory = {
  id: number;
  name: string;
  subcategories?: Array<{ id: number; name: string }>;
};

type MasterPriority = { id: number; name: string };
type TicketingUser = { id: number | string; name?: string; username?: string; position?: string };

export type ItTicketingNotification = {
  id: number;
  title?: string | null;
  message?: string | null;
  ticket_id?: string | number | null;
  action?: string | null;
  is_need_action?: boolean;
  is_read?: boolean;
  url?: string | null;
};

export type NotificationExpectation = {
  ticketId: string;
  actions: Array<string | RegExp>;
  description: string;
};

const defaultBaseUrl = 'https://localhost:5333';
const apiPrefix = '/itticketing/api/simplicity';

export function uniqueTicketMarker(kind = 'Problem'): string {
  return `E2E ITTS ${kind} ${new Date().toISOString()} ${Math.random().toString(36).slice(2, 8)}`;
}

export function collectPageErrors(page: Page): { errors: string[]; assertNone(): void } {
  const errors: string[] = [];
  const seenMessages = new Set<string>();
  page.on('pageerror', (error) => {
    if (seenMessages.has(error.message)) return;
    seenMessages.add(error.message);
    errors.push(error.stack || error.message);
  });

  return {
    errors,
    assertNone() {
      expect(errors, `Unexpected browser JavaScript errors:\n${errors.join('\n\n')}`).toEqual([]);
    }
  };
}

export async function loginItTicketing(page: Page, key: ItTicketingCredentialKey): Promise<void> {
  const credential = getItTicketingCredential(key);
  if (key === 'technician' || key === 'technician_2') {
    await loginAs(page, credential, '/itticketing/request');
    await openRequestPage(page);
    return;
  }
  await loginAs(page, credential, '/itticketing/');
  await gotoWithRetries(page, '/itticketing/');

  const expectedRoot = {
    admin: '#adminpage',
    member: '#memberpage'
  }[key];
  await expect(page.locator(expectedRoot), `${credential.username} should render the ${credential.role} dashboard`).toBeVisible({
    timeout: 30_000
  });
}

export async function assertRoleAccess(page: Page, key: ItTicketingCredentialKey): Promise<void> {
  if (key === 'member') {
    await expect(page.getByRole('button', { name: 'Report a Problem' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Submit IT Support' })).toBeVisible();
    await gotoWithRetries(page, '/itticketing/request');
    await expect(page.locator('#memberpage')).toBeVisible({ timeout: 30_000 });
    return;
  }

  await openRequestPage(page);
  if (key === 'admin') {
    await expect(page.getByRole('button', { name: /Create Problem Ticket/i })).toBeVisible();
    await expect(page.getByRole('button', { name: /Create Request Ticket/i })).toBeVisible();
    await gotoWithRetries(page, '/itticketing/settings');
    await expect(page.locator('body')).toContainText(/Settings/i, { timeout: 30_000 });
    return;
  }

  await expect(page.getByRole('button', { name: /Create Problem Ticket/i })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /Create Request Ticket/i })).toHaveCount(0);
  await gotoWithRetries(page, '/itticketing/settings');
  await expect(page).toHaveURL(/\/itticketing\/?(?:[?#].*)?$/);
}

export async function assertProblemDescriptionRequired(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Report a Problem' }).click();
  const modal = page.locator('#modal');
  await expect(modal).toBeVisible();

  let mutationCount = 0;
  const listener = (request: import('@playwright/test').Request) => {
    if (request.method() === 'POST' && normalizePath(request.url()) === `${apiPrefix}/tickets`) mutationCount += 1;
  };
  page.on('request', listener);
  await modal.getByRole('button', { name: 'Report a Problem' }).click();
  const popup = page.locator('.swal2-popup');
  await expect(popup).toContainText(/Description.*required/i);
  await expectSweetAlertOnTop(popup, 'Problem validation dialog should appear above the Report a Problem modal');
  expect(mutationCount, 'empty Problem form must not call ticket creation API').toBe(0);
  page.off('request', listener);
  await dismissSweetAlert(page);
  await modal.getByRole('button', { name: 'Cancel' }).click();
  await expect(modal).toBeHidden({ timeout: 5_000 });
}

export async function createMemberProblem(page: Page, marker = uniqueTicketMarker()): Promise<CreatedTicket> {
  const modal = page.locator('#modal');
  if (!(await modal.isVisible().catch(() => false))) {
    await page.getByRole('button', { name: 'Report a Problem' }).click();
  }
  await expect(modal).toBeVisible();
  await modal.locator('#description').fill(marker);

  const responsePromise = waitForApiResponse(page, 'POST', '/tickets', 60_000);
  await modal.getByRole('button', { name: 'Report a Problem' }).click();
  const response = await responsePromise;
  const payload = await expectSuccessfulJson(response, 201, 'create Problem ticket');
  const requestId = payload?.data?.request_id;
  expect(requestId, `create response should contain request_id: ${JSON.stringify(payload)}`).toMatch(/^TI-\d+$/);
  await dismissSweetAlert(page);
  return { requestId, marker };
}

export async function assertSupportRequiredDate(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Submit IT Support' }).click();
  const modal = page.locator('#modalRequestAssistance');
  await expect(modal).toBeVisible();
  await modal.locator('#descriptionRequestAssistance').fill(uniqueTicketMarker('Support validation'));

  let mutationCount = 0;
  const listener = (request: import('@playwright/test').Request) => {
    if (request.method() === 'POST' && normalizePath(request.url()) === `${apiPrefix}/tickets`) mutationCount += 1;
  };
  page.on('request', listener);
  await modal.getByRole('button', { name: 'Submit IT Support' }).click();
  const popup = page.locator('.swal2-popup');
  await expect(popup).toContainText(/Required Date is required/i);
  await expectSweetAlertOnTop(popup, 'Required Date validation dialog should appear above the Support modal');
  expect(mutationCount, 'Support form without required date must not call ticket creation API').toBe(0);
  page.off('request', listener);
  await dismissSweetAlert(page);
  await modal.getByRole('button', { name: 'Cancel' }).click();
  await expect(modal).toBeHidden({ timeout: 5_000 });
}

export async function createMemberSupport(page: Page, marker = uniqueTicketMarker('Support')): Promise<CreatedTicket> {
  const modal = page.locator('#modalRequestAssistance');
  if (!(await modal.isVisible().catch(() => false))) {
    await page.getByRole('button', { name: 'Submit IT Support' }).click();
  }
  await expect(modal).toBeVisible();
  await modal.locator('#descriptionRequestAssistance').fill(marker);
  await modal.locator('#required_dateRequestAssistance').fill(futureLocalDateTime(2));

  const responsePromise = waitForApiResponse(page, 'POST', '/tickets', 60_000);
  await modal.getByRole('button', { name: 'Submit IT Support' }).click();
  const response = await responsePromise;
  const payload = await expectSuccessfulJson(response, 201, 'create Support ticket');
  const requestId = payload?.data?.request_id;
  expect(requestId, `create response should contain request_id: ${JSON.stringify(payload)}`).toMatch(/^TI-\d+$/);
  await dismissSweetAlert(page);
  return { requestId, marker };
}

export async function assertMemberTicketVisible(page: Page, requestId: string, status?: TicketStatus): Promise<Locator> {
  if (normalizePath(page.url()) !== '/itticketing') {
    await gotoWithRetries(page, '/itticketing/');
  }
  await expect(page.locator('#memberpage')).toBeVisible({ timeout: 30_000 });
  const row = page.locator('#requestsTable tbody tr').filter({ hasText: requestId }).first();
  await expect(row, `Member should see ${requestId}`).toBeVisible({ timeout: 30_000 });
  if (status) await expect(row).toContainText(status, { ignoreCase: true });
  return row;
}

export async function assertMemberTracking(
  page: Page,
  requestId: string,
  expectedStatus: TicketStatus,
  expectedHistory: Array<string | RegExp>
): Promise<void> {
  const row = await assertMemberTicketVisible(page, requestId, expectedStatus);
  const modal = page.locator('#trackingModal');
  const title = modal.locator('#trackingModalTitle');
  const targetAlreadyOpen = await modal.isVisible().catch(() => false)
    && (await title.textContent().catch(() => '') ?? '').includes(requestId);

  if (!targetAlreadyOpen) {
    if (await modal.isVisible().catch(() => false)) {
      await modal.getByRole('button', { name: 'Close' }).click({ force: true, timeout: 5_000 });
      await expect(modal).toBeHidden({ timeout: 5_000 });
    }
    await row.getByRole('button', { name: 'View' }).click({ force: true, timeout: 5_000 });
  }

  await expect(modal).toBeVisible();
  await expect(title).toContainText(requestId);
  await expect(modal.locator('#trackingModalStatus')).toHaveText(expectedStatus.toUpperCase());
  await expect(modal.locator('#trackingModalLoading')).toBeHidden({ timeout: 30_000 });
  await expect(modal.locator('#trackingModalBody')).toBeVisible({ timeout: 30_000 });
  for (const item of expectedHistory) await expect(modal.locator('#trackingModalBody')).toContainText(item);
}

export async function openRequestPage(page: Page): Promise<void> {
  if (normalizePath(page.url()) !== '/itticketing/request') {
    await gotoWithRetries(page, '/itticketing/request');
  }
  await expect(page.locator('#requestsTable')).toBeVisible({ timeout: 30_000 });
  await expect(page.locator('#requestsTable_processing')).toBeHidden({ timeout: 30_000 }).catch(() => undefined);
}

export async function findRequestRow(page: Page, requestId: string, expectedStatus?: TicketStatus): Promise<Locator> {
  await openRequestPage(page);
  const responsePromise = page.waitForResponse(
    (response) => response.request().method() === 'GET' && normalizePath(response.url()) === `${apiPrefix}/tickets`,
    { timeout: 30_000 }
  ).catch(() => undefined);
  const filter = page.locator('#filterRequestId');
  await filter.fill(requestId);
  await filter.dispatchEvent('keyup');
  const response = await responsePromise;
  if (response) expect(response.ok(), `ticket list filter failed with HTTP ${response.status()}`).toBeTruthy();

  const row = page.locator('#requestsTable tbody tr').filter({ hasText: requestId }).first();
  await expect(row, `Current role should see ${requestId}`).toBeVisible({ timeout: 30_000 });
  if (expectedStatus) await expect(row).toContainText(expectedStatus, { ignoreCase: true });
  return row;
}

export async function assignTicketAsAdmin(
  page: Page,
  requestId: string,
  technicianUsername: string,
  note: string
): Promise<TicketDetail> {
  const row = await findRequestRow(page, requestId, 'open');
  await row.locator('i[title="Assign Technician"]').locator('..').click({ force: true, timeout: 5_000 });
  const modal = page.locator('#modal');
  await expect(modal).toBeVisible({ timeout: 15_000 });
  await expect(modal.locator('#assignModalLoadingOverlay')).toBeHidden({ timeout: 30_000 });

  let putCount = 0;
  const listener = (request: import('@playwright/test').Request) => {
    if (request.method() === 'PUT' && normalizePath(request.url()) === `${apiPrefix}/tickets/${requestId}`) putCount += 1;
  };
  page.on('request', listener);
  await modal.locator('#assignTicketBtn').click();
  await expect(page.locator('.swal2-popup')).toContainText(/Subject required/i);
  expect(putCount, 'invalid assignment must not call update API').toBe(0);
  await dismissSweetAlert(page);

  const master = await getAssignmentMasterData(page);
  await modal.locator('#ticketSubject').fill(`E2E ${requestId}`);
  await selectNative(modal.locator('#editCategory'), String(master.category.id));
  await expect(modal.locator('#editSubcategory option')).toHaveCount(master.category.subcategories!.length + 1);
  await selectNative(modal.locator('#editSubcategory'), String(master.subcategory.id));
  await selectNative(modal.locator('#editPriority'), String(master.priority.id));
  await modal.locator('#editNotes').fill(note);

  await modal.locator('#assignTicketBtn').click();
  await expect(page.locator('.swal2-popup')).toContainText(/Technician required/i);
  expect(putCount, 'assignment without technician must not call update API').toBe(0);
  await dismissSweetAlert(page);
  page.off('request', listener);

  const technician = await findTicketingUser(page, technicianUsername);
  await expect(modal.locator(`#editTechnician option[value="${technician.id}"]`),
    `${technicianUsername} should be present in assignment dropdown`).toHaveCount(1);
  await selectNative(modal.locator('#editTechnician'), String(technician.id));

  const responsePromise = waitForApiResponse(page, 'PUT', `/tickets/${requestId}`, 60_000);
  await modal.locator('#assignTicketBtn').click();
  const response = await responsePromise;
  await expectSuccessfulJson(response, 200, `assign ${requestId} to ${technicianUsername}`);
  await dismissSweetAlert(page);
  return assertTicketState(page, requestId, 'assigned', technicianUsername);
}

export async function reassignTicket(
  page: Page,
  requestId: string,
  newTechnicianUsername: string,
  note: string
): Promise<TicketDetail> {
  const row = await findRequestRow(page, requestId, 'assigned');
  await row.locator('i[title="Edit Ticket"]').locator('..').click({ force: true, timeout: 5_000 });
  const modal = page.locator('#techModalContainer');
  await expect(modal, `Edit Ticket modal should open for ${requestId}`).toBeVisible({ timeout: 15_000 });
  await expect(modal.locator('#techModalLoadingOverlay')).toBeHidden({ timeout: 30_000 });

  const technician = await findTicketingUser(page, newTechnicianUsername);
  await expect(modal.locator(`#techAssignTechnician option[value="${technician.id}"]`),
    `${newTechnicianUsername} should be present in reassign dropdown`).toHaveCount(1);
  await selectNative(modal.locator('#techAssignTechnician'), String(technician.id));

  let putCount = 0;
  const listener = (request: import('@playwright/test').Request) => {
    if (request.method() === 'PUT' && normalizePath(request.url()) === `${apiPrefix}/tickets/${requestId}`) putCount += 1;
  };
  page.on('request', listener);
  await modal.locator('#techReassignBtn').click();
  await expect(page.locator('.swal2-popup')).toContainText(/Notes must be filled/i);
  expect(putCount, 'reassign without notes must not call update API').toBe(0);
  await dismissSweetAlert(page);
  page.off('request', listener);

  await modal.locator('#techNotesField').fill(note);
  const responsePromise = waitForApiResponse(page, 'PUT', `/tickets/${requestId}`, 60_000);
  await modal.locator('#techReassignBtn').click();
  await confirmSweetAlert(page, /Confirm Reassign/i);
  const response = await responsePromise;
  await expectSuccessfulJson(response, 200, `reassign ${requestId} to ${newTechnicianUsername}`);
  await dismissSweetAlert(page);
  return assertTicketState(page, requestId, 'assigned', newTechnicianUsername);
}

export async function updateTicketStatus(
  page: Page,
  requestId: string,
  target: Exclude<TicketStatus, 'open' | 'assigned' | 'cancel'>,
  text: string,
  validateEmptyResolution = false
): Promise<TicketDetail> {
  const current = await getTicketDetail(page, requestId);
  const row = await findRequestRow(page, requestId, normalizeStatus(current.status.name));
  await row.locator('i[title="Edit Ticket"]').locator('..').click({ force: true, timeout: 5_000 });
  const modal = page.locator('#techModalContainer');
  await expect(modal, `Edit Ticket modal should open for ${requestId}`).toBeVisible({ timeout: 15_000 });
  await expect(modal.locator('#techModalLoadingOverlay')).toBeHidden({ timeout: 30_000 });

  const statusId = { 'in progress': '3', pending: '4', closed: '5' }[target];
  await selectNative(modal.locator('#techStatusDropdown'), statusId);

  if (validateEmptyResolution) {
    let putCount = 0;
    const listener = (request: import('@playwright/test').Request) => {
      if (request.method() === 'PUT' && normalizePath(request.url()) === `${apiPrefix}/tickets/${requestId}/status`) {
        putCount += 1;
      }
    };
    page.on('request', listener);
    await modal.locator('#updateTicketStatus').click();
    await expect(page.locator('.swal2-popup')).toContainText(/Resolution Required/i);
    expect(putCount, 'close without resolution must not call status API').toBe(0);
    await dismissSweetAlert(page);
    page.off('request', listener);
  }

  await modal.locator('#techNotesField').fill(text);
  const responsePromise = waitForApiResponse(page, 'PUT', `/tickets/${requestId}/status`, 60_000);
  await modal.locator('#updateTicketStatus').click();
  const response = await responsePromise;
  await expectSuccessfulJson(response, 200, `update ${requestId} to ${target}`);
  const detail = await assertTicketState(
    page,
    requestId,
    target,
    undefined,
    target === 'closed' ? undefined : text
  );
  if (target === 'closed') {
    expect(detail.resolution, `${requestId} should retain the closing resolution`).toBe(text);
    expect(detail.activity_log?.some((activity) =>
      activity.activity_type === 'status_change' && /to ['"]?closed/i.test(activity.description)
    ), `${requestId} should record the Closed transition`).toBeTruthy();
  }
  return detail;
}

export async function assertTicketState(
  page: Page,
  requestId: string,
  expectedStatus: TicketStatus,
  technicianUsername?: string,
  activityText?: string
): Promise<TicketDetail> {
  let latest: TicketDetail | undefined;
  await expect.poll(async () => {
    latest = await getTicketDetail(page, requestId);
    return normalizeStatus(latest.status.name);
  }, { timeout: 30_000, message: `${requestId} should reach ${expectedStatus}` }).toBe(expectedStatus);

  expect(latest!.request_id).toBe(requestId);
  if (technicianUsername) {
    const expectedTechnician = await findTicketingUser(page, technicianUsername);
    expect(String(latest!.technician?.id), `${requestId} should be assigned to ${technicianUsername}`).toBe(String(expectedTechnician.id));
  }
  if (activityText) {
    expect(
      latest!.activity_log?.some((activity) => activity.note === activityText || activity.description.includes(activityText)),
      `${requestId} history should contain ${activityText}: ${JSON.stringify(latest!.activity_log)}`
    ).toBeTruthy();
  }
  return latest!;
}

export async function getTicketDetail(page: Page, requestId: string): Promise<TicketDetail> {
  let response: import('@playwright/test').APIResponse | undefined;
  let lastError: unknown;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      response = await page.request.get(`${apiPrefix}/tickets/${encodeURIComponent(requestId)}`);
      break;
    } catch (error) {
      lastError = error;
      if (attempt < 3) await page.waitForTimeout(500);
    }
  }
  if (!response) throw lastError;
  const responseText = await response.text();
  expect(response.ok(), `GET ${requestId} failed with HTTP ${response.status()}: ${responseText}`).toBeTruthy();
  const payload = JSON.parse(responseText);
  expect(payload?.success, `GET ${requestId} should return success: ${JSON.stringify(payload)}`).toBeTruthy();
  return payload.data as TicketDetail;
}

export async function cancelTicketAsAdmin(page: Page, requestId: string): Promise<TicketDetail> {
  const row = await findRequestRow(page, requestId);
  const responsePromise = waitForApiResponse(page, 'PUT', `/tickets/${requestId}/status`, 60_000);
  await row.locator('i[title="Cancel Ticket"]').locator('..').click({ force: true, timeout: 5_000 });
  await confirmSweetAlert(page, /Are you sure/i);
  const response = await responsePromise;
  await expectSuccessfulJson(response, 200, `cancel ${requestId}`);
  await dismissSweetAlert(page);
  return assertTicketState(page, requestId, 'cancel');
}

export async function probeNotification(
  page: Page,
  expectation: NotificationExpectation,
  timeoutMs = 20_000
): Promise<string | null> {
  try {
    const notification = await waitForNotification(page, expectation, timeoutMs);
    const button = page.locator('#notif-btn');
    const dropdown = page.locator('#notif-dropdown');
    await expect(button, `${expectation.description}: notification bell should exist`).toBeVisible({ timeout: 15_000 });
    if (!(await dropdown.isVisible().catch(() => false))) await button.click({ force: true, timeout: 15_000 });

    const item = page.locator(
      `[data-app-notification-detail-item][data-app-path="itticketing"][data-notification-id="${notification.id}"]`
    );
    await expect(item, `${expectation.description}: matching item should be visible in the bell`).toBeVisible({ timeout: 15_000 });
    if (notification.title) await expect(item).toContainText(notification.title);
    if (notification.message) await expect(item).toContainText(notification.message);

    const targetUrl = notification.url;
    expect(targetUrl, `${expectation.description}: notification should contain a target URL`).toBeTruthy();
    const main = item.locator('.notification-flat-main').first();
    await (await main.isVisible().catch(() => false) ? main : item).click({ timeout: 15_000 });
    await page.waitForURL((url) => {
      const urlTicketId =
        url.searchParams.get('id') ??
        url.searchParams.get('assign') ??
        url.searchParams.get('edit');
      return (
        url.pathname.startsWith('/itticketing/') &&
        normalizeTicketIdentifier(urlTicketId) === normalizeTicketIdentifier(expectation.ticketId)
      );
    }, { timeout: 30_000 });

    if (!notification.is_need_action) {
      await expect.poll(async () => {
        const notifications = await getUnreadNotifications(page);
        return notifications.some((candidate) => candidate.id === notification.id);
      }, { timeout: 15_000, message: `${expectation.description}: opened informational notification should become read` })
        .toBeFalsy();
    }
    return null;
  } catch (error) {
    return `${expectation.description}: ${error instanceof Error ? error.message : String(error)}`;
  }
}

export async function dismissSweetAlert(page: Page): Promise<void> {
  const popup = page.locator('.swal2-popup');
  if (!(await popup.isVisible().catch(() => false))) return;
  const confirm = popup.getByRole('button', { name: /OK|Close|Confirm/i }).first();
  if (await confirm.isVisible().catch(() => false)) {
    await confirm.click({ force: true, timeout: 3_000 }).catch(() => page.keyboard.press('Escape'));
  } else {
    await page.keyboard.press('Escape');
  }
  await popup.waitFor({ state: 'hidden', timeout: 1_500 }).catch(() => undefined);
  if (await popup.isVisible().catch(() => false)) {
    await page.evaluate(() => {
      const sweetAlert = (window as typeof window & { Swal?: { close(): void } }).Swal;
      sweetAlert?.close();
    });
  }
  await expect(popup).toBeHidden({ timeout: 5_000 });
}

async function confirmSweetAlert(page: Page, expectedText: RegExp): Promise<void> {
  const popup = page.locator('.swal2-popup');
  await expect(popup).toContainText(expectedText, { timeout: 5_000 });
  await popup.evaluate(() => {
    const sweetAlert = (window as typeof window & { Swal?: { clickConfirm(): void } }).Swal;
    sweetAlert?.clickConfirm();
  });
  await expect(popup).toBeHidden({ timeout: 5_000 });
}

async function expectSweetAlertOnTop(popup: Locator, message: string): Promise<void> {
  const confirm = popup.locator('.swal2-confirm');
  const receivesPointer = await confirm.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    const topElement = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
    return topElement === element || element.contains(topElement);
  });
  expect.soft(receivesPointer, message).toBeTruthy();
}

async function getAssignmentMasterData(page: Page): Promise<{
  category: MasterCategory;
  subcategory: { id: number; name: string };
  priority: MasterPriority;
}> {
  const [categoryResponse, priorityResponse] = await Promise.all([
    page.request.get(`${apiPrefix}/settings/categories`),
    page.request.get(`${apiPrefix}/settings/priorities`)
  ]);
  expect(categoryResponse.ok(), 'categories API should succeed').toBeTruthy();
  expect(priorityResponse.ok(), 'priorities API should succeed').toBeTruthy();
  const categoryPayload = await categoryResponse.json();
  const priorityPayload = await priorityResponse.json();
  const categories = (categoryPayload.data ?? []) as MasterCategory[];
  const priorities = (priorityPayload.data ?? []) as MasterPriority[];
  const category = categories.find((item) => item.name.toLowerCase() !== 'hardware' && item.subcategories?.length)
    ?? categories.find((item) => item.subcategories?.length);
  expect(category, `at least one category must have a subcategory: ${JSON.stringify(categories)}`).toBeTruthy();
  expect(priorities.length, 'at least one priority must be configured').toBeGreaterThan(0);
  return { category: category!, subcategory: category!.subcategories![0], priority: priorities[0] };
}

async function waitForNotification(
  page: Page,
  expectation: NotificationExpectation,
  timeoutMs: number
): Promise<ItTicketingNotification> {
  const deadline = Date.now() + timeoutMs;
  let lastNotifications: ItTicketingNotification[] = [];
  while (Date.now() < deadline) {
    lastNotifications = await getUnreadNotifications(page);
    const match = lastNotifications.find((notification) => notificationMatches(notification, expectation));
    if (match) return match;
    await page.waitForTimeout(1_000);
  }

  throw new Error(
    `notification not found for ticket=${expectation.ticketId}, actions=${expectation.actions.map(String).join('|')}. ` +
    `Recent notifications=${JSON.stringify(lastNotifications.slice(0, 10))}`
  );
}

async function getUnreadNotifications(page: Page): Promise<ItTicketingNotification[]> {
  const response = await page.request.get('/notifications/apps/itticketing?limit=100', { timeout: 15_000 });
  const responseText = await response.text();
  expect(response.ok(), `IT Ticketing notification API failed with HTTP ${response.status()}: ${responseText}`).toBeTruthy();
  const payload = JSON.parse(responseText);
  return Array.isArray(payload?.notifications) ? payload.notifications as ItTicketingNotification[] : [];
}

function notificationMatches(
  notification: ItTicketingNotification,
  expectation: NotificationExpectation
): boolean {
  if (normalizeTicketIdentifier(notification.ticket_id) !== normalizeTicketIdentifier(expectation.ticketId)) return false;
  const action = String(notification.action ?? '').trim();
  return expectation.actions.some((candidate) =>
    typeof candidate === 'string'
      ? action.toUpperCase() === candidate.toUpperCase()
      : candidate.test(action)
  );
}

function normalizeTicketIdentifier(value: string | number | null | undefined): string {
  const rawValue = String(value ?? '').trim();
  const numericPart = rawValue.match(/\d+/)?.[0];
  return numericPart ? String(Number(numericPart)) : rawValue.toLowerCase();
}

export async function findTicketingUser(page: Page, username: string): Promise<TicketingUser> {
  const response = await page.request.get(
    `${apiPrefix}/users-main/ticketing-access?permissions=technician`
  );
  expect(response.ok(), `technician lookup for ${username} failed with HTTP ${response.status()}`).toBeTruthy();
  const payload = await response.json();
  const users = (payload?.data?.users ?? []) as TicketingUser[];
  const login = username.trim().toLowerCase();
  const exactUser = users.find((user) => user.username?.trim().toLowerCase() === login);
  if (exactUser) return exactUser;

  const displayName = login.replace(/\./g, ' ');
  const matches = users.filter((user) => user.name?.trim().toLowerCase() === displayName);
  expect(matches, `expected one technician named "${displayName}" in the assignment dropdown`).toHaveLength(1);
  return matches[0];
}

async function selectNative(locator: Locator, value: string): Promise<void> {
  await expect(locator).toBeAttached({ timeout: 30_000 });
  await locator.selectOption(value, { force: true });
  await locator.dispatchEvent('change');
}

function waitForApiResponse(page: Page, method: string, endpoint: string, timeout = 30_000): Promise<Response> {
  return page.waitForResponse(
    (response) => response.request().method() === method && normalizePath(response.url()) === `${apiPrefix}${endpoint}`,
    { timeout }
  );
}

async function expectSuccessfulJson(
  response: Response,
  expectedStatus: number,
  action: string
): Promise<any> {
  const text = await response.text();
  expect(response.status(), `${action} should return HTTP ${expectedStatus}; body=${text}`).toBe(expectedStatus);
  const payload = JSON.parse(text);
  expect(payload?.success, `${action} should return success=true: ${text}`).toBeTruthy();
  return payload;
}

function normalizeStatus(value: string): TicketStatus {
  return value.trim().toLowerCase().replace('_', ' ') as TicketStatus;
}

function normalizePath(rawUrl: string): string {
  return new URL(rawUrl, defaultBaseUrl).pathname.replace(/\/$/, '') || '/';
}

function futureLocalDateTime(days: number): string {
  const date = new Date(Date.now() + days * 24 * 60 * 60 * 1000);
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

async function gotoWithRetries(page: Page, pathname: string, attempts = 3): Promise<void> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      await page.goto(toAbsoluteUrl(pathname), { waitUntil: 'domcontentloaded', timeout: 30_000 });
      return;
    } catch (error) {
      lastError = error;
      if (attempt < attempts) await page.waitForTimeout(500);
    }
  }
  throw lastError;
}

function toAbsoluteUrl(pathname: string): string {
  return new URL(pathname, process.env.BASE_URL ?? defaultBaseUrl).toString();
}
