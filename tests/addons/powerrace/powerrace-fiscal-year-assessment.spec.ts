import { Browser, BrowserContext, Page, expect, test } from '@playwright/test';
import {
  CreatedPowerRaceProposal,
  PowerRaceCredentialKey,
  PowerRaceFYAnswers,
  PowerRaceTaskExpectation,
  assertPowerRaceFiscalAssessmentIncomplete,
  assertPowerRaceFiscalYearTask,
  assertPowerRaceTask,
  assertPowerRaceTaskActionAbsent,
  assertPowerRaceTaskMarkerActionAbsent,
  createPowerRaceProposal,
  ensureDicPicAssignment,
  establishPowerRaceSession,
  fetchPowerRaceRisk,
  fillAndSubmitPicActionPlan,
  loginPowerRace,
  openPowerRaceHome,
  openPowerRaceFiscalYearAssessment,
  openPowerRaceTask,
  readPowerRaceFiscalYearStartMonth,
  submitPowerRaceDecision,
  submitPowerRaceFiscalYearAssessment,
  updatePowerRaceFiscalYearStartMonth
} from './helpers';

type FiscalCondition = 'C1' | 'C2' | 'C3' | 'C4' | 'C5' | 'C6';

type FiscalCase = {
  condition: FiscalCondition;
  answers: PowerRaceFYAnswers;
  withActionPlan: boolean;
  proposal?: CreatedPowerRaceProposal;
};

const currentMonth = new Date().getMonth() + 1;
const seedMonth = currentMonth + 1;
const outsideWindowMonth = currentMonth === 1 ? 12 : currentMonth - 1;
const baseUrl = new URL(process.env.BASE_URL ?? 'https://localhost:5333');
const localTarget = ['localhost', '127.0.0.1'].includes(baseUrl.hostname);

test.skip(({ browserName }) => browserName !== 'chromium', 'Fiscal Year Assessment mutates local PowerRace data once.');
test.skip(!localTarget, 'Fiscal Year Assessment changes a global setting and may only run against localhost.');
test.skip(currentMonth === 12, 'UI-only fixture creation cannot backdate a fresh risk during December.');
test.describe.configure({ mode: 'serial', retries: 0 });
test.setTimeout(1_200_000);

const riskOwnerTask: PowerRaceTaskExpectation = {
  approvalStatus: /Waiting.*Risk Owner/i,
  action: 'Approve'
};
const dicManagerTask: PowerRaceTaskExpectation = {
  approvalStatus: /Waiting.*(?:DIC Manager|PIC)/i,
  action: 'Approve'
};
const picTask: PowerRaceTaskExpectation = {
  approvalStatus: /Waiting.*(?:DIC Manager|PIC)/i,
  action: 'Fill'
};
const gmTask: PowerRaceTaskExpectation = {
  approvalStatus: /Waiting Approval GM/i,
  action: 'Approve'
};
const stationManagerTask: PowerRaceTaskExpectation = {
  approvalStatus: /Waiting Approval Station Manager/i,
  action: 'Approve'
};

const fiscalCases: FiscalCase[] = [
  {
    condition: 'C1',
    answers: { riskValidity: 'Yes', issueValidity: 'Yes', actionPlanValidity: 'Yes' },
    withActionPlan: true
  },
  {
    condition: 'C2',
    answers: { riskValidity: 'Yes', issueValidity: 'Yes', actionPlanValidity: 'No' },
    withActionPlan: true
  },
  {
    condition: 'C3',
    answers: { riskValidity: 'Yes', issueValidity: 'No', actionPlanValidity: 'No' },
    withActionPlan: false
  },
  {
    condition: 'C4',
    answers: { riskValidity: 'No', issueValidity: 'Yes', actionPlanValidity: 'Yes' },
    withActionPlan: true
  },
  {
    condition: 'C5',
    answers: { riskValidity: 'No', issueValidity: 'Yes', actionPlanValidity: 'No' },
    withActionPlan: false
  },
  {
    condition: 'C6',
    answers: { riskValidity: 'No', issueValidity: 'No', actionPlanValidity: 'No' },
    withActionPlan: false
  }
];

