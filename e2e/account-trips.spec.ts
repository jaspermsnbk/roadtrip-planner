/** Trips saved to an account (T35, T42), against the real server. The proxy's part is played here. */
import type { Browser, Page } from '@playwright/test';
import { expect, expectNoAxeViolations, test } from './fixtures';
import { startShareServer } from './share-server';
import { stubServices } from './stubs';

let server: Awaited<ReturnType<typeof startShareServer>>;

test.beforeAll(async ({ baseURL }, { parallelIndex }) => {
  server = await startShareServer(baseURL!, parallelIndex, {
    AUTH_HEADER_SUB: 'Remote-Sub',
    RATE_LIMIT_WRITE: '1000',
  });
});

test.afterAll(() => server?.stop());

/** Puts the server beside the app, with `who.name` signed in. Offline while `who.name` is ''. */
async function deploy(page: Page, who: { name: string }): Promise<void> {
  await page.route('**/config.json', (route) =>
    route.fulfill({ json: { shareServerUrl: 'server' } }),
  );
  await page.route('**/server/api/**', async (route) => {
    if (!who.name) return route.abort('internetdisconnected');
    const url = new URL(route.request().url());
    const response = await route.fetch({
      url: server.address + url.pathname.replace(/^\/server/, '') + url.search,
      headers: { ...(await route.request().allHeaders()), 'remote-sub': who.name },
      timeout: 10_000,
    });
    await route.fulfill({ response });
  });
}

async function device(browser: Browser, page: Page, who: { name: string }) {
  const context = await browser.newContext({ viewport: page.viewportSize()! });
  const other = await context.newPage();
  await deploy(other, who);
  await other.goto('/trips');
  return { context, other };
}

async function rename(page: Page, from: string, to: string): Promise<void> {
  await page.getByRole('button', { name: `Rename ${from}`, exact: true }).click();
  await page.getByRole('textbox', { name: 'Trip name' }).fill(to);
  await page.getByRole('button', { name: 'Save', exact: true }).click();
}

/** Opens the trips page once the app knows who is signed in. */
async function openTrips(page: Page): Promise<void> {
  const known = page.waitForResponse((response) => response.url().includes('/api/me'));
  await page.goto('/trips');
  await known;
}

/** Makes a trip while signed in, which is saved to the account without being asked. */
async function makeTrip(page: Page, name: string): Promise<void> {
  // The browser's first trip is empty and was here before sign-in: it stays local.
  await page.getByRole('button', { name: 'New trip', exact: true }).click();
  await page.getByRole('link', { name: 'Trips' }).click();
  await rename(page, 'Untitled trip', name);
}

const fits = async (page: Page) =>
  expect(
    await page.evaluate(() => document.body.scrollWidth - window.innerWidth),
  ).toBeLessThanOrEqual(0);

test('saves a trip to the account, syncs it between devices and keeps both on a conflict', async ({
  page,
  browser,
}, { project }) => {
  test.slow();
  const who = { name: `ada-${project.name}-${Date.now()}` };
  await deploy(page, who);
  await openTrips(page);
  await rename(page, 'Untitled trip', 'Scratch');
  await makeTrip(page, 'Utah');
  await expect(page.getByText('Saved to your account.')).toBeVisible({ timeout: 15_000 });
  await expectNoAxeViolations(page);
  await fits(page);

  const phone = { ...who };
  const { context, other } = await device(browser, page, phone);
  // Brought here without asking.
  await expect(other.getByRole('heading', { name: 'Utah', level: 2 })).toBeVisible({
    timeout: 15_000,
  });
  await expect(other.getByText('Saved to your account.')).toBeVisible();

  // The second device goes offline and both change the trip.
  phone.name = '';
  await rename(other, 'Utah', 'Utah by phone');
  await expect(other.getByText('The server cannot be reached.')).toBeVisible({ timeout: 15_000 });
  // Edits are gathered for a few seconds before they are sent.
  const sent = page.waitForResponse(
    (response) => response.request().method() === 'PUT' && response.ok(),
    { timeout: 15_000 },
  );
  await rename(page, 'Utah', 'Utah by desk');
  await sent;

  phone.name = who.name;
  await other.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(other.getByText('both versions are kept')).toBeVisible({ timeout: 15_000 });
  await expect(other.getByRole('heading', { name: 'Utah by desk', level: 2 })).toBeVisible();
  await expect(
    other.getByRole('heading', { name: 'Utah by phone (this device)', level: 2 }),
  ).toBeVisible();
  await expectNoAxeViolations(other);
  await fits(other);
  await context.close();

  // Someone else on the first device sees none of it, and nothing goes to their account.
  who.name = `ben-${project.name}-${Date.now()}`;
  await page.reload();
  await expect(page.getByText('Saved to a different account.')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'In your account' })).toHaveCount(0);
});

