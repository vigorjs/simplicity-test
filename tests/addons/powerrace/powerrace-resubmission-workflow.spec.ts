import { expect, Page, test } from '@playwright/test';
import {
  CreatedPowerRaceProposal, PowerRaceCredentialKey, PowerRaceParallelActionPlanBranch,
  PowerRaceTaskExpectation, assertPowerRaceApprovalHistory, assertPowerRaceApprovalHistoryOccurrences,
  assertPowerRaceTaskAbsent, assertPowerRaceTaskActionAbsent, createPowerRaceProposal,
  ensureDicPicAssignment, fillAndSubmitPicActionPlan, loginPowerRace,
  openPowerRaceRepositoryProposal, openPowerRaceTask, powerRaceActionPlanCard,
  readPowerRaceActionPlan, resubmitPowerRaceRevision, submitPowerRaceDecision
} from './helpers';
import {
  assertPowerRaceNoPendingNotification, assertPowerRaceNotification,
  getPowerRaceNotifications
} from './notifications';

// Risk Owner resubmits revisions from GM/Deputy or Station Manager. Resubmission
// is the owner's action; proposal approval restarts at GM/Deputy, while completed
// action plans stay complete and only newly added plans enter DIC-PIC-DIC.
test.skip(({ browserName }) => browserName !== 'chromium', 'Run mutating workflows once.');
test.setTimeout(1_500_000);

const ownerTask: PowerRaceTaskExpectation = { approvalStatus: /Waiting.*Risk Owner/i, action: 'Approve' };
const stationTask: PowerRaceTaskExpectation = { approvalStatus: /Waiting.*Station Manager/i, action: 'Approve' };
const assignmentTask: PowerRaceTaskExpectation = {
  approvalStatus: /Waiting.*(?:DIC Manager|PIC)/i, action: 'Approve',
  notification: { action: 'ASSIGN', title: 'Request for Assignment:', needsAction: true }
};
const dicApprovalTask: PowerRaceTaskExpectation = {
  approvalStatus: /Waiting.*(?:DIC Manager|PIC)/i, action: 'Approve',
  notification: { action: 'APPROVAL', title: 'Action Plan Request For Approval:', needsAction: true }
};
const picTask: PowerRaceTaskExpectation = {
  approvalStatus: /Waiting.*(?:DIC Manager|PIC)/i, action: 'Fill',
  notification: { action: 'WORK', title: 'Action Plan Action Required:', needsAction: true }
};
const originalBranch: PowerRaceParallelActionPlanBranch = {
  department: 'ACT', managerKey: 'dic_manager', picKey: 'pic', picUsername: 'prace.risk.applpic'
};
const additionalBranch: PowerRaceParallelActionPlanBranch = {
  department: 'ENG', managerKey: 'flow2_risk_owner', picKey: 'flow2_risk_creator', picUsername: 'prace.applicant.eng'
};

const flows: Array<{
  flow: 'F1' | 'F2' | 'F3'; creator: PowerRaceCredentialKey; owner: PowerRaceCredentialKey;
  approver: PowerRaceCredentialKey; approvalStatus: RegExp; history: RegExp;
}> = [
  { flow: 'F1', creator: 'risk_creator', owner: 'risk_owner', approver: 'gm_hrga',
    approvalStatus: /Waiting.*GM/i, history: /Proposal Approved.*GM(?: of HRGA & CSR)?/i },
  { flow: 'F2', creator: 'flow2_risk_creator', owner: 'flow2_risk_owner', approver: 'deputy_station_manager',
    approvalStatus: /Waiting.*Deputy Station Manager/i, history: /Proposal Approved.*Deputy Station Manager(?! 2)/i },
  { flow: 'F3', creator: 'flow3_risk_creator', owner: 'flow3_risk_owner', approver: 'deputy_station_manager_2',
    approvalStatus: /Waiting.*Deputy Station Manager 2/i, history: /Proposal Approved.*Deputy Station Manager 2/i }
];

const cases = [
  { name: 'risk without action plan', type: 'risk', withActionPlan: false, addition: 'none' },
  { name: 'opportunity preserves completed action plan', type: 'opportunity', withActionPlan: true, addition: 'none' },
  { name: 'risk processes only the new DIC action plan', type: 'risk', withActionPlan: true, addition: 'different-dic' },
  { name: 'opportunity processes only the new action plan in the same DIC', type: 'opportunity', withActionPlan: true, addition: 'same-dic' }
] as const;

