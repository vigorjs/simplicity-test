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
