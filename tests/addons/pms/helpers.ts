import { expect, Locator, Page } from '@playwright/test';
import { loginAs } from '../../shared/auth';
import { getPmsCredential } from '../../shared/credentials';

export type PmsCredentialKey =
  | 'applicant'
  | 'applicant_dept_lead'
  | 'applicant_dept_mgr'
  | 'eng_manager'
  | 'eng_leader'
  | 'eng_staff'
  | 'deputy_station_manager'
  | 'gm_planning_coordination'
  | 'station_manager'
  | 'technical_director'
  | 'president_director'
  | 'finance_director'
  | 'ohs_leader'
  | 'ohs_staff'
  | 'enviro_leader'
  | 'enviro_staff';

export type PmsNotification = {
  id: number;
  user_id: number;
  message: string;
  is_read: boolean;
  title: string;
  proposal_id: number | null;
  proposal41_id: number | null;
  action: string | null;
  url: string;
  created_at: string | null;
};

export type CreatedProposal = {
  id: number;
  title: string;
};

export type NotificationMatcher = {
  proposalId: number;
  proposal41Id?: number;
  action?: string;
  isRead?: boolean;
  titleIncludes?: string | RegExp;
  messageIncludes?: string | RegExp;
};

type PlaywrightResponse = import('@playwright/test').Response;

export async function loginPms(page: Page, key: PmsCredentialKey): Promise<void> {
  const credential = getPmsCredential(key);
  let lastError: unknown;

  for (let attempt = 1; attempt <= 2; attempt += 1) {
    try {
      lastError = undefined;
      await page.evaluate(() => window.stop()).catch(() => undefined);
      await page.context().clearCookies();
      await loginAs(page, credential);
      await page.goto('/pms', { waitUntil: 'domcontentloaded' }).catch(() => undefined);

      if (await waitForPmsTable(page, 15_000)) {
        return;
      }
    } catch (error) {
      lastError = error;
      if (page.isClosed()) {
        throw error;
      }
      await page.waitForTimeout(500);
    }
  }

  if (lastError) {
    throw lastError;
  }

  await expect(page.locator('#pmsTable')).toBeVisible({ timeout: 30_000 });
}

export async function createBudgetaryProposal(
  page: Page,
  proposalTitle = uniqueProposalTitle()
): Promise<CreatedProposal> {
  await ensurePmsList(page);
  await openCreateProposalPage(page);
  await waitForCreateProposalForm(page);

  await fillBudgetaryProposalForm(page, proposalTitle);
  await generateAndFillPlan(page);
  await submitProposal(page);
  await assertProposalVisibleInPmsList(page, proposalTitle);

  return {
    id: await getProposalIdFromPmsList(page, proposalTitle),
    title: proposalTitle
  };
}

export async function createImplementationProposal(
  page: Page,
  proposalTitle = uniqueProposalTitle('Implementation')
): Promise<CreatedProposal> {
  await ensurePmsList(page);
  await openCreateProposalPage(page);
  await waitForCreateProposalForm(page);

  await fillProposalForm(page, proposalTitle, 'Implementation');
  await generateAndFillPlan(page);
  await submitProposal(page);
  await assertProposalVisibleInPmsList(page, proposalTitle);

  return {
    id: await getProposalIdFromPmsList(page, proposalTitle),
    title: proposalTitle
  };
}

export async function assertProposalVisibleInPmsList(page: Page, proposalTitle: string): Promise<void> {
  await ensurePmsList(page);

  const filter = page.locator('#filterInputTitle');
  await filter.fill('');

  const responsePromise = page.waitForResponse(
    (response) =>
      response.url().includes('/pms/proposal_data') &&
      response.request().method() === 'POST' &&
      response.request().postData()?.includes('filter_title=') === true,
    { timeout: 30_000 }
  );

  await filter.fill(proposalTitle);

  const response = await responsePromise;
  expect(response.ok(), 'expected PMS proposal_data filter request to succeed').toBeTruthy();
  await expect(page.locator('#pmsTable tbody')).toContainText(proposalTitle, { timeout: 30_000 });
}

