# Simplicity E2E Tests

Playwright browser automation for the Flask application in `../Simplicity`.

## Structure

- `tests/smoke.spec.ts` contains workspace-level smoke checks.
- `tests/addons/<addon-name>/` contains E2E specs for one addon from `../Simplicity/app/addons/<addon-name>/`.
- `tests/shared/` contains reusable helpers used by multiple addons.
- `tests/storage-states/` contains generated auth state files and should not contain real production sessions.
- `tests/auth/` contains login checks that generate reusable storage states from `env.main.test` and `env.pms.test`.

## Setup

```powershell
npm install
npx playwright install
```

## Run

Start the app from `../Simplicity` first:

```powershell
python .\wsgi.py
```

Then run the tests from this folder:

```powershell
npm run test:e2e
```

Browser windows are visible by default. `npm run test:e2e` excludes `@auth` credential validation. Use `npm run test:e2e:headless` when you need a headless run.

Generate authentication storage states:

```powershell
npm run test:auth
```

The default target is `https://localhost:5333`. Override it with `BASE_URL`:

```powershell
$env:BASE_URL="https://localhost:5333"; npm run test:e2e
```

## PMS workflow regression suite

Run `npm run test:pms` serially against the latest local app. Both Budgetary and
Implementation workflows use Submit All whenever available; individual submission
is reserved for pages without a bulk button. Review steps verify persisted item
history through the API and visible modal, including actor attribution and revision
comments. Finance acceptance verifies the Applicant receives the closure notification.
Provide all PMS test actors in `env.pms.test` and configure the active checklist/PIC
mapping for those accounts. Missing features or actors fail rather than skip.
PMS specs import `test` from `tests/addons/pms/fixtures.ts`. Actor changes use a
fresh browser context so delayed responses cannot restore another actor's session.
Workflow branches follow the departments configured in the rendered master checklist.
When OTHERS is assigned through Applicant, both queues use the same Submit All pass;
when the item is configured as ENG, ENG Leader/Staff handles it. History and revision
decisions are still verified for the same item ID. Notification lookup searches API
pages until the matching task is found instead of checking only the first 20 entries.
Delegation, admin CRUD and cancellation are outside this suite's scope.

## Budget Change workflow regression suite

Run `npm run test:budgetchange` from this directory after starting the local Flask
app. For an explicitly local run in PowerShell:

```powershell
$env:BASE_URL="https://localhost:5333"
npm run test:budgetchange
```

Copy `.env.budgetchange.test.example` to `.env.budgetchange.test` and fill in test
passwords locally. The credential file is excluded from version control. Account
aliases must have the actual application roles and access privileges; descriptive
ROLE labels in the credential file do not grant permissions.

The suite covers six approval routes, a direct-manager DSM2 route, draft editing,
manager/approver revision and rejection, and Station Manager/President Director
delegation. Each canonical route requests revision at its last approver before
finishing approval and Finance closure. DSM2 and delegation variants approve
without that revision cycle. BJP routes use the BJP manager; ordinary BJS routes
use the configured drafter and department manager. The OPR manager submits the
DSM2 variant directly. DSM1/DSM2 accounts must not carry each other's roles or
active delegations. GM aliases must match the applicant department's actual GM.

Use a dedicated local test environment with BJS/BJP budgets, appropriate COAs,
and matching drafter/manager departments. Routing defaults to DSM2 for HSE/JTM/OPR;
if settings override it, configure matching test departments. Tests do not edit
routing settings or master data. Amounts around the 5% threshold are calculated
from the current BJS budget. Flow 3 and 4 intentionally share the approval sequence
but exercise opposite sides of that threshold.

Actor switches use isolated contexts. Authentication state is cached only in worker
memory and checked against the server before reuse. Approval and closure must work through the
visible UI; there is no API fallback. Proposal-list APIs and paginated notification
APIs supplement visible assertions. The DSM negative authorization check explicitly
calls the approval API and expects 403. Delegation teardown expires only the record
created by that test through the update endpoint. Other application failures are
reported with Playwright screenshots and error context, rather than skipped.

Cancellation, administrative CRUD and external Maximo integration are outside this
suite. The Maximo stage is represented by the application's Close Proposal action
and persisted CLOSED status. Station Manager delegates to DSM1; President Director
delegates to Finance Director, matching the application's delegation form. The list
API exposes `is_delegated` for verifying completed delegated approval steps.

Company budget scenarios use the current `Increase or Decrease in the Company
Budget` category and select the required Increase/Decrease type through the form.
The type follows the scenario's new amount compared with its original amount.

### Repeatable local validation

Budget Change tests keep the browser visible. Set `PLAYWRIGHT_HTML_OPEN=never`
to collect an HTML report without opening it automatically:

```powershell
$env:PLAYWRIGHT_HTML_OPEN="never"
npm run test:budgetchange -- --headed --reporter=list,html
```

Run against a server that will not reload during a workflow. An isolated loopback
server can be started from `../Simplicity` with:

```powershell
python -c "from app import app; app.run(host='127.0.0.1', port=5334, debug=False)"
```

Then set `BASE_URL=http://127.0.0.1:5334` in the test terminal. Both the test config
and all Budget Change helpers honor this override. Tests wait for the form's
initialization marker and the notification bell's accessible expanded state;
they do not force hidden UI visible or require a new HTTP request for every bell
click. Revision resubmission fills the required feedback field.

### Staging validation on 2026-11-17

After updating the company budget category and its required type, the full headed
staging run had 9 passed and 5 failed in 17.7 minutes. The ACT rejection case
failed on `ECONNRESET` during the read-only session check and passed its targeted
retest after adding two transport retries. The latest outcomes are 10 passed and
4 failed across these runs. Flow 1, DSM2 and both delegation scenarios remain
blocked when the Technical Director account is redirected to the main dashboard
instead of entering Budget Change. These failures remain asserted.

See [the full staging report](playwright-report/budgetchange-staging-adjusted/index.html)
and [ACT rejection retest](playwright-report/budgetchange-staging-rejection-retest/index.html).

### Local validation on 2026-11-17

The complete Chromium suite passed in one headed run: 14 passed, 0 failed,
0 skipped and 0 flaky, in 11.5 minutes. Backend unit tests also passed (40 tests).
The run used `BASE_URL=http://127.0.0.1:5334` and one worker.
See [the headed report](playwright-report/budgetchange-headed/index.html) and
[JSON results](playwright-report/budgetchange-headed-results.json).

### Validation on 2026-11-16

40 backend unit tests pass (`test_budgetchange_draft_edit`,
`test_budgetchange_notification_wording`, `test_budgetchange_delegation`). All 14
Chromium scenarios have passing latest outcomes across the full suite and targeted
retests. The full run had 10 passes; BJP Finance credentials and delegation fixes
were verified in the subsequent retests. See `playwright-report/validation-summary.html`
for the consolidated outcomes and links to the unmodified raw reports.
