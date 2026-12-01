import { expect } from '@playwright/test';
import { test } from './fixtures';
import {
  completePostForm41ApprovalsUntilPresidentDirector,
  completePostForm41Form40Approvals,
  approveForm40FromNotification,
  completeForm41BranchesSerially,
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
test.beforeEach(async () => {
  test.setTimeout(2_700_000);
});

test('Form41 approval returns to Form40 and reaches Finance Director through in-app notifications', async ({ page }) => {
  const proposal = await createForm41StaffQueue(page, 'Implementation');

  await completeForm41BranchesSerially(page, proposal, 'Implementation');
  await completePostForm41Form40Approvals(page, proposal);
});

test('Budgetary Form41 approval returns to Form40 and reaches Finance Director through in-app notifications', async ({ page }) => {
  const proposal = await createForm41StaffQueue(page, 'Budgetary');

  await completeForm41BranchesSerially(page, proposal, 'Budgetary');
  await completePostForm41Form40Approvals(page, proposal);
});

test('President Director can request revision after Form41 completion', async ({ page }) => {
  const proposal = await createForm41StaffQueue(page, 'Implementation');

  await completeForm41BranchesSerially(page, proposal, 'Implementation');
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


const bjsActors = [
  ['station_manager', 'approval_station_manager', 'approval-station-manager'],
  ['deputy_station_manager', 'approval_deputy_station_manager', 'approval-deputy-station-manager'],
  ['gm_planning_coordination', 'approval_general_manager', 'approval-general-manager']
] as const;
// Station Manager represents a revision while the other two BJS members approve.
const [revisingActor, action] = bjsActors[0];
test('BJS Station Manager revision does not block the other approvers', async ({ page }) => {
  const proposal = await createForm41StaffQueue(page, 'Implementation');
  await completeForm41BranchesSerially(page, proposal, 'Implementation');
  await approveForm40FromNotification(page, 'eng_manager', proposal, 'approval_engineering_manager');
  await loginPms(page, revisingActor);
  await assertProposalVisibleInPmsList(page, proposal.title);
  await openPmsNotification(page, await assertPmsNotification(page, { proposalId: proposal.id, action }));
  const comment = `E2E revision requested by ${revisingActor}`;
  await submitApprovalAction(page, 'REVISE', comment);
  for (const [actor, nextAction, path] of bjsActors.filter(([actor]) => actor !== revisingActor)) {
    await loginPms(page, actor);
    await assertProposalVisibleInPmsList(page, proposal.title);
    await expect(page.locator('#pmsTable > tbody > tr').filter({ hasText: proposal.title }).locator(`a[href*="${path}"]`)).toBeVisible();
    await openPmsNotification(page, await assertPmsNotification(page, { proposalId: proposal.id, action: nextAction }));
    await submitApprovalAction(page, 'APPROVED', `E2E parallel approval by ${actor}`);
  }
  await loginPms(page, 'technical_director');
  const response = await page.request.get('/pms/notifications?limit=100');
  expect(response.ok()).toBe(true);
  const payload = await response.json();
  expect(payload.notifications.filter((n: { proposal_id: number; is_read: boolean; action: string }) =>
    n.proposal_id === proposal.id && !n.is_read && n.action === 'APPROVAL')).toHaveLength(0);
  await loginPms(page, 'applicant');
  await assertProposalVisibleInPmsList(page, proposal.title);
  await openPmsNotification(page, await assertPmsNotification(page, { proposalId: proposal.id, action: 'revision_form40' }));
  const content = page.locator('#approval-history-content');
  if (!(await content.isVisible())) await page.locator('[aria-controls="approval-history-content"]').click();
  const roleHistory = content.locator(`button[onclick^="openBjsRoleHistoryModal('sm'"]`);
  const checklist = roleHistory.locator('xpath=ancestor::details[1]');
  if (await checklist.getAttribute('open') === null) await checklist.locator('summary').click();
  await roleHistory.click();
  const modal = page.locator('#itemHistoryModal');
  await expect(modal).toBeVisible();
  await expect(modal).toContainText(comment);
  await modal.getByRole('button', { name: 'Close modal', exact: true }).click();
});
