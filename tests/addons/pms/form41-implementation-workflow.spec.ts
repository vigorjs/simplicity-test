import { assertForm41HistoryModal } from './form41-history';
import { expect } from '@playwright/test';
import { test } from './fixtures';
import {
  assignForm41Staff,
  createForm41StaffQueue,
  getForm41BranchSpecs,
  openForm41Task,
  reviewForm41Item,
  submitAssignedForm41
} from './form41-helpers';

test.skip(({ browserName }) => browserName !== 'chromium', 'PMS workflow tests mutate data and run once.');
test.describe.configure({ mode: 'serial' });
test.beforeEach(async () => {
  test.setTimeout(600_000);
});

test('Implementation Others follows the configured leader and staff revision workflow', async ({ page }) => {
  const proposal = await createForm41StaffQueue(page, 'Implementation');
  const branches = getForm41BranchSpecs('Implementation');
  const engBranch = branches.find(branch => branch.category === 'ENG')!;

  await openForm41Task(page, 'eng_staff', proposal, 'work_form41');
  const item = page.locator('.review-card[data-label*="associated project"]');
  await expect(item).toHaveCount(1);
  const department = await item.getAttribute('data-department');
  expect(['ENG', 'APPLICANT', 'OTHERS'], 'Configured Others department must have test actors').toContain(department);
  const branch = branches.find(candidate => candidate.category === department)!;
  const itemId = Number(await item.locator('.field-history-btn').getAttribute('data-entry-id'));
  expect(itemId).toBeGreaterThan(0);
  await submitAssignedForm41(page, engBranch);

  if (department !== 'ENG') {
    await openForm41Task(page, branch.leader, proposal, 'assignment_staff');
    await assignForm41Staff(page, 'applicant', /^Applicant$/i, department === 'OTHERS');
    await openForm41Task(page, branch.staff, proposal, 'work_form41');
    await expect(page.locator(`#entry-${itemId}`)).toBeAttached();
    await submitAssignedForm41(page, department === 'OTHERS'
      ? { ...branch, additionalCategories: ['APPLICANT'] }
      : branch);
  }

  await openForm41Task(page, branch.leader, proposal, 'approval_form41');
  const revisionComment = `E2E ${branch.label} leader requests implementation correction`;
  await reviewForm41Item(page, itemId, 'revision', revisionComment);
  await openForm41Task(page, branch.staff, proposal, 'revision_form41', { proposal41Id: itemId });
  const feedback = 'E2E correction for configured Others item';
  await submitAssignedForm41(page, branch, { isRevision: true, feedbackByItem: { [itemId]: feedback } });
  await openForm41Task(page, branch.leader, proposal, 'approval_form41');
  const history = await assertForm41HistoryModal(page, page.locator(`#entry-${itemId}`));
  expect(history.some(event => event.comment === revisionComment)).toBe(true);
  expect(history.some(event => event.comment === feedback)).toBe(true);
  await reviewForm41Item(page, itemId, 'approved');
});
