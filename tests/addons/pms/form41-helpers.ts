import { expect, Locator, Page } from '@playwright/test';
import {
  assertPmsNotification,
  assertProposalVisibleInPmsList,
  assignEngineeringLeader,
  assignEngineeringStaffForForm41,
  createBudgetaryProposal,
  createImplementationProposal,
  CreatedProposal,
  loginPms,
  openPmsNotification,
  PmsCredentialKey,
  PmsNotification,
  submitApprovalAction
} from './helpers';

export async function createForm41StaffQueue(
  page: Page,
  phase: 'Budgetary' | 'Implementation' = 'Budgetary'
): Promise<CreatedProposal> {
  await loginPms(page, 'applicant');
  const proposal = phase === 'Budgetary'
    ? await createBudgetaryProposal(page)
    : await createImplementationProposal(page);

  await approveFromNotification(page, 'applicant_dept_lead', proposal, 'approval_form40');
  await approveFromNotification(page, 'applicant_dept_mgr', proposal, 'approval_manager_form40');

  await loginPms(page, 'eng_manager');
  await assertProposalVisibleInPmsList(page, proposal.title);
  const managerNotification = await assertPmsNotification(page, {
    proposalId: proposal.id,
    action: 'assignment_leader'
  });
  await openPmsNotification(page, managerNotification);
  await assignEngineeringLeader(page);

  await loginPms(page, 'eng_leader');
  await assertProposalVisibleInPmsList(page, proposal.title);
  const leaderNotification = await assertPmsNotification(page, {
    proposalId: proposal.id,
    action: 'work_form41'
  });
  await openPmsNotification(page, leaderNotification);
  await assignEngineeringStaffForForm41(page);

  return proposal;
}

export async function openForm41Task(
  page: Page,
  actor: PmsCredentialKey,
  proposal: CreatedProposal,
  action: 'work_form41' | 'revision_form41' | 'approval_engineering_manager'
): Promise<PmsNotification> {
  await loginPms(page, actor);
  await assertProposalVisibleInPmsList(page, proposal.title);
  const notification = await assertPmsNotification(page, {
    proposalId: proposal.id,
    action
  }, 60_000);
  await openPmsNotification(page, notification);
  return notification;
}

export async function submitAssignedForm41(page: Page): Promise<void> {
  const form = page.locator('#checklistForm');
  await expect(form).toBeVisible({ timeout: 30_000 });

  await fillEditableForm41Controls(form);
  await moveWizardToLastStep(page);

  const responsePromise = page.waitForResponse(
    (response) =>
      response.url().includes('/pms/proposal/form41/update') &&
      ['POST', 'PUT'].includes(response.request().method()),
    { timeout: 60_000 }
  );

  await page.locator('#saveBtn').click();
  const response = await responsePromise;
  expect(response.ok(), `expected Form41 update to succeed, got ${response.status()}`).toBeTruthy();
  const payload = await response.json().catch(() => undefined);
  expect(payload?.success, `expected Form41 update success, got ${JSON.stringify(payload)}`).toBeTruthy();
}

export async function assignForm41Staff(
  page: Page,
  className: 'applicant' | 'hse',
  preferredStaff: RegExp
): Promise<string> {
  const form = page.locator('#checklistForm');
  await expect(form).toBeVisible({ timeout: 30_000 });

  const selects = form.locator(`select.resp-team-${className}`);
  const master = selects.filter({ has: page.locator('option') }).first();
  await expect(master).toBeAttached();
  const option = await chooseOption(master, preferredStaff);

  await selects.evaluateAll((elements, value) => {
    for (const element of elements) {
      const select = element as HTMLSelectElement;
      if ([...select.options].some((item) => item.value === value)) {
        select.value = value;
        select.dispatchEvent(new Event('change', { bubbles: true }));
      }
    }
  }, option.value);
  await form.locator(`input.resp-team-${className}`).evaluateAll((elements, value) => {
    for (const element of elements) {
      const input = element as HTMLInputElement;
      input.value = value;
      input.dispatchEvent(new Event('change', { bubbles: true }));
    }
  }, option.value);

  await moveWizardToLastStep(page);
  const responsePromise = page.waitForResponse(
    (response) =>
      response.url().includes('/pms/proposal/form41/update') &&
      ['POST', 'PUT'].includes(response.request().method()),
    { timeout: 60_000 }
  );
  await page.locator('#saveBtn').click();
  const response = await responsePromise;
  expect(response.ok()).toBeTruthy();

  return option.label;
}

