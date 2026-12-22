import { readFile } from 'node:fs/promises';
import type { Page } from '@playwright/test';
import { expect, expectNoAxeViolations, test } from './fixtures';

const list = (page: Page) => page.getByRole('list', { name: 'Saved trips' });
const names = (page: Page) => list(page).getByRole('heading');

async function rename(page: Page, from: string, to: string) {
  await page.getByRole('button', { name: `Rename ${from}` }).click();
  const dialog = page.getByRole('dialog', { name: 'Rename trip' });
  await expect(dialog.getByLabel('Trip name')).toBeFocused();
  await expect(dialog.getByLabel('Trip name')).toHaveValue(from);
  await dialog.getByLabel('Trip name').fill(to);
  await dialog.getByLabel('Trip name').press('Enter');
  await expect(dialog).toBeHidden();
}

const file = (content: string) => ({
  name: 'trip.json',
  mimeType: 'application/json',
  buffer: Buffer.from(content),
});

test('creates, renames and deletes trips that survive a reload', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => message.type() === 'error' && errors.push(message.text()));

  await page.goto('/trips');
  await expect(names(page)).toHaveText(['Untitled trip']);
  await rename(page, 'Untitled trip', 'Utah parks');
  await expect(page.getByRole('button', { name: 'Rename Utah parks' })).toBeFocused();

  await page.getByRole('button', { name: 'New trip' }).click();
  const current = page.getByLabel('Current trip');
  await expect(current.locator('option:checked')).toHaveText('Untitled trip');
  await expectNoAxeViolations(page);
  await current.selectOption({ label: 'Utah parks' });

  await page.reload();
  await expect(current.locator('option:checked')).toHaveText('Utah parks');

  await page.goto('/trips');
  await expect(names(page)).toHaveCount(2);
  await expectNoAxeViolations(page);

  await page.getByRole('button', { name: 'Delete Utah parks' }).click();
  const dialog = page.getByRole('dialog', { name: 'Delete trip?' });
  await expect(dialog).toBeVisible();
  await expectNoAxeViolations(page);
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('button', { name: 'Delete Utah parks' })).toBeFocused();
  await expect(names(page)).toHaveCount(2);

  await page.getByRole('button', { name: 'Delete Utah parks' }).click();
  await dialog.getByRole('button', { name: 'Delete trip' }).click();
  await expect(names(page)).toHaveText(['Untitled trip']);
  await expect(page.getByRole('heading', { name: 'Trips', level: 1 })).toBeFocused();

  await page.reload();
  await expect(names(page)).toHaveText(['Untitled trip']);
  const overflow = await page.evaluate(() => document.body.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  expect(errors).toEqual([]);
});

test('exports a trip file, imports it back and rejects a bad one', async ({ page }) => {
  await page.goto('/trips');
  await rename(page, 'Untitled trip', 'Coast drive');

  const downloading = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export Coast drive' }).click();
  const download = await downloading;
  expect(download.suggestedFilename()).toBe('coast-drive.roadtrip.json');
  const content = await readFile(await download.path(), 'utf8');
  expect(JSON.parse(content)).toMatchObject({ version: 1, trip: { name: 'Coast drive' } });

  const input = page.getByLabel('Import a trip file');
  await input.setInputFiles(file(content));
  await expect(page.getByRole('status')).toHaveText('Imported Coast drive.');
  // Trips with the same name are told apart.
  for (const label of ['Coast drive (1)', 'Coast drive (2)']) {
    await expect(page.getByRole('button', { name: `Open ${label}` })).toHaveCount(1);
  }

  await input.setInputFiles(file(content.replace('"schemaVersion":1', '"schemaVersion":9')));
  await expect(page.getByRole('alert')).toContainText('newer version');
  await input.setInputFiles(file('not json'));
  await expect(page.getByRole('alert')).toContainText('not valid JSON');
  await expectNoAxeViolations(page);

  await page.reload();
  await expect(names(page)).toHaveCount(2);
});

