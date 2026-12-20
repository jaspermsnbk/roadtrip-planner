import type { Page } from '@playwright/test';
import { expect, expectNoAxeViolations, test } from './fixtures';

const PLACES: Record<string, [number, number]> = {
  Denver: [-104.99, 39.739],
  Moab: [-109.55, 38.573],
  'Las Vegas': [-115.139, 36.17],
};

const feature = (name: string, coordinates: [number, number]) => ({
  geometry: { coordinates },
  properties: { name },
});

/** Encodes a Valhalla polyline (six decimals). */
function encode(points: readonly { lat: number; lon: number }[]): string {
  let last = [0, 0];
  let out = '';
  for (const { lat, lon } of points) {
    const next = [Math.round(lat * 1e6), Math.round(lon * 1e6)];
    next.forEach((value, i) => {
      const delta = value - last[i];
      let chunk = delta < 0 ? ~(delta << 1) : delta << 1;
      for (; chunk >= 0x20; chunk >>= 5) out += String.fromCharCode((0x20 | (chunk & 0x1f)) + 63);
      out += String.fromCharCode(chunk + 63);
    });
    last = next;
  }
  return out;
}

/** Stands in for Photon and Valhalla. Returns the locations of each route request. */
async function stubServices(page: Page) {
  const routes: { lat: number; lon: number }[][] = [];
  await page.route('https://photon.komoot.io/**', (route) => {
    const url = new URL(route.request().url());
    const text = url.searchParams.get('q')?.toLowerCase();
    const features = text
      ? Object.entries(PLACES)
          .filter(([name]) => name.toLowerCase().includes(text))
          .map(([name, at]) => feature(name, at))
      : [feature('Clicked place', [Number(url.searchParams.get('lon')), 40])];
    return route.fulfill({ json: { features } });
  });
  await page.route('http://localhost:8002/route', (route) => {
    const { locations } = route.request().postDataJSON() as { locations: (typeof routes)[number] };
    routes.push(locations);
    const legs = locations.slice(1).map((to, i) => ({
      summary: { length: 160.9344, time: 3600, has_toll: false },
      shape: encode([locations[i], to]),
    }));
    return route.fulfill({ json: { trip: { legs } } });
  });
  return routes;
}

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
