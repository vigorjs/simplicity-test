import { ConsoleMessage, expect, Locator, Page, Request, Response } from '@playwright/test';
import { loginAs } from '../../shared/auth';
import { getPowerRaceCredential } from '../../shared/credentials';

export type PowerRaceCredentialKey =
  | 'risk_owner'
  | 'risk_creator'
  | 'flow2_risk_owner'
  | 'flow2_risk_creator'
  | 'flow3_risk_owner'
  | 'flow3_risk_creator'
  | 'qaqc_staff'
  | 'qaqc_leader'
  | 'gm_hrga'
  | 'deputy_station_manager'
  | 'deputy_station_manager_2'
  | 'station_manager'
  | 'dic_manager'
  | 'pic';

export type PowerRaceProposalType = 'risk' | 'opportunity';
export type PowerRaceDecision = 'APPROVED' | 'REVISE' | 'REJECT';
export type PowerRaceTaskAction = 'Approve' | 'Fill' | 'Edit' | 'Duplicate';

export type CreatedPowerRaceProposal = {
  id: number;
  code: string;
  marker: string;
  type: PowerRaceProposalType;
  withActionPlan: boolean;
};

export type PowerRaceTaskExpectation = {
  approvalStatus: string | RegExp;
  action: PowerRaceTaskAction;
};

export type PowerRaceActionPlanInput = {
  department: string;
  picUsername: string;
};

export type PowerRaceParallelActionPlanBranch = PowerRaceActionPlanInput & {
  managerKey: PowerRaceCredentialKey;
  picKey: PowerRaceCredentialKey;
};

export type PowerRaceRuntimeIdentity = {
  hasAccess: boolean;
  url: string;
  department: string;
  roles: string[];
};

type CreatePowerRaceOptions = {
  type: PowerRaceProposalType;
  withActionPlan: boolean;
  actionPlans?: PowerRaceActionPlanInput[];
  flow?: 'F1' | 'F2' | 'F3';
  marker?: string;
};

type PowerRaceApiUser = {
  id: number;
  name: string;
  username?: string;
  department?: string;
};

const powerRaceRootPath = '/powerrace/';
const taskPath = '/powerrace/risk/task';
const submissionPath = '/powerrace/risk/create';
const riskRegisterPath = '/powerrace/risk/report';
const opportunityRegisterPath = '/powerrace/opportunity/report';
const tableSelector = '#riskTable';

export async function loginPowerRace(page: Page, key: PowerRaceCredentialKey): Promise<void> {
  const credential = getPowerRaceCredential(key);
  await page.evaluate(() => window.stop()).catch(() => undefined);
  await page.context().clearCookies();
  await loginAs(page, credential);
  await page.goto(toPowerRaceUrl(powerRaceRootPath), { waitUntil: 'domcontentloaded' });
  await expect(page.locator('body')).toContainText(/PowerRACE/i, { timeout: 30_000 });
}

export async function inspectPowerRaceRuntimeIdentity(
  page: Page,
  key: PowerRaceCredentialKey
): Promise<PowerRaceRuntimeIdentity> {
  const credential = getPowerRaceCredential(key);
  await page.evaluate(() => window.stop()).catch(() => undefined);
  await page.context().clearCookies();
  await loginAs(page, credential);
  await page.goto(toPowerRaceUrl(submissionPath), { waitUntil: 'domcontentloaded' });

  const currentUrl = new URL(page.url());
  const hasAccess = normalizePath(currentUrl.pathname) === submissionPath;
  if (!hasAccess) {
    return { hasAccess, url: currentUrl.toString(), department: '', roles: [] };
  }

  const runtime = await page.evaluate(() => {
    const runtimeWindow = window as typeof window & {
      userDepartment?: unknown;
      userRole?: unknown;
    };
    return {
      department: String(runtimeWindow.userDepartment ?? ''),
      role: runtimeWindow.userRole
    };
  });
  const roleValues = Array.isArray(runtime.role) ? runtime.role : [runtime.role];

  return {
    hasAccess,
    url: currentUrl.toString(),
    department: runtime.department.trim(),
    roles: roleValues
      .filter((role): role is string => typeof role === 'string')
      .flatMap((role) => role.split(','))
      .map((role) => role.trim().toLowerCase())
      .filter(Boolean)
  };
}

