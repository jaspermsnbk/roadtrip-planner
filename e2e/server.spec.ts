import { expect, expectNoAxeViolations, test } from './fixtures';
import { startShareServer } from './share-server';
import { stubServices } from './stubs';

/** The real server, one per worker. */
let server: Awaited<ReturnType<typeof startShareServer>>;

test.beforeAll(async ({ baseURL }, { parallelIndex }) => {
  server = await startShareServer(baseURL!, parallelIndex);
});

test.afterAll(() => server?.stop());

test('stores a trip on a share server, opens it elsewhere and revokes it', async ({
  page,
  browser,
}) => {
  // Two pages, each drawing a map in software.
  test.slow();
  await stubServices(page);
  await page.goto('/');
  const { address } = server;
  const search = page.getByRole('combobox', { name: 'Add a stop by name' });
  await search.fill('Moab');
  await page.getByRole('option', { name: 'Moab' }).click();
  await page.getByText('Share server (optional)').click();
  await page.getByLabel('Share server address').fill(address);
  await page.getByRole('button', { name: 'Save address' }).click();
  await page.getByRole('button', { name: 'Create revocable link' }).click();
  const link = await page.getByRole('textbox', { name: /^Link to / }).inputValue();
  expect(link).toMatch(new RegExp(`/share#id=[\\w-]{22}&server=${address}$`));
  await expectNoAxeViolations(page);
  const overflow = await page.evaluate(() => document.body.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);

  const context = await browser.newContext({ viewport: page.viewportSize()! });
  const viewer = await context.newPage();
  const requests: string[] = [];
  viewer.on('request', (request) => requests.push(request.url()));
  await viewer.goto(link);
  // A server this browser does not know is contacted only on request.
  await expect(viewer.getByRole('button', { name: 'Open trip' })).toBeVisible();
  expect(requests.filter((url) => url.startsWith(address))).toEqual([]);
  await expectNoAxeViolations(viewer);
  await viewer.getByRole('button', { name: 'Open trip' }).click();
  await expect(viewer.getByRole('heading', { level: 3 })).toHaveText(['1. Moab']);

  await page.getByRole('button', { name: /^Revoke link to / }).click();
  await expect(page.getByText('Link revoked.')).toBeVisible();
  await viewer.reload();
  await viewer.getByRole('button', { name: 'Open trip' }).click();
  await expect(viewer.getByRole('alert')).toContainText('revoked');
  await context.close();
});
