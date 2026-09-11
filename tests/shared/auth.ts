import { expect, Page } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { CredentialScope, TestCredential } from './credentials';

const defaultBaseUrl = 'https://localhost:5333';

export async function loginAs(
  page: Page,
  credential: TestCredential,
  redirectPath = '/'
): Promise<void> {
  await page.evaluate(() => {
    window.localStorage.clear();
    window.sessionStorage.clear();
  }).catch(() => undefined);
  await page.goto('about:blank');
  await page.context().clearCookies();
  const loginUrl = new URL(toAbsoluteUrl('/login'));
  loginUrl.searchParams.set('redirectUri', redirectPath);
  await page.goto(loginUrl.toString(), { waitUntil: 'domcontentloaded' });
  const loginForm = page.locator('form').filter({ has: page.locator('#username') });

  await loginForm.locator('#username').fill(credential.username);
  await loginForm.locator('#password').fill(credential.password);

  const authResponsePromise = page.waitForResponse(
    (response) => response.url().includes('/auth'),
    { timeout: 15_000 }
  ).catch(() => undefined);

  await loginForm.getByRole('button', { name: /^sign in$/i }).click();

  let authResponse = await authResponsePromise;
  let authPayload = await authResponse?.json().catch(() => undefined) as
    | { success?: boolean; redirect?: string; requires_domain?: boolean }
    | undefined;

  const domainModal = page.locator('#domain-modal-overlay');
  if (authPayload?.requires_domain) {
    await expect(domainModal).toBeVisible({ timeout: 10_000 });
    if (!credential.domain) {
      throw new Error(`Login requires a domain, but none is configured for ${credential.username}.`);
    }

    const domainSelect = domainModal.locator('#modal-domain-select');
    const availableDomains = await domainSelect.locator('option').evaluateAll((options) =>
      options.map((option) => (option as HTMLOptionElement).value)
    );
    const configuredDomain = availableDomains.find(
      (domain) => domain.toLowerCase() === credential.domain!.toLowerCase()
    );
    if (!configuredDomain) {
      throw new Error(
        `Configured domain ${credential.domain} is not available for ${credential.username}. ` +
        `Available domains: ${availableDomains.join(', ')}`
      );
    }

    await domainSelect.selectOption(configuredDomain);
    const domainAuthResponsePromise = page.waitForResponse(
      (response) => response.url().includes('/auth'),
      { timeout: 15_000 }
    ).catch(() => undefined);
    await domainModal.locator('#modal-submit-btn').click();
    authResponse = await domainAuthResponsePromise;
    authPayload = await authResponse?.json().catch(() => undefined) as
      | { success?: boolean; redirect?: string; requires_domain?: boolean }
      | undefined;
  }

  if (authPayload?.success) {
    await page.goto(toAbsoluteUrl(redirectPath || authPayload.redirect || '/'), { waitUntil: 'domcontentloaded' });
  }

  await assertLoggedIn(page, {
    authResponseStatus: authResponse?.status(),
    authResponseUrl: authResponse?.url(),
    finalUrl: page.url(),
    role: credential.role,
    username: credential.username
  });
}

export async function assertLoggedIn(
  page: Page,
  debugContext?: {
    authResponseStatus?: number;
    authResponseUrl?: string;
    finalUrl?: string;
    role?: string;
    username?: string;
  }
): Promise<void> {
  await expect(page.locator('body')).toBeVisible();
  const loginForm = page.locator('form').filter({ has: page.locator('#username') });

  try {
    await expect(loginForm).toBeHidden({ timeout: 15_000 });
    await expect.poll(() => new URL(page.url()).pathname, { timeout: 15_000 }).not.toMatch(/\/login\/?$/);
  } catch (error) {
    const details = debugContext ? [
      `role=${debugContext.role}`,
      `username=${debugContext.username}`,
      `authResponseStatus=${debugContext.authResponseStatus ?? 'not captured'}`,
      `authResponseUrl=${debugContext.authResponseUrl ?? 'not captured'}`,
      `finalUrl=${debugContext.finalUrl ?? page.url()}`
    ].join(', ') : `finalUrl=${page.url()}`;

    throw new Error(`Login did not complete. ${details}\n${error}`);
  }
}

export async function loginAndSaveStorageState(
  page: Page,
  scope: CredentialScope,
  credential: TestCredential
): Promise<string> {
  await loginAs(page, credential);

  const statePath = storageStatePath(scope, credential.key);
  mkdirSync(path.dirname(statePath), { recursive: true });
  await page.context().storageState({ path: statePath });

  return statePath;
}

export function storageStatePath(scope: CredentialScope, key: string): string {
  return path.resolve(process.cwd(), 'tests', 'storage-states', `${scope}-${slugify(key)}.json`);
}

function slugify(value: string): string {
  return value.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

function toAbsoluteUrl(pathname: string): string {
  const baseUrl = new URL(process.env.BASE_URL ?? defaultBaseUrl);
  const targetUrl = new URL(pathname, baseUrl);

  if (targetUrl.hostname === baseUrl.hostname) {
    targetUrl.protocol = baseUrl.protocol;
    targetUrl.port = baseUrl.port;
  }

  return targetUrl.toString();
}
