import { test } from './fixtures';
import {
  BudgetChangeCreateScenario,
  assertBudgetChangeNotification,
  assertBudgetChangeNotificationReadState,
  assertBudgetChangeVisibleInList,
  assertCurrentApproval,
  createBudgetChangeProposal,
  loginBudgetChange,
  openBudgetChangeProposalFromNotification,
  submitBudgetChangeApprovalAction
} from './helpers';

test.use({actionTimeout:15_000,navigationTimeout:30_000});

test.skip(({ browserName }) => browserName !== 'chromium', 'Budget Change workflow tests mutate data and should run once.');
test.setTimeout(900_000);
test.describe.configure({ mode: 'default' });

const revisionScenario: BudgetChangeCreateScenario = {
  flowId:4,label:'ACT revision',applicant:'drafter_bjs',proposalType:'non reimbursable',category:'Increase or Decrease in the Company Budget',coaCompany:'BJS',originalAmount:1000,newAmount:1100,expectedCurrentApproval:'ACT Manager',expectedNextApproval:'Engineering Manager'
};
const rejectionScenario = {...revisionScenario,flowId:5,category:'Optimization in the Department Budget' as const,newAmount:1000};

const drafterScenario: BudgetChangeCreateScenario = {
  flowId: 5,
  label: 'Drafter BJS to Applicant Dept Manager',
  applicant: 'drafter_bjs',
  proposalType: 'non reimbursable',
  category: 'Optimization in the Department Budget',
  coaCompany: 'BJS',
  originalAmount: 1_000_000,
  newAmount: 1_000_000,
  expectedCurrentApproval: 'ACT Manager',
  expectedNextApproval: 'Engineering Manager'
};

const approvalRequiredTitlePattern =
  /(?:Request for Approval:|Delegated Request for Approval:|Budget Change Approval Required:|Approval required from )/i;
const revisionRequiredTitlePattern =
  /(?:Proposal Revision Requested:|Budget Change Request Need Revision:|Need Revision:|Revision required from |Revision Requested:)/i;

test('ACT Manager can request revision and drafter plus manager notifications are linked as read', async ({ page }) => {
  const scenario = revisionScenario;
  const { proposal, workflowRow } = await submitDrafterProposalThroughManager(page, scenario);

  await loginBudgetChange(page, 'act_manager');
  await openBudgetChangeProposalFromNotification(page, approvalNotificationMatcher(proposal.id, workflowRow.ref_number));
  await submitBudgetChangeApprovalAction(page, 'REVISE', 'E2E ACT Manager revision request');
  await assertBudgetChangeNotificationReadState(page, approvalNotificationMatcher(proposal.id, workflowRow.ref_number), true);

  await assertStaffRevisionNotificationsUnread(page, proposal.id, workflowRow.ref_number);
  await resubmitRevisionAsDrafter(page, proposal.id, workflowRow.ref_number);
  await assertStaffRevisionNotificationsRead(page, proposal.id, workflowRow.ref_number);
  await approveDrafterRevisionAsManager(page, proposal.id, workflowRow.ref_number);

  await loginBudgetChange(page, 'act_manager');
  await assertBudgetChangeNotification(page, {
    proposalId: proposal.id,
    titleIncludes: /(?:Request for Approval:|Revision submitted by|Approval required from|Budget Change Approval Required:)/i,
    messageIncludes: /(?:sent this for your review|submitted a revision for review|Please review and approve|review)/i
  });
  await assertCurrentApproval(page, proposal.title, {
    status: 'WAPPR',
    currentApproval: 'ACT Manager',
    nextApproval: 'Engineering Manager'
  });
});

test('ACT Manager can reject after opening approval notification', async ({ page }) => {
  const scenario = rejectionScenario;
  const { proposal, workflowRow } = await submitDrafterProposalThroughManager(page, scenario);

  await loginBudgetChange(page, 'act_manager');
  await openBudgetChangeProposalFromNotification(page, approvalNotificationMatcher(proposal.id, workflowRow.ref_number));
  await submitBudgetChangeApprovalAction(page, 'REJECTED', 'E2E ACT Manager rejection');
  await assertBudgetChangeNotificationReadState(page, approvalNotificationMatcher(proposal.id, workflowRow.ref_number), true);

  await loginBudgetChange(page, 'applicant_dept_mgr_bjs');
  await assertCurrentApproval(page, proposal.title, {
    status: 'REJECTED',
    currentApproval: 'ACT Manager',
    nextApproval: 'Engineering Manager'
  });
});