let setupContext: BrowserContext | undefined;
let setupPage: Page | undefined;
let originalStartMonth: number | undefined;
let draftProposal: CreatedPowerRaceProposal | undefined;
const actorStorageStates = new Map<
  PowerRaceCredentialKey,
  Awaited<ReturnType<BrowserContext['storageState']>>
>();

test.beforeAll(async ({ browser }, testInfo) => {
  testInfo.setTimeout(1_200_000);

  try {
    const selectedTitle = process.env.POWERRACE_FY_TARGET;
    const selectedByGrep = (title: string) => !selectedTitle || selectedTitle === title;
    const selectedFiscalCases = fiscalCases.filter((item) =>
      selectedByGrep(`FY Assessment ${item.condition} produces the expected next-FY state`) ||
      (item.condition === 'C6' && (
        selectedByGrep('FY Assessment is visible only to the Risk Owner during the configured month') ||
        selectedByGrep('FY Assessment requires all questionnaire answers')
      ))
    );
    const needsDraft = selectedByGrep('FY Assessment is not offered for a previous-FY draft');
    console.log(`[FY fixture] cases=${selectedFiscalCases.map((item) => item.condition).join(',') || 'none'} draft=${needsDraft}`);

    await prepareActorStorageStates(browser, [
      'risk_owner',
      'risk_creator',
      'flow2_risk_owner',
      'dic_manager',
      'pic',
      'gm_hrga',
      'station_manager'
    ]);
    setupPage = await activateSetupActor(browser, 'risk_owner');
    originalStartMonth = await readPowerRaceFiscalYearStartMonth(setupPage);
    await updatePowerRaceFiscalYearStartMonth(setupPage, seedMonth);

    setupPage = await activateSetupActor(browser, 'risk_creator');
    const markerSeed = Date.now();
    for (const fiscalCase of selectedFiscalCases) {
      fiscalCase.proposal = await createPowerRaceProposal(setupPage, {
        type: 'risk',
        withActionPlan: fiscalCase.withActionPlan,
        marker: `E2E-PWR-FY-${fiscalCase.condition}-${markerSeed}`
      });
    }
    if (needsDraft) {
      draftProposal = await createPowerRaceProposal(setupPage, {
        type: 'risk',
        withActionPlan: false,
        marker: `E2E-PWR-FY-DRAFT-${markerSeed}`,
        status: 'drafted'
      });
    }

    const proposals = selectedFiscalCases.map(requireProposal);
    const actionPlanProposals = selectedFiscalCases.filter((item) => item.withActionPlan).map(requireProposal);

    if (proposals.length > 0) {
      setupPage = await activateSetupActor(browser, 'risk_owner');
      await approveAll(setupPage, proposals, riskOwnerTask, 'Risk Owner approval');
    }

    if (actionPlanProposals.length > 0) {
      setupPage = await activateSetupActor(browser, 'dic_manager');
      for (const proposal of actionPlanProposals) {
        await openPowerRaceTask(setupPage, proposal, dicManagerTask);
        await ensureDicPicAssignment(setupPage);
        await submitPowerRaceDecision(setupPage, proposal, 'APPROVED', `E2E FY DIC assignment for ${proposal.code}`);
      }

      setupPage = await activateSetupActor(browser, 'pic');
      for (const proposal of actionPlanProposals) {
        await openPowerRaceTask(setupPage, proposal, picTask);
        await fillAndSubmitPicActionPlan(setupPage, proposal);
      }

      setupPage = await activateSetupActor(browser, 'dic_manager');
      await approveAll(setupPage, actionPlanProposals, dicManagerTask, 'DIC completed-plan approval');
    }

    if (proposals.length > 0) {
      setupPage = await activateSetupActor(browser, 'gm_hrga');
      await approveAll(setupPage, proposals, gmTask, 'GM HRGA approval');

      setupPage = await activateSetupActor(browser, 'station_manager');
      await approveAll(setupPage, proposals, stationManagerTask, 'Station Manager final approval');
    }

    setupPage = await activateSetupActor(browser, 'risk_owner');
    await updatePowerRaceFiscalYearStartMonth(setupPage, currentMonth);

    await setupContext.close();
    setupContext = undefined;
    setupPage = undefined;
  } catch (error) {
    await restoreOriginalMonth(browser).catch(() => undefined);
    throw error;
  }
});

