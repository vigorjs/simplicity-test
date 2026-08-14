import { expect, Locator, Page } from '@playwright/test';
import {
  assertPmsNotification,
  assertProposalVisibleInPmsList,
  assignEngineeringLeader,
  assignEngineeringStaffForForm41,
  createBudgetaryProposal,
  createImplementationProposal,
  CreatedProposal,
  findPmsNotification,
  loginPms,
  openPmsNotification,
  PmsCredentialKey,
  PmsNotification,
  NotificationMatcher,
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
  const managerNotification = await assertPmsNotification(page, {
    proposalId: proposal.id,
    action: 'assignment_leader'
  });
  await openPmsNotification(page, managerNotification);
  await assignEngineeringLeader(page);

  await loginPms(page, 'eng_leader');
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
  action: string,
  matcher: Partial<NotificationMatcher> = {}
): Promise<PmsNotification> {
  await loginPms(page, actor);
  const notification = await assertPmsNotification(page, {
    proposalId: proposal.id,
    action,
    ...matcher
  }, 60_000);
  await openPmsNotification(page, notification);
  return notification;
}

export async function submitAssignedForm41(page: Page): Promise<void> {
  const form = page.locator('#checklistForm');
  await expect(form).toBeVisible({ timeout: 30_000 });

  await fillWizardAndMoveToSubmit(page);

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

export async function submitEngineeringForm41ForParallelQueues(page: Page): Promise<void> {
  const form = page.locator('#checklistForm');
  await expect(form).toBeVisible({ timeout: 30_000 });

  await fillWizardAndMoveToSubmit(page);

  const responsePromise = page.waitForResponse(
    (response) =>
      response.url().includes('/pms/proposal/form41/update') &&
      ['POST', 'PUT'].includes(response.request().method()),
    { timeout: 60_000 }
  );

  await page.locator('#saveBtn').click();
  const response = await responsePromise;
  expect(response.ok(), `expected Engineering Form41 Submit All to succeed, got ${response.status()}`).toBeTruthy();
  const payload = await response.json().catch(() => undefined);
  expect(payload?.success, `expected Engineering Form41 Submit All success, got ${JSON.stringify(payload)}`).toBeTruthy();
}

export async function assignForm41Staff(
  page: Page,
  className: 'applicant' | 'hse' | 'others',
  preferredStaff: RegExp
): Promise<string> {
  const checklistForm = page.locator('#checklistForm');
  const hasChecklistForm = await checklistForm.isVisible({ timeout: 5_000 }).catch(() => false);

  if (!hasChecklistForm) {
    return assignStaffFromSimpleApprovalPage(page, preferredStaff);
  }

  const selects = checklistForm.locator(`select.resp-team-${className}`);
  const master = selects.filter({ has: page.locator('option') }).first();
  const hasClassSpecificSelect = (await master.count()) > 0;

  if (!hasClassSpecificSelect) {
    return assignStaffFromSimpleApprovalPage(page, preferredStaff);
  }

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
  await checklistForm.locator(`input.resp-team-${className}`).evaluateAll((elements, value) => {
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

async function assignStaffFromSimpleApprovalPage(page: Page, preferredStaff: RegExp): Promise<string> {
  const select = page.locator('select:visible').filter({ has: page.locator('option') }).first();
  await expect(select).toBeVisible({ timeout: 30_000 });
  const option = await chooseOption(select, preferredStaff);
  await select.selectOption(option.value);

  const currentPath = new URL(page.url()).pathname;
  const responsePromise = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === currentPath &&
      response.request().method() === 'POST',
    { timeout: 60_000 }
  ).catch(() => undefined);

  await page.getByRole('button', { name: /save/i }).click();
  const confirmButton = page.locator('.swal2-confirm').last();
  if (await confirmButton.isVisible({ timeout: 10_000 }).catch(() => false)) {
    await confirmButton.click();
  }

  const response = await responsePromise;
  if (response) {
    expect(response.ok(), `expected simple staff assignment to succeed, got ${response.status()}`).toBeTruthy();
  }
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

export async function reviewAllVisibleForm41Items(
  page: Page,
  action: 'approved' | 'revision',
  comment = `E2E Form41 ${action}`,
  requireAtLeastOne = true
): Promise<number[]> {
  const reviewedIds: number[] = [];
  const buttonName = action === 'approved' ? /Approve Submission/i : /Request Revision/i;

  for (let attempt = 1; attempt <= 40; attempt += 1) {
    if (await page.getByRole('button', { name: buttonName }).first().isVisible().catch(() => false)) {
      reviewedIds.push(await reviewFirstForm41Item(page, action, `${comment} ${reviewedIds.length + 1}`));
      await page.reload({ waitUntil: 'domcontentloaded' }).catch(() => undefined);
      await page.waitForTimeout(500);
      continue;
    }

    const nextButton = page.locator('#nextBtn')
      .or(page.getByRole('button', { name: /^next$/i }))
      .first();
    const canMoveNext = await nextButton.isVisible().catch(() => false) &&
      await nextButton.isEnabled().catch(() => false);

    if (!canMoveNext) {
      break;
    }

    await nextButton.click();
    await page.waitForTimeout(300);
  }

  if (requireAtLeastOne) {
    expect(reviewedIds.length, `expected at least one Form41 item to be ${action}`).toBeGreaterThan(0);
  }
  return reviewedIds;
}

export async function approveForm40FromNotification(
  page: Page,
  actor: PmsCredentialKey,
  proposal: CreatedProposal,
  action: string,
  comment = `E2E ${actor} approval`
): Promise<PmsNotification> {
  await loginPms(page, actor);
  const notification = await assertPmsNotification(page, {
    proposalId: proposal.id,
    action
  }, 60_000);
  await openPmsNotification(page, notification);
  await submitApprovalAction(page, 'APPROVED', comment);
  return notification;
}

export async function completePostForm41Form40Approvals(
  page: Page,
  proposal: CreatedProposal
): Promise<void> {
  await completePostForm41ApprovalsUntilPresidentDirector(page, proposal);

  await approveForm40FromNotification(
    page,
    'president_director',
    proposal,
    'approval_president_director',
    'E2E President Director approval'
  );

  await loginPms(page, 'finance_director');
  const financeNotification = await assertPmsNotification(page, {
    proposalId: proposal.id,
    action: 'finance_accept_docs'
  }, 60_000);
  await openPmsNotification(page, financeNotification);
  await acceptFinanceDocs(page);
}

export async function completePostForm41ApprovalsUntilPresidentDirector(
  page: Page,
  proposal: CreatedProposal
): Promise<void> {
  await approveForm40FromNotification(
    page,
    'eng_manager',
    proposal,
    'approval_engineering_manager',
    'E2E Engineering Manager post-Form41 approval'
  );

  await approveForm40FromNotification(
    page,
    'deputy_station_manager',
    proposal,
    'approval_deputy_station_manager',
    'E2E Deputy Station Manager approval'
  );
  await approveForm40FromNotification(
    page,
    'station_manager',
    proposal,
    'approval_station_manager',
    'E2E Station Manager approval'
  );
  await approveForm40FromNotification(
    page,
    'gm_planning_coordination',
    proposal,
    'approval_general_manager',
    'E2E GM Planning and Coordination approval'
  );

  await approveForm40FromNotification(
    page,
    'technical_director',
    proposal,
    'approval_technical_director',
    'E2E Technical Director approval'
  );
}

type Form41QueueActor =
  | 'eng_staff'
  | 'applicant_dept_lead'
  | 'ohs_leader'
  | 'enviro_leader'
  | 'applicant'
  | 'ohs_staff'
  | 'enviro_staff'
  | 'eng_leader';

export async function completeVisibleForm41Queues(page: Page, proposal: CreatedProposal): Promise<void> {
  const actors: Form41QueueActor[] = [
    'eng_staff',
    'eng_leader',
    'applicant_dept_lead',
    'ohs_leader',
    'enviro_leader',
    'applicant',
    'ohs_staff',
    'enviro_staff'
  ];
  const ignoredNotificationIds: number[] = [];

  for (let cycle = 1; cycle <= 12; cycle += 1) {
    let handledAnyTask = false;

    for (const actor of actors) {
      const handledCount = await handleAllForm41NotificationsForActor(page, actor, proposal, ignoredNotificationIds);
      handledAnyTask = handledAnyTask || handledCount > 0;
    }

    if (await hasEngineeringManagerForm40Approval(page, proposal)) {
      return;
    }

    if (!handledAnyTask) {
      break;
    }
  }

  await loginPms(page, 'eng_manager');
  await assertPmsNotification(page, {
    proposalId: proposal.id,
    action: 'approval_engineering_manager'
  }, 10_000);
}

async function handleAllForm41NotificationsForActor(
  page: Page,
  actor: Form41QueueActor,
  proposal: CreatedProposal,
  ignoredNotificationIds: number[]
): Promise<number> {
  let handledCount = 0;
  const maxNotifications = actor === 'eng_staff' ? 20 : 8;

  for (let attempt = 0; attempt < maxNotifications; attempt += 1) {
    const handled = await handleNextForm41NotificationForActor(page, actor, proposal, ignoredNotificationIds);
    if (!handled) {
      break;
    }
    handledCount += 1;
  }

  return handledCount;
}

export async function acceptFinanceDocs(page: Page): Promise<void> {
  const acceptButton = page.getByRole('button', { name: /Accept Docs/i }).first();
  await expect(acceptButton).toBeVisible({ timeout: 30_000 });

  const responsePromise = page.waitForResponse(
    (response) =>
      response.url().includes('/pms/update_facc_director/') &&
      response.request().method() === 'POST',
    { timeout: 60_000 }
  );

  await acceptButton.click();
  await page.locator('.swal2-confirm').click();
  const response = await responsePromise;
  expect(response.ok(), `expected Finance Director accept docs to succeed, got ${response.status()}`).toBeTruthy();
}

async function hasEngineeringManagerForm40Approval(page: Page, proposal: CreatedProposal): Promise<boolean> {
  await loginPms(page, 'eng_manager');
  const notification = await findPmsNotification(page, {
    proposalId: proposal.id,
    action: 'approval_engineering_manager'
  }, 1_500);
  return notification !== null;
}

async function handleNextForm41NotificationForActor(
  page: Page,
  actor: Form41QueueActor,
  proposal: CreatedProposal,
  ignoredNotificationIds: number[]
): Promise<boolean> {
  await loginPms(page, actor);
  let notification = await findPmsNotification(page, {
    proposalId: proposal.id,
    action: 'work_form41',
    isRead: false
  }, 2_000, ignoredNotificationIds);

  if (!notification && actor === 'eng_leader') {
    notification = await findPmsNotification(page, {
      proposalId: proposal.id,
      action: 'work_form41',
      hasProposal41Id: true
    }, 2_000, ignoredNotificationIds);
  }

  if (!notification && actor === 'eng_leader') {
    notification = await findPmsNotification(page, {
      proposalId: proposal.id,
      action: 'work_form41'
    }, 2_000, ignoredNotificationIds);
  }

  if (!notification) {
    notification = await findPmsNotification(page, {
      proposalId: proposal.id,
      action: 'approval_form41',
      hasProposal41Id: true,
      isRead: false
    }, 2_000, ignoredNotificationIds);
  }

  if (!notification) {
    return false;
  }

  await openPmsNotification(page, notification);
  const handled = await handleCurrentForm41Page(page, actor);

  if (!handled) {
    ignoredNotificationIds.push(notification.id);
  }

  return handled;
}

async function handleCurrentForm41Page(page: Page, actor: Form41QueueActor): Promise<boolean> {
  const canReview = await hasForm41ReviewActions(page);

  if (
    ['eng_staff', 'applicant', 'ohs_staff', 'enviro_staff'].includes(actor) &&
    await page.locator('#checklistForm').isVisible().catch(() => false)
  ) {
    await submitAssignedForm41(page);
    return true;
  }

  if (canReview || await canNavigateForm41ReviewWizard(page)) {
    const reviewedIds = await reviewAllVisibleForm41Items(page, 'approved', `E2E ${actor} approves Form41`, false);
    return reviewedIds.length > 0;
  }

  if (actor === 'applicant_dept_lead') {
    if (!await hasAssignableSelect(page)) {
      return false;
    }
    await assignForm41Staff(page, 'others', /Applicant/i);
    return true;
  }

  if (actor === 'ohs_leader') {
    if (!await hasAssignableSelect(page)) {
      return false;
    }
    await assignForm41Staff(page, 'hse', /OHS|Health|Safety|Staff/i);
    return true;
  }

  if (actor === 'enviro_leader') {
    if (!await hasAssignableSelect(page)) {
      return false;
    }
    await assignForm41Staff(page, 'hse', /Enviro|Environment|Staff/i);
    return true;
  }

  return false;
}

async function hasAssignableSelect(page: Page): Promise<boolean> {
  const checklistForm = page.locator('#checklistForm');
  if (await checklistForm.isVisible().catch(() => false)) {
    const formSelect = checklistForm.locator('select[class*="resp-team"]').filter({ has: page.locator('option') }).first();
    if ((await formSelect.count()) > 0) {
      return true;
    }
  }

  const simpleSelect = page.locator('select:visible').filter({ has: page.locator('option') }).first();
  return (await simpleSelect.count()) > 0;
}

async function hasForm41ReviewActions(page: Page): Promise<boolean> {
  return page.getByRole('button', { name: /Approve Submission|Request Revision/i })
    .first()
    .isVisible()
    .catch(() => false);
}

async function canNavigateForm41ReviewWizard(page: Page): Promise<boolean> {
  const nextButton = page.locator('#nextBtn')
    .or(page.getByRole('button', { name: /^next$/i }))
    .first();

  return await nextButton.isVisible().catch(() => false) &&
    await nextButton.isEnabled().catch(() => false);
}

async function approveFromNotification(
  page: Page,
  actor: PmsCredentialKey,
  proposal: CreatedProposal,
  action: string
): Promise<void> {
  await loginPms(page, actor);
  const notification = await assertPmsNotification(page, {
    proposalId: proposal.id,
    action
  });
  await openPmsNotification(page, notification);
  await submitApprovalAction(page, 'APPROVED', `E2E ${actor} approval`);
}

async function fillEditableForm41Controls(
  form: Locator,
  options: { skipBranchClasses?: string[] } = {}
): Promise<void> {
  const shouldSkip = async (control: Locator): Promise<boolean> => {
    if (!options.skipBranchClasses?.length) {
      return false;
    }

    return control.evaluate((element, classes) => {
      const card = element.closest('.review-card');
      return classes.some((className) => {
        if (element.classList.contains(className)) {
          return true;
        }
        return Boolean(card?.querySelector(`.${className}`));
      });
    }, options.skipBranchClasses).catch(() => false);
  };

  const textControls = form.locator(
    'input[type="text"]:visible:not([disabled]):not([readonly]), textarea:visible:not([disabled]):not([readonly])'
  );
  for (let index = 0; index < await textControls.count(); index += 1) {
    const control = textControls.nth(index);
    if (await shouldSkip(control)) {
      continue;
    }
    if (!(await control.inputValue())) {
      await control.fill(`E2E Form41 response ${index + 1}`);
    }
  }

  const dates = form.locator('input[type="date"]:visible:not([disabled]):not([readonly])');
  for (let index = 0; index < await dates.count(); index += 1) {
    if (await shouldSkip(dates.nth(index))) {
      continue;
    }
    if (!(await dates.nth(index).inputValue())) {
      await dates.nth(index).fill('2027-05-31');
    }
  }

  const selects = form.locator('select:visible:not([disabled])');
  for (let index = 0; index < await selects.count(); index += 1) {
    const select = selects.nth(index);
    if (await shouldSkip(select)) {
      continue;
    }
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
      const radio = form.locator(`input[type="radio"][name="${safeName}"]:visible:not([disabled])`).first();
      if (!(await shouldSkip(radio))) {
        await radio.check();
      }
    }
  }
}

async function fillWizardAndMoveToSubmit(
  page: Page,
  options: { skipBranchClasses?: string[] } = {}
): Promise<void> {
  const form = page.locator('#checklistForm');
  const saveButton = page.locator('#saveBtn');

  for (let step = 0; step < 20; step += 1) {
    await fillEditableForm41Controls(form, options);

    if (await saveButton.isVisible().catch(() => false)) {
      return;
    }

    const next = page.getByRole('button', { name: /^next$/i })
      .first();
    const canMoveNext = await next.isVisible().catch(() => false) &&
      await next.isEnabled().catch(() => false);

    if (!canMoveNext) {
      break;
    }

    await next.click();
    await expect(page.locator('#checklistForm')).toBeVisible({ timeout: 10_000 });
    await page.waitForTimeout(300);
  }

  await fillEditableForm41Controls(form, options);
  await expect(saveButton).toBeVisible({ timeout: 10_000 });
}

async function moveWizardToLastStep(page: Page): Promise<void> {
  const saveButton = page.locator('#saveBtn');

  for (let step = 0; step < 20; step += 1) {
    if (await saveButton.isVisible().catch(() => false)) {
      return;
    }

    const next = page.getByRole('button', { name: /^next$/i })
      .first();
    const canMoveNext = await next.isVisible().catch(() => false) &&
      await next.isEnabled().catch(() => false);

    if (!canMoveNext) {
      break;
    }

    await next.click();
    await expect(page.locator('#checklistForm')).toBeVisible({ timeout: 10_000 });
    await page.waitForTimeout(300);
  }

  await expect(saveButton).toBeVisible({ timeout: 10_000 });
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
