import type { Page } from '@playwright/test';
import { expect, expectNoAxeViolations, test } from './fixtures';
import { stubServices } from './stubs';

const LEGEND = 'Dashed outline: approximate area where routes can be planned.';
// Around the map's starting view.
const coverage = {
  type: 'FeatureCollection',
  features: [
    {
      type: 'Feature',
      properties: { name: 'test' },
      geometry: {
        type: 'Polygon',
        coordinates: [
          [
            [-105, 33],
            [-92, 33],
            [-92, 46],
            [-105, 46],
            [-105, 33],
          ],
        ],
      },
    },
  ],
};

const configure = (page: Page) =>
  page.route('**/config.json', (route) =>
    route.fulfill({ json: { coverageUrl: 'coverage/coverage.geojson' } }),
  );

const mapReady = (page: Page) =>
  expect(page.locator('app-trip-map')).toHaveAttribute('data-map-state', 'ready');

test('outlines the covered area, explains it and leaves the map clickable', async ({ page }) => {
  await stubServices(page);
  await configure(page);
  await page.route('**/coverage/coverage.geojson', (route) => route.fulfill({ json: coverage }));
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => message.type() === 'error' && errors.push(message.text()));

  await page.goto('/');
  await mapReady(page);

  const legend = page.getByText(LEGEND);
  await expect(legend).toBeVisible();
  await expectNoAxeViolations(page);
  // Even a click on the explanation reaches the map.
  const box = (await legend.boundingBox())!;
  await page.mouse.click(box.x + 20, box.y + box.height / 2);
  await expect(page.getByRole('button', { name: 'Stop 1: Clicked place' })).toBeVisible();
  expect(errors).toEqual([]);
});

test('asks for no outline without coverageUrl', async ({ page }) => {
  const requests: string[] = [];
  page.on('request', (request) => requests.push(request.url()));

  await page.goto('/');
  await mapReady(page);

  await expect(page.getByText(LEGEND)).toHaveCount(0);
  expect(requests.filter((url) => url.endsWith('.geojson'))).toEqual([]);
});

for (const [what, response] of [
  ['is missing', { status: 404 }],
  ['is not JSON', { body: '<!doctype html>' }],
  ['is not an outline', { json: { type: 'FeatureCollection', features: [] } }],
] as const) {
  test(`keeps the map working when the outline ${what}`, async ({ page }) => {
    await stubServices(page);
    await configure(page);
    await page.route('**/coverage/coverage.geojson', (route) => route.fulfill(response));
    const loaded = page.waitForResponse('**/coverage/coverage.geojson');

    await page.goto('/');
    await loaded;
    await mapReady(page);

    await expect(page.getByText(LEGEND)).toHaveCount(0);
    await page.locator('app-trip-map canvas').click({ position: { x: 100, y: 100 } });
    await expect(page.getByRole('button', { name: 'Stop 1: Clicked place' })).toBeVisible();
  });
}