test.afterAll(async ({ browser }, testInfo) => {
  testInfo.setTimeout(120_000);
  await restoreOriginalMonth(browser);
  await setupContext?.close();
});

test.beforeEach(async ({ page }) => {
  await suppressUnrelatedShellRequests(page.context());
  page.setDefaultTimeout(30_000);
  page.setDefaultNavigationTimeout(30_000);
});

test('FY Assessment is visible only to the Risk Owner during the configured month', async ({ browser }) => {
  const proposal = proposalFor('C6');

  await withActorPage(browser, 'risk_owner', (page) => assertPowerRaceFiscalYearTask(page, proposal));

  await withActorPage(browser, 'risk_creator', (page) =>
    assertPowerRaceTaskActionAbsent(page, proposal, 'FY Assessment')
  );

  await withActorPage(browser, 'flow2_risk_owner', (page) =>
    assertPowerRaceTaskActionAbsent(page, proposal, 'FY Assessment')
  );

  try {
    await withActorPage(browser, 'risk_owner', async (page) => {
      await updatePowerRaceFiscalYearStartMonth(page, outsideWindowMonth);
      await assertPowerRaceTaskActionAbsent(page, proposal, 'FY Assessment');
    });
  } finally {
    await withActorPage(browser, 'risk_owner', (page) =>
      updatePowerRaceFiscalYearStartMonth(page, currentMonth)
    );
  }
});

test('FY Assessment requires all questionnaire answers', async ({ browser }) => {
  await withActorPage(browser, 'risk_owner', async (page) => {
    await openPowerRaceFiscalYearAssessment(page, proposalFor('C6'));
    await assertPowerRaceFiscalAssessmentIncomplete(page);
  });
});

for (const fiscalCase of fiscalCases) {
  test(`FY Assessment ${fiscalCase.condition} produces the expected next-FY state`, async ({ browser }) => {
    const proposal = requireProposal(fiscalCase);
    await withActorPage(browser, 'risk_owner', async (page) => {
      await openPowerRaceFiscalYearAssessment(page, proposal);

      const result = await submitPowerRaceFiscalYearAssessment(
        page,
        proposal,
        fiscalCase.answers,
        fiscalCase.condition,
        {
          reason: `E2E ${fiscalCase.condition} fiscal assessment reason`,
          assertReasonRequired: fiscalCase.condition === 'C2'
        }
      );

      const original = await fetchPowerRaceRisk(page, proposal.id);
      expect(original.overall_status).toBe('archived');

      if (fiscalCase.condition === 'C6') {
        await expect(page.locator('#riskTable')).toBeVisible({ timeout: 30_000 });
        await assertPowerRaceTaskActionAbsent(page, proposal, 'FY Assessment');
        return;
      }

      expect(result.newRiskId).not.toBeNull();
      const nextRisk = await fetchPowerRaceRisk(page, result.newRiskId!);
      assertCommonNextFiscalYearState(original, nextRisk, proposal, fiscalCase.condition);
      await assertConditionState(page, fiscalCase.condition, original, nextRisk, proposal);

      const nextProposal: CreatedPowerRaceProposal = {
        ...proposal,
        id: result.newRiskId!,
        code: String(nextRisk.code ?? proposal.code)
      };
      await assertPowerRaceTask(page, nextProposal, {
        approvalStatus: /.+/,
        action: 'View & Submit'
      });
    });
  });
}

