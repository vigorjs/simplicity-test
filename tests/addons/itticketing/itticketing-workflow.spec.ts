import { expect, test } from '@playwright/test';
import { getItTicketingCredential } from '../../shared/credentials';
import {
  assertMemberTicketVisible,
  assertMemberTracking,
  assertProblemDescriptionRequired,
  assertRoleAccess,
  assertSupportRequiredDate,
  assertTicketState,
  assignTicketAsAdmin,
  collectPageErrors,
  createMemberProblem,
  findRequestRow,
  getTicketDetail,
  loginItTicketing,
  reassignTicket,
  updateTicketStatus
} from './helpers';

test.skip(({ browserName }) => browserName !== 'chromium', 'IT Ticketing workflow mutates staging data and should run once.');
test.use({
  actionTimeout: 30_000,
  viewport: null,
  launchOptions: {
    args: ['--start-maximized']
  }
});
test.setTimeout(600_000);
test.describe.configure({ mode: 'serial' });

test('Problem ticket follows Member → Admin → Technician → Technician 2 → Closed lifecycle', async ({ page }) => {
  const browserErrors = collectPageErrors(page);
  const technicianUsername = getItTicketingCredential('technician').username;
  const technician2Username = getItTicketingCredential('technician_2').username;

  await test.step('Member validates forms and creates an Open problem ticket', async () => {
    await loginItTicketing(page, 'member');
    await assertRoleAccess(page, 'member');
    await assertProblemDescriptionRequired(page);
    await assertSupportRequiredDate(page);
  });

  const ticket = await test.step('Member submits the problem and sees it in their list', async () => {
    const created = await createMemberProblem(page);
    await assertMemberTicketVisible(page, created.requestId, 'open');
    const detail = await assertTicketState(page, created.requestId, 'open');
    expect(detail.description).toBe(created.marker);
    expect(detail.is_request).toBeFalsy();
    expect(detail.activity_log?.some((activity) => activity.activity_type === 'created')).toBeTruthy();
    return created;
  });

  await test.step(`Admin assigns the ticket to ${technicianUsername} with API, list, and history assertions`, async () => {
    await loginItTicketing(page, 'admin');
    await assertRoleAccess(page, 'admin');
    const detail = await assignTicketAsAdmin(
      page,
      ticket.requestId,
      technicianUsername,
      `E2E Admin assignment to ${technicianUsername}`
    );
    expect(detail.activity_log?.some((activity) =>
      activity.activity_type === 'assignment' && /assigned/i.test(activity.description)
    )).toBeTruthy();
    await findRequestRow(page, ticket.requestId, 'assigned');
  });

  await test.step(`First technician sees the scoped ticket and reassigns it to ${technician2Username}`, async () => {
    await loginItTicketing(page, 'technician');
    await assertRoleAccess(page, 'technician');
    await findRequestRow(page, ticket.requestId, 'assigned');
    const reassignNote = `E2E Technician reassign to ${technician2Username}`;
    const detail = await reassignTicket(
      page,
      ticket.requestId,
      technician2Username,
      reassignNote
    );
    expect(detail.activity_log?.some((activity) =>
      activity.activity_type === 'assignment' && activity.note === reassignNote
    )).toBeTruthy();
  });

  await test.step('Second technician exercises all supported status transitions', async () => {
    await loginItTicketing(page, 'technician_2');
    await assertRoleAccess(page, 'technician_2');
    await findRequestRow(page, ticket.requestId, 'assigned');

    await updateTicketStatus(page, ticket.requestId, 'in progress', 'E2E work started');
    await findRequestRow(page, ticket.requestId, 'in progress');

    await updateTicketStatus(page, ticket.requestId, 'pending', 'E2E waiting for requester');
    await findRequestRow(page, ticket.requestId, 'pending');

    await updateTicketStatus(page, ticket.requestId, 'in progress', 'E2E work resumed');
    await findRequestRow(page, ticket.requestId, 'in progress');

    const closed = await updateTicketStatus(
      page,
      ticket.requestId,
      'closed',
      'E2E issue resolved and verified',
      true
    );
    expect(closed.resolution).toBe('E2E issue resolved and verified');
    await findRequestRow(page, ticket.requestId, 'closed');
  });

  await test.step('Member sees Closed status and complete tracking history', async () => {
    await loginItTicketing(page, 'member');
    await assertMemberTracking(page, ticket.requestId, 'closed', [
      /Ticket created by/i,
      /assigned to Technician/i,
      /Technician changed/i,
      /in progress/i,
      /pending/i,
      'E2E work resumed',
      'E2E issue resolved and verified'
    ]);

    const finalDetail = await getTicketDetail(page, ticket.requestId);
    expect(finalDetail.status.name.toLowerCase()).toBe('closed');
    expect(finalDetail.activity_log?.filter((activity) => activity.activity_type === 'status_change').length).toBeGreaterThanOrEqual(4);
  });

  browserErrors.assertNone();
});
