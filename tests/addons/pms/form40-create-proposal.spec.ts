import { test } from '@playwright/test';
import { assertProposalVisibleInPmsList, createBudgetaryProposal, loginPms } from './helpers';

test.skip(({ browserName }) => browserName !== 'chromium', 'Form40 creation mutates PMS data and should run once.');
test.setTimeout(90_000);

test('Applicant can create PM Budgetary Form40 proposal', async ({ page }) => {
  await loginPms(page, 'applicant');
  const proposal = await createBudgetaryProposal(page);
  await assertProposalVisibleInPmsList(page, proposal.title);
});
