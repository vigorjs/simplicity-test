import { expect, Page } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { CredentialScope, TestCredential } from './credentials';

const defaultBaseUrl = 'https://localhost:5333';

export async function safeGoto(
  page: Page,
  url: string,
  options: {
    waitUntil?: 'domcontentloaded' | 'load' | 'networkidle' | 'commit';
    timeout?: number;
    maxAttempts?: number;
  } = {}
): Promise<void> {
  const waitUntil = options.waitUntil ?? 'domcontentloaded';
  const timeout = options.timeout ?? 30_000;
  const maxAttempts = options.maxAttempts ?? 3;
  let lastError: unknown;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      await page.goto(url, { waitUntil, timeout });
      const bodyText = await page.locator('body').innerText({ timeout: 1_000 }).catch(() => '');
      if (/ERR_[A-Z_]+/.test(bodyText) || bodyText.includes("This site can't be reached")) {
        throw new Error(`Landed on browser error page: ${bodyText.slice(0, 100)}`);
      }
      return;
    } catch (error) {
      lastError = error;
      const message = error instanceof Error ? error.message : String(error);
      const isRetryable =
        message.includes('page.goto: Timeout') ||
        message.includes('ERR_TOO_MANY_RETRIES') ||
        message.includes('ERR_CONNECTION_RESET') ||
        message.includes('ERR_CONNECTION_REFUSED') ||
        message.includes('ERR_ABORTED') ||
        message.includes('chrome-error://') ||
        message.includes('interrupted by another navigation') ||
        message.includes('browser error page');

      if (attempt < maxAttempts && isRetryable) {
        console.warn(`[SafeGoto] Retrying navigation to ${url} (attempt ${attempt}/${maxAttempts}) due to: ${message.slice(0, 80)}`);
        await page.evaluate(() => window.stop()).catch(() => undefined);
        await page.goto('about:blank', { waitUntil: 'domcontentloaded', timeout: 5_000 }).catch(() => undefined);
        await page.waitForTimeout(attempt * 1_000);
        continue;
      }

      throw error;
    }
  }

  throw lastError;
}

export async function loginAs(
  page: Page,
  credential: TestCredential,
  redirectPath = '/',
  options: { loginWaitUntil?: 'load' | 'domcontentloaded' } = {}
): Promise<void> {
  let lastError: unknown;

  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      await loginAsOnce(page, credential, redirectPath, options.loginWaitUntil ?? 'load');
      return;
    } catch (error) {
      lastError = error;
      const message = error instanceof Error ? error.message : String(error);
      const isRetryable =
        message.includes('Login did not complete') ||
        message.includes('server session check returned HTTP 401') ||
        message.includes('ERR_TOO_MANY_RETRIES') ||
        message.includes('ERR_CONNECTION_RESET') ||
        message.includes('ERR_CONNECTION_REFUSED') ||
        message.includes('net::ERR_') ||
        message.includes('chrome-error://') ||
        message.includes('interrupted by another navigation') ||
        message.includes('browser error page');

      if (!isRetryable || attempt === 3) {
        throw error;
      }

      console.warn(
        `[Auth] Retrying login for ${credential.username} (attempt ${attempt}/3) due to: ${message.slice(0, 80)}`
      );
      await page.evaluate(() => window.stop()).catch(() => undefined);
      await page.goto('about:blank', { waitUntil: 'domcontentloaded', timeout: 5_000 }).catch(() => undefined);
      await page.waitForTimeout(attempt * 1_000);
    }
  }

  throw lastError;
}