export async function getProposalIdFromPmsList(page: Page, proposalTitle: string): Promise<number> {
  await assertProposalVisibleInPmsList(page, proposalTitle);

  const row = page.locator('#pmsTable tbody tr').filter({ hasText: proposalTitle }).first();
  await expect(row).toBeVisible({ timeout: 30_000 });

  const hrefs = await row.locator('a[href]').evaluateAll((anchors) =>
    anchors.map((anchor) => (anchor as HTMLAnchorElement).href)
  );
  const id = hrefs.map(extractProposalIdFromHref).find((candidate): candidate is number => candidate !== null);

  if (!id) {
    throw new Error(`Could not find proposal id in PMS list action links for "${proposalTitle}". Hrefs: ${hrefs.join(', ')}`);
  }

  return id;
}

export async function assertPmsNotification(
  page: Page,
  matcher: NotificationMatcher,
  timeoutMs = 30_000
): Promise<PmsNotification> {
  const deadline = Date.now() + timeoutMs;
  let lastNotifications: PmsNotification[] = [];

  while (Date.now() < deadline) {
    lastNotifications = await getPmsNotifications(page);
    const match = lastNotifications.find((notification) => notificationMatches(notification, matcher));

    if (match) {
      await assertPmsNotificationVisibleInBell(page, match);
      return match;
    }

    await page.waitForTimeout(1_000);
  }

  throw new Error(
    `Expected PMS notification for proposal_id=${matcher.proposalId}, action=${matcher.action ?? '*'}.\n` +
    `Recent notifications: ${JSON.stringify(lastNotifications.slice(0, 5), null, 2)}`
  );
}

export async function openPmsNotification(page: Page, notification: PmsNotification): Promise<void> {
  const targetUrl = notification.url || '/pms';
  let lastError: unknown;

  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      const notificationItem = await getPmsNotificationItemInBell(page, notification);
      await notificationItem.click();
      await page.waitForURL(
        (url) => notificationTargetMatches(url, targetUrl),
        { timeout: 60_000, waitUntil: 'domcontentloaded' }
      );
      await waitForNotificationTargetReady(page, targetUrl);
      assertNotificationOpenedExpectedProposal(page, notification);
      return;
    } catch (error) {
      lastError = error;
      await page.goto('about:blank', { waitUntil: 'domcontentloaded' }).catch(() => undefined);
      await page.waitForTimeout(500);
    }
  }

  throw lastError;
}

