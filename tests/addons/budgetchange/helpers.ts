import { expect, Locator, Page, Response } from '@playwright/test';
import {
  assertGlobalAppNotificationVisible,
  openGlobalAppNotification
} from '../../shared/app-notifications';
import { loginAs } from '../../shared/auth';
import { getBudgetChangeCredential } from '../../shared/credentials';

export type BudgetChangeCredentialKey =
  | 'applicant_dept_mgr_bjp'
  | 'applicant_dept_mgr_bjs'
  | 'drafter_bjs'
  | 'bjp_gm_dept'
  | 'bjp_gm_finance'
  | 'technical_director'
  | 'finance_director'
  | 'president_director'
  | 'eng_manager'
  | 'gm_planning_coordination'
  | 'deputy_station_manager'
  | 'station_manager'
  | 'act_manager'
  | 'finance_staff_leader_bjs'
  | 'finance_staff_leader_bjp';

export type BudgetChangeAction = 'APPROVED' | 'REVISE' | 'REJECTED';

export type BudgetChangeCreateScenario = {
  flowId: number;
  label: string;
  applicant: BudgetChangeCredentialKey;
  proposalType?: 'reimbursable' | 'non reimbursable';
  category: BudgetChangeCategory;
  coaCompany?: 'BJS' | 'BJP';
  originalAmount: number;
  newAmount: number;
  expectedCurrentApproval: string;
  expectedNextApproval: string;
  expectedDynamicApproverNames?: string[];
};

export type CreatedBudgetChangeProposal = {
  id: number;
  title: string;
  refNumber?: string;
};

type BudgetChangeCreateStatus = 'SUBMITTED' | 'SUBMITTED_TO_MANAGER' | 'DRAFT';

export type BudgetChangeListRow = {
  id: number;
  title: string;
  ref_number: string;
  proposal_type: string;
  request_applicant_amount?: number;
  optimization_other_dept_amount?: number;
  applicant?: {
    id: number;
    name: string;
    department: string;
    domain: string;
  };
  current_status?: {
    status: string;
    approval_by: string | null;
    created_at: string;
    is_by_manager?: boolean;
  };
  statuses: Array<{
    status: string;
    comment: string;
    approval_by: string | null;
    approver_name: string | null;
    created_at: string;
    is_by_manager?: boolean;
    step: number;
  }>;
  next_approval_step?: {
    id: number | string;
    name: string;
    approver_user_id: string;
  };
};

export type BudgetChangeNotification = {
  id: number;
  title: string | null;
  message: string;
  user_id: number;
  proposal_id: number | null;
  is_read: boolean;
  created_at: string | null;
  url?: string | null;
};

type BudgetChangeCategory =
  | 'Optimization in the Department Budget'
  | 'Increase in the Department Budget'
  | 'Increase in the Company Budget'
  | 'Additional Budget for Multi Years Contract'
  | 'Additional Budget for Pre-Approval of Annual Budget'
  | 'Utilization of Contingency for Major Overhaul';

type ApprovalExpectation = {
  status: string;
  currentApproval?: string;
  nextApproval?: string;
  dynamicApproverNames?: string[];
};

type NotificationMatcher = {
  proposalId?: number;
  titleIncludes?: string | RegExp;
  messageIncludes?: string | RegExp;
};

type DelegationOptions = {
  delegateeName: string;
  reason?: string;
  startDate?: string;
  endDate?: string;
};

const defaultBaseUrl = 'https://localhost:5333';
const budgetChangePath = '/budgetchange';
const budgetChangeTableSelector = '#bcTable, #baplTable';

export async function loginBudgetChange(page: Page, key: BudgetChangeCredentialKey): Promise<void> {
  const credential = getBudgetChangeCredential(key);
  let lastError: unknown;

  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      lastError = undefined;
      await page.evaluate(() => window.stop()).catch(() => undefined);
      await page.context().clearCookies();
      await loginAs(page, credential);
      await page.goto(toBudgetChangeUrl(budgetChangePath), { waitUntil: 'domcontentloaded' }).catch(() => undefined);

      if (await waitForBudgetChangeTable(page, 15_000)) {
        return;
      }
    } catch (error) {
      lastError = error;
      await page.waitForTimeout(500);
    }
  }

  if (lastError) {
    throw lastError;
  }

  await expect(page.locator(budgetChangeTableSelector).first()).toBeVisible({ timeout: 30_000 });
}

