import { expect, Page } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { CredentialScope, TestCredential } from './credentials';

const defaultBaseUrl = 'https://localhost:5333';

export async function loginAs(page: Page, credential: TestCredential): Promise<void> {
  await page.goto(toAbsoluteUrl('/login'), { waitUntil: 'domcontentloaded' });
  const loginForm = page.locator('form').filter({ has: page.locator('#username') });

  await loginForm.locator('#username').fill(credential.username);
  await loginForm.locator('#password').fill(credential.password);

  const authResponsePromise = page.waitForResponse(
    (response) => response.url().includes('/auth'),
    { timeout: 15_000 }
  ).catch(() => undefined);

  await Promise.all([
    page.waitForURL((url) => !url.pathname.endsWith('/login'), { timeout: 15_000 }).catch(() => undefined),
    loginForm.getByRole('button', { name: /^sign in$/i }).click()
  ]);

  const authResponse = await authResponsePromise;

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
  const signInHeading = page.getByRole('heading', { name: /^sign in$/i });

  try {
    await expect(signInHeading).toBeHidden({ timeout: 15_000 });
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
