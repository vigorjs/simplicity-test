# Authentication Tests

Authentication specs validate test credentials and write Playwright storage state files under `tests/storage-states/`.
These tests are tagged with `@auth` and are excluded from `npm run test:e2e`.
Login now uses only `username` and `password`; legacy `*_DOMAIN` entries in env files are ignored and no longer required.

Run all auth checks:

```powershell
npm run test:auth
```

Run only one credential group:

```powershell
npm run test:auth:main
npm run test:auth:pms
```

Use a generated state file in another spec:

```ts
import { test } from '@playwright/test';
import { storageStatePath } from '../shared/auth';

test.use({ storageState: storageStatePath('pms', 'applicant') });
```
