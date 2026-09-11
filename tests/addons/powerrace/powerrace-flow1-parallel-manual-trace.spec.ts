import { Page, test } from '@playwright/test';
import {
  CreatedPowerRaceProposal,
  PowerRaceParallelActionPlanBranch,
  PowerRaceTaskExpectation,
  assertPowerRaceActionPlans,
  assertPowerRaceApprovalHistoryOccurrences,
  assertPowerRaceTask,
  assertPowerRaceTaskAbsent,
  createPowerRaceProposal,
  ensureDicPicAssignment,
  fillAndSubmitPicActionPlan,
  loginPowerRace,
  openPowerRaceRepositoryProposal,
  openPowerRaceTask,
  submitPowerRaceDecision
} from './helpers';

test.skip(({ browserName }) => browserName !== 'chromium', 'PowerRace workflow tests mutate staging data and should run once.');
test.skip(
  process.env.POWERRACE_MANUAL_TRACE !== '1',
  'Set POWERRACE_MANUAL_TRACE=1 because this test intentionally leaves a proposal waiting for ENG DIC approval.'
);
test.setTimeout(420_000);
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
const branches: PowerRaceParallelActionPlanBranch[] = [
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

test('Flow 1 manual trace stops after ACT final approval while ENG remains pending', async ({ page }, testInfo) => {
  const proposal = await createParallelProposal(page);

  await loginPowerRace(page, 'risk_owner');
  await openPowerRaceTask(page, proposal, riskOwnerTask);
  await submitPowerRaceDecision(page, proposal, 'APPROVED', 'E2E manual trace Risk Owner approval');

  for (const branch of branches) {
    await loginPowerRace(page, branch.managerKey);
    await openPowerRaceTask(page, proposal, dicManagerTask);
    await ensureDicPicAssignment(page, branch.picUsername, branch.department);
    await submitPowerRaceDecision(page, proposal, 'APPROVED', `E2E manual trace ${branch.department} DIC assigns PIC`);
  }

  for (const branch of branches) {
    await loginPowerRace(page, branch.picKey);
    await openPowerRaceTask(page, proposal, picTask);
    await fillAndSubmitPicActionPlan(page, proposal);
  }

  const actBranch = branches[0];
  await loginPowerRace(page, actBranch.managerKey);
  await openPowerRaceTask(page, proposal, dicManagerTask);
  await submitPowerRaceDecision(page, proposal, 'APPROVED', 'E2E manual trace ACT final DIC approval');

  await loginPowerRace(page, actBranch.managerKey);
  await assertPowerRaceTaskAbsent(page, proposal);

  const engBranch = branches[1];
  await loginPowerRace(page, engBranch.managerKey);
  await assertPowerRaceTask(page, proposal, dicManagerTask);

  await loginPowerRace(page, 'gm_hrga');
  await assertPowerRaceTaskAbsent(page, proposal);

  await loginPowerRace(page, 'risk_creator');
  await openPowerRaceRepositoryProposal(page, proposal, /.+/);
  await assertPowerRaceActionPlans(page, branches.map((branch) => branch.department));
  await assertPowerRaceApprovalHistoryOccurrences(page, /Proposal Approved.*DIC Manager/i, 3);
  await assertPowerRaceApprovalHistoryOccurrences(page, /Action Plan Filled by PIC/i, 2);
  await assertPowerRaceApprovalHistoryOccurrences(page, /Proposal Approved.*GM/i, 0);

  const traceData = JSON.stringify({ id: proposal.id, code: proposal.code }, null, 2);
  await testInfo.attach('manual-trace-proposal', {
    body: Buffer.from(traceData),
    contentType: 'application/json'
  });
  console.log(`POWERRACE_MANUAL_TRACE id=${proposal.id} code=${proposal.code}`);
});

async function createParallelProposal(page: Page): Promise<CreatedPowerRaceProposal> {
  await loginPowerRace(page, 'risk_creator');
  return await createPowerRaceProposal(page, {
    type: 'risk',
    withActionPlan: true,
    actionPlans: branches,
    marker: `E2E-PWR-F1-MANUAL-PARALLEL-${Date.now()}`
  });
}