test('imports GPX and KML files as new trips', async ({ page }) => {
  const dialogs: string[] = [];
  page.on('dialog', (dialog) => {
    dialogs.push(dialog.type());
    void dialog.dismiss();
  });
  await page.goto('/trips');
  const input = page.getByLabel('Import a trip file');
  const upload = (name: string, content: string) =>
    input.setInputFiles({ name, mimeType: '', buffer: Buffer.from(content) });
  const status = page.getByRole('status');

  await upload(
    'alps.gpx',
    '<gpx version="1.1"><wpt lat="46" lon="7"><name>A</name></wpt>' +
      '<wpt lat="47" lon="8"><name>B</name><link href="javascript:alert(1)"/></wpt></gpx>',
  );
  await expect(status).toHaveText('Imported alps. Links that are not web addresses: 1 skipped.');
  await expect(list(page).getByRole('listitem').filter({ hasText: 'alps' })).toContainText(
    '2 stops',
  );

  // Without its extension, the content tells the kind of file.
  await upload(
    'download',
    '<?xml version="1.0"?><kml><Document><name>Coast</name><Placemark><name><![CDATA[<img src=x onerror=alert(2)>]]></name>' +
      '<Point><coordinates>-124,44</coordinates></Point></Placemark></Document></kml>',
  );
  await expect(status).toHaveText('Imported Coast.');
  await expect(names(page)).toHaveCount(3);
  await expectNoAxeViolations(page);

  await upload('evil.gpx', '<!DOCTYPE gpx [<!ENTITY a "b">]><gpx/>');
  await expect(page.getByRole('alert')).toContainText('document type declaration');
  await upload('map.kmz', 'PK');
  await expect(page.getByRole('alert')).toContainText('Export the map as KML');
  await expect(names(page)).toHaveCount(3);

  await page.reload();
  await expect(names(page)).toHaveCount(3);
  await page.getByRole('button', { name: 'Open Coast' }).click();
  await expect(page.getByRole('list', { name: /stops/i }).first()).toContainText('<img');
  const overflow = await page.evaluate(() => document.body.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  expect(dialogs).toEqual([]);
});

test('says so when the browser stops saving changes', async ({ page }) => {
  // Loads the planner too, and its map draws in software.
  test.slow();
  const dialogs: string[] = [];
  page.on('dialog', (dialog) => {
    dialogs.push(dialog.type());
    void dialog.accept();
  });
  // Every write is aborted once the flag is set.
  await page.addInitScript(() => {
    // Cleared by the next page itself: cleared any earlier, the old page's retry could still save.
    if (location.search === '?healthy') localStorage.removeItem('fail');
    const add = IDBObjectStore.prototype.add;
    IDBObjectStore.prototype.add = function (...args) {
      const request = add.apply(this, args);
      if (localStorage.getItem('fail')) this.transaction.abort();
      return request;
    };
  });
  await page.goto('/trips');
  await expect(names(page)).toHaveText(['Untitled trip']);
  await page.evaluate(() => localStorage.setItem('fail', '1'));

  await page.getByLabel('Import a trip file').setInputFiles(
    file(
      JSON.stringify({
        format: 'roadtrip-planner/trip',
        version: 1,
        trip: {
          schemaVersion: 1,
          id: 'x',
          name: 'Never stored',
          stops: [],
          createdAt: '2026-01-01T00:00:00Z',
          updatedAt: '2026-01-01T00:00:00Z',
          settings: {
            roundTrip: false,
            maxDriveMinutesPerDay: 360,
            dayStartTime: '09:00',
            departureDate: null,
            currency: 'USD',
            travelers: 1,
            mpg: 25,
            fuelPricePerGallon: null,
            maxDetourMinutes: 20,
          },
        },
      }),
    ),
  );
  await expect(page.getByRole('alert').filter({ hasText: 'could not be saved' })).toBeVisible();
  await expect(page.getByRole('status')).toHaveText('');
  await expect(names(page)).toHaveText(['Untitled trip']);

  await rename(page, 'Untitled trip', 'Lost');
  const banner = page.getByRole('alert').filter({ hasText: 'not being saved' });
  await expect(banner).toBeVisible();
  await expectNoAxeViolations(page);
  await page.getByRole('link', { name: 'Planner' }).click();
  await expect(banner).toBeVisible();

  await page.goto('/trips?healthy');
  await expect(names(page)).toHaveText(['Untitled trip']);
  // The browser was asked to hold the page while the rename was unsaved.
  expect(dialogs).toEqual(['beforeunload']);
});

test('renames the open trip from the planning page', async ({ page }) => {
  await page.goto('/');
  const current = page.getByLabel('Current trip');
  await expect(current.locator('option:checked')).toHaveText('Untitled trip');

  const open = page.getByRole('button', { name: 'Rename Untitled trip' });
  await open.click();
  const dialog = page.getByRole('dialog', { name: 'Rename trip' });
  await expect(dialog.getByLabel('Trip name')).toBeFocused();
  await expect(dialog.getByLabel('Trip name')).toHaveValue('Untitled trip');
  await expectNoAxeViolations(page);

  // Escape cancels and focus goes back to the button.
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(open).toBeFocused();
  await expect(current.locator('option:checked')).toHaveText('Untitled trip');

  await open.click();
  await dialog.getByLabel('Trip name').fill('   ');
  await expect(dialog.getByRole('alert')).toHaveText('Enter a name.');
  await expect(dialog.getByRole('button', { name: 'Save' })).toBeDisabled();
  await dialog.getByLabel('Trip name').fill('  Utah parks  ');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog).toBeHidden();

  await expect(page.getByRole('status').filter({ hasText: 'Renamed' })).toHaveText(
    'Renamed to Utah parks.',
  );
  await expect(current.locator('option:checked')).toHaveText('Utah parks');
  await expect(page.getByRole('button', { name: 'Rename Utah parks' })).toBeFocused();
  await expectNoAxeViolations(page);

  const overflow = await page.evaluate(() => document.body.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);

  await page.goto('/trips');
  await expect(names(page)).toHaveText(['Utah parks']);
});

test('the trips page rename dialog opens with that trip\'s own name', async ({ page }) => {
  await page.goto('/trips');
  await rename(page, 'Untitled trip', 'Alpha');
  await page.getByRole('button', { name: 'New trip' }).click();
  // Creating a trip opens the planner; wait for it to be saved before leaving.
  await expect(page.getByLabel('Current trip').locator('option')).toHaveCount(2);
  await page.goto('/trips');
  await expect(names(page)).toHaveCount(2);
  for (const name of ['Untitled trip', 'Alpha']) {
    await page.getByRole('button', { name: `Rename ${name}` }).click();
    const dialog = page.getByRole('dialog', { name: 'Rename trip' });
    await expect(dialog.getByLabel('Trip name')).toHaveValue(name);
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
  }
});
