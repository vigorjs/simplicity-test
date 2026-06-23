import { expect, test } from '@playwright/test';
import { loginAndSaveStorageState, storageStatePath } from '../shared/auth';
import { getAllPmsCredentials } from '../shared/credentials';

test.skip(({ browserName }) => browserName !== 'chromium', 'Authentication state is generated once with Chromium.');

for (const credential of getAllPmsCredentials()) {
  test(`@auth PMS ${credential.role} can authenticate and save storage state`, async ({ page }) => {
    const statePath = await loginAndSaveStorageState(page, 'pms', credential);

    expect(statePath).toBe(storageStatePath('pms', credential.key));
  });
}