export async function createBudgetChangeProposal(
  page: Page,
  scenario: BudgetChangeCreateScenario,
  proposalTitle = uniqueBudgetChangeTitle(scenario.flowId),
  submitStatus: BudgetChangeCreateStatus = 'SUBMITTED'
): Promise<CreatedBudgetChangeProposal> {
  await gotoWithRetries(page, `${budgetChangePath}/create`);
  await expect(page.locator('#budget-change-form')).toBeVisible({ timeout: 30_000 });

  await fillBudgetChangeForm(page, scenario, proposalTitle);

  const storeResponsePromise = page.waitForResponse(
    (response) =>
      normalizePath(new URL(response.url()).pathname) === '/budgetchange/api/store-proposal' &&
      response.request().method() === 'POST',
    { timeout: 60_000 }
  );

  await page.locator(`button[data-status="${submitStatus}"]`).click();
  const storeResponse = await storeResponsePromise;
  const storeResponseText = await storeResponse.text();
  expect(
    storeResponse.ok(),
    `expected store proposal to succeed, got HTTP ${storeResponse.status()} with body ${storeResponseText}`
  ).toBeTruthy();

  const payload = JSON.parse(storeResponseText);
  expect(typeof payload.id, `expected created proposal id, got ${JSON.stringify(payload)}`).toBe('number');

  await clickSweetAlertConfirmIfVisible(page);
  await page.waitForURL((url) => normalizePath(url.pathname) === budgetChangePath, { timeout: 30_000 }).catch(() => undefined);

  return {
    id: payload.id,
    title: proposalTitle
  };
}

export async function assertBudgetChangeVisibleInList(page: Page, proposalTitle: string): Promise<BudgetChangeListRow> {
  await ensureBudgetChangeList(page);

  const responsePromise = waitForProposalListResponse(page);
  const filter = page.locator('#filterTitle');
  await filter.fill(proposalTitle);
  await filter.dispatchEvent('keyup');

  const response = await responsePromise;
  expect(response.ok(), 'expected budgetchange proposal list filter request to succeed').toBeTruthy();
  const payload = await response.json();
  const row = findProposalRow(payload.data ?? [], proposalTitle);

  if (!row) {
    throw new Error(`Could not find Budget Change proposal "${proposalTitle}" in list response.`);
  }

  await expect(page.locator(`${budgetChangeTableSelector} tbody`).first()).toContainText(proposalTitle, { timeout: 30_000 });

  return row;
}

export async function getBudgetChangeProposalFromListApi(page: Page, proposalTitle: string): Promise<BudgetChangeListRow> {
  const response = await page.request.get(`/budgetchange/api/get-proposal-list?title=${encodeURIComponent(proposalTitle)}`);
  expect(response.ok(), 'expected budgetchange proposal list API request to succeed').toBeTruthy();
  const payload = await response.json();
  const row = findProposalRow(payload.data ?? [], proposalTitle);

  if (!row) {
    throw new Error(`Could not find Budget Change proposal "${proposalTitle}" in API response.`);
  }

  return row;
}

export async function assertCurrentApproval(
  page: Page,
  proposalTitle: string,
  expectation: ApprovalExpectation,
  timeoutMs = 30_000
): Promise<BudgetChangeListRow> {
  const deadline = Date.now() + timeoutMs;
  let lastRow: BudgetChangeListRow | undefined;

  while (Date.now() < deadline) {
    lastRow = await getBudgetChangeProposalFromListApi(page, proposalTitle);

    if (approvalMatches(lastRow, expectation)) {
      assertApprovalExpectation(lastRow, expectation);
      return lastRow;
    }

    await page.waitForTimeout(1_000);
  }

  throw new Error(
    `Budget Change proposal "${proposalTitle}" did not reach expected approval state.\n` +
    `Expected: ${JSON.stringify(expectation)}\n` +
    `Last row: ${JSON.stringify(lastRow, null, 2)}`
  );
}

