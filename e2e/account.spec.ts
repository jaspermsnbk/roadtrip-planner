/** The signed-in user (T34), with a fake server. `pwa.spec.ts` covers the installed app. */
import type { Page } from '@playwright/test';
import { expect, expectNoAxeViolations, test } from './fixtures';

const ADA = { id: 'abc', name: 'Ada Lovelace', email: 'ada@example.com' };

/** A deployment with a server beside the app. `answer` gives the body and status of `/api/me`. */
async function deploy(
  page: Page,
  answer: () => { status?: number; json: unknown },
  signOutUrl = 'https://auth.example/logout',
): Promise<void> {
  await page.route('**/config.json', (route) =>
    route.fulfill({ json: { shareServerUrl: 'server', signOutUrl } }),
  );
  await page.route('**/server/api/me', (route) => route.fulfill(answer()));
}

const expired = (page: Page) => page.getByText('your session has ended');

test('asks and shows nothing without a server', async ({ page }) => {
  const asked: string[] = [];
  page.on('request', (request) => {
    if (request.url().includes('/api/me')) asked.push(request.url());
  });
  await page.goto('/trips');
  await expect(page.getByRole('heading', { name: 'Trips', level: 1 })).toBeVisible();
  await expect(page.locator('app-account-bar')).toHaveText('');
  expect(asked).toEqual([]);
});

test('shows nothing when the server reports no user', async ({ page }) => {
  await deploy(page, () => ({ json: { user: null } }));
  const answered = page.waitForResponse('**/server/api/me');
  await page.goto('/trips');
  await answered;
  await expect(page.getByRole('heading', { name: 'Trips', level: 1 })).toBeVisible();
  await expect(page.locator('app-account-bar')).toHaveText('');
});

test('shows who is signed in, with a sign-out link', async ({ page }) => {
  const name = 'Llanfairpwllgwyngyllgogerychwyrndrobwllllantysiliogogogoch';
  await deploy(page, () => ({ json: { user: { ...ADA, name } } }));
  await page.goto('/trips');
  await expect(page.getByText(`Signed in as ${name}`)).toBeVisible();
  await expect(page.getByRole('link', { name: 'Sign out' })).toHaveAttribute(
    'href',
    'https://auth.example/logout',
  );
  // The page is lazy: the account bar can be up before it.
  await expect(page.getByRole('heading', { name: 'Trips', level: 1 })).toBeVisible();
  await expectNoAxeViolations(page);
  // Nothing scrolls sideways, however long the name.
  expect(await page.evaluate(() => document.body.scrollWidth <= window.innerWidth)).toBe(true);
});

test('hides the sign-out link without an address', async ({ page }) => {
  await deploy(page, () => ({ json: { user: ADA } }), '');
  await page.goto('/trips');
  await expect(page.getByText('Signed in as Ada Lovelace')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Sign out' })).toHaveCount(0);
});

test('says when the session has ended, and signs in again with a page load', async ({ page }) => {
  let signedIn = false;
  await deploy(page, () =>
    signedIn ? { json: { user: ADA } } : { status: 401, json: { message: 'Unauthorized' } },
  );
  await page.goto('/trips?from=home');
  await expect(expired(page)).toBeVisible();
  // The page is lazy: the account bar can be up before it.
  await expect(page.getByRole('heading', { name: 'Trips', level: 1 })).toBeVisible();
  await expectNoAxeViolations(page);

  signedIn = true;
  const load = page.waitForRequest(
    (request) => request.isNavigationRequest() && request.url().includes('ngsw-bypass'),
  );
  await page.getByRole('button', { name: 'Sign in again' }).click();
  await load;
  await expect(page.getByText('Signed in as Ada Lovelace')).toBeVisible();
  await expect(expired(page)).toBeHidden();
  await expect(page).toHaveURL(/\/trips\?from=home$/);
});