test('asks whether to delete everywhere or only from this device', async ({ page }, {
  project,
}) => {
  test.slow();
  await stubServices(page);
  const who = { name: `cy-${project.name}-${Date.now()}` };
  await deploy(page, who);
  await openTrips(page);
  await rename(page, 'Untitled trip', 'Scratch');
  await makeTrip(page, 'Coast');
  await expect(page.getByText('Saved to your account.')).toBeVisible({ timeout: 15_000 });

  // The planner says where the open trip stands.
  await page.getByRole('link', { name: 'Planner' }).click();
  await expect(page.getByText('Saved to your account.')).toBeVisible();
  await expectNoAxeViolations(page);
  await fits(page);
  await page.getByRole('link', { name: 'Trips' }).click();

  await page.getByRole('button', { name: 'Delete Coast', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('Delete it everywhere, or remove it from this device only?');
  await expectNoAxeViolations(page);
  await fits(page);
  await dialog.getByRole('button', { name: 'Remove from this device' }).click();

  // Not brought back by the next look at the account, even after a reload.
  const elsewhere = page.getByRole('list', { name: 'Account trips not in this browser' });
  await expect(elsewhere.getByRole('heading', { name: 'Coast' })).toBeVisible();
  await page.reload();
  await expect(elsewhere.getByRole('heading', { name: 'Coast' })).toBeVisible();
  await expect(page.getByRole('list', { name: 'Saved trips' })).not.toContainText('Coast');

  await elsewhere.getByRole('button', { name: 'Add to this browser: Coast' }).click();
  await page.getByRole('button', { name: 'Delete Coast', exact: true }).click();
  await dialog.getByRole('button', { name: 'Delete everywhere' }).click();
  await expect(page.getByText('Deleted Coast.')).toBeVisible();
  await expect(elsewhere).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole('list', { name: 'Saved trips' })).not.toContainText('Coast');
});

test('deletes no version of the account copy that the dialog did not show', async ({ page }, {
  project,
}) => {
  const who = { name: `di-${project.name}-${Date.now()}` };
  await deploy(page, who);
  await openTrips(page);
  await rename(page, 'Untitled trip', 'Scratch');
  await makeTrip(page, 'Lakes');
  await expect(page.getByText('Saved to your account.')).toBeVisible({ timeout: 15_000 });
  await page.getByRole('button', { name: 'Delete Lakes', exact: true }).click();
  const dialog = page.getByRole('dialog');

  // Another device changes the account's copy while the dialog is open.
  const call = (path: string, init: RequestInit = {}) =>
    fetch(`${server.address}/api/account/trips${path}`, {
      ...init,
      headers: { 'Remote-Sub': who.name, 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(10_000),
    });
  const { trips } = (await (await call('')).json()) as { trips: { id: string }[] };
  const stored = (await (await call(`/${trips[0].id}`)).json()) as {
    trip: object;
    revision: string;
  };
  const changed = await call(`/${trips[0].id}`, {
    method: 'PUT',
    body: JSON.stringify({ ...stored, trip: { ...stored.trip, name: 'Lakes, longer' } }),
  });
  expect(changed.status).toBe(200);

  await dialog.getByRole('button', { name: 'Delete everywhere' }).click();
  await expect(page.getByRole('alert')).toContainText('nothing was removed or deleted');
  await expect(page.getByRole('list', { name: 'Saved trips' })).toContainText('Lakes');
  expect((await call(`/${trips[0].id}`)).status).toBe(200);
  // A request still on its way through `deploy` must not fail the test as it ends.
  await page.unrouteAll({ behavior: 'ignoreErrors' });
});

test('manages account data: lists, downloads, imports again and deletes', async ({
  page,
  browser,
}, { project }) => {
  test.slow();
  const who = { name: `di-${project.name}-${Date.now()}` };
  await deploy(page, who);
  await openTrips(page);
  await rename(page, 'Untitled trip', 'Scratch');
  await makeTrip(page, 'Lakes');
  await expect(page.getByText('Saved to your account.')).toBeVisible({ timeout: 15_000 });
  const phone = { ...who };
  const { context, other } = await device(browser, page, phone);
  await expect(other.getByRole('heading', { name: 'Lakes', level: 2 })).toBeVisible({
    timeout: 15_000,
  });
  await expect(other.getByText('Saved to your account.')).toBeVisible();

  await page.getByRole('link', { name: 'Account', exact: true }).click();
  const list = page.getByRole('list', { name: 'Trips in your account' });
  await expect(list.getByRole('heading', { name: 'Lakes' })).toBeVisible();
  await expect(page.getByText(/Storage used: 1 kB of 10\.0 MB/)).toBeVisible();
  await expectNoAxeViolations(page);
  await fits(page);

  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download all trips' }).click();
  const file = await (await download).path();

  await page.getByRole('button', { name: 'Delete Lakes from your account' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('“Lakes” will be deleted from your account.');
  await expect(dialog).toContainText('The copy in this browser stays');
  await dialog.getByRole('button', { name: 'Cancel' }).click();

  await page.getByRole('button', { name: 'Delete all account data' }).click();
  await expect(dialog).toContainText('Lakes');
  await expect(dialog).toContainText('keep working for anyone with their token or key');
  await expect(dialog).toContainText('is not deleted');
  await expectNoAxeViolations(page);
  await fits(page);
  await dialog.getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(page.getByText('Deleted all your account data.')).toBeVisible();
  await expect(page.getByText('There are no trips in your account.')).toBeVisible();

  // The second device, with no unsent changes, drops its copy and does not put it back.
  await other.reload();
  await expect(other.getByText('was deleted from your account on another device')).toBeVisible({
    timeout: 15_000,
  });
  await expect(other.getByRole('list', { name: 'Saved trips' })).not.toContainText('Lakes');
  await context.close();

  await page.getByRole('link', { name: 'Trips' }).click();
  await page.getByLabel('Import a trip file').setInputFiles(file);
  await expect(page.getByText('Imported Lakes.')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Lakes (2)', level: 2 })).toBeVisible();
  await page.unrouteAll({ behavior: 'ignoreErrors' });
});

test('drops a delete confirmation when someone else signs in while it is open', async ({ page }, {
  project,
}) => {
  const ada = `ed-${project.name}-${Date.now()}`;
  const ben = `flo-${project.name}-${Date.now()}`;
  const who = { name: ben };
  await deploy(page, who);
  await openTrips(page);
  await rename(page, 'Untitled trip', 'Scratch');
  await makeTrip(page, 'Bens');
  await expect(page.getByText('Saved to your account.')).toBeVisible({ timeout: 15_000 });

  who.name = ada;
  await page.reload();
  await page.getByRole('link', { name: 'Account', exact: true }).click();
  await expect(page.getByText('There are no trips in your account.')).toBeVisible();
  await page.getByRole('button', { name: 'Delete all account data' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();

  // Another tab switches account, and this one hears of it on coming back into view.
  who.name = ben;
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect(dialog).toBeHidden();
  const list = page.getByRole('list', { name: 'Trips in your account' });
  await expect(list.getByRole('heading', { name: 'Bens' })).toBeVisible();

  // The same for one trip's confirmation.
  await page.getByRole('button', { name: 'Delete Bens from your account' }).click();
  await expect(dialog).toBeVisible();
  who.name = ada;
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect(dialog).toBeHidden();
  await expect(page.getByText('There are no trips in your account.')).toBeVisible();

  who.name = ben;
  await page.reload();
  await expect(list.getByRole('heading', { name: 'Bens' })).toBeVisible();
  await page.unrouteAll({ behavior: 'ignoreErrors' });
});
