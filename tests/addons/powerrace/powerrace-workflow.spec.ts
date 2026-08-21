import { Page, test } from '@playwright/test';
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
  completeParallelDicPicBranches,
  createPowerRaceProposal,
  ensureDicPicAssignment,
  fillAndSubmitPicActionPlan,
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
const gmTask: PowerRaceTaskExpectation = {
  approvalStatus: /Waiting Approval GM/i,
  action: 'Approve'
};
const stationManagerTask: PowerRaceTaskExpectation = {
  approvalStatus: /Waiting Approval Station Manager/i,
  action: 'Approve'
};
const flow1ParallelBranches: PowerRaceParallelActionPlanBranch[] = [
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

test('Flow 1 risk without action plan reaches Approved in Risk Register', async ({ page }) => {
  const proposal = await createAsRiskCreator(page, 'risk', false);
  await approveTask(page, 'risk_owner', proposal, riskOwnerTask, 'E2E Risk Owner approval without action plan');

  await loginPowerRace(page, 'qaqc_staff');
  await assertPowerRaceRepository(page, proposal);

  await approveTask(page, 'gm_hrga', proposal, gmTask, 'E2E GM HRGA approval without action plan');
  await approveTask(page, 'station_manager', proposal, stationManagerTask, 'E2E Station Manager final approval');

  await loginPowerRace(page, 'risk_creator');
  await openPowerRaceRepositoryProposal(page, proposal, /Approved by Station manager/i);
  await assertPowerRaceApprovalHistory(page, [
    /Proposal Approved.*Station Manager/i,
    /Proposal Approved.*GM(?: of HRGA & CSR)?/i,
    /Proposal Approved.*Risk Owner Manager/i,
    /Submitted to Manager.*Risk Creator/i
  ]);
});

test('Flow 1 opportunity with action plan completes DIC-PIC-DIC and reaches Opportunity Register', async ({ page }) => {
  const proposal = await createAsRiskCreator(page, 'opportunity', true);
  await approveTask(page, 'risk_owner', proposal, riskOwnerTask, 'E2E Risk Owner opportunity approval');

  await loginPowerRace(page, 'dic_manager');
  await openPowerRaceTask(page, proposal, dicManagerTask);
  await ensureDicPicAssignment(page);
  await submitPowerRaceDecision(page, proposal, 'APPROVED', 'E2E DIC Manager PIC assignment');

  await loginPowerRace(page, 'pic');
  await openPowerRaceTask(page, proposal, picTask);
  await fillAndSubmitPicActionPlan(page, proposal);

  await approveTask(page, 'dic_manager', proposal, dicManagerTask, 'E2E DIC Manager action plan approval');

  await loginPowerRace(page, 'qaqc_leader');
  await assertPowerRaceRepository(page, proposal);

  await approveTask(page, 'gm_hrga', proposal, gmTask, 'E2E GM HRGA opportunity approval');
  await approveTask(page, 'station_manager', proposal, stationManagerTask, 'E2E Station Manager opportunity approval');

  await loginPowerRace(page, 'risk_creator');
  await openPowerRaceRepositoryProposal(page, proposal, /Approved by Station manager/i);
  await assertPowerRaceApprovalHistory(page, [
    /Proposal Approved.*Station Manager/i,
    /Proposal Approved.*GM(?: of HRGA & CSR)?/i,
    /Proposal Approved.*DIC Manager/i,
    /Action Plan Filled by PIC/i,
    /Proposal Approved.*DIC Manager/i,
    /Proposal Approved.*Risk Owner Manager/i,
    /Submitted to Manager.*Risk Creator/i
  ]);
});

test('Flow 1 Risk Owner revision creates an editable task and can be resubmitted', async ({ page }) => {
  const proposal = await createAsRiskCreator(page, 'risk', false);

  await loginPowerRace(page, 'risk_owner');
  await openPowerRaceTask(page, proposal, riskOwnerTask);
  await submitPowerRaceDecision(page, proposal, 'REVISE', 'E2E Risk Owner requests creator revision');

  await loginPowerRace(page, 'risk_owner');
  const revisionTask: PowerRaceTaskExpectation = {
    approvalStatus: /Need Revision/i,
    action: 'Edit'
  };
  await openPowerRaceTask(page, proposal, revisionTask);
  await resubmitPowerRaceRevision(page, proposal);

  await loginPowerRace(page, 'risk_owner');
  await openPowerRaceTask(page, proposal, riskOwnerTask);
  await assertPowerRaceApprovalHistory(page, [
    /Waiting For Risk Owner's Manager Approval/i,
    /Submitted by Risk Owner/i,
    /Revision Required.*Risk Owner/i,
    /Submitted to Manager.*Risk Creator/i
  ]);
});

test('Flow 1 DIC Manager rejection returns a visible re-submit task to Risk Owner', async ({ page }) => {
  const proposal = await createAsRiskCreator(page, 'risk', true);
  await approveTask(page, 'risk_owner', proposal, riskOwnerTask, 'E2E Risk Owner approval before DIC rejection');

  await loginPowerRace(page, 'dic_manager');
  await openPowerRaceTask(page, proposal, dicManagerTask);
  await submitPowerRaceDecision(page, proposal, 'REJECT', 'E2E DIC Manager rejects assignment');

  await loginPowerRace(page, 'risk_owner');
  await assertPowerRaceTask(page, proposal, {
    approvalStatus: /Rejected by DIC Manager|Re-assign DIC/i,
    action: 'Duplicate'
  });

  await loginPowerRace(page, 'risk_creator');
  await assertPowerRaceRepository(page, proposal, /Re-assign DIC|REJECTED/i);
  await openPowerRaceRepositoryProposal(page, proposal, /Re-assign DIC|REJECTED/i);
  await assertPowerRaceApprovalHistory(page, [
    /Proposal Rejected by DIC/i,
    /Waiting For DIC Manager Approval/i,
    /Proposal Approved.*Risk Owner Manager/i,
    /Submitted to Manager.*Risk Creator/i
  ]);
});

test('Flow 1 risk with multiple action plans waits for every parallel DIC-PIC-DIC branch', async ({ page }, testInfo) => {
  testInfo.setTimeout(360_000);
  const proposal = await createAsRiskCreator(page, 'risk', true, flow1ParallelBranches);
  await approveTask(page, 'risk_owner', proposal, riskOwnerTask, 'E2E Flow 1 multi-AP Risk Owner approval');

  await completeParallelDicPicBranches(page, proposal, flow1ParallelBranches, 'gm_hrga', gmTask);

  await loginPowerRace(page, 'qaqc_staff');
  await assertPowerRaceRepository(page, proposal);

  await approveTask(page, 'gm_hrga', proposal, gmTask, 'E2E Flow 1 multi-AP GM HRGA approval');
  await approveTask(page, 'station_manager', proposal, stationManagerTask, 'E2E Flow 1 multi-AP Station Manager approval');

  await loginPowerRace(page, 'risk_creator');
  await openPowerRaceRepositoryProposal(page, proposal, /Approved by Station manager/i);
  await assertPowerRaceActionPlans(page, flow1ParallelBranches.map((branch) => branch.department));
  await assertPowerRaceApprovalHistory(page, [
    /Proposal Approved.*Station Manager/i,
    /Proposal Approved.*GM(?: of HRGA & CSR)?/i,
    /Proposal Approved.*Risk Owner Manager/i,
    /Submitted to Manager.*Risk Creator/i
  ]);
  await assertPowerRaceApprovalHistoryOccurrences(page, /Proposal Approved.*DIC Manager/i, 4);
  await assertPowerRaceApprovalHistoryOccurrences(page, /Action Plan Filled by PIC/i, 2);
});

async function createAsRiskCreator(
  page: Page,
  type: 'risk' | 'opportunity',
  withActionPlan: boolean,
  actionPlans?: PowerRaceParallelActionPlanBranch[]
): Promise<CreatedPowerRaceProposal> {
  await loginPowerRace(page, 'risk_creator');
  return await createPowerRaceProposal(page, { type, withActionPlan, actionPlans });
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