export async function createPowerRaceProposal(
  page: Page,
  options: CreatePowerRaceOptions
): Promise<CreatedPowerRaceProposal> {
  const marker = options.marker ?? uniquePowerRaceMarker(options.type, options.withActionPlan, options.flow);
  await openPowerRaceMenu(page, 'Workspace', 'Submission', submissionPath, '/risk/category');
  const form = page.locator('#riskForm');
  await expect(form).toBeVisible({ timeout: 30_000 });

  await fillReferenceFields(page, form);
  await selectValue(form.locator('select[name="risk_type"]'), options.type);
  await form.locator('input[name="description"]:visible').fill(marker);
  await form.locator('input[name="consequence"]').fill(`${marker} impact`);

  if (options.type === 'risk') {
    await form.locator('textarea[name="existing_control"]:visible').fill(`${marker} existing control`);
  }

  await configureAssessment(form, options.type, options.withActionPlan);

  if (options.withActionPlan) {
    const actionPlans = options.actionPlans ?? [
      { department: 'ACT', picUsername: 'prace.risk.applpic' }
    ];
    await fillActionPlans(page, form, marker, options.type, actionPlans);
  }

  const browserErrors: string[] = [];
  const onConsoleError = (message: ConsoleMessage): void => {
    if (message.type() === 'error') {
      browserErrors.push(message.text());
    }
  };
  const onPageError = (error: Error): void => {
    browserErrors.push(error.message);
  };
  let rejectFailedCreateRequest: (error: Error) => void = () => undefined;
  const failedCreateRequestPromise = new Promise<never>((_resolve, reject) => {
    rejectFailedCreateRequest = reject;
  });
  const onRequestFailed = (request: Request): void => {
    if (
      request.method() === 'POST' &&
      normalizePath(new URL(request.url()).pathname).endsWith('/api/v1/risk/create')
    ) {
      rejectFailedCreateRequest(new Error(`Create request failed: ${request.failure()?.errorText ?? 'unknown error'}`));
    }
  };
  page.on('console', onConsoleError);
  page.on('pageerror', onPageError);
  page.on('requestfailed', onRequestFailed);

  const createResponsePromise = page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' &&
      normalizePath(new URL(response.url()).pathname).endsWith('/api/v1/risk/create'),
    { timeout: 60_000 }
  );
  const createResultPromise = Promise.race([createResponsePromise, failedCreateRequestPromise]);
  void createResultPromise.catch(() => undefined);

  await form.locator('button[type="submit"]').filter({ hasText: /^\s*Submit\s*$/i }).click();
  await page.waitForTimeout(500);

  if (await page.locator('.swal2-popup').filter({ hasText: /Required Fields Empty/i }).isVisible().catch(() => false)) {
    void createResponsePromise.catch(() => undefined);
    page.off('console', onConsoleError);
    page.off('pageerror', onPageError);
    page.off('requestfailed', onRequestFailed);
    const emptyFields = await emptyVisibleFormFields(form);
    throw new Error(`PowerRace create form rejected empty fields: ${emptyFields.join(', ') || 'unknown fields'}`);
  }

  let createResponse: Response;
  try {
    createResponse = await createResultPromise;
  } catch (error) {
    const popupText = normalizeText(await page.locator('.swal2-popup').textContent().catch(() => '')) || 'none';
    const loaderDisplay = await page.locator('#pageLoader').evaluate((element) => getComputedStyle(element).display).catch(() => 'missing');
    const emptyFields = await emptyVisibleFormFields(form);
    throw new Error(
      `PowerRace proposal creation did not send a response. Popup: ${popupText}. ` +
      `Loader: ${loaderDisplay}. Empty fields: ${emptyFields.join(', ') || 'none'}. ` +
      `Browser errors: ${browserErrors.join(' | ') || 'none'}. Cause: ${String(error)}`
    );
  } finally {
    page.off('console', onConsoleError);
    page.off('pageerror', onPageError);
    page.off('requestfailed', onRequestFailed);
  }
  const payload = await assertSuccessfulJsonResponse(createResponse, 'PowerRace proposal creation');
  const created = extractCreatedRisk(payload);
  await acknowledgeSweetAlert(page, /Success|submitted/i);

  await page.waitForURL(
    (url) => normalizePath(url.pathname) === riskRegisterPath,
    { timeout: 30_000 }
  ).catch(() => undefined);

  return {
    id: created.id,
    code: created.code,
    marker,
    type: options.type,
    withActionPlan: options.withActionPlan
  };
}

export async function assertPowerRaceTask(
  page: Page,
  proposal: CreatedPowerRaceProposal,
  expectation: PowerRaceTaskExpectation,
  timeoutMs = 45_000
): Promise<Locator> {
  await openTaskMenu(page);
  const deadline = Date.now() + timeoutMs;
  let lastTableText = '';

  while (Date.now() < deadline) {
    await filterVisiblePowerRaceTable(page, proposal.code);
    const row = taskRow(page, proposal.code);

    if (await row.isVisible().catch(() => false)) {
      await expect(row).toContainText(expectation.approvalStatus, { timeout: 5_000 });
      await expect(row.locator(`[title="${expectation.action}"]`)).toBeVisible({ timeout: 5_000 });
      return row;
    }

    lastTableText = await page.locator(`${tableSelector} tbody`).innerText().catch(() => '');
    await refreshPowerRaceTable(page, '/risks/task');
    await page.waitForTimeout(500);
  }

  throw new Error(
    `PowerRace task ${proposal.code} did not appear with action ${expectation.action}. ` +
    `Last table content: ${lastTableText}`
  );
}