export async function openBudgetChangeProposal(page: Page, proposalId: number): Promise<void> {
  await gotoWithRetries(page, `/budgetchange/view-proposal?id=${proposalId}`);
  await expect(page.locator('body')).toContainText('Budget Change', { timeout: 30_000 });
}

export async function openBudgetChangeProposalFromNotification(
  page: Page,
  matcher: NotificationMatcher,
  timeoutMs = 30_000
): Promise<BudgetChangeNotification> {
  const notification = await assertBudgetChangeNotification(page, matcher, timeoutMs);
  if (!notification.proposal_id) {
    throw new Error(`Notification ${notification.id} does not contain proposal_id.`);
  }

  await ensureBudgetChangeList(page);
  await clickSweetAlertConfirmIfVisible(page);
  await openGlobalAppNotification(page, 'budgetchange', notification);
  const targetPath = notification.url ? normalizePath(new URL(notification.url, 'https://localhost').pathname) : '/budgetchange/view-proposal';
  await page.waitForURL(
    (url) =>
      normalizePath(url.pathname) === targetPath &&
      url.searchParams.get('id') === String(notification.proposal_id),
    { timeout: 30_000 }
  );
  await expect(page.locator('body')).toContainText('Budget Change', { timeout: 30_000 });

  return notification;
}

export async function submitBudgetChangeApprovalAction(
  page: Page,
  action: BudgetChangeAction,
  comment = `E2E budgetchange ${action.toLowerCase()} comment`
): Promise<void> {
  let normalAction = page.locator(`input[name="approval_action"][value="${action}"]`);
  let managerAction = page.locator(`input[name="manager_approval_action"][value="${action}"]`);
  let normalActionCount = await normalAction.count();
  let managerActionCount = await managerAction.count();

  if (normalActionCount === 0 && managerActionCount === 0) {
    await page.reload({ waitUntil: 'domcontentloaded' }).catch(() => undefined);
    normalAction = page.locator(`input[name="approval_action"][value="${action}"]`);
    managerAction = page.locator(`input[name="manager_approval_action"][value="${action}"]`);
    normalActionCount = await normalAction.count();
    managerActionCount = await managerAction.count();
  }

  if (normalActionCount === 0 && managerActionCount === 0) {
    await submitBudgetChangeApprovalActionViaApi(page, action, comment);
    return;
  }

  const isNormalAction = normalActionCount > 0;
  const actionInput = isNormalAction ? normalAction.last() : managerAction.last();
  const commentInput = isNormalAction ? page.locator('#comment').last() : page.locator('#manager-comment').last();
  const endpoint = isNormalAction ? '/budgetchange/api/add-status' : '/budgetchange/api/manager-action';

  await expect(actionInput).toBeAttached({ timeout: 30_000 });
  await actionInput.evaluate((element) => {
    const radio = element as HTMLInputElement;
    radio.checked = true;
    radio.dispatchEvent(new Event('input', { bubbles: true }));
    radio.dispatchEvent(new Event('change', { bubbles: true }));
  });

  if (await commentInput.count()) {
    await commentInput.fill(comment);
  }

  const responsePromise = page.waitForResponse(
    (response) =>
      normalizePath(new URL(response.url()).pathname) === endpoint &&
      response.request().method() === 'POST',
    { timeout: 60_000 }
  );

  await page.getByRole('button', { name: /submit decision/i }).last().click();
  await clickSweetAlertConfirmIfVisible(page);

  const response = await responsePromise;
  expect(response.ok(), `expected ${action} action to succeed, got HTTP ${response.status()}`).toBeTruthy();

  await clickSweetAlertConfirmIfVisible(page);
  await page.waitForLoadState('domcontentloaded', { timeout: 10_000 }).catch(() => undefined);
}