for (const flow of flows) {
  for (const scenario of cases) {
    test(`${flow.flow} Station Manager revision restarts proposal approval: ${scenario.name}`, async ({ page }) => {
      page.setDefaultTimeout(30_000);
      page.setDefaultNavigationTimeout(45_000);
      const workflowTask: PowerRaceTaskExpectation = { approvalStatus: flow.approvalStatus, action: 'Approve' };
      await loginPowerRace(page, flow.creator);
      const proposal = await createPowerRaceProposal(page, {
        flow: flow.flow, type: scenario.type, withActionPlan: scenario.withActionPlan,
        actionPlans: scenario.withActionPlan ? [originalBranch] : undefined
      });
      const originalDetail = `${proposal.marker} action plan 1`;
      const newDetail = `${proposal.marker} added during revision`;
      const addedBranch = scenario.addition === 'same-dic' ? originalBranch : additionalBranch;
      const originalNotificationIds = new Map<PowerRaceCredentialKey, number[]>();

      await approveAs(page, flow.owner, proposal, ownerTask, 'initial Risk Owner approval');
      if (scenario.withActionPlan) {
        await completeActionPlan(page, proposal, originalBranch, originalDetail);
        originalNotificationIds.set(originalBranch.managerKey, await notificationIdsForProposal(page, proposal));
        await loginPowerRace(page, originalBranch.picKey);
        originalNotificationIds.set(originalBranch.picKey, await notificationIdsForProposal(page, proposal));
      }
      await approveAs(page, flow.approver, proposal, workflowTask, 'initial GM/Deputy approval');

      await loginPowerRace(page, 'station_manager');
      await openPowerRaceTask(page, proposal, stationTask);
      const originalSnapshot = scenario.withActionPlan ? await readPowerRaceActionPlan(page, originalDetail) : null;
      await submitPowerRaceDecision(page, proposal, 'REVISE', 'E2E restart proposal workflow; preserve completed action plans');

      await loginPowerRace(page, flow.owner);
      await openPowerRaceTask(page, proposal, { approvalStatus: /Need Revision/i, action: 'Edit' });
      await resubmitPowerRaceRevision(page, proposal, scenario.addition === 'none' ? undefined : {
        department: addedBranch.department, picUsername: addedBranch.picUsername, detail: newDetail
      });

      // The Risk Owner has already acted by resubmitting; no second owner approval is due.
      await assertPowerRaceNoPendingNotification(page, {
        proposalId: proposal.id, action: 'APPROVAL', title: /^Request For Approval:$/i,
        needsAction: true
      });
      await assertApproverStillWaiting(page, 'station_manager', proposal);

      if (scenario.addition !== 'none') {
        await assertApproverStillWaiting(page, flow.approver, proposal);
        if (scenario.addition === 'different-dic') await assertOriginalBranchNotReopened(page, proposal, originalNotificationIds);
        await completeActionPlan(page, proposal, addedBranch, newDetail, originalDetail);
      } else if (scenario.withActionPlan) {
        await assertOriginalBranchNotReopened(page, proposal, originalNotificationIds);
      }

      await loginPowerRace(page, flow.approver);
      await openPowerRaceTask(page, proposal, workflowTask);
      if (originalSnapshot) expect(await readPowerRaceActionPlan(page, originalDetail)).toEqual(originalSnapshot);
      await assertPowerRaceApprovalHistoryOccurrences(page, /Proposal Approved by Risk Owner Manager by/i, 1);
      // Old action plans must not add another assignment, PIC submission, or DIC approval.
      const completedPlans = scenario.withActionPlan ? (scenario.addition === 'none' ? 1 : 2) : 0;
      await assertPowerRaceApprovalHistoryOccurrences(page, /Proposal Approved.*DIC Manager/i, completedPlans * 2);
      await assertPowerRaceApprovalHistoryOccurrences(page, /Action Plan Filled by PIC/i, completedPlans);
      await submitPowerRaceDecision(page, proposal, 'APPROVED', 'E2E repeated GM/Deputy approval');
      await approveAs(page, 'station_manager', proposal, stationTask, 'final approval after revision');

      await loginPowerRace(page, flow.creator);
      await openPowerRaceRepositoryProposal(page, proposal, /Approved by Station manager/i);
      await assertPowerRaceApprovalHistory(page, [
        /Proposal Approved.*Station Manager/i, flow.history,
        /Submitted by Risk Owner/i, /Revision Required.*Station Manager/i,
        flow.history, /Proposal Approved by Risk Owner Manager by/i
      ]);
      await assertPowerRaceApprovalHistoryOccurrences(page, flow.history, 2);
      if (originalSnapshot) expect(await readPowerRaceActionPlan(page, originalDetail)).toEqual(originalSnapshot);

      const recipients = new Set<PowerRaceCredentialKey>([flow.owner, 'qaqc_staff', 'qaqc_leader']);
      if (scenario.withActionPlan) {
        recipients.add(originalBranch.managerKey);
        recipients.add(originalBranch.picKey);
      }
      if (scenario.addition !== 'none') {
        recipients.add(addedBranch.managerKey);
        recipients.add(addedBranch.picKey);
      }
      recipients.delete(flow.creator);
      for (const recipient of recipients) {
        await loginPowerRace(page, recipient);
        await assertPowerRaceNotification(page, {
          proposalId: proposal.id, action: 'FULLY_APPROVED', title: 'Risk Fully Approved:', needsAction: false
        });
      }
    });
  }
}