export async function assertPowerRaceTaskNavigation(page: Page): Promise<void> {
  const sidebar = await visibleSidebar(page);
  await expect(
    sidebarMenuButton(sidebar, 'Risk Management'),
    'The authenticated PowerRace approver must have the Risk Management menu'
  ).toBeVisible({ timeout: 10_000 });

  await openTaskMenu(page);
}

export async function assertPowerRaceTaskAbsent(
  page: Page,
  proposal: CreatedPowerRaceProposal
): Promise<void> {
  await openTaskMenu(page);
  await filterVisiblePowerRaceTable(page, proposal.code);
  await expect(
    taskRow(page, proposal.code),
    `PowerRace task ${proposal.code} must not advance to this approver while another action-plan branch is pending`
  ).toHaveCount(0, { timeout: 10_000 });
}

export async function openPowerRaceTask(
  page: Page,
  proposal: CreatedPowerRaceProposal,
  expectation: PowerRaceTaskExpectation
): Promise<void> {
  const row = await assertPowerRaceTask(page, proposal, expectation);
  const action = row.locator(`[title="${expectation.action}"]`);
  const href = await action.getAttribute('href');
  expect(href, `expected ${expectation.action} task link for ${proposal.code}`).toBeTruthy();

  await Promise.all([
    page.waitForURL(
      (url) => Number(url.searchParams.get('id')) === proposal.id,
      { timeout: 30_000 }
    ),
    action.click()
  ]);

  expect(Number(new URL(page.url()).searchParams.get('id'))).toBe(proposal.id);
}

export async function ensureDicPicAssignment(
  page: Page,
  picUsername = 'prace.risk.applpic',
  department = 'ACT'
): Promise<void> {
  const pic = await resolvePowerRaceUser(page, department, picUsername);
  const select = page.locator('select[id^="ap-pic-select-"]:not([disabled])').first();
  await expect(select).toBeAttached({ timeout: 30_000 });
  await selectValue(select, String(pic.id));

  const targetDate = page.locator('input[id^="ap-target-date-"]:not([disabled])').first();
  if (await targetDate.isVisible().catch(() => false)) {
    if (!(await targetDate.inputValue())) {
      await targetDate.fill(isoDate(30));
    }
  }
}

export async function clearDicTargetDate(page: Page): Promise<void> {
  const targetDate = page.locator('input[id^="ap-target-date-"]:not([disabled])').first();
  await expect(targetDate).toBeVisible({ timeout: 30_000 });
  await targetDate.fill('');
  await expect(targetDate).toHaveValue('');
}

export async function submitPowerRaceDecision(
  page: Page,
  proposal: CreatedPowerRaceProposal,
  decision: PowerRaceDecision,
  comment: string
): Promise<void> {
  const endpoint = decision === 'APPROVED' ? 'approve' : decision === 'REVISE' ? 'revise' : 'reject';
  const decisionControlId = decision === 'APPROVED' ? 'approve' : decision === 'REVISE' ? 'revise' : 'reject';
  const decisionLabel = page.locator(`label[for="${decisionControlId}"]`);
  await expect(
    decisionLabel,
    `expected ${decision} action to be available for ${proposal.code}`
  ).toBeVisible({ timeout: 5_000 });
  await decisionLabel.click();
  await expect(page.locator(`#${decisionControlId}`)).toBeChecked();
  await page.locator('#comment').fill(comment);

  const responsePromise = page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' &&
      normalizePath(new URL(response.url()).pathname).endsWith(`/api/v1/risks/${proposal.id}/${endpoint}`),
    { timeout: 60_000 }
  );

  await page.getByRole('button', { name: /Submit Decision/i }).click();
  const response = await responsePromise;
  await assertSuccessfulJsonResponse(response, `${decision} decision for ${proposal.code}`);
  await acknowledgeSweetAlert(
    page,
    decision === 'APPROVED'
      ? /Risk Approved successfully/i
      : decision === 'REVISE'
        ? /Risk Revision Requested successfully/i
        : /Risk Rejected successfully/i
  );

  await page.waitForURL(
    (url) => normalizePath(url.pathname) === riskRegisterPath,
    { timeout: 30_000 }
  ).catch(() => undefined);
}

export async function submitPowerRaceDecisionExpectingValidation(
  page: Page,
  proposal: CreatedPowerRaceProposal,
  decision: PowerRaceDecision,
  comment: string
): Promise<void> {
  const endpoint = decision === 'APPROVED' ? 'approve' : decision === 'REVISE' ? 'revise' : 'reject';
  const decisionControlId = decision === 'APPROVED' ? 'approve' : decision === 'REVISE' ? 'revise' : 'reject';
  const decisionLabel = page.locator(`label[for="${decisionControlId}"]`);

  await expect(
    decisionLabel,
    `expected ${decision} action to be available for ${proposal.code}`
  ).toBeVisible({ timeout: 5_000 });
  await decisionLabel.click();
  await expect(page.locator(`#${decisionControlId}`)).toBeChecked();
  await page.locator('#comment').fill(comment);

  await expectPowerRaceSubmissionBlocked(
    page,
    `${decision} decision for ${proposal.code}`,
    (response) =>
      response.request().method() === 'POST' &&
      normalizePath(new URL(response.url()).pathname).endsWith(`/api/v1/risks/${proposal.id}/${endpoint}`),
    async () => await page.getByRole('button', { name: /Submit Decision/i }).click()
  );
}

