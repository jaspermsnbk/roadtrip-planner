import { expect, expectNoAxeViolations, test } from './fixtures';

test('planner shows a map with OpenStreetMap attribution and passes axe', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => message.type() === 'error' && errors.push(message.text()));

  await page.goto('/');

  await expect(page.locator('app-trip-map')).toHaveAttribute('data-map-state', 'ready');
  await expect(page.getByRole('link', { name: '© OpenStreetMap contributors' })).toBeInViewport();
  // MapLibre's own stylesheet, loaded with the map, positions the controls.
  await expect(page.locator('.maplibregl-ctrl-bottom-right')).toHaveCSS('position', 'absolute');
  await expect(page.getByRole('heading', { name: 'Route' })).toBeVisible();
  const overflow = await page.evaluate(() => document.body.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  await expectNoAxeViolations(page);
  expect(errors).toEqual([]);
});

test('stacks the map below the panel on phones, beside it on desktop', async ({ page }) => {
  await page.goto('/');
  const panel = (await page.getByRole('region', { name: 'Trip details' }).boundingBox())!;
  const map = (await page.locator('app-trip-map').boundingBox())!;
  expect(map.width).toBeGreaterThan(0);
  expect(map.height).toBeGreaterThan(0);

  if (page.viewportSize()!.width < 768) {
    expect(map.y).toBeGreaterThanOrEqual(panel.y + panel.height);
    expect(map.x).toBe(panel.x);
  } else {
    expect(map.x).toBeGreaterThanOrEqual(panel.x + panel.width);
    expect(map.y).toBe(panel.y);
  }
});

test('applies theme utilities with the intended CSS layer order', async ({ page }) => {
  await page.goto('/');
  const brand = page.locator('header .text-primary');
  // Aura emerald-700, through both the Optimus token and the Tailwind plugin.
  await expect(brand).toHaveCSS('color', 'rgb(4, 120, 87)');

  const layers = await page.evaluate(() => {
    const names = Array.from(document.styleSheets)
      .flatMap((sheet) => Array.from(sheet.cssRules))
      .flatMap((rule) => {
        if (rule instanceof CSSLayerStatementRule) return Array.from(rule.nameList);
        return rule instanceof CSSLayerBlockRule ? [rule.name] : [];
      });
    return [...new Set(names)];
  });
  const expected = ['theme', 'base', 'optimus', 'components', 'utilities'];
  expect(layers.filter((name) => expected.includes(name))).toEqual(expected);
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

test('says what works offline when the basemap may not be saved', async ({ page }) => {
  await page.goto('/');
  const panel = page.getByRole('region', { name: 'Offline' });
  await expect(panel).toContainText('read and edit your trips, stops and notes');
  await expect(panel).toContainText('The map is not available offline');
  await expect(panel.getByRole('button')).toHaveCount(0);
});
