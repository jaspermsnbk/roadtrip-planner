import type { Page } from '@playwright/test';
import { expect, expectNoAxeViolations, test } from './fixtures';
import { stubServices } from './stubs';

async function addByName(page: Page, name: string) {
  await page.getByRole('combobox', { name: 'Add a stop by name' }).fill(name);
  await page.getByRole('option', { name }).click();
}

const days = (page: Page) => page.getByRole('list', { name: 'Days' }).locator('li');
const stops = (page: Page) => page.getByRole('list', { name: 'Stops' }).locator('li');
const names = (page: Page) => stops(page).locator('.select');

/** The stub drives every leg in one hour, so a one-hour limit makes each leg a day. */
async function plan(page: Page) {
  await stubServices(page);
  await page.goto('/');
  for (const name of ['Denver', 'Moab', 'Las Vegas']) await addByName(page, name);
  await page.getByRole('spinbutton', { name: 'Max drive hours per day' }).fill('1');
  await expect(days(page)).toHaveCount(2);
}

test('splits the trip into days, with arrival times and overnights', async ({ page }) => {
  await plan(page);
  await expect(days(page).nth(0)).toContainText('100 mi, 1 h driving');
  await expect(days(page).nth(0)).toContainText('Leave 9:00 AM, arrive 10:00 AM');
  await expect(days(page).nth(0)).toContainText('Suggested overnight at Moab');
  await expect(stops(page).nth(1)).toContainText('Day 1: arrive 10:00 AM');
  await expect(stops(page).nth(1)).toContainText('End of day 1');

  await page.getByLabel('Daily start time').fill('07:00');
  await expect(days(page).nth(1)).toContainText('Leave 7:00 AM, arrive 8:00 AM');

  await page.getByRole('switch', { name: 'Stay overnight at Moab' }).check();
  await expect(days(page).nth(0)).toContainText('Overnight at Moab');

  await expectNoAxeViolations(page);
  const overflow = await page.evaluate(() => document.body.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);

  await page.reload();
  await expect(days(page)).toHaveCount(2);
  await expect(page.getByRole('switch', { name: 'Stay overnight at Moab' })).toBeChecked();
});

test('adjusts an overnight from the keyboard', async ({ page }) => {
  await plan(page);
  const earlier = page.getByRole('button', { name: 'Day 1 overnight 30 min earlier' });
  await earlier.focus();
  await page.keyboard.press('Enter');
  await expect(names(page)).toHaveText([
    '1. Denver',
    '2. Overnight near Clicked place',
    '3. Moab',
    '4. Las Vegas',
  ]);
  // The stub gives every leg an hour, so the days after the new night are split again.
  await expect(days(page).nth(0)).toContainText('Overnight at Overnight near Clicked place');
  await expect(days(page).nth(1)).toContainText('Suggested overnight at Moab');
  await expect(days(page)).toHaveCount(3);
  await expect(earlier).toBeFocused();
  await expectNoAxeViolations(page);
});

test('drags an overnight on the map', async ({ page }) => {
  await plan(page);
  await expect(page.locator('app-trip-map')).toHaveAttribute('data-map-state', 'ready', {
    timeout: 15_000,
  });
  const marker = page.getByRole('img', { name: 'Suggested overnight after day 1' });
  await marker.scrollIntoViewIfNeeded();
  const box = (await marker.boundingBox())!;
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 25, y - 30, { steps: 10 });
  await page.mouse.up();
  // A new overnight stop, and no stop from the click that ends the drag.
  await expect(names(page)).toHaveCount(4);
  await expect(names(page).filter({ hasText: 'Overnight near' })).toHaveCount(1);
  await expect(days(page)).toHaveCount(3);
  await page.waitForTimeout(600);
  await expect(names(page)).toHaveCount(4);
  await expectNoAxeViolations(page);
});

test("shows typical-traffic times, from TomTom with the user's own key", async ({ page }) => {
  // Never the live service: an answer in the shape TomTom documents.
  await page.route('https://api.tomtom.com/**', (route) =>
    route.fulfill({
      json: { routes: [{ summary: { historicTrafficTravelTimeInSeconds: 4500 } }] },
      headers: { 'Access-Control-Allow-Origin': '*' },
    }),
  );
  await plan(page);
  await expect(days(page).nth(0)).toContainText('(estimated, rule of thumb)');

  await page.getByLabel('Departure date').fill('2030-05-07');
  await page.getByText('Traffic data from TomTom').click();
  await page.getByLabel('TomTom API key').fill('test-key');
  await page.getByRole('button', { name: 'Save key' }).click();
  await expect(days(page).nth(0)).toContainText('1 h 15 min driving, arrive 10:15 AM');
  await expect(days(page).nth(0)).toContainText('(estimated, TomTom)');

  await expectNoAxeViolations(page);
  const overflow = await page.evaluate(() => document.body.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);

  await page.getByRole('button', { name: 'Remove TomTom key' }).click();
  await expect(days(page).nth(0)).toContainText('(estimated, rule of thumb)');
});
