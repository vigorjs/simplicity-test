import { expect, Locator, Page, Response } from '@playwright/test';
import {
  assertGlobalAppNotificationVisible,
  openGlobalAppNotification
} from './notifications';
import { switchBudgetChangeActor } from './fixtures';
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
  | 'deputy_station_manager_2'
  | 'applicant_dept_mgr_bjs_dsm2'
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
  expectedNextApproval?: string;
  expectedDynamicApproverNames?: string[];
  expectedBodWarning?: boolean;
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
  overall_amount?: number;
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
    is_delegated?: boolean;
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
  action?: string;
  is_need_action?: boolean;
};

type BudgetChangeCategory =
  | 'Optimization in the Department Budget'
  | 'Increase in the Department Budget'
  | 'Increase or Decrease in the Company Budget'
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
  delegateeId?: number;
  reason?: string;
  startDate?: string;
  endDate?: string;
};

const defaultBaseUrl = 'https://localhost:5333';
const budgetChangePath = '/budgetchange';
const budgetChangeTableSelector = '#bcTable, #baplTable';

export async function loginBudgetChange(page: Page, key: BudgetChangeCredentialKey): Promise<void> {
  const restored = await switchBudgetChangeActor(page, key);
  const credential = getBudgetChangeCredential(key);
  const authenticated = restored && (await page.request.get('/session-mgmt/check', {
    timeout: 15_000, maxRetries: 2
  })).status() === 200;
  if (!authenticated) await loginAs(page, credential, '/budgetchange/', { loginWaitUntil: 'domcontentloaded' });
  await gotoWithRetries(page, budgetChangePath);
  await expect(page, `Actor ${key} (${credential.username}) must have access to Budget Change`).toHaveURL(/\/budgetchange\/?(?:\?.*)?$/);
  await expect(page.locator(budgetChangeTableSelector).first()).toBeVisible({timeout:30_000});
  await expect(page.locator('#bcTable')).toHaveAttribute('data-budgetchange-username', credential.username);
  const scripts = (await page.locator('script').allTextContents()).join('\n');
  const renderedRoles = scripts.match(/let roles = "([^"]*)"/);
  expect(renderedRoles, `Budget Change roles must be rendered for actor ${key}`).toBeTruthy();
  const roles = (renderedRoles?.[1] ?? '').replace(/&amp;/g,'&').split(',').map(role=>role.trim());
  const expectedRoles: Record<BudgetChangeCredentialKey, string[]> = {
    applicant_dept_mgr_bjp:['APPLICANT'], applicant_dept_mgr_bjs:['APPLICANT'],
    applicant_dept_mgr_bjs_dsm2:['APPLICANT'], drafter_bjs:['STAFF'],
    bjp_gm_dept:['GM of HRGA & CSR','GM Biz Dev. & Logistics','GM of F&A'],
    bjp_gm_finance:['GM of F&A'], technical_director:['Technical Director'],
    finance_director:['Finance Director'], president_director:['President Director'],
    eng_manager:['Engineering Manager'], gm_planning_coordination:['GM of Planning & Coordination'],
    deputy_station_manager:['Deputy Station Manager'], deputy_station_manager_2:['Deputy Station Manager 2'],
    station_manager:['Station Manager'], act_manager:['ACT Manager'],
    finance_staff_leader_bjs:['Finance'], finance_staff_leader_bjp:['Finance']
  };
  expect(roles.some(role=>expectedRoles[key].includes(role)), `Actor ${key} requires one of ${expectedRoles[key].join(', ')}; actual roles: ${roles.join(', ')}`).toBeTruthy();
  if (key==='deputy_station_manager' || key==='deputy_station_manager_2') {
    const other = key==='deputy_station_manager' ? 'Deputy Station Manager 2' : 'Deputy Station Manager';
    expect(roles, 'DSM test accounts must not carry the opposite DSM role').not.toContain(other);
  }
}

