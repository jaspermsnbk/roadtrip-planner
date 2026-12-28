/** The signed-in user (T34) and the account page (T38), with a fake server. `pwa.spec.ts` covers the installed app. */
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

const accountLink = (page: Page) => page.getByRole('link', { name: 'Account', exact: true });

/** Nothing scrolls sideways. */
const fits = async (page: Page) =>
  expect(await page.evaluate(() => document.body.scrollWidth <= window.innerWidth)).toBe(true);

test('has no account link without a server, and the page says why', async ({ page }) => {
  await page.goto('/account');
  await expect(page.getByText('Accounts are not available here.')).toBeVisible();
  await expect(accountLink(page)).toHaveCount(0);
  await expectNoAxeViolations(page);
});

test('shows who is signed in on the account page, reached from the header', async ({ page }) => {
  const name = 'Llanfairpwllgwyngyllgogerychwyrndrobwllllantysiliogogogoch';
  await deploy(page, () => ({ json: { user: { ...ADA, name } } }));
  await page.goto('/trips');
  await accountLink(page).click();
  await expect(page.getByRole('heading', { name: 'Account', level: 1 })).toBeVisible();
  await expect(page.getByText(name)).toBeVisible();
  await expect(page.getByText(ADA.email)).toBeVisible();
  await expect(page.getByText('Trips in this browser stay here after switching')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Sign out' })).toHaveAttribute(
    'href',
    'https://auth.example/logout',
  );
  await expectNoAxeViolations(page);
  await fits(page);
  // The link is the last thing in the header, and all of it is on the screen.
  const box = (await accountLink(page).boundingBox())!;
  const help = (await page.locator('app-help button').first().boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(help.x + help.width);
  expect(box.x + box.width).toBeLessThanOrEqual(page.viewportSize()!.width);
  expect(box.height).toBeLessThan(30);
  // The title may take a second line on a phone, and no more.
  expect((await page.locator('header').boundingBox())!.height).toBeLessThan(70);
});

test('says switching is not available without a sign-out address', async ({ page }) => {
  await deploy(page, () => ({ json: { user: ADA } }), '');
  await page.goto('/account');
  await expect(page.getByText('Switching accounts is not available')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Sign out' })).toHaveCount(0);
});

test('offers sign-in when the server reports no user', async ({ page }) => {
  await deploy(page, () => ({ json: { user: null } }));
  await page.goto('/account');
  await expect(page.getByText('You are not signed in.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible();
  await expectNoAxeViolations(page);
});

test('offers sign-in on the account page when the session has ended', async ({ page }) => {
  await deploy(page, () => ({ status: 401, json: { message: 'Unauthorized' } }));
  await page.goto('/account');
  await expect(page.getByText('You are signed out, or your session has ended.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible();
  await expect(expired(page).first()).toBeVisible();
  await expectNoAxeViolations(page);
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
  await expect(page.locator('app-account-bar')).toHaveText('');
  await expect(expired(page)).toBeHidden();
  await expect(page).toHaveURL(/\/trips\?from=home$/);
});