test('Applicant dept manager can request revision for drafter proposal', async ({ page }) => {
  await loginBudgetChange(page, 'drafter_bjs');
  const proposal = await createBudgetChangeProposal(page, drafterScenario, undefined, 'SUBMITTED_TO_MANAGER');
  const draftRow = await assertCurrentApproval(page, proposal.title, {
    status: 'SUBMITTED_TO_MANAGER'
  });

  await loginBudgetChange(page, 'applicant_dept_mgr_bjs');
  await openBudgetChangeProposalFromNotification(page, draftReviewNotificationMatcher(proposal.id, draftRow.ref_number));
  await submitBudgetChangeApprovalAction(page, 'REVISE', 'E2E manager revise drafter submission');
  await assertBudgetChangeNotificationReadState(page, draftReviewNotificationMatcher(proposal.id, draftRow.ref_number), true);

  await loginBudgetChange(page, 'drafter_bjs');
  await openBudgetChangeProposalFromNotification(page, revisionRequiredMatcher(proposal.id, draftRow.ref_number));
  await assertCurrentApproval(page, proposal.title, {
    status: 'REVISE'
  });
  await resubmitRevisionAsDrafter(page, proposal.id, draftRow.ref_number);
  await loginBudgetChange(page, 'applicant_dept_mgr_bjs');
  const resubmittedTask = draftReviewNotificationMatcher(proposal.id, draftRow.ref_number);
  await openBudgetChangeProposalFromNotification(page, resubmittedTask);
  await submitBudgetChangeApprovalAction(page, 'APPROVED', 'E2E manager accepts revised draft');
  await assertBudgetChangeNotificationReadState(page, resubmittedTask, true);
  await assertCurrentApproval(page, proposal.title, {status:'WAPPR',currentApproval:'ACT Manager',nextApproval:'Engineering Manager'});
});

test('Applicant dept manager can reject drafter proposal', async ({ page }) => {
  await loginBudgetChange(page, 'drafter_bjs');
  const proposal = await createBudgetChangeProposal(page, drafterScenario, undefined, 'SUBMITTED_TO_MANAGER');
  const draftRow = await assertCurrentApproval(page, proposal.title, {
    status: 'SUBMITTED_TO_MANAGER'
  });

  await loginBudgetChange(page, 'applicant_dept_mgr_bjs');
  await openBudgetChangeProposalFromNotification(page, draftReviewNotificationMatcher(proposal.id, draftRow.ref_number));
  await submitBudgetChangeApprovalAction(page, 'REJECTED', 'E2E manager reject drafter submission');
  await assertBudgetChangeNotificationReadState(page, draftReviewNotificationMatcher(proposal.id, draftRow.ref_number), true);

  await loginBudgetChange(page, 'drafter_bjs');
  await assertCurrentApproval(page, proposal.title, {
    status: 'REJECTED'
  });
});

async function submitDrafterProposalThroughManager(
  page: import('@playwright/test').Page,
  scenario: BudgetChangeCreateScenario
): Promise<{
  proposal: { id: number; title: string };
  draftRow: Awaited<ReturnType<typeof assertCurrentApproval>>;
  workflowRow: Awaited<ReturnType<typeof assertCurrentApproval>>;
}> {
  await loginBudgetChange(page, 'drafter_bjs');
  const proposal = await createBudgetChangeProposal(page, { ...scenario, applicant: 'drafter_bjs' }, undefined, 'SUBMITTED_TO_MANAGER');
  const draftRow = await assertCurrentApproval(page, proposal.title, {
    status: 'SUBMITTED_TO_MANAGER'
  });

  await loginBudgetChange(page, 'applicant_dept_mgr_bjs');
  await openBudgetChangeProposalFromNotification(page, draftReviewNotificationMatcher(proposal.id, draftRow.ref_number));
  await submitBudgetChangeApprovalAction(page, 'APPROVED', 'E2E manager approved drafter submission');
  await assertBudgetChangeNotificationReadState(page, draftReviewNotificationMatcher(proposal.id, draftRow.ref_number), true);

  const workflowRow = await assertCurrentApproval(page, proposal.title, {
    status: 'WAPPR',
    currentApproval: scenario.expectedCurrentApproval,
    nextApproval: scenario.expectedNextApproval,
    dynamicApproverNames: scenario.expectedDynamicApproverNames
  });

  return { proposal, draftRow, workflowRow };
}