test('FY Assessment is not offered for a previous-FY draft', async ({ browser }) => {
  expect(draftProposal, 'expected FY draft fixture to exist').toBeTruthy();
  await withActorPage(browser, 'risk_owner', (page) =>
    assertPowerRaceTaskMarkerActionAbsent(page, draftProposal!.marker, 'FY Assessment')
  );
});

async function approveAll(
  page: Page,
  proposals: CreatedPowerRaceProposal[],
  expectation: PowerRaceTaskExpectation,
  comment: string
): Promise<void> {
  for (const proposal of proposals) {
    await openPowerRaceTask(page, proposal, expectation);
    await submitPowerRaceDecision(page, proposal, 'APPROVED', `E2E FY ${comment} for ${proposal.code}`);
  }
}

async function activateSetupActor(browser: Browser, actor: PowerRaceCredentialKey): Promise<Page> {
  await setupContext?.close();
  setupContext = await browser.newContext({
    ignoreHTTPSErrors: true,
    storageState: requireActorStorageState(actor)
  });
  await suppressUnrelatedShellRequests(setupContext);
  const page = await setupContext.newPage();
  page.setDefaultTimeout(30_000);
  page.setDefaultNavigationTimeout(30_000);
  await openPowerRaceHome(page);
  return page;
}

async function withActorPage<T>(
  browser: Browser,
  actor: PowerRaceCredentialKey,
  action: (page: Page) => Promise<T>
): Promise<T> {
  const context = await browser.newContext({
    ignoreHTTPSErrors: true,
    storageState: requireActorStorageState(actor)
  });
  await suppressUnrelatedShellRequests(context);
  const page = await context.newPage();
  page.setDefaultTimeout(30_000);
  page.setDefaultNavigationTimeout(30_000);
  try {
    await openPowerRaceHome(page);
    return await action(page);
  } finally {
    await context.close();
  }
}

async function prepareActorStorageStates(
  browser: Browser,
  actors: PowerRaceCredentialKey[]
): Promise<void> {
  actorStorageStates.clear();
  for (const actor of actors) {
    let lastError: unknown;
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      const context = await browser.newContext({ ignoreHTTPSErrors: true });
      await suppressUnrelatedShellRequests(context);
      const page = await context.newPage();
      page.setDefaultTimeout(30_000);
      page.setDefaultNavigationTimeout(30_000);
      try {
        await establishPowerRaceSession(page, actor);
        actorStorageStates.set(actor, await context.storageState());
        lastError = undefined;
        break;
      } catch (error) {
        lastError = error;
        if (attempt < 3) {
          await new Promise((resolve) => setTimeout(resolve, 1_000));
        }
      } finally {
        await context.close();
      }
    }

    if (lastError) {
      throw lastError;
    }
  }
}

function requireActorStorageState(
  actor: PowerRaceCredentialKey
): Awaited<ReturnType<BrowserContext['storageState']>> {
  const state = actorStorageStates.get(actor);
  if (!state) {
    throw new Error(`Missing pre-authenticated PowerRace storage state for ${actor}.`);
  }
  return state;
}

function proposalFor(condition: FiscalCondition): CreatedPowerRaceProposal {
  const fiscalCase = fiscalCases.find((item) => item.condition === condition);
  if (!fiscalCase) {
    throw new Error(`Missing Fiscal Year Assessment case ${condition}`);
  }
  return requireProposal(fiscalCase);
}

function requireProposal(fiscalCase: FiscalCase): CreatedPowerRaceProposal {
  if (!fiscalCase.proposal) {
    throw new Error(`Fiscal Year Assessment fixture ${fiscalCase.condition} was not created.`);
  }
  return fiscalCase.proposal;
}

function assertCommonNextFiscalYearState(
  original: any,
  nextRisk: any,
  proposal: CreatedPowerRaceProposal,
  condition: Exclude<FiscalCondition, 'C6'>
): void {
  expect(nextRisk.original_id).toBe(proposal.id);
  expect(nextRisk.fy_condition).toBe(condition);
  expect(nextRisk.overall_status).toBe('assessment_complete');
  expect(Number(nextRisk.fiscal_year)).toBe(Number(original.fiscal_year) + 1);
}