export async function fillAndSubmitPicActionPlan(
  page: Page,
  proposal: CreatedPowerRaceProposal
): Promise<void> {
  const card = page.locator('#action-plans-pic-container .pic-card--editable').first();
  await expect(card).toBeVisible({ timeout: 30_000 });
  await selectValue(card.locator('select[name="impl_status"]'), 'Closed');
  await card.locator('input[name="completed_date"]').fill(isoDate(0));
  await card.locator('textarea[name="action_remarks"]').fill(`E2E completed action plan for ${proposal.code}`);

  const responsePromise = page.waitForResponse(
    (response) =>
      response.request().method() === 'PUT' &&
      normalizePath(new URL(response.url()).pathname).endsWith('/api/v1/risks/action-plan/update'),
    { timeout: 60_000 }
  );

  await page.getByRole('button', { name: /Update & Submit/i }).click();
  const response = await responsePromise;
  await assertSuccessfulJsonResponse(response, `PIC action plan submission for ${proposal.code}`);
  await acknowledgeSweetAlert(page, /Action plan updated successfully/i);
  await page.waitForURL((url) => normalizePath(url.pathname) === taskPath, { timeout: 30_000 }).catch(() => undefined);
}

export async function submitIncompletePicActionPlanExpectingValidation(
  page: Page,
  proposal: CreatedPowerRaceProposal
): Promise<void> {
  const card = page.locator('#action-plans-pic-container .pic-card--editable').first();
  await expect(card).toBeVisible({ timeout: 30_000 });

  await expectPowerRaceSubmissionBlocked(
    page,
    `incomplete PIC action plan for ${proposal.code}`,
    (response) =>
      response.request().method() === 'PUT' &&
      normalizePath(new URL(response.url()).pathname).endsWith('/api/v1/risks/action-plan/update'),
    async () => await page.getByRole('button', { name: /Update & Submit/i }).click()
  );
}

export async function completeParallelDicPicBranches(
  page: Page,
  proposal: CreatedPowerRaceProposal,
  branches: PowerRaceParallelActionPlanBranch[],
  workflowActor: PowerRaceCredentialKey,
  workflowTask: PowerRaceTaskExpectation
): Promise<void> {
  if (branches.length < 2) {
    throw new Error('Parallel action-plan coverage requires at least two branches.');
  }

  const departments = branches.map((branch) => branch.department.toUpperCase());
  if (new Set(departments).size !== departments.length) {
    throw new Error('Parallel action-plan branches must use distinct DIC departments.');
  }

  const dicTask: PowerRaceTaskExpectation = {
    // The table shows one global status while parallel departments can be at different stages.
    approvalStatus: /Waiting.*(?:DIC Manager|PIC)/i,
    action: 'Approve'
  };
  const picTask: PowerRaceTaskExpectation = {
    approvalStatus: /Waiting.*(?:DIC Manager|PIC)/i,
    action: 'Fill'
  };

  for (const branch of branches) {
    await loginPowerRace(page, branch.managerKey);
    await openPowerRaceTask(page, proposal, dicTask);
    await ensureDicPicAssignment(page, branch.picUsername, branch.department);
    await submitPowerRaceDecision(
      page,
      proposal,
      'APPROVED',
      `E2E ${branch.department} DIC Manager PIC assignment`
    );
  }

  for (const branch of branches) {
    await loginPowerRace(page, branch.picKey);
    await openPowerRaceTask(page, proposal, picTask);
    await fillAndSubmitPicActionPlan(page, proposal);
  }

  for (const [index, branch] of branches.entries()) {
    await loginPowerRace(page, branch.managerKey);
    await openPowerRaceTask(page, proposal, dicTask);
    await submitPowerRaceDecision(
      page,
      proposal,
      'APPROVED',
      `E2E ${branch.department} DIC Manager action plan approval`
    );

    await loginPowerRace(page, workflowActor);
    if (index < branches.length - 1) {
      await assertPowerRaceTaskAbsent(page, proposal);
    } else {
      await assertPowerRaceTask(page, proposal, workflowTask);
    }
  }
}

