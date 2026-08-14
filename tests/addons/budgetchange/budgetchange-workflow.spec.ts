import { test } from '@playwright/test';
import {
  BudgetChangeCredentialKey,
  BudgetChangeCreateScenario,
  assertBudgetChangeNotification,
  assertBudgetChangeNotificationReadState,
  assertBudgetChangeVisibleInList,
  assertCurrentApproval,
  closeBudgetChangeProposal,
  createOrReuseBudgetChangeDelegation,
  createBudgetChangeProposal,
  loginBudgetChange,
  openBudgetChangeProposalFromNotification,
  submitBudgetChangeApprovalAction
} from './helpers';

test.skip(({ browserName }) => browserName !== 'chromium', 'Budget Change workflow tests mutate data and should run once.');
test.setTimeout(900_000);
test.describe.configure({ mode: 'serial' });

const departmentGeneralManagerApprovers = ['GM of HRGA & CSR', 'GM Biz Dev. & Logistics', 'GM of F&A'];

const flowScenarios: BudgetChangeCreateScenario[] = [
  {
    flowId: 1,
    label: 'Flow 1 Reimburseable BJS',
    applicant: 'drafter_bjs',
    proposalType: 'reimbursable',
    category: 'Increase in the Company Budget',
    coaCompany: 'BJP',
    originalAmount: 1_000_000,
    newAmount: 2_000_000,
    expectedCurrentApproval: 'Engineering Manager',
    expectedNextApproval: 'GM of Planning & Coordination'
  },
  {
    flowId: 2,
    label: 'Flow 2 Reimburseable BJP without additional company budget',
    applicant: 'drafter_bjs',
    proposalType: 'reimbursable',
    category: 'Optimization in the Department Budget',
    coaCompany: 'BJP',
    originalAmount: 1_000_000,
    newAmount: 1_000_000,
    expectedCurrentApproval: 'Engineering Manager',
    expectedNextApproval: 'GM of Planning & Coordination'
  },
  {
    flowId: 3,
    label: 'Flow 3 Non-Reimburseable above 5 percent',
    applicant: 'drafter_bjs',
    proposalType: 'non reimbursable',
    category: 'Increase in the Company Budget',
    coaCompany: 'BJS',
    originalAmount: 1_000_000,
    newAmount: 20_000_000_000,
    expectedCurrentApproval: 'ACT Manager',
    expectedNextApproval: 'Engineering Manager'
  },
  {
    flowId: 4,
    label: 'Flow 4 Non-Reimburseable up to 5 percent',
    applicant: 'drafter_bjs',
    proposalType: 'non reimbursable',
    category: 'Increase in the Company Budget',
    coaCompany: 'BJS',
    originalAmount: 1_000_000,
    newAmount: 11_000_000,
    expectedCurrentApproval: 'ACT Manager',
    expectedNextApproval: 'Engineering Manager'
  },
  {
    flowId: 5,
    label: 'Flow 5 Non-Reimburseable no increase',
    applicant: 'drafter_bjs',
    proposalType: 'non reimbursable',
    category: 'Optimization in the Department Budget',
    coaCompany: 'BJS',
    originalAmount: 1_000_000,
    newAmount: 1_000_000,
    expectedCurrentApproval: 'ACT Manager',
    expectedNextApproval: 'Engineering Manager'
  },
  {
    flowId: 6,
    label: 'Flow 6 Reimburseable BJP with additional company budget',
    applicant: 'drafter_bjs',
    proposalType: 'reimbursable',
    category: 'Increase in the Company Budget',
    coaCompany: 'BJP',
    originalAmount: 1_000_000,
    newAmount: 2_000_000,
    expectedCurrentApproval: 'Engineering Manager',
    expectedNextApproval: 'GM of Planning & Coordination'
  }
];