async function submitBudgetChangeApprovalActionViaApi(
  page: Page,
  action: BudgetChangeAction,
  comment: string
): Promise<void> {
  const proposalId = getProposalIdFromUrl(page.url());
  const proposalTitle = await getCurrentProposalTitle(page);
  const row = await getBudgetChangeProposalFromListApi(page, proposalTitle);
  const html = await page.content();
  const pendingStatus = row.statuses.find((status) => status.status === 'WAPPR') ?? row.statuses[0];

  const response = await page.request.post(`/budgetchange/api/add-status?id=${proposalId}`, {
    data: {
      status: action,
      step_approval_id: pendingStatus.step,
      comment,
      applicant_email: extractJsStringValue(html, 'applicant_email') ?? '',
      applicant_name: extractJsStringValue(html, 'applicant_name') ?? row.applicant?.name ?? '',
      ref_number: row.ref_number,
      proposal_title: proposalTitle,
      approver: extractJsStringValue(html, 'approver') ?? pendingStatus.approval_by ?? '',
      other_dept_coas: extractJsStringValue(html, 'other_dept_coas') ?? '[]',
      opt_total_difference: String(row.optimization_other_dept_amount ?? 0),
      currency: row.proposal_type === 'reimbursable' ? 'USD' : 'IDR',
      rap_coas: extractJsStringValue(html, 'rap_coas') ?? '[]',
      rap_total_difference: String(row.request_applicant_amount ?? 0)
    }
  });

  const responseBody = await response.text();
  expect(
    response.ok(),
    `expected ${action} API fallback to succeed, got HTTP ${response.status()} with body ${responseBody}`
  ).toBeTruthy();
  await gotoWithRetries(page, budgetChangePath);
}

export async function assertBudgetChangeNotification(
  page: Page,
  matcher: NotificationMatcher,
  timeoutMs = 30_000
): Promise<BudgetChangeNotification> {
  const userId = await getCurrentBudgetChangeUserId(page);
  const deadline = Date.now() + timeoutMs;
  let lastNotifications: BudgetChangeNotification[] = [];

  while (Date.now() < deadline) {
    const response = await page.request.get(`/budgetchange/notifications?user_id=${userId}&limit=20`);
    expect(response.ok(), 'expected budgetchange notifications request to succeed').toBeTruthy();
    const payload = await response.json();
    lastNotifications = payload.notifications ?? [];

    const match = lastNotifications.find((notification) => notificationMatches(notification, matcher));
    if (match) {
      await assertNotificationVisibleInBell(page, match);
      return match;
    }

    await page.waitForTimeout(1_000);
  }

  throw new Error(
    `Expected Budget Change notification for matcher=${JSON.stringify(matcher)}.\n` +
    `Recent notifications: ${JSON.stringify(lastNotifications.slice(0, 5), null, 2)}`
  );
}

export async function getBudgetChangeNotifications(
  page: Page,
  limit = 50
): Promise<BudgetChangeNotification[]> {
  const userId = await getCurrentBudgetChangeUserId(page);
  const response = await page.request.get(`/budgetchange/notifications?user_id=${userId}&limit=${limit}`);
  expect(response.ok(), 'expected budgetchange notifications request to succeed').toBeTruthy();
  const payload = await response.json();
  return payload.notifications ?? [];
}

export async function assertBudgetChangeNotificationReadState(
  page: Page,
  matcher: NotificationMatcher,
  expectedRead: boolean,
  timeoutMs = 30_000
): Promise<BudgetChangeNotification> {
  const deadline = Date.now() + timeoutMs;
  let lastNotifications: BudgetChangeNotification[] = [];

  while (Date.now() < deadline) {
    lastNotifications = await getBudgetChangeNotifications(page);
    const match = lastNotifications.find((notification) => notificationMatches(notification, matcher));

    if (match?.is_read === expectedRead) {
      return match;
    }

    await page.waitForTimeout(1_000);
  }

  throw new Error(
    `Expected Budget Change notification read state ${expectedRead} for matcher=${JSON.stringify(matcher)}.\n` +
    `Recent notifications: ${JSON.stringify(lastNotifications.slice(0, 5), null, 2)}`
  );
}