export async function resubmitPowerRaceRevision(
  page: Page,
  proposal: CreatedPowerRaceProposal
): Promise<void> {
  const form = page.locator('#riskForm');
  await expect(form).toBeVisible({ timeout: 30_000 });
  const description = form.locator('input[name="description"]:visible');
  await description.fill(`${proposal.marker} revised`);

  const responsePromise = page.waitForResponse(
    (response) =>
      response.request().method() === 'PUT' &&
      normalizePath(new URL(response.url()).pathname).endsWith(`/api/v1/risk/${proposal.id}/update`),
    { timeout: 60_000 }
  );

  await form.getByRole('button', { name: /Update & Submit/i }).click();
  const response = await responsePromise;
  await assertSuccessfulJsonResponse(response, `revision resubmission for ${proposal.code}`);
  await acknowledgeSweetAlert(page, /Risk updated successfully/i);
  await page.waitForURL((url) => normalizePath(url.pathname) === riskRegisterPath, { timeout: 30_000 }).catch(() => undefined);
}

export async function assertPowerRaceRepository(
  page: Page,
  proposal: CreatedPowerRaceProposal,
  expectedStatus?: string | RegExp
): Promise<Locator> {
  const child = proposal.type === 'risk' ? 'Risk Register' : 'Opportunity Register';
  const path = proposal.type === 'risk' ? riskRegisterPath : opportunityRegisterPath;
  await openPowerRaceMenu(page, 'Risk Repository', child, path, '/risks');
  await filterVisiblePowerRaceTable(page, proposal.code);
  const row = taskRow(page, proposal.code);
  await expect(row).toBeVisible({ timeout: 30_000 });
  if (expectedStatus) {
    await expect(row).toContainText(expectedStatus);
  }
  return row;
}

export async function openPowerRaceRepositoryProposal(
  page: Page,
  proposal: CreatedPowerRaceProposal,
  expectedStatus: string | RegExp
): Promise<void> {
  const row = await assertPowerRaceRepository(page, proposal, expectedStatus);
  const view = row.locator('[title="View"]');
  await expect(view).toBeVisible();
  await Promise.all([
    page.waitForURL((url) => Number(url.searchParams.get('id')) === proposal.id, { timeout: 30_000 }),
    view.click()
  ]);
}

export async function assertPowerRaceApprovalHistory(
  page: Page,
  expectedNewestFirst: Array<string | RegExp>
): Promise<void> {
  const content = page.locator('#approval-history-content');
  if (!(await content.isVisible().catch(() => false))) {
    await page.getByRole('button', { name: /Approval History/i }).click();
  }

  const items = page.locator('#approval-history-list .timeline-item');
  await expect(items.first()).toBeVisible({ timeout: 30_000 });
  const texts = (await items.allTextContents()).map(normalizeText);
  let cursor = 0;

  for (const expected of expectedNewestFirst) {
    const foundIndex = texts.findIndex((text, index) => index >= cursor && textMatches(text, expected));
    expect(
      foundIndex,
      `expected approval history ${String(expected)} after index ${cursor - 1}. Actual: ${JSON.stringify(texts)}`
    ).toBeGreaterThanOrEqual(cursor);
    cursor = foundIndex + 1;
  }
}

export async function assertPowerRaceApprovalHistoryOccurrences(
  page: Page,
  expected: string | RegExp,
  count: number
): Promise<void> {
  const content = page.locator('#approval-history-content');
  if (!(await content.isVisible().catch(() => false))) {
    await page.getByRole('button', { name: /Approval History/i }).click();
  }

  const items = page.locator('#approval-history-list .timeline-item');
  await expect(items.first()).toBeVisible({ timeout: 30_000 });
  const texts = (await items.allTextContents()).map(normalizeText);
  expect(
    texts.filter((text) => textMatches(text, expected)),
    `expected approval history ${String(expected)} to occur ${count} times. Actual: ${JSON.stringify(texts)}`
  ).toHaveLength(count);
}

export async function assertPowerRaceActionPlans(
  page: Page,
  expectedDepartments: string[]
): Promise<void> {
  const cards = page.locator('#action-plans-view-container > .risk-group-box');
  await expect(cards).toHaveCount(expectedDepartments.length, { timeout: 30_000 });
  const inputValues = await cards.locator('input').evaluateAll((inputs) =>
    inputs.map((input) => (input as HTMLInputElement).value)
  );

  for (const department of expectedDepartments) {
    expect(inputValues, `expected action plan for DIC department ${department}`).toContain(department);
  }
}

export function uniquePowerRaceMarker(
  type: PowerRaceProposalType,
  withActionPlan: boolean,
  flow: 'F1' | 'F2' | 'F3' = 'F1'
): string {
  const branch = withActionPlan ? 'AP-YES' : 'AP-NO';
  return `E2E-PWR-${flow}-${type.toUpperCase()}-${branch}-${Date.now()}`;
}

async function openTaskMenu(page: Page): Promise<void> {
  await openPowerRaceMenu(page, 'Workspace', 'Task', taskPath, '/risks/task');
}