export async function reviewFirstForm41Item(
  page: Page,
  action: 'approved' | 'revision',
  comment = `E2E Form41 ${action}`
): Promise<number> {
  const buttonName = action === 'approved' ? /Approve Submission/i : /Request Revision/i;
  const button = page.getByRole('button', { name: buttonName }).first();
  await expect(button).toBeVisible({ timeout: 30_000 });

  const card = button.locator('xpath=ancestor::*[contains(@class,"review-card")]').first();
  const cardId = await card.getAttribute('id');
  const form41Id = Number(cardId?.replace('entry-', ''));
  expect(form41Id).toBeGreaterThan(0);

  if (action === 'revision') {
    await card.locator('textarea').fill(comment);
  }

  const responsePromise = page.waitForResponse(
    (response) =>
      response.url().includes('/pms/proposal/form41/leader-review') &&
      response.request().method() === 'POST',
    { timeout: 60_000 }
  );
  await button.click();
  await page.locator('.swal2-confirm').click();
  const response = await responsePromise;
  expect(response.ok()).toBeTruthy();

  return form41Id;
}

async function approveFromNotification(
  page: Page,
  actor: PmsCredentialKey,
  proposal: CreatedProposal,
  action: string
): Promise<void> {
  await loginPms(page, actor);
  await assertProposalVisibleInPmsList(page, proposal.title);
  const notification = await assertPmsNotification(page, {
    proposalId: proposal.id,
    action
  });
  await openPmsNotification(page, notification);
  await submitApprovalAction(page, 'APPROVED', `E2E ${actor} approval`);
}

async function fillEditableForm41Controls(form: Locator): Promise<void> {
  const textControls = form.locator(
    'input[type="text"]:visible:not([disabled]):not([readonly]), textarea:visible:not([disabled]):not([readonly])'
  );
  for (let index = 0; index < await textControls.count(); index += 1) {
    const control = textControls.nth(index);
    if (!(await control.inputValue())) {
      await control.fill(`E2E Form41 response ${index + 1}`);
    }
  }

  const dates = form.locator('input[type="date"]:visible:not([disabled]):not([readonly])');
  for (let index = 0; index < await dates.count(); index += 1) {
    if (!(await dates.nth(index).inputValue())) {
      await dates.nth(index).fill('2027-05-31');
    }
  }

  const selects = form.locator('select:visible:not([disabled])');
  for (let index = 0; index < await selects.count(); index += 1) {
    const select = selects.nth(index);
    if (!(await select.inputValue())) {
      const option = await chooseOption(select, /.*/);
      await select.selectOption(option.value);
    }
  }

  const radioNames = await form.locator('input[type="radio"]:visible:not([disabled])').evaluateAll((radios) =>
    [...new Set(radios.map((radio) => (radio as HTMLInputElement).name).filter(Boolean))]
  );
  for (const name of radioNames) {
    const safeName = name.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
    const checked = form.locator(`input[type="radio"][name="${safeName}"]:checked`);
    if ((await checked.count()) === 0) {
      await form.locator(`input[type="radio"][name="${safeName}"]:visible:not([disabled])`).first().check();
    }
  }
}

async function moveWizardToLastStep(page: Page): Promise<void> {
  const next = page.locator('#nextBtn');
  while (await next.isVisible().catch(() => false)) {
    await next.click();
  }
  await expect(page.locator('#saveBtn')).toBeVisible({ timeout: 10_000 });
}

async function chooseOption(select: Locator, preferred: RegExp): Promise<{ value: string; label: string }> {
  const options = await select.locator('option').evaluateAll((items) =>
    items
      .map((item) => ({
        value: (item as HTMLOptionElement).value,
        label: item.textContent?.trim() ?? ''
      }))
      .filter((item) => item.value)
  );
  const option = options.find((item) => preferred.test(item.label)) ?? options[0];
  if (!option) {
    throw new Error('No selectable Form41 assignee option found.');
  }
  return option;
}