async function assertStaffRevisionNotificationsUnread(
  page: import('@playwright/test').Page,
  proposalId: number,
  refNumber: string
): Promise<void> {
  await loginBudgetChange(page, 'drafter_bjs');
  await assertBudgetChangeNotificationReadState(page, revisionRequiredMatcher(proposalId, refNumber), false);

  await loginBudgetChange(page, 'applicant_dept_mgr_bjs');
  await assertBudgetChangeNotificationReadState(page, revisionRequiredMatcher(proposalId, refNumber), false);
}

async function assertStaffRevisionNotificationsRead(
  page: import('@playwright/test').Page,
  proposalId: number,
  refNumber: string
): Promise<void> {
  await loginBudgetChange(page, 'drafter_bjs');
  await assertBudgetChangeNotificationReadState(page, revisionRequiredMatcher(proposalId, refNumber), true);

  await loginBudgetChange(page, 'applicant_dept_mgr_bjs');
  await assertBudgetChangeNotificationReadState(page, revisionRequiredMatcher(proposalId, refNumber), true);
}

async function resubmitRevisionAsDrafter(
  page: import('@playwright/test').Page,
  proposalId: number,
  refNumber: string
): Promise<void> {
  await loginBudgetChange(page, 'drafter_bjs');
  await openBudgetChangeProposalFromNotification(page, revisionRequiredMatcher(proposalId, refNumber));
  await page.locator('#reason').fill(`E2E drafter revision resubmitted ${Date.now()}`);
  await page.locator('#comment').fill('E2E feedback: revised draft ready for review');

  const responsePromise = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname.replace(/\/$/, '') === `/budgetchange/api/${proposalId}/update` &&
      response.request().method() === 'PUT',
    { timeout: 60_000 }
  );
  await page.locator('button[data-status="SUBMITTED_TO_MANAGER"]').click();
  const response = await responsePromise;
  test.expect(response.ok(), `expected drafter revision update to succeed, got HTTP ${response.status()}`).toBeTruthy();
  await page.locator('.swal2-confirm').last().click({ timeout: 10_000 }).catch(() => undefined);
}

async function approveDrafterRevisionAsManager(
  page: import('@playwright/test').Page,
  proposalId: number,
  refNumber: string
): Promise<void> {
  await loginBudgetChange(page, 'applicant_dept_mgr_bjs');
  const matcher = {
    proposalId,
    titleIncludes: /(?:Draft Review Required:|Draft revision submitted by |Draft review required from )/i,
    messageIncludes: /(?:submitted a draft for your review|resubmitted a draft|draft)/i
  };
  await openBudgetChangeProposalFromNotification(page, matcher);
  await submitBudgetChangeApprovalAction(page, 'APPROVED', 'E2E manager approved drafter revision');
  await assertBudgetChangeNotificationReadState(page, matcher, true);

  await loginBudgetChange(page, 'applicant_dept_mgr_bjs');
  await assertBudgetChangeNotificationReadState(page, revisionRequiredMatcher(proposalId, refNumber), true);
}

function draftReviewNotificationMatcher(proposalId: number, refNumber: string) {
  return {
    proposalId,
    titleIncludes: /(?:Draft Review Required:|Draft Pending Review:|Draft review required from )/i,
    messageIncludes: /submitted a draft(?: for your review)?/i
  };
}

function approvalNotificationMatcher(proposalId: number, refNumber: string) {
  return {
    proposalId,
    titleIncludes: approvalRequiredTitlePattern,
    messageIncludes: /(?:sent this for your review|Please review and approve|review|approve)/i
  };
}

function revisionRequiredMatcher(proposalId: number, refNumber: string) {
  return {
    proposalId,
    titleIncludes: revisionRequiredTitlePattern
  };
}