async function assertConditionState(
  page: Page,
  condition: Exclude<FiscalCondition, 'C6'>,
  original: any,
  nextRisk: any,
  proposal: CreatedPowerRaceProposal
): Promise<void> {
  await expect(page.locator('#riskForm')).toBeVisible({ timeout: 30_000 });

  switch (condition) {
    case 'C1':
      expect(normalizedRiskScore(nextRisk.initial_risk)).toEqual(normalizedRiskScore(original.residual_risk));
      expect(nextRisk.action_plans).toHaveLength(original.action_plans.length);
      await expect(page).toHaveURL(/\/powerrace\/risk\/re-assess\?id=/);
      break;
    case 'C2':
      expect(normalizedRiskScore(nextRisk.initial_risk)).toEqual(normalizedRiskScore(original.initial_risk));
      expect(nextRisk.residual_risk).toBeNull();
      expect(nextRisk.action_plans).toHaveLength(original.action_plans.length);
      await expect(page.locator('#issueDisplay')).toHaveAttribute('readonly', '');
      await expect(page.locator('select[name="residual_risk_consequence"]')).toHaveValue('');
      break;
    case 'C3':
      expect(nextRisk.category_id).toBe(original.category_id);
      expect(nextRisk.subcategory_id).toBe(original.subcategory_id);
      expect(nextRisk.issue).toBe(original.issue);
      expect((nextRisk.action_plans ?? []).filter((plan: { type: string }) => plan.type !== 'No')).toHaveLength(0);
      await expect(page.locator('select[name="category"]')).not.toHaveClass(/select2-locked/);
      await expect(page.locator('select[name="subcategory"]')).not.toHaveClass(/select2-locked/);
      await expect(page.locator('select[name="issue"]')).not.toHaveClass(/select2-locked/);
      break;
    case 'C4':
      expect(nextRisk.action_plans).toHaveLength(original.action_plans.length);
      expect(nextRisk.action_plans[0]?.detail).toBe(original.action_plans[0]?.detail);
      await expect(
        page.locator('#action-plans-container .action-plan-row').first().locator('input[name^="action_plan_detail"]')
      ).toHaveValue(new RegExp(escapeRegExp(proposal.marker)));
      break;
    case 'C5':
      expect((nextRisk.action_plans ?? []).filter((plan: { type: string }) => plan.type !== 'No')).toHaveLength(0);
      expect(nextRisk.initial_risk).toBeNull();
      expect(nextRisk.residual_risk).toBeNull();
      await expect(page.locator('#action-plans-container .action-plan-row')).toHaveCount(0);
      break;
  }
}

function normalizedRiskScore(value: any): Record<string, unknown> | null {
  if (!value) {
    return null;
  }
  return {
    consequence: value.consequence,
    likelihood: value.likelihood,
    rating: value.rating,
    level: value.level,
    remarks: value.remarks
  };
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

async function restoreOriginalMonth(browser: Browser): Promise<void> {
  if (originalStartMonth === undefined) {
    return;
  }

  await setupContext?.close();
  setupContext = undefined;
  setupPage = undefined;

  const restoreContext = await browser.newContext({ ignoreHTTPSErrors: true });
  await suppressUnrelatedShellRequests(restoreContext);
  const restorePage = await restoreContext.newPage();
  try {
    const riskOwnerState = actorStorageStates.get('risk_owner');
    if (riskOwnerState) {
      await restoreContext.addCookies(riskOwnerState.cookies);
      await openPowerRaceHome(restorePage);
    } else {
      await loginPowerRace(restorePage, 'risk_owner');
    }
    await updatePowerRaceFiscalYearStartMonth(restorePage, originalStartMonth);
  } finally {
    await restoreContext.close();
  }
}

async function suppressUnrelatedShellRequests(context: BrowserContext): Promise<void> {
  await context.route('**/widgets/**', (route) => route.abort('blockedbyclient'));
}
