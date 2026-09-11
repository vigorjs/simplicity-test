import { expect, test } from '@playwright/test';
import { loginAndSaveStorageState, storageStatePath } from '../shared/auth';
import { getAllItTicketingCredentials } from '../shared/credentials';

test.describe.configure({ mode: 'serial' });
test.skip(({ browserName }) => browserName !== 'chromium', 'Authentication state is generated once with Chromium.');

for (const credential of getAllItTicketingCredentials()) {
  test(`@auth IT Ticketing ${credential.role} (${credential.key}) can authenticate`, async ({ page }) => {
    const statePath = await loginAndSaveStorageState(page, 'itticketing', credential);
    expect(statePath).toBe(storageStatePath('itticketing', credential.key));
  });
}
