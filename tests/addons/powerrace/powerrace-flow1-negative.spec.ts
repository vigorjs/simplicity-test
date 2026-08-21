import { Page, test } from '@playwright/test';
import {
  CreatedPowerRaceProposal,
  PowerRaceCredentialKey,
  PowerRaceParallelActionPlanBranch,
  PowerRaceTaskExpectation,
  assertPowerRaceApprovalHistory,
  assertPowerRaceApprovalHistoryOccurrences,
  assertPowerRaceRepository,
  assertPowerRaceTask,
  assertPowerRaceTaskAbsent,
  clearDicTargetDate,
  createPowerRaceProposal,
  ensureDicPicAssignment,
  fillAndSubmitPicActionPlan,
  loginPowerRace,
  openPowerRaceRepositoryProposal,
  openPowerRaceTask,
  resubmitPowerRaceRevision,
  submitIncompletePicActionPlanExpectingValidation,
  submitPowerRaceDecision,
  submitPowerRaceDecisionExpectingValidation
} from './helpers';

test.skip(({ browserName }) => browserName !== 'chromium', 'PowerRace workflow tests mutate staging data and should run once.');
test.setTimeout(300_000);
test.beforeEach(async ({ page }) => {
  page.setDefaultTimeout(30_000);
  page.setDefaultNavigationTimeout(30_000);
});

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
const revisionTask: PowerRaceTaskExpectation = {
  approvalStatus: /Need Revision/i,
  action: 'Edit'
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

test('Flow 1 Risk Owner rejection stops the proposal before DIC and GM approval', async ({ page }) => {
  const proposal = await createAsRiskCreator(page, 'risk', false);

  await loginPowerRace(page, 'risk_owner');
  await openPowerRaceTask(page, proposal, riskOwnerTask);
  await submitPowerRaceDecision(page, proposal, 'REJECT', 'E2E Flow 1 Risk Owner rejects the proposal');

  await loginPowerRace(page, 'dic_manager');
  await assertPowerRaceTaskAbsent(page, proposal);
  await loginPowerRace(page, 'gm_hrga');
  await assertPowerRaceTaskAbsent(page, proposal);

  await loginPowerRace(page, 'risk_creator');
  await openPowerRaceRepositoryProposal(page, proposal, /Rejected/i);
  await assertPowerRaceApprovalHistory(page, [
    /Proposal Rejected.*Risk Owner/i,
    /Submitted to Manager.*Risk Creator/i
  ]);
});

test('Flow 1 DIC Manager cannot approve an action-plan assignment without a target date', async ({ page }) => {
  const proposal = await createAsRiskCreator(page, 'risk', true);
  await approveTask(page, 'risk_owner', proposal, riskOwnerTask, 'E2E Risk Owner approval before invalid DIC assignment');

  await loginPowerRace(page, 'dic_manager');
  await openPowerRaceTask(page, proposal, dicManagerTask);
  await clearDicTargetDate(page);
  await submitPowerRaceDecisionExpectingValidation(
    page,
    proposal,
    'APPROVED',
    'E2E invalid DIC assignment without target date'
  );

  await loginPowerRace(page, 'dic_manager');
  await assertPowerRaceTask(page, proposal, dicManagerTask);
});

test('Flow 1 PIC cannot submit an incomplete action plan', async ({ page }) => {
  const proposal = await createAsRiskCreator(page, 'opportunity', true);
  await approveTask(page, 'risk_owner', proposal, riskOwnerTask, 'E2E Risk Owner approval before incomplete PIC submission');

  await loginPowerRace(page, 'dic_manager');
  await openPowerRaceTask(page, proposal, dicManagerTask);
  await ensureDicPicAssignment(page);
  await submitPowerRaceDecision(page, proposal, 'APPROVED', 'E2E DIC Manager assigns PIC for validation test');

  await loginPowerRace(page, 'pic');
  await openPowerRaceTask(page, proposal, picTask);
  await submitIncompletePicActionPlanExpectingValidation(page, proposal);

  await loginPowerRace(page, 'pic');
  await assertPowerRaceTask(page, proposal, picTask);
  await loginPowerRace(page, 'dic_manager');
  await assertPowerRaceTaskAbsent(page, proposal);
});

test('Flow 1 GM rejection is terminal and does not create a Station Manager task', async ({ page }) => {
  const proposal = await createAsRiskCreator(page, 'risk', false);
  await approveTask(page, 'risk_owner', proposal, riskOwnerTask, 'E2E Risk Owner approval before GM rejection');

  await loginPowerRace(page, 'gm_hrga');
  await openPowerRaceTask(page, proposal, gmTask);
  await submitPowerRaceDecision(page, proposal, 'REJECT', 'E2E GM HRGA rejects the proposal');

  await loginPowerRace(page, 'station_manager');
  await assertPowerRaceTaskAbsent(page, proposal);
  await loginPowerRace(page, 'risk_creator');
  await openPowerRaceRepositoryProposal(page, proposal, /Rejected/i);
  await assertPowerRaceApprovalHistory(page, [
    /Proposal Rejected.*GM(?: of HRGA & CSR)?/i,
    /Proposal Approved.*Risk Owner/i,
    /Submitted to Manager.*Risk Creator/i
  ]);
});

test('Flow 1 Station Manager revision resumes at Station Manager without repeating GM approval', async ({ page }) => {
  const proposal = await createAsRiskCreator(page, 'risk', false);
  await approveTask(page, 'risk_owner', proposal, riskOwnerTask, 'E2E Risk Owner approval before Station Manager revision');
  await approveTask(page, 'gm_hrga', proposal, gmTask, 'E2E GM approval before Station Manager revision');

  await loginPowerRace(page, 'station_manager');
  await openPowerRaceTask(page, proposal, stationManagerTask);
  await submitPowerRaceDecision(page, proposal, 'REVISE', 'E2E Station Manager requests revision');

  await loginPowerRace(page, 'risk_owner');
  await openPowerRaceTask(page, proposal, revisionTask);
  await resubmitPowerRaceRevision(page, proposal);

  await loginPowerRace(page, 'gm_hrga');
  await assertPowerRaceTaskAbsent(page, proposal);
  await approveTask(page, 'station_manager', proposal, stationManagerTask, 'E2E Station Manager approves revised proposal');

  await loginPowerRace(page, 'risk_creator');
  await openPowerRaceRepositoryProposal(page, proposal, /Approved by Station manager/i);
  await assertPowerRaceApprovalHistory(page, [
    /Proposal Approved.*Station Manager/i,
    /Submitted by Risk Owner/i,
    /Revision Required.*Station Manager/i,
    /Proposal Approved.*GM(?: of HRGA & CSR)?/i
  ]);
  await assertPowerRaceApprovalHistoryOccurrences(page, /Proposal Approved.*GM(?: of HRGA & CSR)?/i, 1);
});

test('Flow 1 parallel revision reopens only the DIC branch that requested revision', async ({ page }, testInfo) => {
  testInfo.setTimeout(420_000);
  const proposal = await createAsRiskCreator(page, 'risk', true, flow1ParallelBranches);
  await approveTask(page, 'risk_owner', proposal, riskOwnerTask, 'E2E Risk Owner approval before parallel rejection');

  for (const branch of flow1ParallelBranches) {
    await loginPowerRace(page, branch.managerKey);
    await openPowerRaceTask(page, proposal, dicManagerTask);
    await ensureDicPicAssignment(page, branch.picUsername, branch.department);
    await submitPowerRaceDecision(page, proposal, 'APPROVED', `E2E ${branch.department} DIC assigns PIC`);
  }

  for (const branch of flow1ParallelBranches) {
    await loginPowerRace(page, branch.picKey);
    await openPowerRaceTask(page, proposal, picTask);
    await fillAndSubmitPicActionPlan(page, proposal);
  }

  const approvedBranch = flow1ParallelBranches[0];
  await approveTask(
    page,
    approvedBranch.managerKey,
    proposal,
    dicManagerTask,
    `E2E ${approvedBranch.department} DIC approves completed action plan`
  );

  await loginPowerRace(page, 'gm_hrga');
  await assertPowerRaceTaskAbsent(page, proposal);

  const revisedBranch = flow1ParallelBranches[1];
  await loginPowerRace(page, revisedBranch.managerKey);
  await openPowerRaceTask(page, proposal, dicManagerTask);
  await submitPowerRaceDecision(page, proposal, 'REVISE', `E2E ${revisedBranch.department} DIC requests action-plan revision`);

  await loginPowerRace(page, 'gm_hrga');
  await assertPowerRaceTaskAbsent(page, proposal);

  await loginPowerRace(page, revisedBranch.picKey);
  await assertPowerRaceTask(page, proposal, picTask);

  await loginPowerRace(page, 'risk_creator');
  await assertPowerRaceRepository(page, proposal);
  await openPowerRaceRepositoryProposal(page, proposal, /.+/);
  await assertPowerRaceApprovalHistoryOccurrences(page, /Proposal Approved.*DIC Manager/i, 3);
  await assertPowerRaceApprovalHistoryOccurrences(page, /Action Plan Filled by PIC/i, 2);
  await assertPowerRaceApprovalHistoryOccurrences(page, /Revision Required.*DIC Manager/i, 1);
  await assertPowerRaceApprovalHistoryOccurrences(page, /Proposal Approved.*GM/i, 0);

  await loginPowerRace(page, approvedBranch.picKey);
  await assertPowerRaceTaskAbsent(page, proposal);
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
