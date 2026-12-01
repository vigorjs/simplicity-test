import { test as base, BrowserContext, Page } from '@playwright/test';

type StorageState = Awaited<ReturnType<BrowserContext['storageState']>>;
type ActorSession = { switchActor: (actor: string) => Promise<boolean> };
const sessions = new WeakMap<Page, ActorSession>();
// Authentication is reused only in this worker's memory, never saved to source.
// Each actor still gets a separate context, including after restoring cookies.
const actorStates = new Map<string, StorageState>();

export async function switchBudgetChangeActor(page: Page, actor: string): Promise<boolean> {
  const session = sessions.get(page);
  if (!session) throw new Error('Budget Change workflow specs must import test from ./fixtures');
  return session.switchActor(actor);
}

export const test = base.extend({
  headless: false,
  page: async ({ page: initialPage, browser, baseURL }, use, testInfo) => {
    let activePage = initialPage;
    let activeActor: string | undefined;
    let ownedContext: BrowserContext | undefined;
    const page = new Proxy(initialPage, {
      get(_target, property) {
        if (property === 'constructor') return activePage.constructor;
        const value = Reflect.get(activePage, property);
        return typeof value === 'function' ? value.bind(activePage) : value;
      }
    });
    sessions.set(page, {
      async switchActor(actor) {
        if (activeActor === actor) return true;
        if (activeActor) actorStates.set(activeActor, await activePage.context().storageState());
        const restoredState = actorStates.get(actor);
        const context = await browser.newContext({
          baseURL, ignoreHTTPSErrors: true, storageState: restoredState,
          viewport: activePage.viewportSize() ?? undefined
        });
        context.setDefaultTimeout(15_000);
        context.setDefaultNavigationTimeout(30_000);
        const nextPage = await context.newPage();
        const previousPage = activePage;
        const previousContext = ownedContext;
        activePage = nextPage;
        activeActor = actor;
        ownedContext = context;
        if (previousContext) await previousContext.close();
        else await previousPage.close();
        return Boolean(restoredState);
      }
    });
    try {
      await use(page);
    } finally {
      if (!activePage.isClosed()) {
        if (activeActor) actorStates.set(activeActor, await activePage.context().storageState());
        if (testInfo.status !== testInfo.expectedStatus) {
          try {
            await testInfo.attach('budgetchange-active-actor', {
              body: await activePage.screenshot({ timeout: 5_000, animations: 'disabled' }), contentType: 'image/png'
            });
          } catch { /* Keep the original failure if the screenshot cannot be captured. */ }
        }
      }
      sessions.delete(page);
      await ownedContext?.close();
    }
  }
});