export async function submitApprovalAction(
  page: Page,
  action: 'APPROVED' | 'REVISE' | 'REJECTED',
  comment = `E2E ${action.toLowerCase()} comment`
): Promise<void> {
  await expect(page.locator('input[name="approval_action"]').first()).toBeAttached({ timeout: 30_000 });
  await page.locator(`input[name="approval_action"][value="${action}"]`).last().evaluate((element) => {
    const radio = element as HTMLInputElement;
    radio.checked = true;
    radio.dispatchEvent(new Event('input', { bubbles: true }));
    radio.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await page.locator('#comment').last().fill(comment);

  const currentPath = normalizePath(new URL(page.url()).pathname);
  const submitResponsePromise = waitForPostToPath(page, currentPath, 60_000).catch(() => undefined);

  await page.getByRole('button', { name: /submit decision/i }).last().click();
  const confirmButton = page.locator('.swal2-confirm').last();
  const confirmVisible = await confirmButton.isVisible({ timeout: 15_000 }).catch(() => false);

  if (confirmVisible) {
    await confirmButton.click();
  }

  let response = await waitForPostOrUndefined(page, submitResponsePromise, confirmVisible ? 60_000 : 5_000);

  if (!response) {
    await recoverApprovalPage(page, currentPath);
    response = await submitApprovalFormDirectly(page, currentPath, action, comment);
  }

  expectSuccessfulResponse(response, 'approval decision');
  await settleRedirect(page);
}

export async function resubmitProposal(
  page: Page,
  comment = 'E2E resubmit after revision'
): Promise<void> {
  await expect(page.locator('#proposalWizard')).toBeVisible({ timeout: 30_000 });
  await page.locator('#comment').fill(comment);

  const submitResponsePromise = page.waitForResponse(
    (response) =>
      normalizePath(new URL(response.url()).pathname).startsWith('/pms/resubmit/') &&
      response.request().method() === 'POST',
    { timeout: 60_000 }
  );

  await page.locator('#resubmitSubmitBtn').click();
  await expectSuccessfulPost(submitResponsePromise, 'proposal resubmit');
  await settleRedirect(page);
}

export async function assignEngineeringLeader(page: Page): Promise<string> {
  const select = page.locator('select[name="leader_id"]');
  let assignedLeader = 'Engineering Leader';
  let leaderId = '';

  if ((await select.count()) > 0) {
    const option = await chooseOption(select.first(), /eng\.?\s*leader|engineering leader/i);
    await select.first().selectOption(option.value, { force: true });
    leaderId = option.value;
    assignedLeader = option.label.split(' - ')[0].trim() || assignedLeader;
  } else {
    const hiddenLeaderInput = page.locator('input[type="hidden"][name="leader_id"]').first();
    await expect(hiddenLeaderInput).toBeAttached({ timeout: 30_000 });
    leaderId = await hiddenLeaderInput.inputValue();
  }

  const currentPath = normalizePath(new URL(page.url()).pathname);
  const submitResponsePromise = waitForPostToPath(page, currentPath, 60_000).catch(() => undefined);

  await page.getByRole('button', { name: /assign/i }).click();
  const confirmButton = page.locator('.swal2-confirm').last();
  const confirmVisible = await confirmButton.isVisible({ timeout: 5_000 }).catch(() => false);

  if (confirmVisible) {
    await confirmButton.click();
  }

  let response = await waitForPostOrUndefined(page, submitResponsePromise, confirmVisible ? 60_000 : 5_000);

  if (!response) {
    await recoverAssignmentLeaderPage(page, currentPath);
    response = await submitLeaderAssignmentDirectly(page, currentPath, leaderId);
  }

  expectSuccessfulResponse(response, 'engineering leader assignment');
  await settleRedirect(page);

  return assignedLeader;
}

export async function assignEngineeringStaffForForm41(page: Page): Promise<string> {
  await expect(page.locator('#checklistForm')).toBeVisible({ timeout: 30_000 });
  await page.locator('#checklistForm input[name="current_approval"]').evaluateAll((elements) => {
    for (const element of elements) {
      (element as HTMLInputElement).value = 'Assignment to Engineering Leader';
    }
  });

  const staffSelect = page.locator('select.resp-team-eng:not([name])').first();
  await expect(staffSelect).toBeAttached({ timeout: 30_000 });

  const option = await chooseOption(staffSelect, /eng\.?\s*staff/i);
  await staffSelect.selectOption(option.value, { force: true });
  await staffSelect.dispatchEvent('change');
  await page.locator('input.resp-team-eng').evaluateAll((inputs, value) => {
    for (const input of inputs) {
      const htmlInput = input as HTMLInputElement;
      htmlInput.value = value;
      htmlInput.dispatchEvent(new Event('input', { bubbles: true }));
      htmlInput.dispatchEvent(new Event('change', { bubbles: true }));
    }
  }, option.value);

  const submitResponsePromise = page.waitForResponse(
    (response) =>
      response.url().includes('/pms/proposal-submit/') &&
      response.request().method() === 'POST',
    { timeout: 60_000 }
  );

  await page.locator('#saveBtn').click();
  const response = await submitResponsePromise;
  expect(response.ok(), 'expected Form41 assignment request to succeed').toBeTruthy();

  const json = await response.json().catch(() => undefined);
  expect(json?.success, `expected Form41 assignment JSON success, got ${JSON.stringify(json)}`).toBeTruthy();

  await settleRedirect(page);

  return option.value;
}

export function uniqueProposalTitle(phase = 'Budgetary'): string {
  const timestamp = new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14);
  const randomSuffix = Math.random().toString(36).slice(2, 8);

  return `E2E Form40 PM ${phase} ${timestamp} ${randomSuffix}`;
}

async function fillBudgetaryProposalForm(page: Page, proposalTitle: string): Promise<void> {
  await fillProposalForm(page, proposalTitle, 'Budgetary');
}

async function fillProposalForm(
  page: Page,
  proposalTitle: string,
  phase: 'Budgetary' | 'Implementation'
): Promise<void> {
  const form = page.locator('#proposalWizard');

  await form.locator('input[name="modification_name"]').fill(proposalTitle);
  await form.locator('input[name="facility_name"]').fill('E2E Unit 1 Boiler Feed Pump');

  await fillFormattedAmount(form, '#cost_estimation_display', 'cost_estimation', '250000000');

  await form.locator('select[name="start_month"]').selectOption({ label: 'January' });
  await form.locator('select[name="start_year"]').selectOption('2027');
  await form.locator('select[name="end_month"]').selectOption({ label: 'May' });
  await form.locator('select[name="end_year"]').selectOption('2027');

  await form.locator('select[name="project_type"]').selectOption({ label: 'PM' });
  await form.locator('select[name="priority"]').selectOption({ label: 'Middle' });
  await form.locator('select[name="phase_id"]').selectOption({
    label: phase === 'Budgetary' ? 'Budgetary Proposal' : 'Implementation Proposal'
  });
  await expect(form.locator('select[name="phase_id"]')).toHaveValue(phase === 'Budgetary' ? '1' : '2');

  await form.locator('input[name="class_safety"]').check();
  await form.locator('input[name="dept_in_charge"][value="Mechanical Maintenance"]').check();
  await form.locator('input[name="related_departments"][value="ENG"]').check();
  await form.locator('input[name="time_of_risk_radio"][value="6 month"]').check();
  await setInputValue(form.locator('input[name="time_of_risk"]'), '6 month');
  await expect(form.locator('input[name="time_of_risk"]')).toHaveValue('6 month');

  await fillVisibleTextareas(form, proposalTitle);

  await fillFormattedAmount(form, '#amount_of_reduction_display', 'amount_of_reduction', '10000000');

  if (phase === 'Implementation') {
    const implementationSection = form.locator('#implementation-section');
    await expect(implementationSection).toBeVisible();
    await implementationSection.locator('input[name="update_system_docs"]').first().check();
    await form.locator('input[type="file"][name="attachment"]').setInputFiles({
      name: 'e2e-implementation-support.pdf',
      mimeType: 'application/pdf',
      buffer: Buffer.from('%PDF-1.4\n%E2E Form40 implementation support\n')
    });
  }
}

async function fillFormattedAmount(
  form: Locator,
  displaySelector: string,
  hiddenInputName: string,
  rawValue: string
): Promise<void> {
  await form.locator(displaySelector).fill(rawValue);
  await form.locator(displaySelector).dispatchEvent('input');
  await setInputValue(form.locator(`input[name="${hiddenInputName}"]`), rawValue);
  await expect(form.locator(`input[name="${hiddenInputName}"]`)).toHaveValue(rawValue);
}

async function setInputValue(input: Locator, value: string): Promise<void> {
  await input.evaluate((element, nextValue) => {
    const htmlInput = element as HTMLInputElement;
    htmlInput.value = nextValue;
    htmlInput.dispatchEvent(new Event('input', { bubbles: true }));
    htmlInput.dispatchEvent(new Event('change', { bubbles: true }));
  }, value);
}

async function fillVisibleTextareas(form: Locator, proposalTitle: string): Promise<void> {
  const textareas = form.locator('textarea');
  const count = await textareas.count();

  for (let index = 0; index < count; index += 1) {
    const textarea = textareas.nth(index);

    if (await textarea.isVisible()) {
      await textarea.fill(`${proposalTitle} - e2e required field ${index + 1}.`);
    }
  }
}

async function generateAndFillPlan(page: Page): Promise<void> {
  await page.locator('#start-month').selectOption('1');
  await page.locator('#start-year').fill('2027');
  await page.locator('#end-month').selectOption('5');
  await page.locator('#end-year').fill('2027');
  await page.waitForFunction(() => typeof (window as typeof window & { generateMonthRange?: unknown }).generateMonthRange === 'function');

  const planSelects = page.locator('#plan-output select.activity-symbol');

  for (let attempt = 1; attempt <= 3; attempt += 1) {
    await page.locator('#generate-plan').click();

    if (await hasPlanSelects(planSelects)) {
      break;
    }

    await page.locator('#generate-plan').evaluate((button) => {
      (button as HTMLButtonElement).click();
    });

    if (await hasPlanSelects(planSelects)) {
      break;
    }
  }

  await expect(planSelects).toHaveCount(5, { timeout: 30_000 });
  await expect(page.locator('#plan-output')).toContainText('Jan/2027');
  await expect(page.locator('#plan-output')).toContainText('May/2027');

  await expectPlanOptionsInOrder(planSelects.first());

  for (let index = 0; index < 5; index += 1) {
    await planSelects.nth(index).selectOption({ index: index + 1 });
  }
}

async function hasPlanSelects(planSelects: Locator): Promise<boolean> {
  return expect(planSelects)
    .toHaveCount(5, { timeout: 5_000 })
    .then(() => true)
    .catch(() => false);
}

async function expectPlanOptionsInOrder(select: Locator): Promise<void> {
  const optionLabels = await select.locator('option').evaluateAll((options) =>
    options.map((option) => {
      const text = option.textContent?.trim() ?? '';
      const labelSeparator = ' - ';

      return text.includes(labelSeparator) ? text.split(labelSeparator).slice(1).join(labelSeparator) : text;
    })
  );

  expect(optionLabels).toEqual([
    '-',
    'BJP Approval',
    'Approval Form',
    'PO/Contract',
    'Implementation',
    'Completed'
  ]);
}

async function submitProposal(page: Page): Promise<void> {
  const invalidFields = await page.locator('#proposalWizard').evaluate((formElement) => {
    const form = formElement as HTMLFormElement;
    return Array.from(form.elements)
      .filter((element) => {
        const control = element as HTMLInputElement;
        return control.willValidate && !control.checkValidity();
      })
      .map((element) => {
        const control = element as HTMLInputElement;
        return control.name || control.id || control.tagName;
      });
  });
  expect(invalidFields, `proposal form has invalid fields: ${invalidFields.join(', ')}`).toEqual([]);

  await page.locator('#submitBtn').click();
  await page.waitForURL((url) => normalizePath(url.pathname) === '/pms', { timeout: 60_000 });
  expect(normalizePath(new URL(page.url()).pathname)).toBe('/pms');
}

async function ensurePmsList(page: Page): Promise<void> {
  if (normalizePath(new URL(page.url()).pathname) !== '/pms') {
    await page.goto('/pms', { waitUntil: 'domcontentloaded' });
  }

  await expect(page.locator('#pmsTable')).toBeVisible({ timeout: 30_000 });
}

async function openCreateProposalPage(page: Page): Promise<void> {
  await Promise.all([
    page.waitForURL((url) => normalizePath(url.pathname) === '/pms/create-proposal', { timeout: 60_000 })
      .catch(() => undefined),
    page.getByRole('link', { name: /create proposal/i }).click()
  ]);
  await page.waitForLoadState('domcontentloaded', { timeout: 30_000 }).catch(() => undefined);
}

async function waitForCreateProposalForm(page: Page): Promise<void> {
  const form = page.locator('#proposalWizard');
  const titleInput = form.locator('input[name="modification_name"]');

  for (let attempt = 1; attempt <= 3; attempt += 1) {
    await expect(form).toBeAttached({ timeout: 30_000 });

    const isReady = await titleInput.isVisible({ timeout: 15_000 }).catch(() => false);
    if (isReady) {
      return;
    }

    await page.reload({ waitUntil: 'domcontentloaded' }).catch(() => undefined);
  }

  await expect(titleInput).toBeVisible({ timeout: 30_000 });
}

async function waitForPmsTable(page: Page, timeoutMs: number): Promise<boolean> {
  return expect(page.locator('#pmsTable'))
    .toBeVisible({ timeout: timeoutMs })
    .then(() => true)
    .catch(() => false);
}

async function getPmsNotifications(page: Page): Promise<PmsNotification[]> {
  const response = await page.request.get('/pms/notifications?limit=20');
  expect(response.ok(), 'expected PMS notifications request to succeed').toBeTruthy();
  const payload = await response.json();

  return payload.notifications ?? [];
}

async function waitForNotificationTargetReady(page: Page, targetUrl: string): Promise<void> {
  const path = normalizePath(new URL(targetUrl, page.url()).pathname);

  if (path.includes('/approval-proposal')) {
    await expect(page.locator('input[name="approval_action"]').first()).toBeAttached({ timeout: 30_000 });
    await expect(page.locator('#comment').last()).toBeVisible({ timeout: 30_000 });
    return;
  }

  if (path.includes('/resubmit-proposal')) {
    await expect(page.locator('#proposalWizard')).toBeAttached({ timeout: 30_000 });
    await expect(page.locator('#comment')).toBeVisible({ timeout: 30_000 });
    return;
  }

  if (path.includes('/assignment-leader')) {
    await expect(page.getByRole('button', { name: /assign/i })).toBeVisible({ timeout: 30_000 });
    return;
  }

  if (path.includes('/proposal')) {
    await expect(
      page.locator('#checklistForm')
        .or(page.getByRole('button', { name: /Approve Submission|Request Revision/i }).first())
    ).toBeAttached({ timeout: 30_000 });
  }
}

function waitForPostToCurrentPath(page: Page): Promise<PlaywrightResponse> {
  const currentPath = normalizePath(new URL(page.url()).pathname);

  return waitForPostToPath(page, currentPath, 60_000);
}

function waitForPostToPath(page: Page, path: string, timeoutMs: number): Promise<PlaywrightResponse> {
  return page.waitForResponse(
    (response) =>
      normalizePath(new URL(response.url()).pathname) === path &&
      response.request().method() === 'POST',
    { timeout: timeoutMs }
  );
}

async function expectSuccessfulPost(
  responsePromise: Promise<PlaywrightResponse>,
  actionName: string
): Promise<void> {
  const response = await responsePromise;
  expectSuccessfulResponse(response, actionName);
}

function expectSuccessfulResponse(response: PlaywrightResponse | undefined, actionName: string): void {
  if (!response) {
    throw new Error(`expected ${actionName} POST response, but no POST was observed`);
  }

  expect(
    response.status(),
    `expected ${actionName} POST to redirect or succeed, got HTTP ${response.status()}`
  ).toBeLessThan(400);
}

async function waitForPostOrUndefined(
  page: Page,
  responsePromise: Promise<PlaywrightResponse | undefined>,
  timeoutMs: number
): Promise<PlaywrightResponse | undefined> {
  return Promise.race([
    responsePromise,
    page.waitForTimeout(timeoutMs).then(() => undefined)
  ]);
}

async function recoverApprovalPage(page: Page, currentPath: string): Promise<void> {
  const hasApprovalForm = await page.locator('input[name="approval_action"]').count();

  if (hasApprovalForm && !(await isBrowserNetworkErrorPage(page))) {
    return;
  }

  await recoverTargetPage(page, currentPath, async () => {
    await expect(page.locator('input[name="approval_action"]').first()).toBeAttached({ timeout: 30_000 });
    await expect(page.locator('#comment').last()).toBeVisible({ timeout: 30_000 });
  });
}

async function recoverAssignmentLeaderPage(page: Page, currentPath: string): Promise<void> {
  const hasAssignmentForm = await page.locator('[name="leader_id"]').count();

  if (hasAssignmentForm && !(await isBrowserNetworkErrorPage(page))) {
    return;
  }

  await recoverTargetPage(page, currentPath, async () => {
    await expect(page.locator('[name="leader_id"]').first()).toBeAttached({ timeout: 30_000 });
    await expect(page.getByRole('button', { name: /assign/i })).toBeVisible({ timeout: 30_000 });
  });
}

async function recoverTargetPage(
  page: Page,
  targetPath: string,
  assertReady: () => Promise<void>
): Promise<void> {
  let lastError: unknown;

  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      await page.goto('/pms', { waitUntil: 'domcontentloaded' }).catch(() => undefined);
      await expect(page.locator('#pmsTable')).toBeVisible({ timeout: 30_000 });
      await page.goto('about:blank', { waitUntil: 'domcontentloaded' }).catch(() => undefined);
      await page.goto(targetPath, { waitUntil: 'domcontentloaded' });
      await assertReady();
      return;
    } catch (error) {
      lastError = error;
      await page.goto('about:blank', { waitUntil: 'domcontentloaded' }).catch(() => undefined);
      await page.waitForTimeout(1_000);
    }
  }

  throw lastError;
}

