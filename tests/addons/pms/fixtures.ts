import { test as base, BrowserContext, Page } from '@playwright/test';

type ActorSession = { switchActor: (actor: string) => Promise<void> };
const sessions = new WeakMap<Page, ActorSession>();

export async function switchPmsActor(page: Page, actor: string): Promise<void> {
  const session = sessions.get(page);
  if (!session) throw new Error('PMS workflow specs must import test from ./fixtures');
  await session.switchActor(actor);
}

// Keep the Page interface used by workflow helpers, but isolate cookies whenever
// the actor changes. Late responses from an old actor stay in the old context.
export const test = base.extend({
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
        if (activeActor === undefined || activeActor === actor) {
          activeActor = actor;
          return;
        }
        const nextContext = await browser.newContext({
          baseURL,
          ignoreHTTPSErrors: true,
          viewport: activePage.viewportSize() ?? undefined
        });
        const nextPage = await nextContext.newPage();
        const previousPage = activePage;
        const previousContext = ownedContext;
        activePage = nextPage;
        activeActor = actor;
        ownedContext = nextContext;
        if (previousContext) await previousContext.close();
        else await previousPage.close();
      }
    });
    try {
      await use(page);
    } finally {
      if (testInfo.status !== testInfo.expectedStatus && !activePage.isClosed()) {
        await testInfo.attach('pms-active-actor', {
          body: await activePage.screenshot(), contentType: 'image/png'
        });
      }
      sessions.delete(page);
      await ownedContext?.close();
    }
  }
});
