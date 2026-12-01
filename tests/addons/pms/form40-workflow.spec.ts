import { Page } from '@playwright/test';
import { test } from './fixtures';
import {
  assertPmsNotification,
  assertProposalVisibleInPmsList,
  assignEngineeringLeader,
  assignEngineeringStaffForForm41,
  createBudgetaryProposal,
  loginPms,
  openPmsNotification,
  pmsApprovalRequiredTitlePattern,
  pmsForm41AssignmentTitlePattern,
  pmsLeaderAssignmentTitlePattern,
  pmsProposalRejectedTitlePattern,
  resubmitProposal,
  submitApprovalAction
} from './helpers';

test.skip(({ browserName }) => browserName !== 'chromium', 'Form40 workflow tests mutate PMS data and should run once.');
test.setTimeout(300_000);
test.describe.configure({ mode: 'serial' });

test('Form40 can move from Applicant submission to Dept Leader approval and Dept Manager queue', async ({ page }) => {
  const proposal = await createSubmittedProposal(page);

  await loginPms(page, 'applicant_dept_lead');
  await assertProposalVisibleInPmsList(page, proposal.title);
  const leaderNotification = await assertPmsNotification(page, {
    proposalId: proposal.id,
    action: 'approval_form40',
    titleIncludes: pmsApprovalRequiredTitlePattern
  });
  await openPmsNotification(page, leaderNotification);
  await submitApprovalAction(page, 'APPROVED', 'E2E Dept Leader approval');

  await loginPms(page, 'applicant_dept_mgr');
  await assertProposalVisibleInPmsList(page, proposal.title);
  const managerQueueNotification = await assertPmsNotification(page, {
    proposalId: proposal.id,
    action: 'approval_manager_form40',
    titleIncludes: pmsApprovalRequiredTitlePattern
  });
  await openPmsNotification(page, managerQueueNotification);
});

test('Form40 can move from Dept Manager approval to ENG Manager assignment queue', async ({ page }) => {
  const proposal = await createLeaderApprovedProposal(page);

  await loginPms(page, 'applicant_dept_mgr');
  await assertProposalVisibleInPmsList(page, proposal.title);
  const managerNotification = await assertPmsNotification(page, {
    proposalId: proposal.id,
    action: 'approval_manager_form40',
    titleIncludes: pmsApprovalRequiredTitlePattern
  });
  await openPmsNotification(page, managerNotification);
  await submitApprovalAction(page, 'APPROVED', 'E2E Dept Manager approval');

  await loginPms(page, 'eng_manager');
  await assertProposalVisibleInPmsList(page, proposal.title);
  const engManagerQueueNotification = await assertPmsNotification(page, {
    proposalId: proposal.id,
    action: 'assignment_leader',
    titleIncludes: pmsLeaderAssignmentTitlePattern
  });
  await openPmsNotification(page, engManagerQueueNotification);
});

test('Dept Leader can request revision and Applicant can resubmit the proposal', async ({ page }) => {
  const proposal = await createSubmittedProposal(page);

  await loginPms(page, 'applicant_dept_lead');
  await assertProposalVisibleInPmsList(page, proposal.title);
  const leaderNotification = await assertPmsNotification(page, {
    proposalId: proposal.id,
    action: 'approval_form40'
  });
  await openPmsNotification(page, leaderNotification);
  await submitApprovalAction(page, 'REVISE', 'E2E Dept Leader revision request');

  await loginPms(page, 'applicant');
  await assertProposalVisibleInPmsList(page, proposal.title);
  const applicantRevisionNotification = await assertPmsNotification(page, {
    proposalId: proposal.id,
    action: 'revision_form40'
  });
  await openPmsNotification(page, applicantRevisionNotification);
  await resubmitProposal(page, 'E2E Applicant resubmit after Dept Leader revision');

  await loginPms(page, 'applicant_dept_lead');
  await assertProposalVisibleInPmsList(page, proposal.title);
  const resubmittedNotification = await assertPmsNotification(page, {
    proposalId: proposal.id,
    action: 'approval_form40',
    isRead: false,
    messageIncludes: /submitted a revision for your review/i
  });
  await openPmsNotification(page, resubmittedNotification);
});

test('Dept Leader can reject a proposal and Applicant receives rejection notification', async ({ page }) => {
  const proposal = await createSubmittedProposal(page);

  await loginPms(page, 'applicant_dept_lead');
  await assertProposalVisibleInPmsList(page, proposal.title);
  const leaderNotification = await assertPmsNotification(page, {
    proposalId: proposal.id,
    action: 'approval_form40'
  });
  await openPmsNotification(page, leaderNotification);
  await submitApprovalAction(page, 'REJECTED', 'E2E Dept Leader rejection');

  await loginPms(page, 'applicant');
  await assertProposalVisibleInPmsList(page, proposal.title);
  const rejectedNotification = await assertPmsNotification(page, {
    proposalId: proposal.id,
    action: 'rejected_form40',
    titleIncludes: pmsProposalRejectedTitlePattern
  });
  await openPmsNotification(page, rejectedNotification);
});

