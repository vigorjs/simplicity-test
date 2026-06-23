import { expect, test } from '@playwright/test';
import { loginAndSaveStorageState, storageStatePath } from '../shared/auth';
import { getMainCredential } from '../shared/credentials';

test.describe.configure({ mode: 'serial' });
test.skip(({ browserName }) => browserName !== 'chromium', 'Authentication state is generated once with Chromium.');

test('@auth main admin can authenticate and save storage state', async ({ page }) => {
  const credential = getMainCredential();
  const statePath = await loginAndSaveStorageState(page, 'main', credential);

  expect(statePath).toBe(storageStatePath('main', credential.key));
});