async function loginAsOnce(
  page: Page,
  credential: TestCredential,
  redirectPath: string,
  loginWaitUntil: 'load' | 'domcontentloaded'
): Promise<void> {
  await page.evaluate(() => {
    window.stop();
    window.localStorage.clear();
    window.sessionStorage.clear();
  }).catch(() => undefined);
  await resetPageForLogin(page);
  await page.request.get(toAbsoluteUrl('/logout'), { maxRedirects: 0 }).catch(() => undefined);
  await page.context().clearCookies();
  const loginUrl = new URL(toAbsoluteUrl('/login'));
  loginUrl.searchParams.set('redirectUri', redirectPath);
  // Existing suites wait for load. Isolated actor contexts can use DOMContentLoaded
  // so unrelated image/CDN requests do not delay authentication.
  await safeGoto(page, loginUrl.toString(), { waitUntil: loginWaitUntil });
  const loginForm = page.locator('form').filter({ has: page.locator('#username') });

  await loginForm.locator('#username').fill(credential.username);
  await loginForm.locator('#password').fill(credential.password);

  const authResponsePromise = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === '/auth' &&
      response.request().method() === 'POST',
    { timeout: 30_000 }
  ).catch(() => undefined);
  const submitButton = loginForm.getByRole('button', { name: /^sign in$/i });
  await expect(submitButton).toBeVisible({ timeout: 10_000 });
  // Responses from the previous actor may arrive after the first cookie clear.
  // Clear again once the login page is loaded, immediately before authentication.
  await page.context().clearCookies();
  const anonymousSession = await page.request.get(toAbsoluteUrl('/session-mgmt/check'));
  if (anonymousSession.status() !== 401) {
    throw new Error('Login did not complete: previous actor session is still active before authentication.');
  }
  await submitButton.click();

  let authResponse = await authResponsePromise;
  let authPayload = await authResponse?.json().catch(() => undefined) as
    | { success?: boolean; redirect?: string; requires_domain?: boolean }
    | undefined;

  const domainModal = page.locator('#domain-modal-overlay');
  const requiresDomain = authPayload?.requires_domain ||
    await domainModal.isVisible({ timeout: 2_000 }).catch(() => false);
  if (requiresDomain) {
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
      (response) =>
        new URL(response.url()).pathname === '/auth' &&
        response.request().method() === 'POST',
      { timeout: 30_000 }
    ).catch(() => undefined);
    await domainModal.locator('#modal-submit-btn').click();
    authResponse = await domainAuthResponsePromise;
    authPayload = await authResponse?.json().catch(() => undefined) as
      | { success?: boolean; redirect?: string; requires_domain?: boolean }
      | undefined;
  }

  if (!authResponse || authResponse.status() >= 400) {
    throw new Error(
      `Authentication failed for ${credential.username}. HTTP ${authResponse?.status() ?? 'not captured'}.`
    );
  }

  const desiredUrl = new URL(toAbsoluteUrl(redirectPath || authPayload?.redirect || '/'));
  const normalizePath = (p: string) => p.replace(/\/+$/, '') || '/';

  const leftLoginPage = !/\/login\/?$/.test(new URL(page.url()).pathname) ||
    await page.waitForURL(
      (url) => !/\/login\/?$/.test(url.pathname),
      { timeout: 30_000, waitUntil: 'domcontentloaded' }
    ).then(() => true).catch(() => false);
  if (authPayload?.success === false) {
    throw new Error(`Authentication was rejected for ${credential.username}.`);
  }

  if (!leftLoginPage) {
    await safeGoto(page, desiredUrl.toString(), { waitUntil: 'domcontentloaded' });
  }

  const currentUrl = new URL(page.url());
  if (normalizePath(currentUrl.pathname) !== normalizePath(desiredUrl.pathname)) {
    await safeGoto(page, desiredUrl.toString(), { waitUntil: 'domcontentloaded' });
  }

  await page.waitForLoadState('domcontentloaded', { timeout: 30_000 });

  await assertLoggedIn(page, {
    authResponseStatus: authResponse?.status(),
    authResponseUrl: authResponse?.url(),
    finalUrl: page.url(),
    role: credential.role,
    username: credential.username
  });

  // Verify server session is active once landed on target page
  let sessionOk = false;
  try {
    const checkResult = await page.evaluate(async () => {
      try {
        const res = await fetch('/session-mgmt/check');
        return res.status === 200;
      } catch {
        return false;
      }
    });
    if (checkResult) sessionOk = true;
  } catch {}

  if (!sessionOk) {
    const sessionResponse = await page.request.get(toAbsoluteUrl('/session-mgmt/check'));
    if (sessionResponse.status() === 200) {
      sessionOk = true;
    } else {
      throw new Error(
        `Authentication returned HTTP ${authResponse.status()} for ${credential.username}, ` +
        `but server session check returned HTTP ${sessionResponse.status()}.`
      );
    }
  }
  if (redirectPath.startsWith('/pms')) {
    const profile = await page.request.get(toAbsoluteUrl('/profile'), { maxRetries: 2 });
    const matchesActor = profile.ok() && await page.evaluate(({ html, username }) => {
      const document = new DOMParser().parseFromString(html, 'text/html');
      return Array.from(document.querySelectorAll<HTMLInputElement>('input[readonly]'))
        .some(input => input.value === username);
    }, { html: await profile.text(), username: credential.username });
    if (!matchesActor) {
      throw new Error(`Login did not complete: profile does not match ${credential.username}.`);
    }
  }
}

async function resetPageForLogin(page: Page): Promise<void> {
  let lastError: unknown;

  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      await page.evaluate(() => window.stop()).catch(() => undefined);
      await page.goto('about:blank', { waitUntil: 'load', timeout: 15_000 });
      return;
    } catch (error) {
      lastError = error;
      const message = error instanceof Error ? error.message : String(error);
      const isPreviousNavigationRace =
        message.includes('ERR_TOO_MANY_RETRIES') ||
        message.includes('interrupted by another navigation') ||
        message.includes('chrome-error://');

      if (!isPreviousNavigationRace || attempt === 3) {
        throw error;
      }

      await page.evaluate(() => window.stop()).catch(() => undefined);
      await page.waitForTimeout(attempt * 500);
    }
  }

  throw lastError;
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
    await expect(loginForm).toBeHidden({ timeout: 30_000 });
    await expect.poll(() => new URL(page.url()).pathname, { timeout: 30_000 }).not.toMatch(/\/login\/?$/);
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