test('Dept Manager can request revision and Applicant can resubmit the proposal', async ({ page }) => {
  const proposal = await createLeaderApprovedProposal(page);

  await loginPms(page, 'applicant_dept_mgr');
  await assertProposalVisibleInPmsList(page, proposal.title);
  const managerNotification = await assertPmsNotification(page, {
    proposalId: proposal.id,
    action: 'approval_manager_form40'
  });
  await openPmsNotification(page, managerNotification);
  await submitApprovalAction(page, 'REVISE', 'E2E Dept Manager revision request');

  await loginPms(page, 'applicant');
  await assertProposalVisibleInPmsList(page, proposal.title);
  const applicantRevisionNotification = await assertPmsNotification(page, {
    proposalId: proposal.id,
    action: 'revision_form40'
  });
  await openPmsNotification(page, applicantRevisionNotification);
  await resubmitProposal(page, 'E2E Applicant resubmit after Dept Manager revision');

  await loginPms(page, 'applicant_dept_mgr');
  await assertProposalVisibleInPmsList(page, proposal.title);
  const resubmittedNotification = await assertPmsNotification(page, {
    proposalId: proposal.id,
    action: 'approval_manager_form40',
    isRead: false,
    messageIncludes: /submitted a revision for your review/i
  });
  await openPmsNotification(page, resubmittedNotification);
});

test('Dept Manager can reject a proposal and Applicant receives rejection notification', async ({ page }) => {
  const proposal = await createLeaderApprovedProposal(page);

  await loginPms(page, 'applicant_dept_mgr');
  await assertProposalVisibleInPmsList(page, proposal.title);
  const managerNotification = await assertPmsNotification(page, {
    proposalId: proposal.id,
    action: 'approval_manager_form40'
  });
  await openPmsNotification(page, managerNotification);
  await submitApprovalAction(page, 'REJECTED', 'E2E Dept Manager rejection');

  await loginPms(page, 'applicant');
  await assertProposalVisibleInPmsList(page, proposal.title);
  const rejectedNotification = await assertPmsNotification(page, {
    proposalId: proposal.id,
    action: 'rejected_form40',
    titleIncludes: pmsProposalRejectedTitlePattern
  });
  await openPmsNotification(page, rejectedNotification);
});

test('ENG Manager can assign ENG Leader and ENG Leader can assign Form41 to ENG Staff', async ({ page }) => {
  const proposal = await createManagerApprovedProposal(page);

  await loginPms(page, 'eng_manager');
  await assertProposalVisibleInPmsList(page, proposal.title);
  const engManagerNotification = await assertPmsNotification(page, {
    proposalId: proposal.id,
    action: 'assignment_leader',
    titleIncludes: pmsLeaderAssignmentTitlePattern
  });
  await openPmsNotification(page, engManagerNotification);
  await assignEngineeringLeader(page);

  await loginPms(page, 'eng_leader');
  await assertProposalVisibleInPmsList(page, proposal.title);
  const engLeaderNotification = await assertPmsNotification(page, {
    proposalId: proposal.id,
    action: 'assignment_staff',
    titleIncludes: pmsLeaderAssignmentTitlePattern
  });
  await openPmsNotification(page, engLeaderNotification);
  await assignEngineeringStaffForForm41(page);
  await assertPmsNotification(page, {
    proposalId: proposal.id,
    action: 'assignment_leader',
    titleIncludes: pmsLeaderAssignmentTitlePattern,
    isRead: true
  });

  await loginPms(page, 'eng_staff');
  await assertProposalVisibleInPmsList(page, proposal.title);
  const engStaffNotification = await assertPmsNotification(page, {
    proposalId: proposal.id,
    action: 'work_form41',
    titleIncludes: pmsForm41AssignmentTitlePattern
  });
  await openPmsNotification(page, engStaffNotification);
});

async function createSubmittedProposal(page: Page) {
  await loginPms(page, 'applicant');
  return createBudgetaryProposal(page);
}

async function createLeaderApprovedProposal(page: Page) {
  const proposal = await createSubmittedProposal(page);

  await loginPms(page, 'applicant_dept_lead');
  const notification = await assertPmsNotification(page, {
    proposalId: proposal.id,
    action: 'approval_form40'
  });
  await openPmsNotification(page, notification);
  await submitApprovalAction(page, 'APPROVED', 'E2E Dept Leader approval setup');

  return proposal;
}

async function createManagerApprovedProposal(page: Page) {
  const proposal = await createLeaderApprovedProposal(page);

  await loginPms(page, 'applicant_dept_mgr');
  const notification = await assertPmsNotification(page, {
    proposalId: proposal.id,
    action: 'approval_manager_form40'
  });
  await openPmsNotification(page, notification);
  await submitApprovalAction(page, 'APPROVED', 'E2E Dept Manager approval setup');

  return proposal;
}
