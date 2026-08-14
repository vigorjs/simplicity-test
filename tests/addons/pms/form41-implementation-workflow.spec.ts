import { test } from '@playwright/test';
import {
  assignForm41Staff,
  createForm41StaffQueue,
  openForm41Task,
  reviewFirstForm41Item,
  submitAssignedForm41
} from './form41-helpers';
import {
  assertPmsNotification,
  assertProposalVisibleInPmsList,
  loginPms,
  openPmsNotification,
  pmsForm41ReviewRequiredTitlePattern
} from './helpers';

test.skip(({ browserName }) => browserName !== 'chromium', 'PMS workflow tests mutate data and run once.');
test.describe.configure({ mode: 'serial' });
test.setTimeout(600_000);

test('Implementation Others flows through Applicant Dept Leader and Applicant notifications', async ({ page }) => {
  const proposal = await createForm41StaffQueue(page, 'Implementation');

  await openForm41Task(page, 'eng_staff', proposal, 'work_form41');
  await submitAssignedForm41(page);

  await loginPms(page, 'applicant_dept_lead');
  await assertProposalVisibleInPmsList(page, proposal.title);
  const leaderAssignment = await assertPmsNotification(page, {
    proposalId: proposal.id,
    action: 'work_form41',
    titleIncludes: pmsForm41ReviewRequiredTitlePattern
  }, 60_000);
  await openPmsNotification(page, leaderAssignment);
  await assignForm41Staff(page, 'others', /Applicant/i);

  await openForm41Task(page, 'applicant', proposal, 'work_form41');
  await submitAssignedForm41(page);

  await loginPms(page, 'applicant_dept_lead');
  await assertProposalVisibleInPmsList(page, proposal.title);
  const reviewNotification = await assertPmsNotification(page, {
    proposalId: proposal.id,
    action: 'work_form41',
    titleIncludes: pmsForm41ReviewRequiredTitlePattern,
    messageIncludes: /^Applicant submitted/i
  }, 60_000);
  await openPmsNotification(page, reviewNotification);
  const revisedItemId = await reviewFirstForm41Item(
    page,
    'revision',
    'E2E Applicant Department Leader requests implementation correction'
  );

  await loginPms(page, 'applicant');
  await assertProposalVisibleInPmsList(page, proposal.title);
  const revisionNotification = await assertPmsNotification(page, {
    proposalId: proposal.id,
    proposal41Id: revisedItemId,
    action: 'revision_form41'
  }, 60_000);
  await openPmsNotification(page, revisionNotification);
});
