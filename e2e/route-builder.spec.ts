import type { Page } from '@playwright/test';
import { expect, expectNoAxeViolations, test } from './fixtures';
import { PLACES, stubServices } from './stubs';

async function addByName(page: Page, name: string) {
  const search = page.getByRole('combobox', { name: 'Add a stop by name' });
  await search.fill(name);
  await page.getByRole('option', { name }).click();
}

const stops = (page: Page) => page.getByRole('list', { name: 'Stops' }).locator('li .select');
const panel = (page: Page) => page.getByRole('region', { name: 'Trip details' });
// Software WebGL can be slow to start when tests run in parallel.
const ready = (page: Page) =>
  expect(page.locator('app-trip-map')).toHaveAttribute('data-map-state', 'ready', {
    timeout: 15_000,
  });

test('builds, reorders, loops and trims a route, which survives a reload', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => message.type() === 'error' && errors.push(message.text()));
  const routes = await stubServices(page);
  await page.goto('/');
  await ready(page);

  await addByName(page, 'Denver');
  await addByName(page, 'Moab');
  await expect(panel(page)).toContainText('Total: 100 mi, 1 h');

  // The keyboard alone: search, choose, then reorder.
  const search = page.getByRole('combobox', { name: 'Add a stop by name' });
  await search.fill('Las');
  await expect(page.getByRole('option', { name: 'Las Vegas' })).toBeVisible();
  await expectNoAxeViolations(page);
  await search.press('ArrowDown');
  await search.press('Enter');
  await expect(stops(page)).toHaveText(['1. Denver', '2. Moab', '3. Las Vegas']);

  const started = Date.now();
  await page.getByRole('button', { name: 'Move Las Vegas up' }).focus();
  await page.keyboard.press('Enter');
  await expect(stops(page)).toHaveText(['1. Denver', '2. Las Vegas', '3. Moab']);
  await expect(page.getByRole('button', { name: 'Move Las Vegas up' })).toBeFocused();
  await expect(panel(page)).toContainText('Total: 200 mi, 2 h');
  await expect.poll(() => routes.at(-1)?.[1].lon).toBeCloseTo(-115.139);
  expect(Date.now() - started).toBeLessThan(2000);

  await expect(page.getByRole('button', { name: 'Stop 2: Las Vegas' })).toBeVisible();
  await page.getByRole('switch', { name: /Round trip/ }).check();
  await expect(panel(page)).toContainText('Total: 300 mi, 3 h');
  await expect(panel(page)).toContainText('Back to start:');

  await page.getByRole('button', { name: 'Stop 1: Denver' }).click();
  await expect(stops(page).first()).toHaveAttribute('aria-pressed', 'true');
  await expectNoAxeViolations(page);
  const overflow = await page.evaluate(() => document.body.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);

  await page.reload();
  await expect(stops(page)).toHaveText(['1. Denver', '2. Las Vegas', '3. Moab']);
  await expect(panel(page)).toContainText('Total: 300 mi, 3 h');

  await page.getByRole('button', { name: 'Remove Las Vegas' }).click();
  await expect(stops(page)).toHaveText(['1. Denver', '2. Moab']);
  expect(errors).toEqual([]);
});

test('reorders stops by dragging', async ({ page }) => {
  await stubServices(page);
  await page.goto('/');
  for (const name of Object.keys(PLACES)) await addByName(page, name);
  await expect(stops(page)).toHaveCount(3);
  // The leg distances change the row heights: measure after they arrive.
  await expect(panel(page)).toContainText('Total: 200 mi');

  const rows = page.getByRole('list', { name: 'Stops' }).locator('li');
  await rows.nth(2).scrollIntoViewIfNeeded();
  const handle = (await rows.nth(2).locator('.drag-handle').boundingBox())!;
  const target = (await rows.nth(0).boundingBox())!;
  await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
  await page.mouse.down();
  await page.mouse.move(handle.x + handle.width / 2, target.y + 5, { steps: 20 });
  await page.mouse.up();

  await expect(stops(page)).toHaveText(['1. Las Vegas', '2. Denver', '3. Moab']);
});

test('adds stops on the map, by click or from the keyboard', async ({ page }) => {
  await stubServices(page);
  await page.goto('/');
  await ready(page);

  await page.locator('.maplibregl-canvas').click({ position: { x: 120, y: 100 } });
  await expect(stops(page)).toHaveText(['1. Clicked place']);

  // Clicking a marker selects it rather than adding another stop.
  await page.getByRole('button', { name: 'Stop 1: Clicked place' }).click();
  const button = page.getByRole('button', { name: 'Add stop at map center' });
  await button.focus();
  await page.keyboard.press('Enter');
  await expect(stops(page)).toHaveCount(2);
  await expectNoAxeViolations(page);
});

test('leaves a click that a map layer claims to that layer', async ({ page }) => {
  await stubServices(page);
  await page.goto('/');
  await ready(page);

  // A layer as T05 or T08 would add one, listening after the route builder. The dev server's
  // `ng` global reaches the map.
  await page.evaluate(() => {
    type Map = import('maplibre-gl').Map;
    const { ng } = window as unknown as {
      ng: { getComponent(element: Element): { context: { map(): Map } } };
    };
    const map = ng.getComponent(document.querySelector('app-trip-map')!).context.map();
    const data = { type: 'Point' as const, coordinates: map.getCenter().toArray() };
    map.addSource('claim', { type: 'geojson', data });
    map.addLayer({ id: 'claim', type: 'circle', source: 'claim', paint: { 'circle-radius': 20 } });
    map.on('click', 'claim', (event) => {
      event.preventDefault();
      document.body.dataset['claimed'] = 'true';
    });
  });
  // The layer is clickable once drawn.
  await page.waitForFunction(() => {
    const { ng } = window as unknown as {
      ng: {
        getComponent(element: Element): { context: { map(): import('maplibre-gl').Map } };
      };
    };
    const map = ng.getComponent(document.querySelector('app-trip-map')!).context.map();
    return map.queryRenderedFeatures({ layers: ['claim'] }).length > 0;
  });
  const canvas = page.locator('.maplibregl-canvas');
  const { width, height } = (await canvas.boundingBox())!;
  const center = { x: width / 2, y: height / 2 };
  await canvas.click({ position: center });
  await expect(page.locator('body')).toHaveAttribute('data-claimed', 'true');
  // Past the click delay, so that the next click cannot be what cancelled a stop.
  await page.waitForTimeout(600);
  await expect(stops(page)).toHaveCount(0);

  await canvas.click({ position: { x: center.x - 80, y: center.y } });
  await expect(stops(page)).toHaveCount(1);
});

test('says when routing fails, and can try again', async ({ page }) => {
  await stubServices(page);
  // The stub from the fixtures: nothing listens, as with no Valhalla server.
  await page.route('http://localhost:8002/route', (route) => route.abort());
  await page.goto('/');
  await addByName(page, 'Denver');
  await addByName(page, 'Moab');

  const alert = page.getByRole('alert');
  await expect(alert).toContainText('routing service could not be reached');
  await expect(stops(page)).toHaveCount(2);
  await expectNoAxeViolations(page);

  await page.unroute('http://localhost:8002/route');
  await stubServices(page);
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(panel(page)).toContainText('Total: 100 mi, 1 h');
  await expect(alert).toBeHidden();
});