export async function createBudgetChangeProposal(
  page: Page,
  scenario: BudgetChangeCreateScenario,
  proposalTitle = uniqueBudgetChangeTitle(scenario.flowId),
  submitStatus: BudgetChangeCreateStatus = 'SUBMITTED'
): Promise<CreatedBudgetChangeProposal> {
  await gotoWithRetries(page, `${budgetChangePath}/create`);
  await expect(page.locator('#budget-change-form')).toBeVisible({ timeout: 30_000 });
  await expect(page.locator('#budget-change-form')).toHaveAttribute('data-ready', 'true');

  await fillBudgetChangeForm(page, scenario, proposalTitle);

  const storeResponsePromise = page.waitForResponse(
    (response) =>
      normalizePath(new URL(response.url()).pathname) === '/budgetchange/api/store-proposal' &&
      response.request().method() === 'POST',
    { timeout: 60_000 }
  );

  const [storeResponse] = await Promise.all([
    storeResponsePromise,
    page.locator(`button[data-status="${submitStatus}"]`).click()
  ]);
  const storeResponseText = await storeResponse.text();
  expect(
    storeResponse.ok(),
    `expected store proposal to succeed, got HTTP ${storeResponse.status()} with body ${storeResponseText}`
  ).toBeTruthy();

  const payload = JSON.parse(storeResponseText);
  expect(typeof payload.id, `expected created proposal id, got ${JSON.stringify(payload)}`).toBe('number');

  await clickSweetAlertConfirmIfVisible(page);
  await page.waitForURL((url) => normalizePath(url.pathname) === budgetChangePath, { timeout: 30_000, waitUntil: 'domcontentloaded' });

  return {
    id: payload.id,
    title: proposalTitle
  };
}

export async function assertBudgetChangeVisibleInList(page: Page, proposalTitle: string): Promise<BudgetChangeListRow> {
  await ensureBudgetChangeList(page);
  await clickSweetAlertConfirmIfVisible(page, 500);

  const responsePromise = waitForProposalListResponse(page, proposalTitle);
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

  await clickSweetAlertConfirmIfVisible(page, 500);
  const tableBody = page.locator(`${budgetChangeTableSelector} tbody`).first();
  if (!(await tableBody.getByText(proposalTitle).first().isVisible().catch(() => false))) {
    const refreshButton = page.getByRole('button', { name: /refresh/i });
    if (await refreshButton.isVisible().catch(() => false)) {
      const retryPromise = waitForProposalListResponse(page, proposalTitle);
      await refreshButton.click();
      const retryResponse = await retryPromise;
      expect(retryResponse.ok(), 'expected budgetchange proposal list refresh request to succeed').toBeTruthy();
      await clickSweetAlertConfirmIfVisible(page, 500);
    }
  }

  await expect(tableBody).toContainText(proposalTitle, { timeout: 30_000 });
  await expect(page.locator('.swal2-container')).toBeHidden({ timeout: 5_000 }).catch(async () => {
    await clickSweetAlertConfirmIfVisible(page, 1_000);
  });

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
  await expect(page).toHaveURL(
    (url) =>
      normalizePath(url.pathname) === targetPath &&
      url.searchParams.get('id') === String(notification.proposal_id),
    { timeout: 30_000 }
  );
  await expect(page.locator('body')).toContainText('Budget Change', { timeout: 30_000 });
  if (targetPath === '/budgetchange/view-proposal') {
    await expect(page.locator('html')).toHaveAttribute('data-budgetchange-view-ready', 'true');
  } else if (targetPath === '/budgetchange/edit') {
    await expect(page.locator('#budget-change-form')).toHaveAttribute('data-ready', 'true');
  }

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
    throw new Error(`Missing visible approval controls for ${action}: ${page.url()}`);
  }

  const isNormalAction = normalActionCount > 0;
  const actionInput = isNormalAction ? normalAction.last() : managerAction.last();
  const commentInput = isNormalAction ? page.locator('#comment').last() : page.locator('#manager-comment').last();
  const endpoint = isNormalAction ? '/budgetchange/api/add-status' : '/budgetchange/api/manager-action';

  await expect(actionInput).toBeAttached({ timeout: 30_000 });
  const radioId = await actionInput.getAttribute('id');
  if (radioId) await page.locator(`label[for="${radioId}"]`).last().click();
  else await actionInput.check();

  if (await commentInput.count()) {
    await commentInput.fill(comment);
  }

  const responsePromise = page.waitForResponse(
    (response) =>
      normalizePath(new URL(response.url()).pathname) === endpoint &&
      response.request().method() === 'POST',
    { timeout: 60_000 }
  );

  const [response] = await Promise.all([
    responsePromise,
    (async () => {
      await page.getByRole('button', { name: /submit decision/i }).last().click();
      await clickSweetAlertConfirmIfVisible(page);
    })()
  ]);
  expect(response.ok(), `expected ${action} action to succeed, got HTTP ${response.status()}`).toBeTruthy();

  await clickSweetAlertConfirmIfVisible(page);
  await page.waitForLoadState('domcontentloaded', { timeout: 10_000 }).catch(() => undefined);
}