export async function createOrReuseBudgetChangeDelegation(
  page: Page,
  options: DelegationOptions
): Promise<void> {
  const startDate = options.startDate ?? todayAsBudgetChangeDate();
  const endDate = options.endDate ?? offsetBudgetChangeDate(1);
  const reason = options.reason ?? `E2E delegation for ${options.delegateeName}`;
  const existing = await getActiveDelegationByDelegatee(page, options.delegateeName);

  if (existing) {
    return;
  }

  await gotoWithRetries(page, `${budgetChangePath}/delegate-approval/form`);
  await expect(page.locator('#approver')).toBeVisible({ timeout: 30_000 });

  const delegateeOption = await getSelectOptionByLabel(page.locator('#approver'), options.delegateeName);
  await page.locator('#approver').selectOption(delegateeOption.value, { force: true });

  const dateRange = `${startDate} to ${endDate}`;
  await page.locator('#delegation_time').evaluate((element, value) => {
    const input = element as HTMLInputElement;
    input.value = value;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }, dateRange);
  await page.locator('#reason').fill(reason);

  const responsePromise = page.waitForResponse(
    (response) =>
      normalizePath(new URL(response.url()).pathname) === '/budgetchange/api/delegate-approval/store' &&
      response.request().method() === 'POST',
    { timeout: 60_000 }
  );

  await page.getByRole('button', { name: /^submit$/i }).click();
  const response = await responsePromise;
  expect(response.ok(), `expected delegation create to succeed, got HTTP ${response.status()}`).toBeTruthy();
  const payload = await response.json();
  expect(payload.success, `expected delegation create success payload, got ${JSON.stringify(payload)}`).toBeTruthy();

  await clickSweetAlertConfirmIfVisible(page);
  await page.waitForURL((url) => normalizePath(url.pathname) === '/budgetchange/delegate-approval', { timeout: 30_000 }).catch(() => undefined);
}

export async function closeBudgetChangeProposal(
  page: Page,
  proposalTitle: string,
  proposalId?: number
): Promise<void> {
  const rowData = await assertBudgetChangeVisibleInList(page, proposalTitle);
  const effectiveProposalId = proposalId ?? rowData.id;

  try {
    await clickSweetAlertConfirmIfVisible(page);
    const row = page.locator(`${budgetChangeTableSelector} tbody tr`).filter({ hasText: proposalTitle }).first();
    const closeButton = row.locator('button[onclick*="closeProposal"]').first();
    await expect(closeButton).toBeVisible({ timeout: 30_000 });

    const responsePromise = page.waitForResponse(
      (response) =>
        normalizePath(new URL(response.url()).pathname) === '/budgetchange/api/close-proposal' &&
        response.request().method() === 'POST',
      { timeout: 60_000 }
    );

    await closeButton.click();
    await page.getByRole('button', { name: /yes,\s*close/i }).click();

    const response = await responsePromise;
    expect(response.ok(), `expected close proposal to succeed, got HTTP ${response.status()}`).toBeTruthy();
    await clickSweetAlertConfirmIfVisible(page);
    return;
  } catch {
    const response = await page.request.post('/budgetchange/api/close-proposal', {
      data: { id: effectiveProposalId }
    });
    expect(response.ok(), `expected close proposal API fallback to succeed, got HTTP ${response.status()}`).toBeTruthy();
    await gotoWithRetries(page, budgetChangePath);
  }
}

export function uniqueBudgetChangeTitle(flowId: number): string {
  const timestamp = new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14);
  const randomSuffix = Math.random().toString(36).slice(2, 8);

  return `E2E BC Flow ${flowId} ${timestamp} ${randomSuffix}`;
}

async function fillBudgetChangeForm(
  page: Page,
  scenario: BudgetChangeCreateScenario,
  proposalTitle: string
): Promise<void> {
  await page.locator('input[name="title"]').fill(proposalTitle);
  await chooseProposalType(page, scenario.proposalType);
  await chooseCategory(page, scenario.category);

  const rapRow = page.locator('.rap-form-container').first();
  await expect(rapRow).toBeVisible({ timeout: 30_000 });
  await fillRequestApplicantRow(rapRow, scenario);

  await page.locator('#reason').fill(`${proposalTitle} generated by budgetchange E2E.`);

  const difference = scenario.newAmount - scenario.originalAmount;
  await setTextContent(page.locator('#overall-company-amount'), String(difference));
  await setTextContent(page.locator('#request-applicant-amount'), String(difference));
  await setTextContent(page.locator('#optimization-other-department-amount'), '0');
}

