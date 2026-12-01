import { expect } from '@playwright/test';
import { test } from './fixtures';
import { createForm41StaffQueue, getForm41BranchSpecs, openForm41Task, reviewFirstForm41Item, reviewForm41Item, submitAssignedForm41 } from './form41-helpers';
import { assertForm41HistoryModal, readForm41History } from './form41-history';

test.skip(({ browserName }) => browserName !== 'chromium', 'PMS workflows mutate test data once.');
test.describe.configure({ mode: 'serial' });
test.setTimeout(900_000);

for (const phase of ['Budgetary', 'Implementation'] as const) {
  test(`${phase} ENG Submit All preserves separate revision feedback and history`, async ({ page }) => {
    const proposal = await createForm41StaffQueue(page, phase);
    const engBranch = getForm41BranchSpecs(phase).find(branch => branch.category === 'ENG')!;
    await openForm41Task(page, 'eng_staff', proposal, 'work_form41');
    const first = page.locator('.review-card').filter({ has: page.locator('.field-history-btn[data-entry-id]') }).first();
    const initial = await assertForm41HistoryModal(page, first);
    expect(initial.some(h => /submit|reviewed|approved/i.test(h.approval_name))).toBe(false);
    await submitAssignedForm41(page, engBranch);
    await openForm41Task(page, 'eng_leader', proposal, 'work_form41');
    const ids: number[] = [];
    for (let index = 0; index < 2; index++) {
      ids.push(await reviewFirstForm41Item(page, 'revision', `E2E ${phase} revision ${index}`));
    }
    expect(new Set(ids).size).toBe(2);
    await openForm41Task(page, 'eng_staff', proposal, 'revision_form41', { proposal41Id: ids[0] });
    if (phase === 'Implementation') {
      const handoff = page.locator('.review-card[data-label*="associated project"]');
      await expect(handoff).toHaveCount(1);
      if (await handoff.getAttribute('data-department') === 'ENG') {
        const actor = (await page.locator('a[href="/profile"]').first().innerText()).trim();
        await expect(handoff.locator('input[name$="-completed_by"]')).toHaveValue(actor);
        await expect(handoff.locator('input[name$="-complete_date"]')).not.toHaveValue('');
      } else {
        await expect(handoff.locator('input[name$="-complete_date"]')).toHaveValue('');
        await expect(handoff.locator('input[name$="-completed_by"]')).toHaveValue('');
      }
    }
    const before = await Promise.all(ids.map(id => readForm41History(page, id)));
    const next = page.locator('#nextBtn');
    for (let step = 0; step < 20 && await next.isVisible() && await next.isEnabled(); step++) await next.click();
    await expect(page.locator('#saveBtn')).toBeVisible();
    await page.locator('#saveBtn').click();
    await expect(page.locator('.swal2-container')).toContainText(/feedback required/i);
    await page.locator('.swal2-confirm').click();
    for (const [index, id] of ids.entries()) expect(await readForm41History(page, id)).toEqual(before[index]);
    const feedback = Object.fromEntries(ids.map((id, i) => [id, `E2E feedback ${phase} item ${i}`]));
    await submitAssignedForm41(page, engBranch, { isRevision: true, feedbackByItem: feedback });
    await openForm41Task(page, 'eng_leader', proposal, 'work_form41');
    for (const id of ids) {
      const history = await assertForm41HistoryModal(page, page.locator(`#entry-${id}`));
      expect(history.some(h => /submit/i.test(h.approval_name) && h.comment === feedback[id])).toBe(true);
      expect(history.some(h => h.comment === feedback[ids.find(other => other !== id)!])).toBe(false);
    }
    await page.reload();
    for (const id of ids) {
      const history = await assertForm41HistoryModal(page, page.locator(`#entry-${id}`));
      expect(history.some(h => h.comment === feedback[id])).toBe(true);
    }
    // Keep the revision -> resubmit -> approval coverage in this same journey.
    const approvedIds: number[] = [];
    for (const id of ids) {
      approvedIds.push(await reviewForm41Item(page, id, 'approved'));
    }
    expect(approvedIds.sort((a, b) => a - b)).toEqual([...ids].sort((a, b) => a - b));
  });
}