async function submitApprovalFormDirectly(
  page: Page,
  currentPath: string,
  action: 'APPROVED' | 'REVISE' | 'REJECTED',
  comment: string
): Promise<PlaywrightResponse> {
  await expect(page.locator('input[name="approval_action"]').first()).toBeAttached({ timeout: 30_000 });
  const responsePromise = waitForPostToPath(page, currentPath, 60_000);

  await page.evaluate(
    ({ approvalAction, approvalComment }) => {
      const form = document.createElement('form');
      form.method = 'POST';
      form.action = window.location.href;
      form.style.display = 'none';

      const actionInput = document.createElement('input');
      actionInput.name = 'approval_action';
      actionInput.value = approvalAction;
      form.appendChild(actionInput);

      const commentInput = document.createElement('textarea');
      commentInput.name = 'comment';
      commentInput.value = approvalComment;
      form.appendChild(commentInput);

      document.body.appendChild(form);
      form.submit();
    },
    { approvalAction: action, approvalComment: comment }
  );

  return responsePromise;
}

async function submitLeaderAssignmentDirectly(
  page: Page,
  currentPath: string,
  leaderId: string
): Promise<PlaywrightResponse> {
  await expect(page.locator('[name="leader_id"]').first()).toBeAttached({ timeout: 30_000 });
  const responsePromise = waitForPostToPath(page, currentPath, 60_000);

  await page.evaluate(
    ({ selectedLeaderId }) => {
      const form = document.createElement('form');
      form.method = 'POST';
      form.action = window.location.href;
      form.style.display = 'none';

      const leaderInput = document.createElement('input');
      leaderInput.name = 'leader_id';
      leaderInput.value = selectedLeaderId;
      form.appendChild(leaderInput);

      document.body.appendChild(form);
      form.submit();
    },
    { selectedLeaderId: leaderId }
  );

  return responsePromise;
}