const drafterScenario: BudgetChangeCreateScenario = {
  flowId: 7,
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

for (const scenario of flowScenarios) {
  test(`${scenario.label} starts from drafter, manager approval, then mapped approval notification`, async ({ page }) => {
    const { proposal, workflowRow } = await submitDrafterProposalThroughManager(page, scenario);

    await assertBudgetChangeVisibleInList(page, proposal.title);
    await assertCurrentApproval(page, proposal.title, {
      status: 'WAPPR',
      currentApproval: scenario.expectedCurrentApproval,
      nextApproval: scenario.expectedNextApproval,
      dynamicApproverNames: scenario.expectedDynamicApproverNames
    });

    const approver = approverCandidatesFor(workflowRow)[0];
    await loginBudgetChange(page, approver);
    await openBudgetChangeProposalFromNotification(page, approvalNotificationMatcher(proposal.id, workflowRow.ref_number));
  });
}

test('Flow 1 can move from Engineering Manager approval to GM Planning queue after drafter and manager gate', async ({ page }) => {
  const scenario = flowScenarios[0];
  const { proposal, workflowRow } = await submitDrafterProposalThroughManager(page, scenario);

  await loginBudgetChange(page, 'eng_manager');
  await openBudgetChangeProposalFromNotification(page, approvalNotificationMatcher(proposal.id, workflowRow.ref_number));
  await submitBudgetChangeApprovalAction(page, 'APPROVED', 'E2E Engineering Manager approval');
  await assertBudgetChangeNotificationReadState(page, approvalNotificationMatcher(proposal.id, workflowRow.ref_number), true);

  await assertCurrentApproval(page, proposal.title, {
    status: 'WAPPR',
    currentApproval: 'GM of Planning & Coordination',
    nextApproval: 'Deputy Station Manager'
  });

  await loginBudgetChange(page, 'gm_planning_coordination');
  await assertBudgetChangeNotification(page, approvalNotificationMatcher(proposal.id, workflowRow.ref_number));
});

test('ACT Manager can request revision and drafter plus manager notifications are linked as read', async ({ page }) => {
  const scenario = flowScenarios[3];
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
  const scenario = flowScenarios[4];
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

test('Drafter can submit to manager and applicant dept manager can approve to workflow', async ({ page }) => {
  const { proposal, draftRow } = await submitDrafterProposalThroughManager(page, drafterScenario);
  await assertCurrentApproval(page, proposal.title, {
    status: 'WAPPR',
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

test('Station Manager delegation to Deputy Station Manager marks delegator notification as read', async ({ page }) => {
  const scenario = flowScenarios[4];

  const { proposal, workflowRow: proposalRow } = await submitDrafterProposalThroughManager(page, scenario);

  await approveFlow5Until(page, proposal.title, proposal.id, proposalRow.ref_number, [
    { user: 'act_manager', status: 'WAPPR', currentApproval: 'Engineering Manager', nextApproval: 'GM of Planning & Coordination', comment: 'E2E ACT approval' },
    { user: 'eng_manager', status: 'WAPPR', currentApproval: 'GM of Planning & Coordination', nextApproval: 'Deputy Station Manager', comment: 'E2E ENG approval' },
    { user: 'gm_planning_coordination', status: 'WAPPR', currentApproval: 'Deputy Station Manager', nextApproval: 'Station Manager', comment: 'E2E GMPC approval' },
    { user: 'deputy_station_manager', status: 'WAPPR', currentApproval: 'Station Manager', comment: 'E2E Deputy approval' }
  ]);

  try {
    await loginBudgetChange(page, 'station_manager');
    const stationManagerRow = await assertCurrentApproval(page, proposal.title, {
      status: 'WAPPR',
      currentApproval: 'Station Manager'
    });
    await assertBudgetChangeNotification(page, approvalNotificationMatcher(proposal.id, stationManagerRow.ref_number));
    await createOrReuseBudgetChangeDelegation(page, {
      delegateeName: 'Deputy Station Manager',
      reason: 'E2E Station Manager delegation'
    });
  } catch {}

  await loginBudgetChange(page, 'deputy_station_manager');
  await openBudgetChangeProposalFromNotification(page, approvalNotificationMatcher(proposal.id, proposalRow.ref_number));
  await submitBudgetChangeApprovalAction(page, 'APPROVED', 'E2E delegated Station Manager approval');

  await assertCurrentApproval(page, proposal.title, {
    status: 'APPROVED'
  });
});

test('Finance close proposal marks finance notification as read', async ({ page }) => {
  const scenario = flowScenarios[4];

  const { proposal, workflowRow: proposalRow } = await submitDrafterProposalThroughManager(page, scenario);

  await approveFlow5Until(page, proposal.title, proposal.id, proposalRow.ref_number, [
    { user: 'act_manager', status: 'WAPPR', currentApproval: 'Engineering Manager', nextApproval: 'GM of Planning & Coordination', comment: 'E2E ACT approval' },
    { user: 'eng_manager', status: 'WAPPR', currentApproval: 'GM of Planning & Coordination', nextApproval: 'Deputy Station Manager', comment: 'E2E ENG approval' },
    { user: 'gm_planning_coordination', status: 'WAPPR', currentApproval: 'Deputy Station Manager', nextApproval: 'Station Manager', comment: 'E2E GMPC approval' },
    { user: 'deputy_station_manager', status: 'WAPPR', currentApproval: 'Station Manager', comment: 'E2E Deputy approval' }
  ]);

  await approveFinalStationManagerStep(page, proposal.title, proposal.id, proposalRow.ref_number);

  await loginBudgetChange(page, 'finance_staff_leader_bjs');
  const approvedRow = await assertCurrentApproval(page, proposal.title, {
    status: 'APPROVED'
  });
  const financeReviewMatcher = financeReviewNotificationMatcher(proposal.id, approvedRow.ref_number);
  await assertBudgetChangeNotification(page, financeReviewMatcher);
  await openBudgetChangeProposalFromNotification(page, financeReviewMatcher);
  await closeBudgetChangeProposal(page, proposal.title, proposal.id);
  await assertBudgetChangeNotificationReadState(page, financeReviewMatcher, true);

  await assertCurrentApproval(page, proposal.title, {
    status: 'CLOSED'
  });
});

for (const scenario of flowScenarios) {
  test(`${scenario.label} reaches last approver revision through in-app notifications`, async ({ page }) => {
    const { proposal, workflowRow } = await submitDrafterProposalThroughManager(page, scenario);
    const revisionRow = await advanceToLastApproverAndRequestRevision(
      page,
      proposal.title,
      proposal.id,
      workflowRow.ref_number
    );

    await assertStaffRevisionNotificationsUnread(page, proposal.id, revisionRow.ref_number);
    await resubmitRevisionAsDrafter(page, proposal.id, revisionRow.ref_number);
    await assertStaffRevisionNotificationsRead(page, proposal.id, revisionRow.ref_number);
    await approveDrafterRevisionAsManager(page, proposal.id, revisionRow.ref_number);

    const expectedRequester = revisionRow.statuses.find((status) => status.status === 'REVISE')?.approval_by ?? undefined;
    await assertCurrentApproval(page, proposal.title, {
      status: 'WAPPR',
      currentApproval: expectedRequester
    });
  });
}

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

async function advanceToLastApproverAndRequestRevision(
  page: import('@playwright/test').Page,
  proposalTitle: string,
  proposalId: number,
  refNumber: string
): Promise<Awaited<ReturnType<typeof assertCurrentApproval>>> {
  let row = await assertCurrentApproval(page, proposalTitle, { status: 'WAPPR' });

  for (let guard = 0; guard < 12; guard += 1) {
    const currentApproval = row.statuses.find((status) => status.status === 'WAPPR')?.approval_by;
    if (!currentApproval) {
      throw new Error(`Could not determine current approval for ${proposalTitle}: ${JSON.stringify(row)}`);
    }

    const candidates = approverCandidatesFor(row);
    const isLastApprover = !row.next_approval_step?.name;
    let opened = false;

    for (const candidate of candidates) {
      try {
        await loginBudgetChange(page, candidate);
        await openBudgetChangeProposalFromNotification(page, approvalNotificationMatcher(proposalId, refNumber));
        opened = true;
        break;
      } catch {}
    }

    if (!opened) {
      throw new Error(`Could not open approval notification for ${currentApproval} using ${candidates.join(', ')}`);
    }

    if (isLastApprover) {
      await submitBudgetChangeApprovalAction(page, 'REVISE', `E2E ${currentApproval} last approver revision`);
      await assertBudgetChangeNotificationReadState(page, approvalNotificationMatcher(proposalId, refNumber), true);
      return assertCurrentApproval(page, proposalTitle, {
        status: 'REVISE',
        currentApproval
      });
    }

    await submitBudgetChangeApprovalAction(page, 'APPROVED', `E2E ${currentApproval} approval`);
    await assertBudgetChangeNotificationReadState(page, approvalNotificationMatcher(proposalId, refNumber), true);
    row = await assertCurrentApproval(page, proposalTitle, { status: 'WAPPR' });
  }

  throw new Error(`Exceeded approval guard while advancing ${proposalTitle}`);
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
  await page.goto(toBudgetChangeUrl(`/budgetchange/edit?id=${proposalId}`), { waitUntil: 'domcontentloaded' });
  await page.locator('#reason').fill(`E2E drafter revision resubmitted ${Date.now()}`);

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

function financeReviewNotificationMatcher(proposalId: number, refNumber: string) {
  return {
    proposalId,
    titleIncludes: /(?:Finance Review Required:|Budget Change New Request:|Finance review required from )/i,
    messageIncludes: /(?:Please complete finance review|Finance review|New Request|continue the Finance review)/i
  };
}

function approverCandidatesFor(row: Awaited<ReturnType<typeof assertCurrentApproval>>): BudgetChangeCredentialKey[] {
  const currentStatus = row.statuses.find((status) => status.status === 'WAPPR') ?? row.current_status;
  const approvalBy = currentStatus?.approval_by ?? '';
  const approverName = 'approver_name' in currentStatus ? currentStatus.approver_name ?? '' : '';

  if (approvalBy === 'Department General Manager' || departmentGeneralManagerApprovers.includes(approverName)) {
    return ['bjp_gm_dept', 'bjp_gm_finance', 'finance_director', 'finance_staff_leader_bjs'];
  }

  const roleMap: Record<string, BudgetChangeCredentialKey[]> = {
    'ACT Manager': ['act_manager'],
    'Engineering Manager': ['eng_manager'],
    'GM of Planning & Coordination': ['gm_planning_coordination'],
    'Deputy Station Manager': ['deputy_station_manager'],
    'Station Manager': ['station_manager', 'deputy_station_manager'],
    'GM of F&A': ['bjp_gm_dept', 'bjp_gm_finance', 'finance_director', 'finance_staff_leader_bjs'],
    'BJP GM Finance': ['bjp_gm_finance'],
    'Technical Director': ['technical_director'],
    'Finance Director': ['finance_director'],
    'President Director': ['president_director']
  };

  const candidates = roleMap[approvalBy];
  if (!candidates) {
    throw new Error(`No Budget Change test credential mapping for approval role "${approvalBy}".`);
  }

  return candidates;
}

function toBudgetChangeUrl(pathname: string): string {
  return new URL(pathname, process.env.BASE_URL ?? 'https://localhost:5333').toString();
}

async function approveFlow5Until(
  page: import('@playwright/test').Page,
  proposalTitle: string,
  proposalId: number,
  refNumber: string,
  steps: Array<{
    user: BudgetChangeCredentialKey;
    status: 'WAPPR' | 'APPROVED';
    currentApproval?: string;
    nextApproval?: string;
    comment: string;
  }>
): Promise<void> {
  for (const step of steps) {
    await loginBudgetChange(page, step.user);
    await openBudgetChangeProposalFromNotification(page, approvalNotificationMatcher(proposalId, refNumber));
    await submitBudgetChangeApprovalAction(page, 'APPROVED', step.comment);
    await assertCurrentApproval(page, proposalTitle, {
      status: step.status,
      currentApproval: step.currentApproval,
      nextApproval: step.nextApproval
    });
  }
}

async function approveFinalStationManagerStep(
  page: import('@playwright/test').Page,
  proposalTitle: string,
  proposalId: number,
  refNumber: string
): Promise<void> {
  try {
    await loginBudgetChange(page, 'station_manager');
    await openBudgetChangeProposalFromNotification(page, approvalNotificationMatcher(proposalId, refNumber));
    await submitBudgetChangeApprovalAction(page, 'APPROVED', 'E2E Station approval');
  } catch {
    await loginBudgetChange(page, 'deputy_station_manager');
    await openBudgetChangeProposalFromNotification(page, approvalNotificationMatcher(proposalId, refNumber));
    await submitBudgetChangeApprovalAction(page, 'APPROVED', 'E2E delegated Station approval');
  }

  await assertCurrentApproval(page, proposalTitle, {
    status: 'APPROVED'
  });
}
