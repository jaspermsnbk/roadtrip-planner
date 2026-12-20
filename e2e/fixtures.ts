import AxeBuilder from '@axe-core/playwright';
import { expect, test as base, type BrowserContext, type Page } from '@playwright/test';

/** The default style loads live OpenStreetMap tiles; tests get a blank one in its place. */
const BLANK_STYLE = {
  version: 8,
  sources: {},
  layers: [{ id: 'background', type: 'background', paint: { 'background-color': '#e8ece6' } }],
};

/**
 * Keeps a context on localhost. A request for a map tile is recorded in `tiles`, since it would
 * otherwise fail without a test noticing.
 */
async function isolate(
  context: BrowserContext,
  tiles: string[],
  tutorialSeen: boolean,
): Promise<void> {
  if (tutorialSeen) {
    // The first-visit tutorial would cover the app. `tutorial.spec.ts` turns this off.
    await context.addInitScript(() => {
      try {
        localStorage.setItem('roadtrip:tutorial-seen', '1');
      } catch {
        // A blank page has no storage.
      }
    });
  }
  await context.route(
    (url) => url.hostname !== 'localhost',
    (route) => route.abort(),
  );
  await context.route('**/map-style.json', (route) => route.fulfill({ json: BLANK_STYLE }));
  context.on('request', (request) => {
    if (new URL(request.url()).hostname.endsWith('tile.openstreetmap.org')) {
      tiles.push(request.url());
    }
  });
}

/**
 * Import `test` from here: requests leaving localhost are aborted, so no test can reach a live
 * service, and a test that asks for a map tile fails. Stub the services a test needs with
 * `page.route`. Contexts made with `browser.newContext` are covered too.
 */
export const test = base.extend<{ isolation: void; tutorialSeen: boolean }>({
  tutorialSeen: [true, { option: true }],
  isolation: [
    async ({ browser, tutorialSeen }, use) => {
      const tiles: string[] = [];
      const newContext = browser.newContext;
      browser.newContext = async (options) => {
        const context = await newContext.call(browser, options);
        await isolate(context, tiles, tutorialSeen);
        return context;
      };
      try {
        await use();
      } finally {
        browser.newContext = newContext;
      }
      expect(tiles, 'no test may request OpenStreetMap tiles').toEqual([]);
    },
    { auto: true },
  ],
});

export { expect };

export async function expectNoAxeViolations(page: Page): Promise<void> {
  // A button's colors fade in over 200ms when it is first styled: once enabled, axe would
  // measure the colors in between.
  await page.evaluate(() =>
    Promise.all(
      document
        .getAnimations()
        .filter((animation) => animation instanceof CSSTransition)
        .map((transition) => transition.finished.catch(() => undefined)),
    ),
  );
  const { violations } = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'])
    .analyze();
  expect(violations).toEqual([]);
}
