import type { Page } from '@playwright/test';
import { expect, expectNoAxeViolations, test } from './fixtures';
import { stubServices } from './stubs';

/** Hand-written, in the shape of Overpass `out center tags` output. Both lie near Denver-Moab. */
const ELEMENTS = [
  {
    type: 'node',
    id: 1,
    lat: 39.33,
    lon: -106.82,
    tags: { tourism: 'viewpoint', name: 'Test Overlook', website: 'https://overlook.example/' },
  },
  {
    type: 'way',
    id: 2,
    center: { lat: 38.92, lon: -108.2 },
    tags: { tourism: 'museum', name: 'Test Museum' },
  },
];

/** Stands in for Overpass and the Valhalla matrix. Returns the queries sent. */
async function stubDiscovery(page: Page) {
  await stubServices(page);
  const queries: string[] = [];
  await page.route('https://overpass-api.de/**', (route) => {
    queries.push(new URLSearchParams(route.request().postData()!).get('data')!);
    return route.fulfill({ json: { elements: ELEMENTS } });
  });
  await page.route('http://localhost:8002/sources_to_targets', (route) => {
    const { sources, targets } = route.request().postDataJSON() as Record<string, unknown[]>;
    // Five minutes to a place and five back, against five for the direct drive.
    const rows = sources.map(() => targets.map(() => ({ time: 300, distance: 5 })));
    return route.fulfill({ json: { sources_to_targets: rows } });
  });
  return queries;
}

async function addByName(page: Page, name: string) {
  await page.getByRole('combobox', { name: 'Add a stop by name' }).fill(name);
  await page.getByRole('option', { name }).click();
}

const stops = (page: Page) => page.getByRole('list', { name: 'Stops' }).locator('li .select');

test('finds places along the route and adds one as a stop', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => message.type() === 'error' && errors.push(message.text()));
  const queries = await stubDiscovery(page);
  await page.goto('/');
  await addByName(page, 'Denver');
  await addByName(page, 'Moab');

  await page.getByRole('checkbox', { name: 'Gas stations' }).check();
  await page.getByRole('button', { name: 'Search along route' }).click();
  const places = page.getByRole('list', { name: 'Places along the route' });
  await expect(places.getByRole('listitem')).toHaveCount(2);
  await expect(places.getByRole('listitem').first()).toContainText('adds 5 min');
  await expect(places.getByRole('listitem').first()).toContainText(/off route, .* after Denver/);
  await expect(page.getByRole('link', { name: /overlook\.example/ })).toBeVisible();
  expect(queries[0]).toContain('around:4828,');
  expect(queries[0]).toContain('fuel');

  await page.getByText('Find lodging near a stop').click();
  await expect(page.getByRole('link', { name: 'Lodging near Moab' })).toHaveAttribute(
    'href',
    /hotels\+near/,
  );
  await expectNoAxeViolations(page);
  const overflow = await page.evaluate(() => document.body.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);

  // The keyboard alone.
  const add = page.getByRole('button', { name: 'Add Test Museum as a stop' });
  await add.focus();
  await page.keyboard.press('Enter');
  await expect(stops(page)).toHaveText(['1. Denver', '2. Test Museum', '3. Moab']);
  await expect(page.getByRole('button', { name: 'Test Museum added' })).toBeFocused();
  await expect(places.getByRole('listitem')).toHaveCount(2);

  // A lower limit than the detour leaves only what is already on the route.
  await page.getByRole('spinbutton', { name: 'Max detour (minutes)' }).fill('2');
  await expect(places.getByRole('listitem')).toHaveCount(1);
  expect(errors).toEqual([]);
});

test('selects a place from its dot on the map without adding a stop', async ({ page }) => {
  await stubDiscovery(page);
  await page.goto('/');
  await expect(page.locator('app-trip-map')).toHaveAttribute('data-map-state', 'ready', {
    timeout: 15_000,
  });
  await addByName(page, 'Denver');
  await addByName(page, 'Moab');
  await page.getByRole('button', { name: 'Search along route' }).click();
  await expect(page.getByRole('button', { name: 'Add Test Museum as a stop' })).toBeVisible();

  // Where the dot is drawn. The dev server's `ng` global reaches the map.
  const dot = () =>
    page.evaluate(() => {
      type Map = import('maplibre-gl').Map;
      const { ng } = window as unknown as {
        ng: { getComponent(element: Element): { context: { map(): Map } } };
      };
      const map = ng.getComponent(document.querySelector('app-trip-map')!).context.map();
      const at: [number, number] = [-108.2, 38.92];
      const drawn = map.queryRenderedFeatures(map.project(at), {
        layers: ['discovery-points'],
      }).length;
      return !map.isMoving() && drawn ? map.project(at) : null;
    });
  await expect.poll(dot, { timeout: 15_000 }).not.toBeNull();
  await page.locator('.maplibregl-canvas').click({ position: (await dot())! });

  await expect(page.getByRole('button', { name: 'Test Museum', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  // Past the click delay after which a stop would have been added.
  await page.waitForTimeout(600);
  await expect(stops(page)).toHaveCount(2);
});

test('says which lists are incomplete', async ({ page }) => {
  await stubDiscovery(page);
  const count = (total: number) => ({ type: 'count', id: 0, tags: { total: String(total) } });
  // Sets in query order: national parks, other parks, viewpoints, museums, roadside.
  await page.route('https://overpass-api.de/**', (route) =>
    route.fulfill({
      json: { elements: [count(0), count(0), count(900), ...ELEMENTS, count(1), count(0)] },
    }),
  );
  await page.goto('/');
  await addByName(page, 'Denver');
  await addByName(page, 'Moab');
  await page.getByRole('button', { name: 'Search along route' }).click();
  await expect(page.getByText('Incomplete: Viewpoints.')).toContainText('Search within');
  await expectNoAxeViolations(page);
});

test('says when the search fails', async ({ page }) => {
  await stubServices(page);
  await page.route('https://overpass-api.de/**', (route) => route.fulfill({ status: 504 }));
  await page.goto('/');
  await addByName(page, 'Denver');
  await addByName(page, 'Moab');
  await page.getByRole('button', { name: 'Search along route' }).click();
  await expect(page.getByRole('alert')).toContainText('busy');
  await expectNoAxeViolations(page);
});
