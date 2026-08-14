import { test } from '@playwright/test';
import {
  completePostForm41ApprovalsUntilPresidentDirector,
  completePostForm41Form40Approvals,
  completeVisibleForm41Queues,
  createForm41StaffQueue
} from './form41-helpers';
import {
  assertPmsNotification,
  assertProposalVisibleInPmsList,
  loginPms,
  openPmsNotification,
  submitApprovalAction
} from './helpers';

test.skip(({ browserName }) => browserName !== 'chromium', 'PMS workflow tests mutate data and run once.');
test.describe.configure({ mode: 'serial' });
test.setTimeout(2_700_000);

test('Form41 completes all parallel queues and returns to Engineering Manager approval', async ({ page }) => {
  const proposal = await createForm41StaffQueue(page, 'Implementation');

  await completeVisibleForm41Queues(page, proposal);

  await loginPms(page, 'eng_manager');
  await assertProposalVisibleInPmsList(page, proposal.title);
  await assertPmsNotification(page, {
    proposalId: proposal.id,
    action: 'approval_engineering_manager'
  }, 60_000);
});

test('Form41 approval returns to Form40 and reaches Finance Director through in-app notifications', async ({ page }) => {
  const proposal = await createForm41StaffQueue(page, 'Implementation');

  await completeVisibleForm41Queues(page, proposal);
  await completePostForm41Form40Approvals(page, proposal);
});

test('Budgetary Form41 approval returns to Form40 and reaches Finance Director through in-app notifications', async ({ page }) => {
  const proposal = await createForm41StaffQueue(page, 'Budgetary');

  await completeVisibleForm41Queues(page, proposal);
  await completePostForm41Form40Approvals(page, proposal);
});

test('President Director can request revision after Form41 completion', async ({ page }) => {
  const proposal = await createForm41StaffQueue(page, 'Implementation');

  await completeVisibleForm41Queues(page, proposal);
  await completePostForm41ApprovalsUntilPresidentDirector(page, proposal);

  await loginPms(page, 'president_director');
  await assertProposalVisibleInPmsList(page, proposal.title);
  const presidentNotification = await assertPmsNotification(page, {
    proposalId: proposal.id,
    action: 'approval_president_director'
  }, 60_000);
  await openPmsNotification(page, presidentNotification);
  await submitApprovalAction(page, 'REVISE', 'E2E President Director revision request');

  await loginPms(page, 'applicant');
  await assertProposalVisibleInPmsList(page, proposal.title);
  const revisionNotification = await assertPmsNotification(page, {
    proposalId: proposal.id,
    action: 'revision_form40'
  }, 60_000);
  await openPmsNotification(page, revisionNotification);
});