async function openPowerRaceMenu(
  page: Page,
  parentLabel: string,
  childLabel: string,
  expectedPath: string,
  apiPathSuffix?: string
): Promise<void> {
  if (normalizePath(new URL(page.url()).pathname) === expectedPath) {
    if (apiPathSuffix) {
      await refreshPowerRaceTable(page, apiPathSuffix).catch(() => undefined);
    }
    return;
  }

  const sidebar = await visibleSidebar(page);
  let child = sidebarMenuButton(sidebar, childLabel);

  if (!(await child.isVisible().catch(() => false))) {
    let parent = sidebarMenuButton(sidebar, parentLabel);
    if (!(await parent.isVisible().catch(() => false))) {
      await sidebarMenuButton(sidebar, 'Risk Management').click();
      parent = sidebarMenuButton(sidebar, parentLabel);
      await expect(parent).toBeVisible({ timeout: 10_000 });
    }

    await parent.click();
    child = sidebarMenuButton(sidebar, childLabel);
    await expect(child).toBeVisible({ timeout: 10_000 });
  }

  const responsePromise = apiPathSuffix
    ? page.waitForResponse(
        (response) =>
          response.request().method() === 'GET' &&
          normalizePath(new URL(response.url()).pathname).endsWith(apiPathSuffix),
        { timeout: 30_000 }
      ).catch(() => undefined)
    : Promise.resolve(undefined);

  await Promise.all([
    page.waitForURL((url) => normalizePath(url.pathname) === expectedPath, { timeout: 30_000 }),
    child.click()
  ]);
  await responsePromise;
  await expect(page.locator(expectedPath === submissionPath ? '#riskForm' : tableSelector)).toBeVisible({ timeout: 30_000 });
}

async function visibleSidebar(page: Page): Promise<Locator> {
  const sidebars = page.getByRole('complementary');
  const count = await sidebars.count();

  for (let index = 0; index < count; index += 1) {
    const sidebar = sidebars.nth(index);
    if (await sidebar.isVisible().catch(() => false)) {
      return sidebar;
    }
  }

  throw new Error('Could not find the visible PowerRace sidebar menu.');
}

function sidebarMenuButton(sidebar: Locator, label: string): Locator {
  return sidebar.getByRole('button', { name: new RegExp(escapeRegExp(label), 'i') }).first();
}

async function fillReferenceFields(page: Page, form: Locator): Promise<void> {
  await selectValue(form.locator('select[name="issue_type"]'), 'Internal');
  await selectCategorySubcategoryIssue(form);
  await selectInterestedPartyChain(form);
}

async function selectCategorySubcategoryIssue(form: Locator): Promise<void> {
  const category = form.locator('select[name="category"]');
  const subcategory = form.locator('select[name="subcategory"]');
  const issue = form.locator('select[name="issue"]');
  const categoryValues = await waitForOptionValues(category, 15_000);

  for (const categoryValue of categoryValues) {
    await selectValue(category, categoryValue);
    const subcategoryValues = await waitForOptionValues(subcategory, 2_000).catch(() => []);

    for (const subcategoryValue of subcategoryValues) {
      await selectValue(subcategory, subcategoryValue);
      const issueValues = await waitForOptionValues(issue, 4_000).catch(() => []);
      if (issueValues.length > 0) {
        await selectValue(issue, issueValues[0]);
        return;
      }
    }
  }

  throw new Error('Could not find a PowerRace category/subcategory with an available issue.');
}

async function selectInterestedPartyChain(form: Locator): Promise<void> {
  const party = form.locator('select[name="interested_parties"]');
  const needs = form.locator('select[name="needs_expectations"]');
  const legal = form.locator('select[name="legal"]');
  const partyValues = await waitForOptionValues(party, 15_000);

  for (const partyValue of partyValues) {
    await selectValue(party, partyValue);
    const needsValues = await waitForOptionValues(needs, 1_000).catch(() => []);

    for (const needsValue of needsValues) {
      await selectValue(needs, needsValue);
      const legalValues = await waitForOptionValues(legal, 1_000).catch(() => []);
      if (legalValues.length > 0) {
        await selectValue(legal, legalValues[0]);
        return;
      }
    }
  }

  throw new Error('Could not find a PowerRace interested party with needs and legal requirements.');
}

async function configureAssessment(
  form: Locator,
  type: PowerRaceProposalType,
  withActionPlan: boolean
): Promise<void> {
  const amount = withActionPlan ? 'USD 500 K - 1 M' : '< USD 100 K';
  await selectValue(form.locator('select[name="estimated_amount"]'), amount);

  if (type === 'opportunity') {
    await selectValue(form.locator('select[name="opportunity_probability"]'), withActionPlan ? '3' : '1');
    // The staging form leaves this Select2 proxy visible in Opportunity mode,
    // so its generic visible-field validation still requires a value.
    await selectValue(form.locator('select[name="initial_risk_likelihood"]'), '1');
  } else {
    await selectValue(form.locator('select[name="initial_risk_likelihood"]'), withActionPlan ? '3' : '1');
  }

  await expect(form.locator('select[name="action_plan_type"]')).toHaveValue(withActionPlan ? 'Yes' : 'No', {
    timeout: 10_000
  });
}