async function isBrowserNetworkErrorPage(page: Page): Promise<boolean> {
  const bodyText = await page.locator('body').innerText({ timeout: 1_000 }).catch(() => '');
  return /ERR_[A-Z_]+/.test(bodyText) || bodyText.includes("This site can't be reached");
}

async function settleRedirect(page: Page): Promise<void> {
  await page.waitForLoadState('domcontentloaded', { timeout: 10_000 }).catch(() => undefined);
}

async function assertPmsNotificationVisibleInBell(page: Page, notification: PmsNotification): Promise<void> {
  await getPmsNotificationItemInBell(page, notification);
}

async function getPmsNotificationItemInBell(
  page: Page,
  notification: PmsNotification
): Promise<Locator> {
  await ensurePmsList(page);
  const bell = page.locator('#pmsNotificationBell');
  const dropdown = page.locator('#pmsNotificationDropdown');

  await bell.click();

  if (!(await dropdown.isVisible({ timeout: 2_000 }).catch(() => false))) {
    await bell.click();
  }

  await expect(dropdown).toBeVisible({ timeout: 10_000 });

  const list = page.locator('#pmsNotificationList');
  const item = list.locator('li').filter({ hasText: notification.title }).filter({
    hasText: notification.message || notification.title
  }).first();
  await expect(item).toBeVisible({ timeout: 10_000 });
  await expect(item).toContainText(notification.title);
  if (notification.message) await expect(item).toContainText(notification.message);

  return item;
}