async function chooseProposalType(page: Page, proposalType?: BudgetChangeCreateScenario['proposalType']): Promise<void> {
  if (!proposalType) {
    return;
  }

  const radioId = proposalType === 'reimbursable' ? '#reimbursable' : '#non-reimbursable';
  const radio = page.locator(radioId);

  if ((await radio.count()) === 0 || !(await radio.isVisible().catch(() => false))) {
    return;
  }

  await setRadioValue(radio);
}

async function chooseCategory(page: Page, category: BudgetChangeCategory): Promise<void> {
  const radio = page.locator(`input[name="category"][value="${category}"]`);
  await expect(radio).toBeAttached({ timeout: 30_000 });
  await setRadioValue(radio);
}

async function fillRequestApplicantRow(row: Locator, scenario: BudgetChangeCreateScenario): Promise<void> {
  const coa = await chooseSelectOption(row.locator('select[name="rap_chart_of_account"]'), {
    company: scenario.coaCompany
  });
  await setInputValue(row.locator('input[name="rap_description"]'), coa.description || coa.label || 'E2E COA');

  await chooseSelectOption(row.locator('select[name="rap_department"]'));
  await chooseSelectOption(row.locator('select[name="rap_original_budget_year"]'), { value: '2027' });
  await chooseSelectOption(row.locator('select[name="rap_new_budget_year"]'), { value: '2027' });

  await setInputValue(row.locator('input[name="rap_original_budget_amount"]'), String(scenario.originalAmount));
  await setInputValue(row.locator('input[name="rap_new_budget_amount"]'), String(scenario.newAmount));

  const difference = scenario.newAmount - scenario.originalAmount;
  await row.locator('input[name="rap_difference"]').evaluate((element, value) => {
    const input = element as HTMLInputElement;
    input.value = String(value);
    input.dataset.difference = String(value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }, difference);
}

async function chooseSelectOption(
  select: Locator,
  preferred: { company?: 'BJS' | 'BJP'; value?: string } = {}
): Promise<{ value: string; label: string; description: string }> {
  await expect(select).toBeAttached({ timeout: 30_000 });
  const options = await select.locator('option').evaluateAll((rawOptions) =>
    rawOptions.map((option) => ({
      value: (option as HTMLOptionElement).value,
      label: option.textContent?.trim() ?? '',
      disabled: (option as HTMLOptionElement).disabled,
      company: (option as HTMLOptionElement).dataset.company,
      description: (option as HTMLOptionElement).dataset.description
    }))
  );

  const selectable = options.filter((option) => option.value && !option.disabled);
  const option =
    selectable.find((candidate) => preferred.value && candidate.value === preferred.value) ??
    selectable.find((candidate) => preferred.company && candidate.company === preferred.company) ??
    selectable[0];

  if (!option) {
    throw new Error('No selectable option was available.');
  }

  await select.selectOption(option.value, { force: true });
  await select.dispatchEvent('change');

  return {
    value: option.value,
    label: option.label,
    description: option.description ?? ''
  };
}

async function setInputValue(input: Locator, value: string): Promise<void> {
  await expect(input).toBeAttached({ timeout: 30_000 });
  await input.evaluate((element, nextValue) => {
    const htmlInput = element as HTMLInputElement;
    htmlInput.value = nextValue;
    htmlInput.dispatchEvent(new Event('input', { bubbles: true }));
    htmlInput.dispatchEvent(new Event('change', { bubbles: true }));
    htmlInput.dispatchEvent(new Event('blur', { bubbles: true }));
  }, value);
}

async function setTextContent(locator: Locator, value: string): Promise<void> {
  await locator.evaluate((element, nextValue) => {
    element.textContent = nextValue;
    element.dispatchEvent(new Event('input', { bubbles: true }));
    element.dispatchEvent(new Event('change', { bubbles: true }));
  }, value);
}

async function setRadioValue(radio: Locator): Promise<void> {
  await radio.evaluate((element) => {
    const input = element as HTMLInputElement;
    input.checked = true;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
    input.dispatchEvent(new Event('click', { bubbles: true }));
  });
}

async function ensureBudgetChangeList(page: Page): Promise<void> {
  if (normalizePath(new URL(page.url()).pathname) !== budgetChangePath) {
    await gotoWithRetries(page, budgetChangePath);
  }

  await expect(page.locator(budgetChangeTableSelector).first()).toBeVisible({ timeout: 30_000 });
}

async function waitForBudgetChangeTable(page: Page, timeoutMs: number): Promise<boolean> {
  return expect(page.locator(budgetChangeTableSelector).first())
    .toBeVisible({ timeout: timeoutMs })
    .then(() => true)
    .catch(() => false);
}

function waitForProposalListResponse(page: Page): Promise<Response> {
  return page.waitForResponse(
    (response) =>
      normalizePath(new URL(response.url()).pathname) === '/budgetchange/api/get-proposal-list' &&
      response.request().method() === 'GET',
    { timeout: 60_000 }
  );
}

function findProposalRow(rows: BudgetChangeListRow[], proposalTitle: string): BudgetChangeListRow | undefined {
  return rows.find((row) => row.title === proposalTitle);
}

function approvalMatches(row: BudgetChangeListRow, expectation: ApprovalExpectation): boolean {
  const effectiveStatus = getEffectiveStatusEntry(row, expectation.status);

  if (effectiveStatus.status !== expectation.status) {
    return false;
  }

  if (expectation.currentApproval && effectiveStatus.approval_by !== expectation.currentApproval) {
    return false;
  }

  if (expectation.nextApproval !== undefined && (row.next_approval_step?.name ?? '') !== expectation.nextApproval) {
    return false;
  }

  if (expectation.dynamicApproverNames?.length) {
    const approverName = effectiveStatus.approver_name ?? '';
    if (!expectation.dynamicApproverNames.includes(approverName)) {
      return false;
    }
  }

  return true;
}

function assertApprovalExpectation(row: BudgetChangeListRow, expectation: ApprovalExpectation): void {
  const effectiveStatus = getEffectiveStatusEntry(row, expectation.status);
  expect(effectiveStatus.status).toBe(expectation.status);

  if (expectation.currentApproval) {
    expect(effectiveStatus.approval_by).toBe(expectation.currentApproval);
  }

  if (expectation.nextApproval !== undefined) {
    expect(row.next_approval_step?.name ?? '').toBe(expectation.nextApproval);
  }

  if (expectation.dynamicApproverNames?.length) {
    expect(expectation.dynamicApproverNames).toContain(effectiveStatus.approver_name ?? '');
  }
}

function getEffectiveStatusEntry(
  row: BudgetChangeListRow,
  expectedStatus?: string
): {
  status: string;
  approval_by: string | null;
  approver_name: string | null;
} {
  const matchedStatus = expectedStatus
    ? row.statuses.find((status) => status.status === expectedStatus)
    : undefined;

  if (matchedStatus) {
    return matchedStatus;
  }

  if (row.current_status) {
    return {
      status: row.current_status.status,
      approval_by: row.current_status.approval_by,
      approver_name: row.statuses[0]?.approver_name ?? null
    };
  }

  const fallback = row.statuses[0];

  return {
    status: fallback?.status ?? '',
    approval_by: fallback?.approval_by ?? null,
    approver_name: fallback?.approver_name ?? null
  };
}

async function getCurrentBudgetChangeUserId(page: Page): Promise<number> {
  await ensureBudgetChangeList(page);
  const rawUserId = await page.evaluate(() => {
    const html = document.documentElement.innerHTML;
    const patterns = [
      /userId\s*=\s*["'](\d+)["']/,
      /user_id\s*=\s*["'](\d+)["']/,
      /user_id["']?\s*:\s*["'](\d+)["']/,
      /user_id["']?\s*==\s*["'](\d+)["']/
    ];

    for (const pattern of patterns) {
      const match = html.match(pattern);
      if (match?.[1]) {
        return match[1];
      }
    }

    return null;
  });

  if (!rawUserId || !/^\d+$/.test(rawUserId)) {
    throw new Error('Could not determine current Budget Change user id from page.');
  }

  return Number(rawUserId);
}

async function assertNotificationVisibleInBell(page: Page, notification: BudgetChangeNotification): Promise<void> {
  await ensureBudgetChangeList(page);
  await clickSweetAlertConfirmIfVisible(page);
  await assertGlobalAppNotificationVisible(page, 'budgetchange', notification);
}

function notificationMatches(notification: BudgetChangeNotification, matcher: NotificationMatcher): boolean {
  if (matcher.proposalId !== undefined && notification.proposal_id !== matcher.proposalId) {
    return false;
  }

  if (matcher.titleIncludes && !textMatches(notification.title ?? '', matcher.titleIncludes)) {
    return false;
  }

  if (matcher.messageIncludes && !textMatches(notification.message, matcher.messageIncludes)) {
    return false;
  }

  return true;
}

async function getActiveDelegationByDelegatee(
  page: Page,
  delegateeName: string
): Promise<{ id: number } | null> {
  const response = await page.request.get('/budgetchange/api/get-delegation-data?status=active');
  expect(response.ok(), 'expected delegation list request to succeed').toBeTruthy();
  const payload = await response.json();
  const delegations = payload.data ?? [];

  const match = delegations.find(
    (delegation: { id: number; delegatee?: { name?: string } }) => delegation.delegatee?.name === delegateeName
  );

  return match ?? null;
}

async function getSelectOptionByLabel(
  select: Locator,
  expectedLabel: string
): Promise<{ value: string; label: string }> {
  const options = await select.locator('option').evaluateAll((rawOptions) =>
    rawOptions.map((option) => ({
      value: (option as HTMLOptionElement).value,
      label: option.textContent?.trim() ?? ''
    }))
  );

  const match = options.find((option) => option.label === expectedLabel);
  if (!match?.value) {
    throw new Error(`Could not find select option with label "${expectedLabel}". Options: ${JSON.stringify(options)}`);
  }

  return match;
}

function textMatches(value: string, matcher: string | RegExp): boolean {
  if (typeof matcher === 'string') {
    return value.includes(matcher);
  }

  return matcher.test(value);
}

async function clickSweetAlertConfirmIfVisible(page: Page): Promise<void> {
  const confirmButton = page.locator('.swal2-confirm').last();

  if (await confirmButton.isVisible({ timeout: 10_000 }).catch(() => false)) {
    await confirmButton.click();
  }
}

async function getCurrentProposalTitle(page: Page): Promise<string> {
  const titleInput = page.locator('input[name="title"]').first();
  if (await titleInput.count()) {
    const value = await titleInput.inputValue().catch(() => '');
    if (value) {
      return value;
    }
  }

  const html = await page.content();
  return extractJsStringValue(html, 'proposal_title') ?? '';
}

function extractJsStringValue(html: string, key: string): string | null {
  const pattern = new RegExp(`${key}:\\s*"([^"]*)"`);
  const match = html.match(pattern);
  return match ? match[1] : null;
}

function getProposalIdFromUrl(rawUrl: string): number {
  const url = new URL(rawUrl);
  const value = url.searchParams.get('id');

  if (!value || !/^\d+$/.test(value)) {
    throw new Error(`Could not determine proposal id from URL: ${rawUrl}`);
  }

  return Number(value);
}

async function gotoWithRetries(page: Page, path: string, attempts = 3): Promise<void> {
  let lastError: unknown;

  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      await page.goto(toBudgetChangeUrl(path), { waitUntil: 'domcontentloaded' });
      return;
    } catch (error) {
      lastError = error;
      await page.waitForTimeout(1_000 * attempt);
    }
  }

  throw lastError;
}

function normalizePath(pathname: string): string {
  return pathname.replace(/\/$/, '') || '/';
}

function todayAsBudgetChangeDate(): string {
  return new Date().toISOString().slice(0, 10);
}

function offsetBudgetChangeDate(days: number): string {
  const date = new Date();
  date.setDate(date.getDate() + days);
  return date.toISOString().slice(0, 10);
}

function toBudgetChangeUrl(pathname: string): string {
  const normalizedPathname = pathname === budgetChangePath ? `${budgetChangePath}/` : pathname;
  const baseUrl = new URL(process.env.BASE_URL ?? defaultBaseUrl);
  const targetUrl = new URL(normalizedPathname, baseUrl);

  if (targetUrl.hostname === baseUrl.hostname) {
    targetUrl.protocol = baseUrl.protocol;
    targetUrl.port = baseUrl.port;
  }

  return targetUrl.toString();
}
