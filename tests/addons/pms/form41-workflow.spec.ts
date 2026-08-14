import { test } from '@playwright/test';
import {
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
  pmsLeaderAssignmentTitlePattern
} from './helpers';

test.skip(({ browserName }) => browserName !== 'chromium', 'PMS workflow tests mutate data and run once.');
test.describe.configure({ mode: 'serial' });
test.setTimeout(600_000);

test('Form41 ENG revision notifies staff and can be resubmitted for leader review', async ({ page }) => {
  const proposal = await createForm41StaffQueue(page);

  const assignment = await openForm41Task(page, 'eng_staff', proposal, 'work_form41');
  await submitAssignedForm41(page);

  await loginPms(page, 'eng_leader');
  await assertProposalVisibleInPmsList(page, proposal.title);
  const leaderNotification = await assertPmsNotification(page, {
    proposalId: proposal.id,
    action: 'work_form41',
    titleIncludes: pmsLeaderAssignmentTitlePattern
  }, 60_000);
  await openPmsNotification(page, leaderNotification);
  const revisedItemId = await reviewFirstForm41Item(
    page,
    'revision',
    'E2E Engineering Leader requests Form41 correction'
  );

  await loginPms(page, 'eng_staff');
  await assertProposalVisibleInPmsList(page, proposal.title);
  const revision = await assertPmsNotification(page, {
    proposalId: proposal.id,
    proposal41Id: revisedItemId,
    action: 'revision_form41'
  }, 60_000);
  await openPmsNotification(page, revision);
  await submitAssignedForm41(page);

  await loginPms(page, 'eng_leader');
  await assertProposalVisibleInPmsList(page, proposal.title);
  const resubmittedReviewNotification = await assertPmsNotification(page, {
    proposalId: proposal.id,
    action: 'work_form41',
    titleIncludes: pmsLeaderAssignmentTitlePattern
  }, 60_000);
  await openPmsNotification(page, resubmittedReviewNotification);

  test.info().annotations.push({
    type: 'form41-assignment',
    description: `Initial assignment notification ${assignment.id}`
  });
});