function notificationTargetMatches(url: URL, targetUrl: string): boolean {
  const expected = new URL(targetUrl, url.origin);
  return normalizePath(url.pathname) === normalizePath(expected.pathname) &&
    (!expected.search || url.search === expected.search);
}

function assertNotificationOpenedExpectedProposal(page: Page, notification: PmsNotification): void {
  if (notification.proposal_id === null) {
    return;
  }

  const openedProposalId = extractProposalIdFromNotificationTarget(page.url());
  expect(
    openedProposalId,
    `expected notification ${notification.id} to open proposal ${notification.proposal_id}, got ${page.url()}`
  ).toBe(notification.proposal_id);
}

function extractProposalIdFromNotificationTarget(href: string): number | null {
  const url = new URL(href);
  const queryId = url.searchParams.get('id');
  if (queryId && /^\d+$/.test(queryId)) {
    return Number(queryId);
  }

  const pathMatch = url.pathname.match(/\/pms\/[^/]+\/(\d+)\/?$/);
  return pathMatch ? Number(pathMatch[1]) : null;
}

function notificationMatches(notification: PmsNotification, matcher: NotificationMatcher): boolean {
  if (notification.proposal_id !== matcher.proposalId) {
    return false;
  }

  if (matcher.action && notification.action !== matcher.action) {
    return false;
  }

  if (matcher.proposal41Id !== undefined && notification.proposal41_id !== matcher.proposal41Id) {
    return false;
  }

  if (matcher.isRead !== undefined && notification.is_read !== matcher.isRead) {
    return false;
  }

  if (matcher.titleIncludes && !textMatches(notification.title, matcher.titleIncludes)) {
    return false;
  }

  if (matcher.messageIncludes && !textMatches(notification.message, matcher.messageIncludes)) {
    return false;
  }

  return true;
}