async function approveAs(page: Page, actor: PowerRaceCredentialKey, proposal: CreatedPowerRaceProposal,
  task: PowerRaceTaskExpectation, comment: string): Promise<void> {
  await test.step(`${actor}: ${comment}`, async () => {
    await loginPowerRace(page, actor);
    await openPowerRaceTask(page, proposal, task);
    await submitPowerRaceDecision(page, proposal, 'APPROVED', `E2E ${comment}`);
  });
}

async function assertApproverStillWaiting(page: Page, actor: PowerRaceCredentialKey, proposal: CreatedPowerRaceProposal): Promise<void> {
  await loginPowerRace(page, actor);
  await assertPowerRaceTaskAbsent(page, proposal);
}

async function notificationIdsForProposal(page: Page, proposal: CreatedPowerRaceProposal): Promise<number[]> {
  return (await getPowerRaceNotifications(page))
    .filter(item => Number(item.reference_id) === proposal.id)
    .map(item => item.id);
}

async function assertOriginalBranchNotReopened(page: Page, proposal: CreatedPowerRaceProposal,
  previousNotificationIds: Map<PowerRaceCredentialKey, number[]>): Promise<void> {
  for (const [actor, action] of [[originalBranch.managerKey, 'Approve'], [originalBranch.picKey, 'Fill']] as const) {
    await loginPowerRace(page, actor);
    await assertPowerRaceTaskActionAbsent(page, proposal, action);
    await assertPowerRaceNoPendingNotification(page, {
      proposalId: proposal.id, action: /^(ASSIGN|APPROVAL|WORK|REVISE)$/, needsAction: true,
      ignoredIds: previousNotificationIds.get(actor) ?? []
    });
  }
}

async function completeActionPlan(page: Page, proposal: CreatedPowerRaceProposal,
  branch: PowerRaceParallelActionPlanBranch, detail: string, preservedDetail?: string): Promise<void> {
  await loginPowerRace(page, branch.managerKey);
  await openPowerRaceTask(page, proposal, assignmentTask);
  if (preservedDetail) {
    const old = await powerRaceActionPlanCard(page, '#action-plans-view-container', preservedDetail);
    await expect(old.locator('select[id^="ap-pic-select-"]:enabled')).toHaveCount(0);
    await expect(old.locator('input[id^="ap-target-date-"]:enabled')).toHaveCount(0);
  }
  await ensureDicPicAssignment(page, branch.picUsername, branch.department, detail);
  await submitPowerRaceDecision(page, proposal, 'APPROVED', `E2E assign ${detail}`);
  await loginPowerRace(page, branch.picKey);
  await openPowerRaceTask(page, proposal, picTask);
  if (preservedDetail) {
    const old = await powerRaceActionPlanCard(page, '#action-plans-pic-container', preservedDetail);
    await expect(old).not.toHaveClass(/pic-card--editable/);
  }
  await fillAndSubmitPicActionPlan(page, proposal, detail);
  await approveAs(page, branch.managerKey, proposal, dicApprovalTask, `DIC approves ${detail}`);
}
