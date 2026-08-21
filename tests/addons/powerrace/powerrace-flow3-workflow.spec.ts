import { expect, Page, test } from '@playwright/test';
import {
  CreatedPowerRaceProposal,
  PowerRaceCredentialKey,
  PowerRaceParallelActionPlanBranch,
  PowerRaceTaskExpectation,
  assertPowerRaceActionPlans,
  assertPowerRaceApprovalHistory,
  assertPowerRaceApprovalHistoryOccurrences,
  assertPowerRaceRepository,
  assertPowerRaceTask,
  assertPowerRaceTaskNavigation,
  completeParallelDicPicBranches,
  createPowerRaceProposal,
  ensureDicPicAssignment,
  fillAndSubmitPicActionPlan,
  inspectPowerRaceRuntimeIdentity,
  loginPowerRace,
  openPowerRaceRepositoryProposal,
  openPowerRaceTask,
  resubmitPowerRaceRevision,
  submitPowerRaceDecision
} from './helpers';

test.skip(({ browserName }) => browserName !== 'chromium', 'PowerRace workflow tests mutate staging data and should run once.');
test.setTimeout(240_000);
test.describe.configure({ mode: 'serial' });
test.beforeEach(async ({ page }) => {
  page.setDefaultTimeout(30_000);
  page.setDefaultNavigationTimeout(30_000);
});

const riskOwnerTask: PowerRaceTaskExpectation = {
  approvalStatus: /Waiting.*Risk Owner/i,
  action: 'Approve'
};
const dicManagerTask: PowerRaceTaskExpectation = {
  approvalStatus: /Waiting.*DIC Manager/i,
  action: 'Approve'
};
const picTask: PowerRaceTaskExpectation = {
  approvalStatus: /Waiting.*PIC/i,
  action: 'Fill'
};
const deputyStationManager2Task: PowerRaceTaskExpectation = {
  approvalStatus: /Waiting.*Deputy Station Manager 2/i,
  action: 'Approve'
};
const stationManagerTask: PowerRaceTaskExpectation = {
  approvalStatus: /Waiting.*Station Manager/i,
  action: 'Approve'
};
const flow3ParallelBranches: PowerRaceParallelActionPlanBranch[] = [
  {
    department: 'ACT',
    managerKey: 'dic_manager',
    picKey: 'pic',
    picUsername: 'prace.risk.applpic'
  },
  {
    department: 'ENG',
    managerKey: 'flow2_risk_owner',
    picKey: 'flow2_risk_creator',
    picUsername: 'prace.applicant.eng'
  }
];

test('Flow 3 prerequisite accounts have the required department, role, and PowerRace access', async ({ page }) => {
  const creator = await inspectPowerRaceRuntimeIdentity(page, 'flow3_risk_creator');
  const owner = await inspectPowerRaceRuntimeIdentity(page, 'flow3_risk_owner');
  const deputyStationManager2 = await inspectPowerRaceRuntimeIdentity(page, 'deputy_station_manager_2');
  const stationManager = await inspectPowerRaceRuntimeIdentity(page, 'station_manager');

  expect.soft(creator.hasAccess, `Flow 3 creator was redirected to ${creator.url}`).toBeTruthy();
  expect.soft(creator.department, 'Flow 3 creator must belong to OPR, JTM, or HSE').toMatch(/^(OPR|JTM|HSE)$/i);
  expect.soft(creator.roles, 'Flow 3 creator must expose a staff or creator role').toEqual(
    expect.arrayContaining([expect.stringMatching(/staff|creator/i)])
  );

  expect.soft(owner.hasAccess, `Flow 3 Risk Owner was redirected to ${owner.url}`).toBeTruthy();
  expect.soft(owner.department, 'Flow 3 Risk Owner must belong to the same department as the creator').toBe(creator.department);
  expect.soft(owner.department, 'Flow 3 Risk Owner must belong to OPR, JTM, or HSE').toMatch(/^(OPR|JTM|HSE)$/i);
  expect.soft(owner.roles, 'Flow 3 Risk Owner must expose a manager role').toEqual(
    expect.arrayContaining([expect.stringMatching(/manager/i)])
  );

  expect.soft(
    deputyStationManager2.hasAccess,
    `Deputy Station Manager 2 was redirected to ${deputyStationManager2.url}`
  ).toBeTruthy();
  expect.soft(deputyStationManager2.roles, 'Deputy Station Manager 2 must expose the exact PowerRace approval role').toEqual(
    expect.arrayContaining([expect.stringMatching(/^deputy station manager 2$/i)])
  );

  expect.soft(stationManager.hasAccess, `Station Manager was redirected to ${stationManager.url}`).toBeTruthy();
  expect.soft(stationManager.roles, 'Station Manager must expose the PowerRace approval role').toEqual(
    expect.arrayContaining([expect.stringMatching(/^station manager$/i)])
  );

  await loginPowerRace(page, 'deputy_station_manager_2');
  await assertPowerRaceTaskNavigation(page);
});

