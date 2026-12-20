import { expect, expectNoAxeViolations, test } from './fixtures';
import { stubServices } from './stubs';

test('shares a trip as a link that opens read-only, keeping it out of requests', async ({
  page,
  browser,
  baseURL,
}) => {
  // Two pages, each drawing a map in software.
  test.slow();
  await stubServices(page);
  await page.goto('/');
  const search = page.getByRole('combobox', { name: 'Add a stop by name' });
  for (const name of ['Denver', 'Moab']) {
    await search.fill(name);
    await page.getByRole('option', { name }).click();
  }
  await page.getByRole('button', { name: 'Create share link' }).click();
  const link = await page.getByLabel('Share link').inputValue();
  expect(link).toMatch(new RegExp(`^${baseURL}/share#1\\.[\\w-]+$`));
  await expectNoAxeViolations(page);

  // Someone else: a fresh browser with nothing saved.
  const context = await browser.newContext({ viewport: page.viewportSize()! });
  await context.route(
    (url) => url.hostname !== 'localhost',
    (route) => route.abort(),
  );
  const viewer = await context.newPage();
  const errors: string[] = [];
  viewer.on('pageerror', (error) => errors.push(error.message));
  viewer.on('console', (message) => message.type() === 'error' && errors.push(message.text()));
  const requests: string[] = [];
  viewer.on('request', (request) => requests.push(request.url() + (request.postData() ?? '')));
  await viewer.goto(link);

  await expect(viewer.getByRole('heading', { level: 3 })).toHaveText(['1. Denver', '2. Moab']);
  await expect(viewer.locator('app-share-map')).toHaveAttribute('data-map-state', 'ready');
  await expect(viewer.getByRole('img', { name: 'Stop 2: Moab' })).toBeInViewport();
  await expect(viewer.getByRole('link', { name: '© OpenStreetMap contributors' })).toBeAttached();
  const overflow = await viewer.evaluate(() => document.body.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  await expectNoAxeViolations(viewer);
  const data = link.split('#')[1];
  expect(requests.filter((request) => request.includes(data.slice(2, 40)))).toEqual([]);
  expect(await viewer.evaluate(async () => (await indexedDB.databases()).length)).toBe(0);
  expect(errors).toEqual([]);
  await context.close();
});

for (const fragment of ['1.damaged', '1.cut%E0%A4', '1.broken%zz']) {
  test(`explains a damaged link: ${fragment}`, async ({ page }) => {
    await page.goto(`/share#${fragment}`);
    await expect(page.getByRole('alert')).toContainText('incomplete or damaged');
    await expectNoAxeViolations(page);
  });
}
