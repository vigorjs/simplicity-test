import { assertForm41AccordionHistory, assertForm41HistoryModal, readForm41History } from './form41-history';
import { expect, Locator, Page, test } from '@playwright/test';
import {
  assertPmsNotification,
  assertProposalVisibleInPmsList,
  assignEngineeringLeader,
  assignEngineeringStaffForForm41,
  createBudgetaryProposal,
  createImplementationProposal,
  CreatedProposal,
  handleCommittedActionNavigation,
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
    action: 'assignment_leader',
    isRead: false
  });
  await openPmsNotification(page, managerNotification);
  await assignEngineeringLeader(page);

  await loginPms(page, 'eng_leader');
  const leaderNotification = await assertPmsNotification(page, {
    proposalId: proposal.id,
    action: 'assignment_staff',
    isRead: false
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
  await assertProposalVisibleInPmsList(page, proposal.title);
  const notification = await assertPmsNotification(page, {
    proposalId: proposal.id,
    action,
    isRead: false,
    ...matcher
  }, 60_000);
  await openPmsNotification(page, notification);
  return notification;
}

function isForm41SubmitResponse(response: any): boolean {
  const url = response.url();
  const method = response.request().method();
  return (
    (url.includes('/pms/proposal/form41/update') ||
     url.includes('/pms/proposal-submit/') ||
     url.includes('/pms/proposal/form41/submit/')) &&
    ['POST', 'PUT'].includes(method)
  );
}

export function isCardForBranch(cardText: string, branch?: Form41BranchSpec, department?: string | null): boolean {
  if (!branch) return true;
  const categories = [branch.category, ...(branch.additionalCategories ?? [])];
  const accepts = (category: Form41BranchSpec['category']) => categories.includes(category);

  if (department === 'ENG') return accepts('ENG');
  if (department === 'APPLICANT') return accepts('APPLICANT');
  if (department === 'OTHERS') return accepts('OTHERS');
  if (department === 'OHS') return accepts('OHS');
  if (department === 'ENVIRO') return accepts('ENVIRO');
  if (/associated project/i.test(cardText)) {
    return accepts('OTHERS');
  }
  if (/health and safety|\bOHS impacts?\b/i.test(cardText)) {
    return accepts('OHS');
  }
  if (/environment(?:al)? (?:impact )?assessment/i.test(cardText)) {
    return accepts('ENVIRO');
  }
  if (
    /conceptual design/i.test(cardText) ||
    /completion of implementation/i.test(cardText) ||
    /relevant procedures/i.test(cardText)
  ) {
    return accepts('APPLICANT');
  }

  // Generic leader cards omit department metadata; recognize the shipped ENG labels.
  if (/compliance with legislation|applicable permits|initial drawing|documentation, including reason and technical basis|PPA & OMA|equipment requires training|KKS file|Plant labeling|maintenance routines|O&M Manual|(?:^|\n)Project completion(?:\n|$)/i.test(cardText)) return accepts('ENG');
  throw new Error(`Unmapped Form41 item for ${branch.category}: ${cardText.slice(0, 180)}`);
}

const configuredForm41Items = new WeakMap<Page, Map<number, Form41BranchSpec['category']>>();

async function rememberConfiguredForm41Items(page: Page): Promise<Form41BranchSpec['category'][]> {
  const entries = configuredForm41Items.get(page) ?? new Map<number, Form41BranchSpec['category']>();
  const categories = new Set<Form41BranchSpec['category']>();
  const cards = page.locator('.review-card');
  expect(await cards.count(), 'Form41 must contain configured checklist items').toBeGreaterThan(0);
  for (const card of await cards.all()) {
    const label = await card.getAttribute('data-label') ?? await card.innerText();
    const department = await card.getAttribute('data-department');
    const matches = getForm41BranchSpecs('Implementation')
      .filter(spec => isCardForBranch(label, spec, department));
    expect(matches, `Expected one configured branch for ${label}`).toHaveLength(1);
    const category = matches[0].category;
    categories.add(category);
    const id = Number((await card.getAttribute('id'))?.replace('entry-', ''));
    if (id > 0) entries.set(id, category);
  }
  configuredForm41Items.set(page, entries);
  return [...categories];
}

async function isCardForConfiguredBranch(page: Page, card: Locator, branch: Form41BranchSpec): Promise<boolean> {
  const id = Number((await card.getAttribute('id'))?.replace('entry-', ''));
  const department = await card.getAttribute('data-department');
  const category = department && department !== 'HSE' ? department : configuredForm41Items.get(page)?.get(id) ?? department;
  return isCardForBranch(await card.innerText(), branch, category);
}

export async function selectOthersResponsibleTeam(page: Page, branch?: Form41BranchSpec): Promise<boolean> {
  // If we are specifically executing the OTHERS branch staff task, do not assign team or touch completion fields
  if (branch && (branch.category === 'OTHERS' || branch.additionalCategories?.includes('OTHERS'))) {
    return false;
  }

  const othersSelect = page.locator(
    'select.resp-team-others:visible:not([disabled]), select[name*="Review associated project"][name*="responsible_team"]:visible:not([disabled])'
  ).first();

  if ((await othersSelect.count()) === 0 || !(await othersSelect.isVisible().catch(() => false))) {
    return false;
  }
  if (await othersSelect.isDisabled().catch(() => false)) {
    return false;
  }
  const card = othersSelect.locator('xpath=ancestor::*[contains(@class,"review-card")]').first();
  const department = (await card.count()) > 0 ? await card.getAttribute('data-department') : null;
  if (department && department !== 'OTHERS') return false;

  const option = await chooseOption(othersSelect, /Applicant.*Department.*Leader|Applicant.*Dept.*Leader/i);
  await othersSelect.selectOption(option.value, { force: true }).catch(() => undefined);
  await othersSelect.evaluate((element, val) => {
    const sel = element as HTMLSelectElement;
    sel.value = val;
    sel.dispatchEvent(new Event('change', { bubbles: true }));
    sel.dispatchEvent(new Event('input', { bubbles: true }));
    const $ = (window as any).$;
    if ($) {
      $(sel).val(val).trigger('change');
    }
  }, option.value);

  const name = await othersSelect.getAttribute('name');
  if (name) {
    await page.locator(`input[type="hidden"][name="${name}"]`).evaluateAll((inputs, val) => {
      for (const input of inputs) {
        (input as HTMLInputElement).value = val;
      }
    }, option.value);
  }

  return true;
}

export async function submitAssignedForm41(
  page: Page,
  branch?: Form41BranchSpec,
  options: { isRevision?: boolean; feedbackByItem?: Record<number, string> } = {}
): Promise<void> {
  const form = page.locator('#checklistForm');
  await expect(form).toBeVisible({ timeout: 30_000 });
  await rememberConfiguredForm41Items(page);
  const saveButton = page.locator('#saveBtn');
  let submittedItemCount = 0;
  const firstStep = page.locator('#prevBtn').or(page.getByRole('button', { name: /^previous$/i })).first();
  for (let step = 0; step < 20 && await firstStep.isVisible() && await firstStep.isEnabled(); step++) await firstStep.click();

  for (let step = 0; step < 20; step += 1) {
    await fillEditableForm41Controls(form, branch, options);
    for (const [id, feedback] of Object.entries(options.feedbackByItem ?? {})) {
      const field = page.locator(`#entry-${id} textarea[name$="-comment"]`);
      if (await field.isVisible()) await field.fill(feedback);
    }

    // If on a step with the OTHERS Responsible Team dropdown (e.g. Implementation Phase Step 2), select Applicant Dept Leader
    await selectOthersResponsibleTeam(page, branch);

    const nextButton = page.locator('#nextBtn')
      .or(page.getByRole('button', { name: /^next$/i }))
      .first();
    const canMoveNext = await nextButton.isVisible().catch(() => false) &&
      await nextButton.isEnabled().catch(() => false);
    if (!canMoveNext) {
      break;
    }

    await nextButton.scrollIntoViewIfNeeded();
    await nextButton.click();
    await expect(form).toBeVisible({ timeout: 10_000 });
  }

  // Fill every wizard step before submitting. Never submit individual items first.
  if (await saveButton.isVisible()) {
    await expect(saveButton).toBeEnabled();
    const pending = page.waitForResponse(isForm41SubmitResponse, { timeout: 60_000 });
    await saveButton.click();
    const response = await pending;
    const payload = await response.json().catch(() => undefined);
    expect(response.ok(), `Submit All returned HTTP ${response.status()}: ${JSON.stringify(payload)}`).toBeTruthy();
    expect(payload?.success, JSON.stringify(payload)).toBe(true);
    return;
  }

  // A single actionable item has no bulk button. Revisit steps to submit it.
  const previous = page.locator('#prevBtn').or(page.getByRole('button', { name: /^previous$/i })).first();
  for (let step = 0; step < 20 && await previous.isVisible() && await previous.isEnabled(); step++) {
    await previous.click();
  }
  for (let step = 0; step < 20; step++) {
    const itemButtons = page.locator('.form41-save-item-button:visible:not([disabled])');
    const buttonCount = await itemButtons.count();
    for (let index = 0; index < buttonCount; index += 1) {
      const button = itemButtons.nth(index);
      if (branch) {
        const card = button.locator('xpath=ancestor::*[contains(@class,"review-card")]').first();
        const cardText = await card.innerText().catch(() => '');
        const department = await card.getAttribute('data-department');
        const isOthers = department === 'OTHERS' || (!department && /associated project/i.test(cardText));
        // Allow if card is for this branch, OR if branch is ENG and it's the assignable OTHERS card
        if (!isCardForBranch(cardText, branch, await card.getAttribute('data-department')) && !(branch.category === 'ENG' && isOthers)) {
          continue;
        }
      }
      await button.scrollIntoViewIfNeeded();
      const responsePromise = page.waitForResponse(
        isForm41SubmitResponse,
        { timeout: 60_000 }
      );

      await button.click();
      const response = await responsePromise;
      expect(response.ok(), `expected Form41 item save to succeed, got ${response.status()}`).toBeTruthy();
      submittedItemCount += 1;
      await expect(page.locator('.swal2-container')).toBeHidden({ timeout: 10_000 });
    }

    const next = page.locator('#nextBtn').or(page.getByRole('button', { name: /^next$/i })).first();
    if (!(await next.isVisible()) || !(await next.isEnabled())) break;
    await next.click();
  }
  expect(submittedItemCount, 'No actionable Form41 item was submitted').toBeGreaterThan(0);
}

export async function submitEngineeringForm41ForParallelQueues(page: Page): Promise<void> {
  const engBranch: Form41BranchSpec = {
    label: 'Engineering',
    category: 'ENG',
    leader: 'eng_leader',
    staff: 'eng_staff',
    staffClass: 'hse',
    staffPattern: /Eng/i,
    requiresLeaderAssignment: false,
    implementationOnly: false,
  };
  await submitAssignedForm41(page, engBranch);
}

export async function assignForm41Staff(
  page: Page,
  className: 'applicant' | 'hse' | 'others',
  preferredStaff: RegExp,
  alsoAssignOthers = false
): Promise<string> {
  const checklistForm = page.locator('#checklistForm');
  await checklistForm.first().waitFor({ state: 'attached', timeout: 30_000 }).catch(() => undefined);

  // In form41-new, master assignment dropdowns are OUTSIDE #checklistForm without a [name] attribute:
  // - Applicant: select.resp-team-applicant (header)
  // - HSE: select.resp-team-hse (header)
  // - Others: #others-staff-select or select.resp-team-others
  const candidateSelectors = className === 'others'
    ? ['#others-staff-select', 'select.resp-team-others:not([name])', 'select.resp-team-others']
    : [`select.resp-team-${className}:not([name])`, `select.resp-team-${className}`];

  let master: Locator | null = null;
  let chosenOption: { value: string; label: string } | null = null;

  for (const selector of candidateSelectors) {
    const locators = page.locator(selector);
    const count = await locators.count();
    for (let i = 0; i < count; i += 1) {
      const candidate = locators.nth(i);
      try {
        const option = await chooseOption(candidate, preferredStaff);
        if (option && option.value) {
          master = candidate;
          chosenOption = option;
          break;
        }
      } catch {
        // No selectable options in this candidate, continue searching
      }
    }
    if (master && chosenOption) {
      break;
    }
  }

  if (!master || !chosenOption) {
    if (await hasForm41ReviewActions(page)) {
      throw new Error(`Expected ${className} assignment controls, found review actions instead`);
    }
    throw new Error(`No enabled ${className} staff assignment control matched ${preferredStaff}`);
  }

  // Element is in the DOM (do NOT assert .toBeVisible() because Select2 hides native <select>)
  await moveWizardToLastStep(page);
  await expect(master, `expected ${className} staff dropdown to be attached`).toBeAttached({ timeout: 15_000 });
  await expect(master).toBeEnabled({ timeout: 15_000 });
  if (alsoAssignOthers) await expect(page.locator('select.resp-team-others').first()).toBeEnabled({ timeout: 15_000 });

  // Force select option via Playwright
  await master.selectOption(chosenOption.value, { force: true, timeout: 15_000 });

  // Sync to all selects, hidden inputs, and completed_by fields via browser evaluate (handling Select2 + jQuery)
  await page.evaluate(
    ({ targetClass, selectedValue, alsoAssignOthers }) => {
      const $ = (window as any).$;

      // 1. All matching selects (master + rows)
      const selectQueries: string[] = [];
      if (targetClass === 'others') {
        selectQueries.push('select.resp-team-others', '#others-staff-select');
      } else if (targetClass === 'hse') {
        selectQueries.push('select.resp-team-hse', 'select.resp-team-ohs', 'select.resp-team-enviro');
      } else {
        selectQueries.push(`select.resp-team-${targetClass}`);
      }
      if (alsoAssignOthers) selectQueries.push('select.resp-team-others');
      const selects = document.querySelectorAll<HTMLSelectElement>(selectQueries.join(', '));
      for (const sel of selects) {
        const hasOption = Array.from(sel.options).some((opt) => opt.value === selectedValue);
        if (!hasOption && selectedValue) {
          const opt = document.createElement('option');
          opt.value = selectedValue;
          opt.textContent = selectedValue;
          sel.appendChild(opt);
        }
        sel.value = selectedValue;
        sel.dispatchEvent(new Event('change', { bubbles: true }));
        sel.dispatchEvent(new Event('input', { bubbles: true }));
        if ($) {
          $(sel).val(selectedValue).trigger('change');
        }
      }

      // 2. Hidden inputs for responsible_team
      const hiddenQueries = [
        `input[type="hidden"].resp-team-${targetClass}`,
        `input.resp-team-${targetClass}`
      ];
      if (alsoAssignOthers) hiddenQueries.push('input.resp-team-others');
      if (targetClass === 'hse') {
        hiddenQueries.push('.active-hse-task');
      }
      const inputs = document.querySelectorAll<HTMLInputElement>(hiddenQueries.join(', '));
      for (const input of inputs) {
        input.value = selectedValue;
        input.dispatchEvent(new Event('change', { bubbles: true }));
        input.dispatchEvent(new Event('input', { bubbles: true }));
        if ($) {
          $(input).val(selectedValue).trigger('change');
        }
      }

      // 3. Completed_by inputs (only for cards containing matched selects)
      for (const sel of selects) {
        const card = sel.closest('.review-card') || sel.closest('[data-department]');
        if (card) {
          const input = card.querySelector<HTMLInputElement>('input[name*="completed_by"]');
          if (input) {
            const wasReadonly = input.readOnly;
            input.readOnly = false;
            input.value = selectedValue;
            input.readOnly = wasReadonly;
            input.dispatchEvent(new Event('change', { bubbles: true }));
            input.dispatchEvent(new Event('input', { bubbles: true }));
          }
        }
      }
    },
    { targetClass: className, selectedValue: chosenOption.value, alsoAssignOthers }
  );

  await moveWizardToLastStep(page);
  const saveButton = page.locator('#saveBtn');
  const itemButtons = page.locator('.form41-save-item-button:visible');

  if (await saveButton.isVisible().catch(() => false)) {
    const navigationPromise = handleCommittedActionNavigation(
      page.waitForNavigation({
        waitUntil: 'domcontentloaded',
        timeout: 30_000
      }),
      `${className} Form41 staff assignment`
    );
    const responsePromise = page.waitForResponse(
      isForm41SubmitResponse,
      { timeout: 60_000 }
    );
    await saveButton.click();
    const response = await responsePromise;
    expect(response.ok(), `expected Form41 save response to be ok, got ${response.status()}`).toBeTruthy();
    const payload = await response.json().catch(() => undefined);
    expect(payload?.success, `expected Form41 save success, got ${JSON.stringify(payload)}`).toBe(true);
    await navigationPromise;
  } else if ((await itemButtons.count()) > 0) {
    const button = itemButtons.first();
    const responsePromise = page.waitForResponse(
      isForm41SubmitResponse,
      { timeout: 60_000 }
    );
    await button.click();
    const response = await responsePromise;
    expect(response.ok(), `expected Form41 item save response to be ok, got ${response.status()}`).toBeTruthy();
  }

  return chosenOption.label;
}

async function reviewForm41CardButton(
  page: Page,
  button: Locator,
  card: Locator,
  action: 'approved' | 'revision',
  comment: string
): Promise<number> {
  const cardId = await card.getAttribute('id');
  const form41Id = Number(cardId?.replace('entry-', ''));
  expect(form41Id).toBeGreaterThan(0);

  const before = await assertForm41HistoryModal(page, card);
  expect(before.some(h => /assign/i.test(h.approval_name)), 'Missing assignment history').toBe(true);
  expect(before.some(h => /submit/i.test(h.approval_name)), 'Missing staff submission history').toBe(true);
  const submission = before.find(h => /submit/i.test(h.approval_name));
  const completedBy = card.locator('.meta-label').filter({ hasText: /^Completed By$/i }).locator('..');
  if (await completedBy.count()) {
    expect((await completedBy.innerText()).toLowerCase()).toContain(submission!.reviewer.toLowerCase());
  } else {
    await expect(card.locator('input[name$="-completed_by"]')).toHaveValue(submission!.reviewer);
  }
  const reviewer = (await page.locator('a[href="/profile"]').first().innerText()).trim();
  const radioId = `${action === 'revision' ? 'revise' : 'approve'}-${form41Id}`;
  await card.locator(`label[for="${radioId}"]`).click();
  await expect(card.locator(`#${radioId}`)).toBeChecked();
  await card.locator('textarea').fill(comment);

  const responsePromise = page.waitForResponse(
    (response) =>
      response.url().includes('/pms/proposal/form41/leader-review') &&
      response.request().method() === 'POST',
    { timeout: 60_000 }
  );
  const navigationPromise = handleCommittedActionNavigation(
    page.waitForNavigation({
      waitUntil: 'domcontentloaded',
      timeout: 30_000
    }),
    'Form41 review'
  );
  await button.click();
  await page.locator('.swal2-confirm').click();
  const response = await responsePromise;
  expect(response.ok()).toBeTruthy();
  await navigationPromise;
  const history = await readForm41History(page, form41Id);
  const event = history.find(h => action === 'revision' ? /revis/i.test(h.status) : /approv|review/i.test(h.status));
  expect(event, `Missing ${action} event for ${form41Id}`).toBeDefined();
  expect(event!.reviewer).toBe(reviewer);
  if (action === 'revision') expect(event!.comment).toBe(comment);

  return form41Id;
}

export async function reviewForm41Item(
  page: Page,
  itemId: number,
  action: 'approved' | 'revision',
  comment = `E2E Form41 ${action}`
): Promise<number> {
  const card = page.locator(`#entry-${itemId}`);
  const button = card.getByRole('button', { name: /Submit Decision/i });
  await expect(button).toBeVisible({ timeout: 30_000 });
  return reviewForm41CardButton(page, button, card, action, comment);
}

export async function reviewFirstForm41Item(
  page: Page,
  action: 'approved' | 'revision',
  comment = `E2E Form41 ${action}`
): Promise<number> {
  const buttonName = /Submit Decision/i;
  const button = page.getByRole('button', { name: buttonName }).first();
  await expect(button).toBeVisible({ timeout: 30_000 });

  const card = button.locator('xpath=ancestor::*[contains(@class,"review-card")]').first();
  return reviewForm41CardButton(page, button, card, action, comment);
}

export async function reviewAllVisibleForm41Items(
  page: Page,
  action: 'approved' | 'revision',
  comment = `E2E Form41 ${action}`,
  requireAtLeastOne = true,
  branch?: Form41BranchSpec
): Promise<number[]> {
  const reviewedIds: number[] = [];
  const buttonName = /Submit Decision/i;

  for (let attempt = 1; attempt <= 40; attempt += 1) {
    const buttons = page.getByRole('button', { name: buttonName });
    const count = await buttons.count();
    let handled = false;

    for (let i = 0; i < count; i += 1) {
      const button = buttons.nth(i);
      if (!(await button.isVisible().catch(() => false))) continue;

      const card = button.locator('xpath=ancestor::*[contains(@class,"review-card")]').first();
      if (branch && !(await isCardForConfiguredBranch(page, card, branch))) {
        continue;
      }

      reviewedIds.push(
        await reviewForm41CardButton(
          page,
          button,
          card,
          action,
          `${comment} ${reviewedIds.length + 1}`
        )
      );
      handled = true;
      break;
    }

    if (handled) {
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
  await assertProposalVisibleInPmsList(page, proposal.title);
  const notification = await assertPmsNotification(page, {
    proposalId: proposal.id,
    action,
    isRead: false
  }, 60_000);
  await openPmsNotification(page, notification);
  if (actor === 'eng_manager') await assertForm41AccordionHistory(page);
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
  await assertProposalVisibleInPmsList(page, proposal.title);
  const financeNotification = await assertPmsNotification(page, {
    proposalId: proposal.id,
    action: 'finance_accept_docs',
    isRead: false
  }, 60_000);
  await openPmsNotification(page, financeNotification);
  await acceptFinanceDocs(page);
  await loginPms(page, 'applicant');
  await assertProposalVisibleInPmsList(page, proposal.title);
  const row = page.locator('#pmsTable > tbody > tr').filter({ hasText: proposal.title });
  await expect(row).toContainText('Fully Approved');
  await expect(row).toContainText('Completed');
  const closed = await assertPmsNotification(page, { proposalId: proposal.id, action: 'CLOSED', titleIncludes: /closed/i });
  await openPmsNotification(page, closed);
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

// ── Form41 Branch Spec ──────────────────────────────────────────────────────

export type Form41BranchSpec = {
  /** Human-readable label for test.step */
  label: string;
  /** Category code matching backend classification */
  category: 'ENG' | 'APPLICANT' | 'OHS' | 'ENVIRO' | 'OTHERS';
  additionalCategories?: Form41BranchSpec['category'][];
  /** Actor who assigns staff (also reviews after staff submits) */
  leader: PmsCredentialKey;
  /** Actor who fills the checklist items */
  staff: PmsCredentialKey;
  /** CSS class used in assignForm41Staff (for select dropdowns) */
  staffClass: 'applicant' | 'hse' | 'others';
  /** RegExp to match staff option in dropdown */
  staffPattern: RegExp;
  /** Whether this branch requires leader to assign staff first.
   *  Engineering branch skips this because ENG Leader already assigned
   *  ENG Staff during bootstrap (createForm41StaffQueue). */
  requiresLeaderAssignment: boolean;
  /** Whether this branch only exists for Implementation proposals */
  implementationOnly: boolean;
};

export type Form41BranchResult = {
  label: string;
  category: string;
  categories: Form41BranchSpec['category'][];
  proposal41Ids: number[];
  configuredCategories?: Form41BranchSpec['category'][];
};

export function getForm41BranchSpecs(phase: 'Budgetary' | 'Implementation'): Form41BranchSpec[] {
  const allBranches: Form41BranchSpec[] = [
    {
      label: 'Engineering',
      category: 'ENG',
      leader: 'eng_leader',
      staff: 'eng_staff',
      staffClass: 'hse', // unused — requiresLeaderAssignment is false
      staffPattern: /Eng/i,
      requiresLeaderAssignment: false,
      implementationOnly: false,
    },
    {
      label: 'Applicant',
      category: 'APPLICANT',
      leader: 'applicant_dept_lead',
      staff: 'applicant',
      staffClass: 'applicant',
      staffPattern: /^Applicant$/i,
      requiresLeaderAssignment: true,
      implementationOnly: false,
    },
    {
      label: 'OHS (Health & Safety)',
      category: 'OHS',
      leader: 'ohs_leader',
      staff: 'ohs_staff',
      staffClass: 'hse',
      staffPattern: /OHS|Health|Safety/i,
      requiresLeaderAssignment: true,
      implementationOnly: false,
    },
    {
      label: 'Enviro (Environment)',
      category: 'ENVIRO',
      leader: 'enviro_leader',
      staff: 'enviro_staff',
      staffClass: 'hse',
      staffPattern: /Enviro|Environment/i,
      requiresLeaderAssignment: true,
      implementationOnly: false,
    },
    {
      label: 'Others',
      category: 'OTHERS',
      leader: 'applicant_dept_lead',
      staff: 'applicant',
      staffClass: 'others',
      staffPattern: /^Applicant$/i,
      requiresLeaderAssignment: true,
      implementationOnly: true,
    },
  ];

  return allBranches.filter(
    (branch) => !branch.implementationOnly || phase === 'Implementation'
  );
}

// ── Serial Branch Executor ──────────────────────────────────────────────────

/**
 * Execute all Form41 branches in a deterministic serial order.
 * Each branch fully completes (assignment → staff fill → leader review)
 * before the next one starts.
 *
 * Shared Applicant/OTHERS queues use one assignment, submission and review pass.
 *
 * After all branches complete, the Engineering Manager should have received
 * an `approval_engineering_manager` notification.
 */
export async function completeForm41BranchesSerially(
  page: Page,
  proposal: CreatedProposal,
  phase: 'Budgetary' | 'Implementation' = proposal.phase
): Promise<Form41BranchResult[]> {
  // Applicant and OTHERS share an actor pair and one assignment notification.
  const branches: Form41BranchSpec[] = getForm41BranchSpecs(phase)
    .filter(branch => !(phase === 'Implementation' && branch.category === 'OTHERS'))
    .map(branch => phase === 'Implementation' && branch.category === 'APPLICANT'
      ? { ...branch, label: 'Applicant + Others', additionalCategories: ['OTHERS' as const] }
      : branch);
  const results: Form41BranchResult[] = [];
  const processedProposal41Ids = new Set<number>();
  let configuredCategories: Form41BranchSpec['category'][] | undefined;

  for (const plannedBranch of branches) {
    let branch = plannedBranch;
    if (configuredCategories) {
      const active = [branch.category, ...(branch.additionalCategories ?? [])]
        .filter(category => configuredCategories!.includes(category));
      if (!active.length) continue;
      const base = getForm41BranchSpecs(phase).find(spec => spec.category === active[0])!;
      branch = { ...base, additionalCategories: active.slice(1) };
    }
    const result = await test.step(`Form41 Branch: ${branch.label} (${branch.category})`, async () => {
      return executeBranch(page, proposal, branch, processedProposal41Ids);
    });
    results.push(result);
    if (result.configuredCategories) configuredCategories = result.configuredCategories;
    for (const id of result.proposal41Ids) {
      processedProposal41Ids.add(id);
    }
  }

  return results;
}

async function findBranchNotification(
  page: Page,
  proposal: CreatedProposal,
  branch: Form41BranchSpec,
  expectedAction: string,
  processedIds: Set<number>,
  timeoutMs = 60_000
): Promise<PmsNotification> {
  const baseMatcher: NotificationMatcher = {
    proposalId: proposal.id,
    action: expectedAction,
    ignoredProposal41Ids: Array.from(processedIds),
  };

  if (branch.category === 'APPLICANT') {
    baseMatcher.titleExcludes = /associated project/i;
    baseMatcher.messageExcludes = /associated project/i;
  }
  if (branch.category === 'OTHERS') {
    baseMatcher.messageIncludes = /associated project/i;
  }

  return assertPmsNotification(page, { ...baseMatcher, isRead: false }, timeoutMs);
}

async function executeBranch(
  page: Page,
  proposal: CreatedProposal,
  branch: Form41BranchSpec,
  processedIds: Set<number>
): Promise<Form41BranchResult> {
  const branchProposal41Ids: number[] = [];
  let configuredCategories: Form41BranchSpec['category'][] | undefined;

  // ── Step 1: Leader checks if items are already pending approval or if staff assignment is needed ──
  if (branch.requiresLeaderAssignment) {
    await loginPms(page, branch.leader);
    await assertProposalVisibleInPmsList(page, proposal.title);
    const leaderNotification = await findBranchNotification(
      page,
      proposal,
      branch,
      'work_form41',
      processedIds,
      60_000
    );
    await openPmsNotification(page, leaderNotification);
    await waitForForm41PageReady(page);

    if (await hasForm41ReviewActions(page, branch)) {
      // HSE reference items may already be completed under the current workflow.
      // Leader can approve them directly without re-assignment.
      const reviewedIds = await reviewAllVisibleForm41Items(
        page,
        'approved',
        `E2E ${branch.label} leader approves Form41`,
        true,
        branch
      );
      branchProposal41Ids.push(...reviewedIds);
    } else {
      await assignForm41Staff(page, branch.staffClass, branch.staffPattern, Boolean(branch.additionalCategories?.includes('OTHERS')));

      // ── Step 2: Staff fills all assigned items ──
      await loginPms(page, branch.staff);
      await assertProposalVisibleInPmsList(page, proposal.title);
      const staffNotification = await findBranchNotification(
        page,
        proposal,
        branch,
        'work_form41',
        processedIds,
        60_000
      );
      await openPmsNotification(page, staffNotification);
      await submitAssignedForm41(page, branch);

      // ── Step 3: Leader reviews & approves all submitted items ──
      await loginPms(page, branch.leader);
      await assertProposalVisibleInPmsList(page, proposal.title);
      const reviewNotification = await findBranchNotification(
        page,
        proposal,
        branch,
        'work_form41',
        processedIds,
        60_000
      );
      await openPmsNotification(page, reviewNotification);
      const reviewedIds = await reviewAllVisibleForm41Items(
        page,
        'approved',
        `E2E ${branch.label} leader approves Form41`,
        true,
        branch
      );
      branchProposal41Ids.push(...reviewedIds);
    }
  } else {
    // ── Branch without initial leader assignment (e.g. ENG — already assigned in createForm41StaffQueue) ──
    // ── Step 2: Staff fills all assigned items ──
    await loginPms(page, branch.staff);
    await assertProposalVisibleInPmsList(page, proposal.title);
    const staffNotification = await findBranchNotification(
      page,
      proposal,
      branch,
      'work_form41',
      processedIds,
      60_000
    );
    await openPmsNotification(page, staffNotification);
    configuredCategories = await rememberConfiguredForm41Items(page);
    await submitAssignedForm41(page, branch);

    // ── Step 3: Leader reviews & approves all submitted items ──
    await loginPms(page, branch.leader);
    await assertProposalVisibleInPmsList(page, proposal.title);
    const reviewNotification = await findBranchNotification(
      page,
      proposal,
      branch,
      'work_form41',
      processedIds,
      60_000
    );
    await openPmsNotification(page, reviewNotification);
    const reviewedIds = await reviewAllVisibleForm41Items(
      page,
      'approved',
      `E2E ${branch.label} leader approves Form41`,
      true,
      branch
    );
    branchProposal41Ids.push(...reviewedIds);
  }

  // ── Step 4: Clean up any remaining unread notifications for this branch's proposal41_ids ──

  return {
    label: branch.label,
    category: branch.category,
    categories: [branch.category, ...(branch.additionalCategories ?? [])],
    proposal41Ids: branchProposal41Ids,
    configuredCategories
  };
}

export async function acceptFinanceDocs(page: Page): Promise<void> {
  const acceptButton = page.getByRole('button', { name: /Accept Docs/i }).first();
  await expect(acceptButton).toBeVisible({ timeout: 60_000 });

  const responsePromise = page.waitForResponse(
    (response) =>
      response.url().includes('/pms/update_facc_director/') &&
      response.request().method() === 'POST',
    { timeout: 60_000 }
  );

  await acceptButton.click();
  const confirmButton = page.locator('.swal2-confirm').first();
  await expect(confirmButton).toBeVisible({ timeout: 15_000 });
  await confirmButton.click();

  const response = await responsePromise;
  expect(response.ok(), `expected Finance Director accept docs to succeed, got ${response.status()}`).toBeTruthy();

  // Wait for SweetAlert timer and redirect to settle back to PMS list
  await page.waitForURL((url) => /\/pms\/?$/.test(url.pathname), { timeout: 15_000 }).catch(() => undefined);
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

async function hasForm41ReviewActions(page: Page, branch?: Form41BranchSpec): Promise<boolean> {
  const buttons = page.getByRole('button', { name: /Submit Decision/i });
  const count = await buttons.count();
  if (count === 0) return false;
  if (!branch) {
    return buttons.first().isVisible({ timeout: 5_000 }).catch(() => false);
  }
  for (let i = 0; i < count; i += 1) {
    const btn = buttons.nth(i);
    if (!(await btn.isVisible().catch(() => false))) continue;
    const card = btn.locator('xpath=ancestor::*[contains(@class,"review-card")]').first();
    if (await isCardForConfiguredBranch(page, card, branch)) {
      return true;
    }
  }
  return false;
}

async function canNavigateForm41ReviewWizard(page: Page): Promise<boolean> {
  const nextButton = page.locator('#nextBtn')
    .or(page.getByRole('button', { name: /^next$/i }))
    .first();

  return await nextButton.isVisible({ timeout: 5_000 }).catch(() => false) &&
    await nextButton.isEnabled().catch(() => false);
}

/**
 * Waits for the Form41 page to be fully interactive after navigation.
 * The page loads its content (checklist form, review cards, wizard steps)
 * asynchronously, so we must wait for at least one actionable element
 * to be present before deciding what the current actor should do.
 */
async function waitForForm41PageReady(page: Page): Promise<void> {
  const actionableElement = page.locator('#checklistForm')
    .or(page.getByRole('button', { name: /Submit Decision/i }).first())
    .or(page.locator('#nextBtn'))
    .or(page.getByRole('button', { name: /^next$/i }).first())
    .or(page.locator('select[class*="resp-team"]').first())
    .or(page.getByRole('button', { name: /save/i }).first());

  await actionableElement
    .first()
    .waitFor({ state: 'visible', timeout: 30_000 })
    .catch(() => undefined);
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
    action,
    isRead: false
  });
  await openPmsNotification(page, notification);
  await submitApprovalAction(page, 'APPROVED', `E2E ${actor} approval`);
}

async function fillEditableForm41Controls(
  form: Locator,
  branch?: Form41BranchSpec,
  options: { skipBranchClasses?: string[]; isRevision?: boolean; feedbackByItem?: Record<number, string> } = {}
): Promise<void> {
  const shouldSkip = async (control: Locator): Promise<boolean> => {
    if (await control.isDisabled().catch(() => false)) {
      return true;
    }
    const card = control.locator('xpath=ancestor::*[contains(@class,"review-card")]').first();
    if ((await card.count()) > 0) {
      if (options.feedbackByItem) {
        const id = Number((await card.getAttribute('id'))?.replace('entry-', ''));
        if (!(id in options.feedbackByItem)) return true;
      }
      const cardText = await card.innerText().catch(() => '');
      const department = await card.getAttribute('data-department');
      const isOthers = department === 'OTHERS' || (!department && /associated project/i.test(cardText));
      // The OTHERS card is only filled by OTHERS staff during the OTHERS branch.
      // During initial ENG staff filling or other branches, it is only assigned, not completed.
      if (isOthers) {
        if (branch) {
          if (branch.category !== 'OTHERS' && !branch.additionalCategories?.includes('OTHERS')) {
            return true;
          }
        } else {
          // If branch is omitted, skip only if the card is in assignment mode with an editable responsible team select
          const editableRespSelect = card.locator(
            'select.resp-team-others:visible:not([disabled]), select[name*="responsible_team"]:visible:not([disabled])'
          );
          if ((await editableRespSelect.count()) > 0 && !(await editableRespSelect.first().isDisabled().catch(() => true))) {
            return true;
          }
        }
      }
      if (branch && !isCardForBranch(cardText, branch, await card.getAttribute('data-department'))) {
        return true;
      }
    }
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
    const currentVal = await control.inputValue();
    const card = control.locator('xpath=ancestor::*[contains(@class,"review-card")]').first();
    const isRevisionCard = (await card.count()) > 0 && (
      (await card.locator('.status-revision, .status-badge:has-text("Revision"), .status-badge:has-text("revision")').count()) > 0 ||
      Boolean(options.isRevision)
    );

    if (!currentVal) {
      await control.fill(`E2E Form41 response ${index + 1}`);
    } else if (isRevisionCard) {
      const baseVal = currentVal.replace(/\s*-\s*revised.*$/, '');
      await control.fill(`${baseVal} - revised`);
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

async function moveWizardToLastStep(page: Page): Promise<void> {
  const saveButton = page.locator('#saveBtn');
  const itemButtons = page.locator('.form41-save-item-button:visible');

  for (let step = 0; step < 20; step += 1) {
    const isSaveVisible = await saveButton.isVisible().catch(() => false);
    const isItemVisible = (await itemButtons.count()) > 0;

    const next = page.getByRole('button', { name: /^next$/i }).first();
    const canMoveNext = await next.isVisible().catch(() => false) &&
      await next.isEnabled().catch(() => false);

    if (isSaveVisible || isItemVisible) {
      if (!canMoveNext) {
        return;
      }
    }

    if (!canMoveNext) {
      break;
    }

    await next.click();
    await expect(page.locator('#checklistForm')).toBeVisible({ timeout: 10_000 });
    await page.waitForTimeout(300);
  }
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
  const option = options.find((item) => preferred.test(item.label));
  if (!option) {
    throw new Error('No selectable Form41 assignee option found.');
  }
  return option;
}
