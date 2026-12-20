import type { Page } from '@playwright/test';
import { expect, expectNoAxeViolations, test } from './fixtures';
import { startShareServer } from './share-server';
import { stubServices } from './stubs';

let server: Awaited<ReturnType<typeof startShareServer>>;

test.beforeAll(async ({ baseURL }, { parallelIndex }) => {
  // Clear of the ports `server.spec.ts` takes.
  server = await startShareServer(baseURL!, parallelIndex + 4);
});

test.afterAll(() => server?.stop());

async function addStop(page: Page, name: string) {
  await page.getByRole('combobox', { name: 'Add a stop by name' }).fill(name);
  await page.getByRole('option', { name }).click();
}

const overflow = (page: Page) => page.evaluate(() => document.body.scrollWidth - window.innerWidth);

test('two people edit one trip through an invite link', async ({ page, browser }) => {
  // Two pages, each drawing a map in software.
  test.slow();
  const urls: string[] = [];
  const watch = (watched: Page) => watched.on('request', (request) => urls.push(request.url()));
  watch(page);
  await stubServices(page);
  await page.goto('/');
  await addStop(page, 'Moab');
  await page.getByText('Share server (optional)').click();
  await page.getByLabel('Share server address').fill(server.address);
  await page.getByRole('button', { name: 'Save address' }).click();
  await page.getByText('Edit together (optional)').click();
  await page.getByLabel('Your name, shown to others').fill('Ana');
  await page.getByRole('button', { name: 'Start editing together' }).click();
  const invite = await page.getByLabel('Invite link').inputValue();
  expect(invite).toMatch(/\/join#id=[\w-]{22}&key=[\w-]{43}&server=/);
  await expect(page.getByText('Up to date.')).toBeVisible();
  await expectNoAxeViolations(page);
  expect(await overflow(page)).toBeLessThanOrEqual(0);

  const context = await browser.newContext({ viewport: page.viewportSize()! });
  const friend = await context.newPage();
  const friendRequests: string[] = [];
  friend.on('request', (request) => friendRequests.push(request.url()));
  watch(friend);
  await stubServices(friend);
  await friend.goto(invite);
  const join = friend.getByRole('button', { name: 'Join and edit' });
  await expect(join).toBeVisible();
  // Nothing is sent to the server before the visitor agrees.
  expect(friendRequests.filter((url) => url.startsWith(server.address))).toEqual([]);
  await expectNoAxeViolations(friend);
  expect(await overflow(friend)).toBeLessThanOrEqual(0);
  await friend.getByLabel('Your name, shown to others').fill('Ben');
  await join.click();

  const stops = (watched: Page) => watched.getByRole('button', { name: /^Details for / });
  await expect(friend).toHaveURL(/\/$/);
  await expect(stops(friend)).toHaveText(['Details for Moab']);
  await addStop(friend, 'Denver');
  // "Within seconds" (F11).
  await expect(stops(page)).toHaveCount(2, { timeout: 10_000 });
  const changes = page.getByRole('log', { name: 'Recent changes' });
  await expect(changes).toContainText('Ben added Denver');
  await expect(changes).toContainText('Ana started editing together');
  await expectNoAxeViolations(page);
  await expectNoAxeViolations(friend);

  // Deleting a shared trip ends the sharing too.
  await page.getByRole('link', { name: 'Trips', exact: true }).click();
  await page.getByRole('button', { name: /^Delete / }).click();
  const dialog = page.getByRole('dialog', { name: 'Delete trip?' });
  await expect(dialog).toContainText('also ends the sharing for everyone');
  await expectNoAxeViolations(page);
  await dialog.getByRole('button', { name: 'Delete trip' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Deleted' })).toBeVisible();
  await expect(friend.getByText('This trip is no longer shared.')).toBeVisible({
    timeout: 10_000,
  });
  await expect(stops(friend)).toHaveCount(2);
  // The key stayed in headers and fragments: neither is in any request's path or query.
  const key = /key=([\w-]{43})/.exec(invite)![1];
  expect(urls.filter((url) => url.split('#')[0].includes(key))).toEqual([]);
  await context.close();
});