test('Flow 3 risk without action plan routes through Deputy Station Manager 2 to Station Manager', async ({ page }) => {
  const proposal = await createAsFlow3Creator(page, 'risk', false);
  await approveTask(page, 'flow3_risk_owner', proposal, riskOwnerTask, 'E2E Flow 3 Risk Owner approval');

  await loginPowerRace(page, 'qaqc_staff');
  await assertPowerRaceRepository(page, proposal);

  await loginPowerRace(page, 'flow3_risk_creator');
  await assertPowerRaceRepository(page, proposal, /Waiting Approval Deputy Station Manager 2/i);

  await approveTask(page, 'deputy_station_manager_2', proposal, deputyStationManager2Task, 'E2E Flow 3 Deputy Station Manager 2 approval');
  await approveTask(page, 'station_manager', proposal, stationManagerTask, 'E2E Flow 3 Station Manager approval');

  await loginPowerRace(page, 'flow3_risk_creator');
  await openPowerRaceRepositoryProposal(page, proposal, /Approved by Station manager/i);
  await assertPowerRaceApprovalHistory(page, [
    /Proposal Approved.*Station Manager/i,
    /Proposal Approved.*Deputy Station Manager 2/i,
    /Proposal Approved.*Risk Owner/i,
    /Submitted to Manager/i
  ]);
});

test('Flow 3 opportunity completes DIC-PIC-DIC before Deputy Station Manager 2 and Station Manager', async ({ page }) => {
  const proposal = await createAsFlow3Creator(page, 'opportunity', true);
  await approveTask(page, 'flow3_risk_owner', proposal, riskOwnerTask, 'E2E Flow 3 Risk Owner opportunity approval');

  await loginPowerRace(page, 'dic_manager');
  await openPowerRaceTask(page, proposal, dicManagerTask);
  await ensureDicPicAssignment(page);
  await submitPowerRaceDecision(page, proposal, 'APPROVED', 'E2E Flow 3 DIC Manager PIC assignment');

  await loginPowerRace(page, 'pic');
  await openPowerRaceTask(page, proposal, picTask);
  await fillAndSubmitPicActionPlan(page, proposal);

  await approveTask(page, 'dic_manager', proposal, dicManagerTask, 'E2E Flow 3 DIC Manager action plan approval');

  await loginPowerRace(page, 'qaqc_leader');
  await assertPowerRaceRepository(page, proposal);

  await loginPowerRace(page, 'flow3_risk_creator');
  await assertPowerRaceRepository(page, proposal, /Waiting Approval Deputy Station Manager 2/i);

  await approveTask(page, 'deputy_station_manager_2', proposal, deputyStationManager2Task, 'E2E Flow 3 Deputy Station Manager 2 opportunity approval');
  await approveTask(page, 'station_manager', proposal, stationManagerTask, 'E2E Flow 3 Station Manager opportunity approval');

  await loginPowerRace(page, 'flow3_risk_creator');
  await openPowerRaceRepositoryProposal(page, proposal, /Approved by Station manager/i);
  await assertPowerRaceApprovalHistory(page, [
    /Proposal Approved.*Station Manager/i,
    /Proposal Approved.*Deputy Station Manager 2/i,
    /Proposal Approved.*DIC Manager/i,
    /Action Plan Filled by PIC/i,
    /Proposal Approved.*DIC Manager/i,
    /Proposal Approved.*Risk Owner/i,
    /Submitted to Manager/i
  ]);
});

test('Flow 3 Risk Owner revision creates an editable task and can be resubmitted', async ({ page }) => {
  const proposal = await createAsFlow3Creator(page, 'risk', false);

  await loginPowerRace(page, 'flow3_risk_owner');
  await openPowerRaceTask(page, proposal, riskOwnerTask);
  await submitPowerRaceDecision(page, proposal, 'REVISE', 'E2E Flow 3 Risk Owner requests revision');

  await loginPowerRace(page, 'flow3_risk_owner');
  const revisionTask: PowerRaceTaskExpectation = {
    approvalStatus: /Need Revision/i,
    action: 'Edit'
  };
  await openPowerRaceTask(page, proposal, revisionTask);
  await resubmitPowerRaceRevision(page, proposal);

  await loginPowerRace(page, 'flow3_risk_owner');
  await openPowerRaceTask(page, proposal, riskOwnerTask);
  await assertPowerRaceApprovalHistory(page, [
    /Waiting For Risk Owner's Manager Approval/i,
    /Submitted by Risk Owner/i,
    /Revision Required.*Risk Owner/i,
    /Submitted to Manager.*Risk Creator/i
  ]);
});

