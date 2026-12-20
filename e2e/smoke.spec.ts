import { expect, expectNoAxeViolations, test } from './fixtures';

test('planner shows a map with OpenStreetMap attribution and passes axe', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => message.type() === 'error' && errors.push(message.text()));

  await page.goto('/');

  await expect(page.locator('app-trip-map')).toHaveAttribute('data-map-state', 'ready');
  await expect(page.getByRole('link', { name: '© OpenStreetMap contributors' })).toBeInViewport();
  await expect(page.getByRole('heading', { name: 'Route' })).toBeVisible();
  const overflow = await page.evaluate(() => document.body.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  await expectNoAxeViolations(page);
  expect(errors).toEqual([]);
});

test('navigates between lazy routes and moves focus to the content', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('link', { name: 'Trips' }).click();

  await expect(page.getByRole('heading', { name: 'Trips', level: 1 })).toBeVisible();
  await expect(page.locator('main')).toBeFocused();
  await expectNoAxeViolations(page);
});

test('takes the map style URL from config.json without a rebuild', async ({ page }) => {
  await page.route('**/config.json', (route) =>
    route.fulfill({ json: { mapStyleUrl: 'other-style.json' } }),
  );
  await page.route('**/other-style.json', (route) =>
    route.fulfill({ json: { version: 8, sources: {}, layers: [] } }),
  );
  const styleRequest = page.waitForRequest('**/other-style.json');

  await page.goto('/');

  await styleRequest;
  await expect(page.locator('app-trip-map')).toHaveAttribute('data-map-state', 'ready');
});
