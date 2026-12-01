import { expect, Locator, Page } from '@playwright/test';

export type Form41HistoryEntry = {
  id: number | null;
  approval_name: string;
  status: string;
  reviewer: string;
  comment: string | null;
  created_at: string;
};

export async function readForm41History(page: Page, itemId: number): Promise<Form41HistoryEntry[]> {
  const response = await page.request.get(`/pms/form41/item-history/${itemId}`);
  expect(response.ok(), `History for item ${itemId}: HTTP ${response.status()}`).toBe(true);
  const payload = await response.json();
  expect(payload.success).toBe(true);
  expect(Array.isArray(payload.history)).toBe(true);
  const history = payload.history as Form41HistoryEntry[];
  const keys = history.map(h => `${h.approval_name}|${h.created_at}`);
  expect(new Set(keys).size, 'Duplicate history events').toBe(keys.length);
  for (const [index, event] of history.entries()) {
    expect(event.reviewer.trim()).not.toBe('');
    expect(event.created_at).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
    if (index) expect(event.created_at <= history[index - 1].created_at).toBe(true);
    if (/assign/i.test(event.approval_name)) {
      expect(event.approval_name.replace(/^(?:Task )?Assign(?:ed|ment) to /i, '').trim(),
        'History must not assign an actor to themselves').not.toBe(event.reviewer.trim());
    }
  }
  return history;
}

export async function assertForm41HistoryModal(page: Page, card: Locator): Promise<Form41HistoryEntry[]> {
  const button = card.locator('.field-history-btn');
  const id = Number(await button.getAttribute('data-entry-id'));
  expect(id).toBeGreaterThan(0);
  const label = await button.getAttribute('data-field-name');
  const history = await readForm41History(page, id);
  const pending = page.waitForResponse(r => new URL(r.url()).pathname === `/pms/form41/item-history/${id}`);
  await button.click();
  expect((await pending).ok()).toBe(true);
  const modal = page.getByRole('dialog');
  await expect(modal).toBeVisible();
  await expect(page.locator('#itemHistoryModalTitle')).toHaveText(label!);
  const items = modal.locator('.timeline-item');
  const visible = history.filter(h => h.approval_name.replace(' Approval', '').trim() !== 'All Fields Reviewed by Leaders');
  await expect(items).toHaveCount(visible.length);
  for (const [i, event] of visible.entries()) {
    const title = event.approval_name.replace(/Approved/gi, 'Reviewed').replace(/\s+Approval$/i, '')
      .replace(/^Assignment to /, 'Assigned to ').replace(/^Revision by /, 'Returned for Revision by ');
    await expect(items.nth(i).locator('h4')).toHaveText(title);
    await expect(items.nth(i)).toContainText(event.reviewer);
    if (/revis|resubmit/i.test(event.approval_name) && event.comment && !event.comment.startsWith('Resubmitted after revision by') && event.comment !== 'Form 41 resubmitted after revision') {
      await expect(items.nth(i)).toContainText(event.comment);
    }
    await expect(items.nth(i)).toContainText(event.created_at);
  }
  await modal.getByRole('button', { name: 'Close modal', exact: true }).click();
  await expect(modal).toBeHidden();
  return history;
}

export async function assertForm41AccordionHistory(page: Page): Promise<void> {
  const content = page.locator('#approval-history-content');
  if (!(await content.isVisible())) await page.locator('[aria-controls="approval-history-content"]').click();
  const details = content.locator('details');
  for (const detail of await details.all()) {
    if (!(await detail.getAttribute('open') !== null)) await detail.locator('summary').click();
  }
  const buttons = content.locator('button[onclick^="openItemHistoryModal("]');
  expect(await buttons.count(), 'Approval accordion must contain Form41 item histories').toBeGreaterThan(0);
  for (const button of await buttons.all()) {
    const onclick = await button.getAttribute('onclick');
    const id = Number(onclick?.match(/openItemHistoryModal\((\d+)/)?.[1]);
    expect(id).toBeGreaterThan(0);
    const history = await readForm41History(page, id);
    expect(history.some(h => /review|approv/i.test(h.status))).toBe(true);
    const pending = page.waitForResponse(r => new URL(r.url()).pathname === `/pms/form41/item-history/${id}`);
    await button.click();
    const response = await pending;
    expect(response.ok(), `Accordion history for item ${id}: HTTP ${response.status()}`).toBe(true);
    expect((await response.json()).success).toBe(true);
    const modal = page.locator('#itemHistoryModal');
    await expect(modal).toBeVisible();
    await expect(modal.locator('.timeline-item').first()).toBeVisible();
    await expect(modal).toContainText(history[0].reviewer);
    await modal.getByRole('button', { name: 'Close modal', exact: true }).click();
    await expect(modal).toBeHidden();
  }
}