export async function assertBudgetChangeNotification(
  page: Page,
  matcher: NotificationMatcher,
  timeoutMs = 30_000
): Promise<BudgetChangeNotification> {
  const deadline = Date.now() + timeoutMs;
  let lastNotifications: BudgetChangeNotification[] = [];

  while (Date.now() < deadline) {
    lastNotifications = await getBudgetChangeNotifications(page);

    const match = lastNotifications.filter((notification) => notificationMatches(notification, matcher)).sort((a,b)=>b.id-a.id)[0];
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
  const all: BudgetChangeNotification[] = [];
  for (let pageNumber = 1; ; pageNumber++) {
    const response = await page.request.get(`/budgetchange/notifications?user_id=${userId}&page=${pageNumber}&per_page=100`);
    expect(response.ok()).toBeTruthy();
    const payload = await response.json();
    all.push(...(payload.notifications ?? []));
    if (!payload.pagination?.has_next) return all;
  }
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
    const match = lastNotifications.filter((notification) => notificationMatches(notification, matcher)).sort((a,b)=>b.id-a.id)[0];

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

export async function createBudgetChangeDelegation(
  page: Page,
  options: DelegationOptions
): Promise<number> {
  const startDate = options.startDate ?? todayAsBudgetChangeDate();
  const endDate = options.endDate ?? offsetBudgetChangeDate(1);
  const reason = options.reason ?? `E2E delegation for ${options.delegateeName}`;
  const existingResponse = await page.request.get('/budgetchange/api/get-delegation-data?status=active');
  expect(existingResponse.ok()).toBeTruthy();
  const existingPayload = await existingResponse.json();
  const existing = (existingPayload.data ?? []).length > 0;

  if (existing) {
    throw new Error('An existing active delegation conflicts with this test. Use isolated test accounts.');
  }

  await gotoWithRetries(page, `${budgetChangePath}/delegate-approval/form`);
  await expect(page.locator('#approver')).toBeVisible({ timeout: 30_000 });

  const delegateeOption = options.delegateeId ? {value:String(options.delegateeId)} : await getSelectOptionByLabel(page.locator('#approver'), options.delegateeName);
  await page.locator('#approver').selectOption(delegateeOption.value);

  await page.locator('#delegation_time').click();
  for (const date of [startDate, endDate]) {
    const label = new Date(`${date}T12:00:00`).toLocaleDateString('en-US', {month:'long',day:'numeric',year:'numeric'});
    await page.locator('.flatpickr-calendar.open').locator(`.flatpickr-day[aria-label="${label}"]:not(.flatpickr-disabled)`).first().click();
  }
  await page.locator('#reason').fill(reason);

  try {
    const responsePromise = page.waitForResponse(
      (response) =>
        normalizePath(new URL(response.url()).pathname) === '/budgetchange/api/delegate-approval/store' &&
        response.request().method() === 'POST',
      { timeout: 60_000 }
    );

    const [response] = await Promise.all([responsePromise, page.getByRole('button', { name: /^submit$/i }).click()]);
    expect(response.ok(), `expected delegation create to succeed, got HTTP ${response.status()}`).toBeTruthy();
    const payload = await response.json();
    expect(payload.success, `expected delegation create success payload, got ${JSON.stringify(payload)}`).toBeTruthy();

    await clickSweetAlertConfirmIfVisible(page);
    await page.waitForURL((url) => normalizePath(url.pathname) === '/budgetchange/delegate-approval', { timeout: 30_000, waitUntil: 'domcontentloaded' });
    expect(typeof payload.data?.id, 'Delegation create returns its owned ID').toBe('number');
    return payload.data.id;
  } catch (error) {
    // A request can fail after the server committed the assignment. Clean up
    // only the uniquely tagged record belonging to this test and delegatee.
    try {
      const result = await page.request.get('/budgetchange/api/get-delegation-data?status=active', { timeout: 10_000 });
      expect(result.ok()).toBeTruthy();
      const payload = await result.json();
      for (const item of payload.data ?? []) {
        if (item.reason === reason && String(item.delegatee_user_id) === delegateeOption.value) {
          await expireBudgetChangeDelegation(page, item.id);
        }
      }
    } catch (cleanupError) {
      throw new AggregateError([error, cleanupError], 'Delegation creation and owned-record cleanup failed');
    }
    throw error;
  }
}

export async function expireBudgetChangeDelegation(page: Page, id: number): Promise<void> {
  const response = await page.request.put(`/budgetchange/api/delegate-approval/update/${id}`, {
    data: { start_date: '2000-01-01', end_date: '2000-01-02' }, timeout: 10_000
  });
  expect(response.ok(), 'Expire only the delegation owned by this test').toBeTruthy();
}

export async function closeBudgetChangeProposal(
  page: Page,
  proposalTitle: string,
  proposalId?: number
): Promise<void> {
  const closeButton = page.getByRole('button', { name: 'Close Proposal', exact: true });
  await expect(closeButton).toBeVisible();
  const responsePromise = page.waitForResponse(r => new URL(r.url()).pathname === '/budgetchange/api/close-proposal' && r.request().method() === 'POST');
  await closeButton.click();
  await page.getByRole('button', { name: /yes,\s*close/i }).click();
  const response = await responsePromise;
  expect(response.ok(), await response.text()).toBeTruthy();
  await clickSweetAlertConfirmIfVisible(page);
}

export function uniqueBudgetChangeTitle(flowId: number): string {
  const timestamp = new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14);
  const randomSuffix = Math.random().toString(36).slice(2, 8);

  return `E2E BC Flow ${flowId} ${timestamp} ${randomSuffix}`;
}

export async function fillBudgetChangeForm(
  page: Page,
  scenario: BudgetChangeCreateScenario,
  proposalTitle: string
): Promise<void> {
  await expect(page.locator('#budget-change-form')).toHaveAttribute('data-ready', 'true');
  await page.locator('input[name="title"]').fill(proposalTitle);
  await chooseProposalType(page, scenario.proposalType);
  await chooseCategory(page, scenario.category);

  const rapRow = page.locator('.rap-form-container').first();
  await expect(rapRow).toBeVisible({ timeout: 30_000 });
  await fillRequestApplicantRow(rapRow, scenario);

  await page.locator('#reason').fill(`${proposalTitle} generated by budgetchange E2E.`);

  await expect.poll(async()=>Number((await page.locator('#overall-company-amount').innerText()).replace(/[^0-9-]/g,''))).toBe(Math.abs(scenario.newAmount-scenario.originalAmount));
  if (scenario.expectedBodWarning !== undefined) {
    const warning = page.locator('.bod-resolution-warning');
    if (scenario.expectedBodWarning) await expect(warning).toBeVisible();
    else await expect(warning).toBeHidden();
  }
}

async function chooseProposalType(page: Page, proposalType?: BudgetChangeCreateScenario['proposalType']): Promise<void> {
  if (!proposalType) {
    return;
  }

  const radio = page.locator(`input[name="proposal_type"][type="radio"][value="${proposalType}"]`);

  if ((await radio.count()) === 0 || !(await radio.isVisible())) {
    await expect(page.locator('input[name="proposal_type"][type="hidden"]:enabled')).toHaveValue(proposalType);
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
  if (scenario.category === 'Increase or Decrease in the Company Budget') {
    await chooseSelectOption(row.locator('select[name="rap_company_type"]'), {
      value: scenario.newAmount < scenario.originalAmount ? 'decrease' : 'increase'
    });
  }
  const coa = await chooseSelectOption(row.locator('select[name="rap_chart_of_account"]'), {
    company: scenario.coaCompany
  });
  await expect(row.locator('input[name="rap_description"]')).not.toHaveValue('');

  await chooseSelectOption(row.locator('select[name="rap_department"]'));
  await chooseSelectOption(row.locator('select[name="rap_original_budget_year"]'), { value: String(new Date().getMonth() < 3 ? new Date().getFullYear() - 1 : new Date().getFullYear()) });
  await chooseSelectOption(row.locator('select[name="rap_new_budget_year"]'), { value: String(new Date().getMonth() < 3 ? new Date().getFullYear() - 1 : new Date().getFullYear()) });

  await setInputValue(row.locator('input[name="rap_original_budget_amount"]'), String(scenario.originalAmount));
  await setInputValue(row.locator('input[name="rap_new_budget_amount"]'), String(scenario.newAmount));


}

async function chooseSelectOption(
  select: Locator,
  preferred: { company?: 'BJS' | 'BJP'; value?: string } = {}
): Promise<{ value: string; label: string; description: string }> {
  await expect(select).toBeAttached({ timeout: 30_000 });
  if (await select.isDisabled()) {
    await expect(select).not.toHaveValue('');
    if (preferred.value) await expect(select).toHaveValue(preferred.value);
    const selected = select.locator('option:checked');
    return {value:await select.inputValue(), label:await selected.innerText(), description:await selected.getAttribute('data-description') ?? ''};
  }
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
  const option = preferred.value
    ? selectable.find(candidate => candidate.value === preferred.value)
    : preferred.company
      ? selectable.find(candidate => candidate.company === preferred.company)
      : selectable[0];

  if (!option) {
    throw new Error('No selectable option was available.');
  }

  if (await select.isVisible()) {
    await select.selectOption(option.value);
  } else {
    const widget = select.locator('xpath=following-sibling::span[contains(@class,"select2")]');
    await widget.locator('.select2-selection').click();
    const search = select.page().locator('.select2-container--open input.select2-search__field');
    if (await search.isVisible()) await search.fill(option.label);
    await select.page().getByRole('option', {name:option.label, exact:true}).click();
  }
  await expect(select).toHaveValue(option.value);

  return {
    value: option.value,
    label: option.label,
    description: option.description ?? ''
  };
}

async function setInputValue(input: Locator, value: string): Promise<void> {
  await expect(input).toBeAttached({ timeout: 30_000 });
  if (await input.getAttribute('readonly') !== null || await input.isDisabled()) {
    await expect.poll(async()=>Number((await input.inputValue()).replace(/[^0-9-]/g,''))).toBe(Number(value));
    return;
  }
  await input.fill(value);
  await input.press('Tab');
}

async function setRadioValue(radio: Locator): Promise<void> {
  if (await radio.isChecked()) return;
  const id = await radio.getAttribute('id');
  const label = id ? radio.page().locator(`label[for="${id}"]`) : radio.locator('xpath=ancestor::label[1]');
  if (await label.count()) await label.click();
  else await radio.check();
  await expect(radio).toBeChecked();
}

async function ensureBudgetChangeList(page: Page): Promise<void> {
  if (normalizePath(new URL(page.url()).pathname) !== budgetChangePath) {
    await gotoWithRetries(page, budgetChangePath);
  }

  const table = page.locator(budgetChangeTableSelector).first();
  await expect(table).toBeVisible({ timeout: 30_000 });
  await expect(table.locator('tbody .animate-pulse')).toHaveCount(0, { timeout: 30_000 });
}

function waitForProposalListResponse(page: Page, expectedTitle?: string): Promise<Response> {
  return page.waitForResponse(
    (response) => {
      const url = new URL(response.url());
      if (normalizePath(url.pathname) !== '/budgetchange/api/get-proposal-list' || response.request().method() !== 'GET') {
        return false;
      }
      if (expectedTitle !== undefined) {
        return url.searchParams.get('title') === expectedTitle;
      }
      return true;
    },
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

export async function getCurrentBudgetChangeUserId(page: Page): Promise<number> {
  await ensureBudgetChangeList(page);
  const raw = await page.locator('#bcTable').getAttribute('data-budgetchange-user-id');
  if (!raw || !/^\d+$/.test(raw)) throw new Error('Missing Budget Change actor ID on proposal list.');
  return Number(raw);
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

async function clickSweetAlertConfirmIfVisible(page: Page, timeoutMs = 10_000): Promise<void> {
  const confirmButton = page.locator('.swal2-confirm').last();

  if (await confirmButton.isVisible({ timeout: timeoutMs }).catch(() => false)) {
    await confirmButton.click({ noWaitAfter: true });
    await page.locator('.swal2-container').waitFor({ state: 'hidden', timeout: 5_000 }).catch(() => undefined);
  }
}

export async function gotoWithRetries(page: Page, path: string, attempts = 3): Promise<void> {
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
