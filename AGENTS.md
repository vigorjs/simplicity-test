# Simplicity E2E Test Guidelines

## Purpose

This project contains Playwright end-to-end browser tests for the Flask app in `../Simplicity`.

## Project Structure

- `tests/smoke.spec.ts` contains workspace-level smoke checks that prove the app responds.
- `tests/addons/<addon-name>/` contains E2E specs for one addon from `../Simplicity/app/addons/<addon-name>/`.
- `tests/shared/` contains reusable helpers, fixtures, selectors, and auth utilities used by multiple addons.
- `tests/storage-states/` contains generated Playwright storage state files when authenticated tests need them. Do not commit real credentials or production sessions.

Create addon specs in the matching lowercase addon folder. For example, `../Simplicity/app/addons/pms` should be tested under `tests/addons/pms/`.

## Commands

- `npm install` installs Node dependencies.
- `npx playwright install` installs Playwright browsers when they are not available locally.
- `npm run test:e2e` runs the E2E suite with visible browser windows, excluding `@auth` credential validation.
- `npm run test:e2e:ui` opens Playwright UI mode.
- `npm run test:e2e:headless` runs the E2E suite without visible browser windows.
- `npm run test:auth` validates authentication credentials and writes reusable storage state files.
- `npm run test:auth:main` validates only main credentials.
- `npm run test:auth:pms` validates only PMS credentials.
- `npm run test:pms` runs the complete PMS E2E suite serially.
- `npm run test:pms:form40` runs only Form40 creation and approval workflows.
- `npm run test:pms:form41` runs Form41 assignment, revision, and implementation workflows.
- `npm run report` opens the latest HTML report.

## Target URL

Tests use `BASE_URL` when set, otherwise they target `https://localhost:5333`.

Example:

```powershell
$env:BASE_URL="https://localhost:5333"; npm run test:e2e
```

Run the `Simplicity` app manually before executing tests. This project does not auto-start Flask from Playwright config.

## Test Conventions

Use `*.spec.ts` files under `tests/`. Name addon tests by workflow, such as `proposal-list.spec.ts`, `login.spec.ts`, or `approval-flow.spec.ts`. Prefer stable selectors and user-facing behavior. Avoid hard-coding production-only records, credentials, or secrets. For authenticated flows, use test accounts or storage state files that are safe to recreate locally and are not committed with real secrets.

When adding a new addon test, keep setup local to that addon unless it is reused by multiple addons. Move shared behavior to `tests/shared/` only after there is real duplication.

PMS workflow helpers live in `tests/addons/pms/helpers.ts` and
`tests/addons/pms/form41-helpers.ts`. Every actor transition must assert both:

- the proposal is visible in the actor's PMS list;
- the matching in-app notification exists in the API and notification bell.

Do not use database assertions or transient success flash messages. Form41
`OTHERS` tasks for an Implementation Proposal use Applicant Department Leader
as the assigning leader and Applicant as the assigned staff.

Workflow proposals must be opened by clicking the asserted item in the PMS
notification bell. Do not navigate directly to a notification URL. After the
click, assert that the destination URL contains the same proposal ID. Do not
assert read state when opening a notification; the application marks it read
after the corresponding proposal action is performed. The Form40 creation-only
test is exempt because no incoming workflow notification exists before the
Applicant creates the proposal.

## Authentication Helpers

Credential files live at the project root:

- `env.main.test` stores Main app test users.
- `env.pms.test` stores PMS test users and F-ENG access flags.

These files are ignored by git. Do not commit real passwords or production sessions.

Reusable helpers:

- `tests/shared/credentials.ts` loads Main/PMS credentials.
- `tests/shared/auth.ts` logs in, asserts authenticated state, and returns storage state paths.
- `tests/auth/*.auth.spec.ts` validates credentials and writes `tests/storage-states/<scope>-<user>.json`.

Use generated auth state in another spec:

```ts
import { test } from '@playwright/test';
import { storageStatePath } from '../../shared/auth';

test.use({ storageState: storageStatePath('pms', 'applicant') });
```