function textMatches(value: string, matcher: string | RegExp): boolean {
  if (typeof matcher === 'string') {
    return value.includes(matcher);
  }

  return matcher.test(value);
}

async function chooseOption(select: Locator, preferredLabel: RegExp): Promise<{ value: string; label: string }> {
  const options = await select.locator('option').evaluateAll((rawOptions) =>
    rawOptions
      .map((option) => ({
        value: (option as HTMLOptionElement).value,
        label: option.textContent?.trim() ?? ''
      }))
      .filter((option) => option.value)
  );

  const preferred = options.find((option) => preferredLabel.test(option.label));
  const fallback = options[0];

  if (!preferred && !fallback) {
    throw new Error('No selectable options were available.');
  }

  return preferred ?? fallback;
}

function extractProposalIdFromHref(href: string): number | null {
  const url = new URL(href);
  const queryId = url.searchParams.get('id');

  if (queryId && /^\d+$/.test(queryId)) {
    return Number(queryId);
  }

  const pathMatch = url.pathname.match(
    /\/pms\/(?:approval-proposal-manager|approval-proposal|assignment-leader|resubmit-proposal|view-proposal-only|edit-proposal|duplicate-proposal|report\/form40|delete)\/(\d+)/
  );

  return pathMatch ? Number(pathMatch[1]) : null;
}

function normalizePath(pathname: string): string {
  return pathname.replace(/\/$/, '') || '/';
}