async function fillActionPlans(
  page: Page,
  form: Locator,
  marker: string,
  type: PowerRaceProposalType,
  actionPlans: PowerRaceActionPlanInput[]
): Promise<void> {
  if (actionPlans.length === 0) {
    throw new Error('At least one action plan is required when Action Plan is set to Yes.');
  }

  const rows = form.locator('.action-plan-row');
  await expect(rows.first()).toBeVisible({ timeout: 10_000 });
  const addButton = form.locator('#add-action-plan-btn');

  while (await rows.count() < actionPlans.length) {
    const expectedCount = (await rows.count()) + 1;
    await expect(addButton).toBeVisible({ timeout: 10_000 });
    await addButton.click();
    await expect(rows).toHaveCount(expectedCount, { timeout: 10_000 });
  }

  for (const [index, actionPlan] of actionPlans.entries()) {
    const row = rows.nth(index);
    await row.locator('input[name="action_plan_detail"]').fill(`${marker} action plan ${index + 1}`);
    await row.locator('input[name="target_date"]').fill(isoDate(30 + index));
    await selectValue(row.locator('select[name="dic"]'), actionPlan.department);

    const pic = await resolvePowerRaceUser(page, actionPlan.department, actionPlan.picUsername);
    const picSelect = row.locator('select[name="pic"]');
    await expect.poll(async () => await optionValues(picSelect), { timeout: 15_000 }).toContain(String(pic.id));
    await selectValue(picSelect, String(pic.id));
  }

  if (type === 'risk') {
    await selectValue(form.locator('select[name="residual_risk_consequence"]'), '1');
    await selectValue(form.locator('select[name="residual_risk_likelihood"]'), '1');
  }
}

async function resolvePowerRaceUser(
  page: Page,
  department: string,
  username: string
): Promise<PowerRaceApiUser> {
  const configResponse = await page.request.get('/powerrace/api/config');
  expect(configResponse.ok(), 'expected PowerRace API configuration request to succeed').toBeTruthy();
  const config = await configResponse.json();
  const baseUrl = String(config.baseURL).replace(/\/$/, '');
  const usersResponse = await page.request.get(`${baseUrl}/users/department/${encodeURIComponent(department)}`);
  expect(usersResponse.ok(), `expected PowerRace ${department} users request to succeed`).toBeTruthy();
  const payload = await usersResponse.json();
  const users: PowerRaceApiUser[] = Array.isArray(payload.data) ? payload.data : payload.data?.data ?? [];
  const user = users.find((candidate) => candidate.username === username);

  if (!user) {
    throw new Error(`Could not find PowerRace user ${username} in department ${department}.`);
  }

  return user;
}

async function filterVisiblePowerRaceTable(page: Page, code: string): Promise<void> {
  await page.getByRole('button', { name: /Filter/i }).first().click();
  const modal = page.locator('#filterModal');
  await expect(modal).toBeVisible({ timeout: 10_000 });
  await modal.locator('#modalFilterCode').fill(code);
  await modal.getByRole('button', { name: /Apply Filter/i }).click();
  await expect(modal).toBeHidden({ timeout: 10_000 });
}

async function refreshPowerRaceTable(page: Page, apiPathSuffix: string): Promise<void> {
  const refresh = page.getByRole('button', { name: /Refresh/i }).first();
  if (!(await refresh.isVisible().catch(() => false))) {
    return;
  }

  const responsePromise = page.waitForResponse(
    (response) =>
      response.request().method() === 'GET' &&
      normalizePath(new URL(response.url()).pathname).endsWith(apiPathSuffix),
    { timeout: 30_000 }
  ).catch(() => undefined);
  await refresh.click();
  await responsePromise;
}

function taskRow(page: Page, code: string): Locator {
  return page.locator(`${tableSelector} tbody tr`).filter({ hasText: code }).first();
}

async function selectValue(select: Locator, value: string): Promise<void> {
  await expect(select).toBeAttached({ timeout: 10_000 });
  await select.selectOption(value, { force: true });
}

async function emptyVisibleFormFields(form: Locator): Promise<string[]> {
  return await form.locator('input, select, textarea').evaluateAll((elements) =>
    elements.flatMap((element) => {
      const field = element as HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;
      if (
        field.disabled ||
        field.type === 'checkbox' ||
        field.type === 'radio' ||
        field.type === 'submit' ||
        field.classList.contains('select2-locked')
      ) {
        return [];
      }

      const visibleElement = field.classList.contains('select2-hidden-accessible')
        ? field.nextElementSibling as HTMLElement | null
        : field;
      const visible = Boolean(visibleElement && visibleElement.getClientRects().length > 0);
      return visible && !String(field.value ?? '').trim()
        ? [field.name || field.id || field.tagName.toLowerCase()]
        : [];
    })
  );
}