test('Flow 3 DIC Manager rejection returns a visible re-submit task to Risk Owner', async ({ page }) => {
  const proposal = await createAsFlow3Creator(page, 'risk', true);
  await approveTask(page, 'flow3_risk_owner', proposal, riskOwnerTask, 'E2E Flow 3 Risk Owner approval before DIC rejection');

  await loginPowerRace(page, 'dic_manager');
  await openPowerRaceTask(page, proposal, dicManagerTask);
  await submitPowerRaceDecision(page, proposal, 'REJECT', 'E2E Flow 3 DIC Manager rejects assignment');

  await loginPowerRace(page, 'flow3_risk_owner');
  await assertPowerRaceTask(page, proposal, {
    approvalStatus: /Rejected by DIC Manager|Re-assign DIC/i,
    action: 'Duplicate'
  });

  await loginPowerRace(page, 'flow3_risk_creator');
  await assertPowerRaceRepository(page, proposal, /Re-assign DIC|REJECTED/i);
  await openPowerRaceRepositoryProposal(page, proposal, /Re-assign DIC|REJECTED/i);
  await assertPowerRaceApprovalHistory(page, [
    /Proposal Rejected by DIC/i,
    /Waiting For DIC Manager Approval/i,
    /Proposal Approved.*Risk Owner/i,
    /Submitted to Manager.*Risk Creator/i
  ]);
});

test('Flow 3 risk with multiple action plans waits for every parallel DIC-PIC-DIC branch', async ({ page }, testInfo) => {
  testInfo.setTimeout(360_000);
  const proposal = await createAsFlow3Creator(page, 'risk', true, flow3ParallelBranches);
  await approveTask(page, 'flow3_risk_owner', proposal, riskOwnerTask, 'E2E Flow 3 multi-AP Risk Owner approval');

  await completeParallelDicPicBranches(
    page,
    proposal,
    flow3ParallelBranches,
    'deputy_station_manager_2',
    deputyStationManager2Task
  );

  await loginPowerRace(page, 'qaqc_staff');
  await assertPowerRaceRepository(page, proposal);

  await approveTask(page, 'deputy_station_manager_2', proposal, deputyStationManager2Task, 'E2E Flow 3 multi-AP Deputy Station Manager 2 approval');
  await approveTask(page, 'station_manager', proposal, stationManagerTask, 'E2E Flow 3 multi-AP Station Manager approval');

  await loginPowerRace(page, 'flow3_risk_creator');
  await openPowerRaceRepositoryProposal(page, proposal, /Approved by Station manager/i);
  await assertPowerRaceActionPlans(page, flow3ParallelBranches.map((branch) => branch.department));
  await assertPowerRaceApprovalHistory(page, [
    /Proposal Approved.*Station Manager/i,
    /Proposal Approved.*Deputy Station Manager 2/i,
    /Proposal Approved.*Risk Owner/i,
    /Submitted to Manager/i
  ]);
  await assertPowerRaceApprovalHistoryOccurrences(page, /Proposal Approved.*DIC Manager/i, 4);
  await assertPowerRaceApprovalHistoryOccurrences(page, /Action Plan Filled by PIC/i, 2);
});

async function createAsFlow3Creator(
  page: Page,
  type: 'risk' | 'opportunity',
  withActionPlan: boolean,
  actionPlans?: PowerRaceParallelActionPlanBranch[]
): Promise<CreatedPowerRaceProposal> {
  await loginPowerRace(page, 'flow3_risk_creator');
  return await createPowerRaceProposal(page, { type, withActionPlan, actionPlans, flow: 'F3' });
}

async function approveTask(
  page: Page,
  actor: PowerRaceCredentialKey,
  proposal: CreatedPowerRaceProposal,
  expectation: PowerRaceTaskExpectation,
  comment: string
): Promise<void> {
  await loginPowerRace(page, actor);
  await openPowerRaceTask(page, proposal, expectation);
  await submitPowerRaceDecision(page, proposal, 'APPROVED', comment);
}
