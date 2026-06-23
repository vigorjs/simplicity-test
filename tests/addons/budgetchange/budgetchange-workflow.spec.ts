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
  openBudgetChangeProposal,
  submitBudgetChangeApprovalAction
} from './helpers';

test.skip(({ browserName }) => browserName !== 'chromium', 'Budget Change workflow tests mutate data and should run once.');
test.setTimeout(480_000);
test.describe.configure({ mode: 'serial' });

const departmentGeneralManagerApprovers = ['GM of HRGA & CSR', 'GM Biz Dev. & Logistics', 'GM of F&A'];

const flowScenarios: BudgetChangeCreateScenario[] = [
  {
    flowId: 1,
    label: 'Flow 1 Reimburseable BJS',
    applicant: 'applicant_dept_mgr_bjs',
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
    applicant: 'applicant_dept_mgr_bjp',
    category: 'Optimization in the Department Budget',
    coaCompany: 'BJP',
    originalAmount: 1_000_000,
    newAmount: 1_000_000,
    expectedCurrentApproval: 'Department General Manager',
    expectedNextApproval: 'GM of F&A',
    expectedDynamicApproverNames: departmentGeneralManagerApprovers
  },
  {
    flowId: 3,
    label: 'Flow 3 Non-Reimburseable above 5 percent',
    applicant: 'applicant_dept_mgr_bjs',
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
    applicant: 'applicant_dept_mgr_bjs',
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
    applicant: 'applicant_dept_mgr_bjs',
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
    applicant: 'applicant_dept_mgr_bjp',
    category: 'Increase in the Company Budget',
    coaCompany: 'BJP',
    originalAmount: 1_000_000,
    newAmount: 2_000_000,
    expectedCurrentApproval: 'Department General Manager',
    expectedNextApproval: 'GM of F&A',
    expectedDynamicApproverNames: departmentGeneralManagerApprovers
  }
];

for (const scenario of flowScenarios) {
  test(`${scenario.label} starts at the mapped approval step`, async ({ page }) => {
    await loginBudgetChange(page, scenario.applicant);
    const proposal = await createBudgetChangeProposal(page, scenario);

    await assertBudgetChangeVisibleInList(page, proposal.title);
    await assertCurrentApproval(page, proposal.title, {
      status: 'WAPPR',
      currentApproval: scenario.expectedCurrentApproval,
      nextApproval: scenario.expectedNextApproval,
      dynamicApproverNames: scenario.expectedDynamicApproverNames
    });
  });
}

test('Flow 2 approver receives in-app notification after applicant submission', async ({ page }) => {
  const scenario = flowScenarios[1];

  await loginBudgetChange(page, scenario.applicant);
  const proposal = await createBudgetChangeProposal(page, scenario);
  const row = await assertCurrentApproval(page, proposal.title, {
    status: 'WAPPR',
    currentApproval: 'Department General Manager',
    nextApproval: 'GM of F&A',
    dynamicApproverNames: departmentGeneralManagerApprovers
  });

  await loginBudgetChange(page, 'bjp_gm_dept');
  await assertBudgetChangeNotification(page, {
    proposalId: proposal.id,
    titleIncludes: `Budget Change Approval Required: ${row.ref_number}`,
    messageIncludes: row.ref_number
  });
});

test('Flow 3 approver receives in-app notification after applicant submission', async ({ page }) => {
  const scenario = flowScenarios[2];

  await loginBudgetChange(page, scenario.applicant);
  const proposal = await createBudgetChangeProposal(page, scenario);
  const row = await assertCurrentApproval(page, proposal.title, {
    status: 'WAPPR',
    currentApproval: 'ACT Manager',
    nextApproval: 'Engineering Manager'
  });

  await loginBudgetChange(page, 'act_manager');
  await assertBudgetChangeNotification(page, {
    proposalId: proposal.id,
    titleIncludes: `Budget Change Approval Required: ${row.ref_number}`,
    messageIncludes: row.ref_number
  });
});

