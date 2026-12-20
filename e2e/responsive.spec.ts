import type { Page } from '@playwright/test';
import { expect, expectNoAxeViolations, test } from './fixtures';
import { PLACES, stubServices } from './stubs';

/** Long, and with nowhere to break: what pushes a narrow layout wide. */
const LONG = 'Llanfairpwllgwyngyllgogerychwyrndrobwllllantysiliogogogoch';

const trip = {
  format: 'roadtrip-planner/trip',
  version: 1,
  trip: {
    schemaVersion: 1,
    id: 'wide',
    name: `${LONG} tour`,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    settings: {
      roundTrip: true,
      maxDriveMinutesPerDay: 90,
      dayStartTime: '09:00',
      departureDate: '2027-05-01',
      currency: 'USD',
      travelers: 3,
      mpg: 25,
      fuelPricePerGallon: null,
      maxDetourMinutes: 20,
    },
    stops: Object.values(PLACES).map(([lng, lat], i) => ({
      id: `s${i}`,
      name: `${LONG} ${i + 1}`,
      location: { lng, lat },
      overnight: i === 1,
      note: `${LONG}${LONG}`,
      visitMinutes: 90,
      links: [{ id: `l${i}`, url: `https://example.com/${LONG}${LONG}`, title: LONG }],
      costs: [{ id: `c${i}`, category: 'lodging', label: LONG, amount: 123456.78 }],
    })),
  },
};

/** Nothing scrolls sideways: not the page, its content area, or the planner's panel. */
async function expectToFit(page: Page): Promise<void> {
  const wide = await page.evaluate(() =>
    ['html', 'body', 'main', '[aria-label="Trip details"]'].filter((selector) => {
      const element = document.querySelector(selector);
      return !!element && element.scrollWidth > element.clientWidth;
    }),
  );
  const culprits = await page.evaluate(() =>
    [...document.querySelectorAll('main *')]
      .filter((element) => {
        const box = element.getBoundingClientRect();
        const panel = element.closest('[aria-label="Trip details"]') ?? element.closest('main')!;
        const clipped = element.clientWidth > 0 && element.scrollWidth > element.clientWidth;
        return clipped || (box.width > 0 && box.right > panel.getBoundingClientRect().right);
      })
      .slice(0, 12)
      .map(
        (element) =>
          `${element.tagName}.${element.getAttribute('class')} ${element.scrollWidth}/${element.clientWidth} ${element.textContent?.slice(0, 30)}`,
      ),
  );
  expect(wide, `scrolls sideways: ${culprits.join('\n')}`).toEqual([]);
}

test('fits long content on every screen', async ({ page }, { outputDir }) => {
  // A map, four pages and an axe run of each.
  test.slow();
  await stubServices(page);
  const shot = (name: string) => page.screenshot({ path: `${outputDir}/${name}.png` });
  const check = async (name: string) => {
    await expectToFit(page);
    await expectNoAxeViolations(page);
    await shot(name);
  };

  await page.goto('/trips');
  await page.getByLabel('Import a trip file').setInputFiles({
    name: 'trip.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(trip)),
  });
  await expect(page.getByRole('status')).toContainText('Imported');
  await check('trips');
  await page.getByRole('button', { name: `Delete ${LONG} tour` }).click();
  await check('delete-dialog');
  await page.keyboard.press('Escape');

  await page.getByRole('link', { name: 'Planner' }).click();
  await expect(page.getByRole('list', { name: 'Days' })).toBeVisible();
  await page.getByRole('button', { name: 'Create share link' }).click();
  const link = await page.getByLabel('Share link').inputValue();
  await expect(page.locator('app-trip-map')).toHaveAttribute('data-map-state', 'ready');
  await check('planner');
  // The panel scrolls by itself on a wide screen, the page on a narrow one.
  for (const heading of ['Days', 'Costs', 'Along the way', 'Share']) {
    await page.getByRole('heading', { name: heading, exact: true }).scrollIntoViewIfNeeded();
    await shot(`planner-${heading}`);
  }

  await page.getByRole('link', { name: 'Printable itinerary' }).click();
  await expect(page.getByRole('list', { name: 'Days' })).toBeVisible();
  await check('print');

  await page.goto(link);
  await expect(page.locator('app-share-map')).toHaveAttribute('data-map-state', 'ready');
  await check('share');
});
