import { expect, test } from '@playwright/test';
import { getItTicketingCredential } from '../../shared/credentials';
import {
  assertMemberTracking,
  assertSupportRequiredDate,
  assignTicketAsAdmin,
  collectPageErrors,
  createMemberSupport,
  loginItTicketing,
  probeNotification,
  updateTicketStatus
} from './helpers';

test.skip(({ browserName }) => browserName !== 'chromium', 'IT Ticketing notification diagnostics mutate staging data once.');
test.use({
  actionTimeout: 30_000,
  viewport: null,
  launchOptions: {
    args: ['--start-maximized']
  }
});
test.setTimeout(600_000);

test('IT Ticketing notifications link the same Support ticket across actors', async ({ page }) => {
  const browserErrors = collectPageErrors(page);
  const diagnosticIssues: string[] = [];
  const technicianUsername = getItTicketingCredential('technician').username;

  await loginItTicketing(page, 'member');
  await assertSupportRequiredDate(page);
  const ticket = await createMemberSupport(page);

  await loginItTicketing(page, 'admin');
  const createdIssue = await probeNotification(page, {
    ticketId: ticket.requestId,
    actions: ['CREATED', 'ASSIGN'],
    description: 'Admin receives the Member-created ticket'
  });
  if (createdIssue) diagnosticIssues.push(createdIssue);

  await assignTicketAsAdmin(page, ticket.requestId, technicianUsername, 'E2E notification assignment');

  await loginItTicketing(page, 'technician');
  const assignedIssue = await probeNotification(page, {
    ticketId: ticket.requestId,
    actions: ['ASSIGNED', 'ASSIGN'],
    description: 'Technician receives the assignment'
  });
  if (assignedIssue) diagnosticIssues.push(assignedIssue);

  await updateTicketStatus(page, ticket.requestId, 'in progress', 'E2E notification work started');

  await loginItTicketing(page, 'member');
  const progressIssue = await probeNotification(page, {
    ticketId: ticket.requestId,
    actions: ['INFO', 'STATUS_UPDATE', 'STATUS_CHANGED'],
    description: 'Member receives the In Progress update'
  });
  if (progressIssue) diagnosticIssues.push(progressIssue);

  await loginItTicketing(page, 'technician');
  await updateTicketStatus(
    page,
    ticket.requestId,
    'closed',
    'E2E notification request resolved',
    true
  );

  await loginItTicketing(page, 'member');
  const closedIssue = await probeNotification(page, {
    ticketId: ticket.requestId,
    actions: ['INFO', 'RESOLVED', 'CLOSED', 'STATUS_UPDATE'],
    description: 'Member receives the Closed update'
  });
  if (closedIssue) diagnosticIssues.push(closedIssue);

  await assertMemberTracking(page, ticket.requestId, 'closed', [
    /Ticket created by/i,
    /assigned to Technician/i,
    /in progress/i,
    /closed/i,
    'E2E notification request resolved'
  ]);

  expect.soft(
    diagnosticIssues,
    `IT Ticketing notification diagnostic gaps:\n${diagnosticIssues.join('\n\n')}`
  ).toEqual([]);
  browserErrors.assertNone();
});
