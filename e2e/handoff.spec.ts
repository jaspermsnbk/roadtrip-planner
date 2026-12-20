import { readFile } from 'node:fs/promises';
import type { Page } from '@playwright/test';
import { expect, expectNoAxeViolations, test } from './fixtures';
import { stubServices } from './stubs';

async function addByName(page: Page, name: string) {
  await page.getByRole('combobox', { name: 'Add a stop by name' }).fill(name);
  await page.getByRole('option', { name }).click();
}

test('hands a route off to navigation apps, files and paper', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await stubServices(page);
  await page.goto('/');
  await addByName(page, 'Denver');
  await addByName(page, 'Moab');
  await expect(page.getByRole('region', { name: 'Trip details' })).toContainText('Total: 100 mi');

  const google = page.getByRole('link', { name: /Denver to Moab in Google Maps/ });
  await expect(google).toHaveAttribute('href', /^https:\/\/www\.google\.com\/maps\/dir\/\?api=1&/);
  await expect(page.getByRole('link', { name: /Denver to Moab in Apple Maps/ })).toHaveAttribute(
    'href',
    /^https:\/\/maps\.apple\.com\/directions\?source=/,
  );
  await expectNoAxeViolations(page);

  for (const [format, root] of [
    ['GPX', '<gpx '],
    ['KML', '<kml '],
  ]) {
    const downloading = page.waitForEvent('download');
    await page.getByRole('button', { name: `Download ${format}` }).click();
    const download = await downloading;
    expect(download.suggestedFilename()).toBe(`untitled-trip.${format.toLowerCase()}`);
    const content = await readFile(await download.path(), 'utf8');
    expect(content).toContain(root);
    expect(content).toContain('Moab');
  }

  await page.getByRole('link', { name: 'Printable itinerary' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Untitled trip' })).toBeVisible();
  await expect(page.getByRole('heading', { level: 2 })).toHaveText(['Days', 'Denver', 'Moab']);
  await expect(page.getByRole('list', { name: 'Days' })).toContainText(
    'Day 1: 100 mi, 1 h driving',
  );
  await expect(page.locator('app-print-page')).toContainText('Drive to Moab: 100 mi, 1 h');
  const overflow = await page.evaluate(() => document.body.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  await expectNoAxeViolations(page);

  await page.emulateMedia({ media: 'print' });
  await expect(page.locator('app-root > header')).toBeHidden();
  await expect(page.getByRole('button', { name: 'Print' })).toBeHidden();
  await expect(page.locator('app-root > main')).toHaveCSS('overflow-y', 'visible');
  expect(errors).toEqual([]);
});