test('Flow 1 can move from Engineering Manager approval to GM Planning queue', async ({ page }) => {
  const scenario = flowScenarios[0];

  await loginBudgetChange(page, scenario.applicant);
  const proposal = await createBudgetChangeProposal(page, scenario);
  await assertCurrentApproval(page, proposal.title, {
    status: 'WAPPR',
    currentApproval: 'Engineering Manager',
    nextApproval: 'GM of Planning & Coordination'
  });

  await loginBudgetChange(page, 'eng_manager');
  await assertBudgetChangeVisibleInList(page, proposal.title);
  await openBudgetChangeProposal(page, proposal.id);
  await submitBudgetChangeApprovalAction(page, 'APPROVED', 'E2E Engineering Manager approval');

  await assertCurrentApproval(page, proposal.title, {
    status: 'WAPPR',
    currentApproval: 'GM of Planning & Coordination',
    nextApproval: 'Deputy Station Manager'
  });
});

test('ACT Manager can request revision and applicant sees REVISE status', async ({ page }) => {
  const scenario = flowScenarios[3];

  await loginBudgetChange(page, scenario.applicant);
  const proposal = await createBudgetChangeProposal(page, scenario);

  await loginBudgetChange(page, 'act_manager');
  await assertBudgetChangeVisibleInList(page, proposal.title);
  await openBudgetChangeProposal(page, proposal.id);
  await submitBudgetChangeApprovalAction(page, 'REVISE', 'E2E ACT Manager revision request');

  await loginBudgetChange(page, scenario.applicant);
  await assertBudgetChangeVisibleInList(page, proposal.title);
  await assertCurrentApproval(page, proposal.title, {
    status: 'REVISE',
    currentApproval: 'ACT Manager',
    nextApproval: 'Engineering Manager'
  });
});

test('ACT Manager can reject and applicant sees REJECTED status', async ({ page }) => {
  const scenario = flowScenarios[4];

  await loginBudgetChange(page, scenario.applicant);
  const proposal = await createBudgetChangeProposal(page, scenario);
  const row = await assertCurrentApproval(page, proposal.title, {
    status: 'WAPPR',
    currentApproval: 'ACT Manager',
    nextApproval: 'Engineering Manager'
  });

  await loginBudgetChange(page, 'act_manager');
  await assertBudgetChangeVisibleInList(page, proposal.title);
  await openBudgetChangeProposal(page, proposal.id);
  await submitBudgetChangeApprovalAction(page, 'REJECTED', 'E2E ACT Manager rejection');

  await loginBudgetChange(page, scenario.applicant);
  await assertBudgetChangeVisibleInList(page, proposal.title);
  await assertCurrentApproval(page, proposal.title, {
    status: 'REJECTED',
    currentApproval: 'ACT Manager',
    nextApproval: 'Engineering Manager'
  });
  await assertBudgetChangeNotification(page, {
    proposalId: proposal.id,
    titleIncludes: `Budget Change Request Rejected: ${row.ref_number}`,
    messageIncludes: /rejected your Budget Change proposal/i
  });
});