async function expectPowerRaceSubmissionBlocked(
  page: Page,
  description: string,
  matchesResponse: (response: Response) => boolean,
  trigger: () => Promise<void>
): Promise<void> {
  const responses: Response[] = [];
  const onResponse = (response: Response): void => {
    if (matchesResponse(response)) {
      responses.push(response);
    }
  };
  page.on('response', onResponse);

  try {
    await trigger();
    const popup = page.locator('.swal2-popup:visible').first();
    await Promise.race([
      popup.waitFor({ state: 'visible', timeout: 15_000 }).catch(() => undefined),
      page.waitForFunction(
        () => Boolean(document.querySelector('input:invalid, select:invalid, textarea:invalid')),
        undefined,
        { timeout: 15_000 }
      ).catch(() => undefined),
      page.waitForTimeout(15_000)
    ]);
    await page.waitForTimeout(300);

    const response = responses.length > 0 ? responses[responses.length - 1] : undefined;
    let responseSummary = 'no matching request was sent';
    if (response) {
      const body = await response.text();
      let payload: any = {};
      try {
        payload = body ? JSON.parse(body) : {};
      } catch {
        payload = {};
      }
      responseSummary = `HTTP ${response.status()} with body ${body}`;
      const accepted = response.ok() && payload.success !== false;
      expect(
        accepted,
        `expected ${description} to be blocked, but the server accepted it: ${responseSummary}`
      ).toBeFalsy();
    }

    const popupVisible = await popup.isVisible().catch(() => false);
    const invalidFields = await page.locator('input:invalid, select:invalid, textarea:invalid').evaluateAll((fields) =>
      fields.map((field) =>
        (field as HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement).name || field.id || field.tagName.toLowerCase()
      )
    );
    expect(
      popupVisible || invalidFields.length > 0,
      `expected user-visible validation for ${description}; ${responseSummary}`
    ).toBeTruthy();

    if (popupVisible) {
      const confirm = popup.locator('.swal2-confirm');
      if (await confirm.isVisible().catch(() => false)) {
        await confirm.click();
      }
    }
  } finally {
    page.off('response', onResponse);
  }
}

async function acknowledgeSweetAlert(page: Page, expectedText: RegExp): Promise<void> {
  const popup = page.locator('.swal2-popup').filter({ hasText: expectedText }).first();
  await expect(popup).toBeVisible({ timeout: 10_000 });

  const confirm = popup.locator('.swal2-confirm');
  if (await confirm.isVisible().catch(() => false)) {
    await confirm.click();
  } else {
    await expect(popup).toBeHidden({ timeout: 10_000 });
  }
}

async function waitForOptionValues(select: Locator, timeoutMs: number): Promise<string[]> {
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    const values = await optionValues(select);
    if (values.length > 0) {
      return values;
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
  }

  throw new Error(`No selectable options became available for ${await select.getAttribute('name')}.`);
}

async function optionValues(select: Locator): Promise<string[]> {
  return await select.locator('option').evaluateAll((options) =>
    options
      .filter((option) => {
        const value = (option as HTMLOptionElement).value.trim();
        const text = (option.textContent ?? '').trim();
        return Boolean(value) && !(option as HTMLOptionElement).disabled && !/loading|error/i.test(text);
      })
      .map((option) => (option as HTMLOptionElement).value)
  );
}

async function assertSuccessfulJsonResponse(response: Response, description: string): Promise<any> {
  const text = await response.text();
  expect(
    response.ok(),
    `expected ${description} to succeed, got HTTP ${response.status()} with body ${text}`
  ).toBeTruthy();
  const payload = text ? JSON.parse(text) : {};
  expect(payload.success ?? true, `expected ${description} success payload: ${text}`).toBeTruthy();
  return payload;
}

function extractCreatedRisk(payload: any): { id: number; code: string } {
  const candidates = [payload?.data?.data, payload?.data, payload];
  const value = candidates.find((candidate) => candidate && candidate.id !== undefined);
  const id = Number(value?.id);
  const code = String(value?.code ?? '');

  if (!Number.isInteger(id) || !code) {
    throw new Error(`Could not extract created PowerRace id/code from ${JSON.stringify(payload)}.`);
  }

  return { id, code };
}

function toPowerRaceUrl(pathname: string): string {
  const baseUrl = new URL(process.env.BASE_URL ?? 'https://localhost:5333');
  const target = new URL(pathname, baseUrl);
  target.protocol = baseUrl.protocol;
  target.hostname = baseUrl.hostname;
  target.port = baseUrl.port;
  return target.toString();
}

function normalizePath(pathname: string): string {
  if (pathname === '/') {
    return pathname;
  }
  return pathname.replace(/\/+$/, '');
}

function isoDate(offsetDays: number): string {
  const date = new Date();
  date.setDate(date.getDate() + offsetDays);
  return date.toISOString().slice(0, 10);
}

function normalizeText(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

function textMatches(actual: string, expected: string | RegExp): boolean {
  if (typeof expected === 'string') {
    return actual.toLowerCase().includes(expected.toLowerCase());
  }
  expected.lastIndex = 0;
  return expected.test(actual);
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