test('Station Manager delegation to Deputy Station Manager marks delegator notification as read', async ({ page }) => {
  const scenario = flowScenarios[4];

  await loginBudgetChange(page, scenario.applicant);
  const proposal = await createBudgetChangeProposal(page, scenario);

  await approveFlow5Until(page, proposal.title, proposal.id, [
    { user: 'act_manager', status: 'WAPPR', currentApproval: 'Engineering Manager', nextApproval: 'GM of Planning & Coordination', comment: 'E2E ACT approval' },
    { user: 'eng_manager', status: 'WAPPR', currentApproval: 'GM of Planning & Coordination', nextApproval: 'Deputy Station Manager', comment: 'E2E ENG approval' },
    { user: 'gm_planning_coordination', status: 'WAPPR', currentApproval: 'Deputy Station Manager', nextApproval: 'Station Manager', comment: 'E2E GMPC approval' },
    { user: 'deputy_station_manager', status: 'WAPPR', currentApproval: 'Station Manager', comment: 'E2E Deputy approval' }
  ]);

  await loginBudgetChange(page, 'station_manager');
  const stationManagerRow = await assertCurrentApproval(page, proposal.title, {
    status: 'WAPPR',
    currentApproval: 'Station Manager'
  });
  await assertBudgetChangeNotificationReadState(page, {
    titleIncludes: `Budget Change Approval Required: ${stationManagerRow.ref_number}`,
    messageIncludes: stationManagerRow.ref_number
  }, false);
  await createOrReuseBudgetChangeDelegation(page, {
    delegateeName: 'Deputy Station Manager',
    reason: 'E2E Station Manager delegation'
  });

  await loginBudgetChange(page, 'deputy_station_manager');
  await assertBudgetChangeVisibleInList(page, proposal.title);
  await openBudgetChangeProposal(page, proposal.id);
  await submitBudgetChangeApprovalAction(page, 'APPROVED', 'E2E delegated Station Manager approval');

  await assertCurrentApproval(page, proposal.title, {
    status: 'APPROVED'
  });

  await loginBudgetChange(page, 'station_manager');
  await assertBudgetChangeNotificationReadState(page, {
    titleIncludes: `Budget Change Approval Required: ${stationManagerRow.ref_number}`,
    messageIncludes: stationManagerRow.ref_number
  }, true);
});

test('Finance close proposal marks finance notification as read', async ({ page }) => {
  const scenario = flowScenarios[4];

  await loginBudgetChange(page, scenario.applicant);
  const proposal = await createBudgetChangeProposal(page, scenario);

  await approveFlow5Until(page, proposal.title, proposal.id, [
    { user: 'act_manager', status: 'WAPPR', currentApproval: 'Engineering Manager', nextApproval: 'GM of Planning & Coordination', comment: 'E2E ACT approval' },
    { user: 'eng_manager', status: 'WAPPR', currentApproval: 'GM of Planning & Coordination', nextApproval: 'Deputy Station Manager', comment: 'E2E ENG approval' },
    { user: 'gm_planning_coordination', status: 'WAPPR', currentApproval: 'Deputy Station Manager', nextApproval: 'Station Manager', comment: 'E2E GMPC approval' },
    { user: 'deputy_station_manager', status: 'WAPPR', currentApproval: 'Station Manager', comment: 'E2E Deputy approval' },
    { user: 'station_manager', status: 'APPROVED', comment: 'E2E Station approval' }
  ]);

  await loginBudgetChange(page, 'finance_staff_leader_bjs');
  const approvedRow = await assertCurrentApproval(page, proposal.title, {
    status: 'APPROVED'
  });
  await assertBudgetChangeNotificationReadState(page, {
    titleIncludes: `Budget Change New Request: ${approvedRow.ref_number}`,
    messageIncludes: approvedRow.ref_number
  }, false);
  await closeBudgetChangeProposal(page, proposal.title, proposal.id);

  await assertCurrentApproval(page, proposal.title, {
    status: 'CLOSED'
  });
  await assertBudgetChangeNotificationReadState(page, {
    titleIncludes: `Budget Change New Request: ${approvedRow.ref_number}`,
    messageIncludes: approvedRow.ref_number
  }, true);
});

async function approveFlow5Until(
  page: import('@playwright/test').Page,
  proposalTitle: string,
  proposalId: number,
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
    await assertBudgetChangeVisibleInList(page, proposalTitle);
    await openBudgetChangeProposal(page, proposalId);
    await submitBudgetChangeApprovalAction(page, 'APPROVED', step.comment);
    await assertCurrentApproval(page, proposalTitle, {
      status: step.status,
      currentApproval: step.currentApproval,
      nextApproval: step.nextApproval
    });
  }
}
