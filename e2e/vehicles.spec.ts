import { expect, expectNoAxeViolations, test } from './fixtures';
import { stubServices } from './stubs';

test('warns of a leg beyond the range, adds a fuel stop and keeps the vehicle', async ({
  page,
}) => {
  await stubServices(page);
  await page.goto('/');
  for (const name of ['Denver', 'Moab']) {
    await page.getByRole('combobox', { name: 'Add a stop by name' }).fill(name);
    await page.getByRole('option', { name }).click();
  }

  const panel = page.getByRole('region', { name: 'Vehicle and range' });
  await panel.getByRole('button', { name: 'Add vehicle' }).click();
  await expect(panel.getByRole('textbox', { name: 'Vehicle name' })).toBeFocused();
  await panel.getByRole('button', { name: 'Save vehicle' }).click();
  await expect(panel).toContainText('Enter a name.');
  await expectNoAxeViolations(page);

  // The stubbed drive is 100 miles; this car goes 80.
  await panel.getByRole('textbox', { name: 'Vehicle name' }).fill('Scooter');
  await panel.getByRole('spinbutton', { name: 'Vehicle fuel economy (mpg)' }).fill('40');
  await panel.getByRole('spinbutton', { name: 'Tank size (US gallons)' }).fill('2');
  await panel.getByRole('textbox', { name: 'Vehicle name' }).press('Enter');
  await expect(panel).toContainText('Range: about 80 mi');
  await expect(panel).toContainText('Leg 1, Denver to Moab: 100 mi, longer than your range.');
  await expect(panel).toContainText('1 fuel stop suggested.');
  await expect(
    page.getByRole('spinbutton', { name: 'Fuel economy (miles per US gallon)' }),
  ).toHaveValue('40');

  await expectNoAxeViolations(page);
  const overflow = await page.evaluate(() => document.body.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);

  await panel.getByRole('button', { name: 'Add stop for fuel at 72 mi' }).click();
  await expect(panel.getByRole('status')).toContainText('Fuel stop added.');
  await expect(panel.getByRole('status')).toBeFocused();
  await panel.locator('summary').click();
  await expect(panel.getByRole('checkbox', { name: /Fill up at Fuel stop/ })).toBeChecked();

  await page.reload();
  await expect(panel.getByRole('combobox', { name: 'Vehicle' })).toContainText('Scooter');
  await panel.locator('summary').click();
  await expect(panel.getByRole('checkbox', { name: /Fill up at Fuel stop/ })).toBeChecked();
  // At the wide view before the reload, the markers of the new stop and Moab overlap. The map is
  // framed to the stops once it has loaded: wait for that before checking the page.
  const markerX = async (name: string | RegExp) =>
    (await page.getByRole('button', { name }).boundingBox())?.x ?? 0;
  await expect
    .poll(async () => Math.abs((await markerX('Stop 3: Moab')) - (await markerX(/^Stop 2: /))))
    .toBeGreaterThan(40);
  await expectNoAxeViolations(page);
});

test('plans an electric trip: charging stops, chargers by type and no fuel cost', async ({
  page,
}) => {
  await stubServices(page);
  await page.route('https://overpass-api.de/**', (route) =>
    route.fulfill({
      json: {
        elements: [
          {
            type: 'node',
            id: 1,
            lat: 39.2,
            lon: -107.2,
            tags: {
              amenity: 'charging_station',
              name: 'Summit Chargers',
              'socket:type1_combo': '4',
              'socket:type1_combo:output': '150 kW',
            },
          },
          {
            type: 'node',
            id: 2,
            lat: 39.1,
            lon: -107.7,
            tags: { amenity: 'charging_station', name: 'Old Post', 'socket:chademo': '1' },
          },
        ],
      },
    }),
  );
  await page.route('http://localhost:8002/sources_to_targets', (route) => {
    const { sources, targets } = route.request().postDataJSON() as {
      sources: unknown[];
      targets: unknown[];
    };
    return route.fulfill({
      json: {
        sources_to_targets: sources.map(() => targets.map(() => ({ time: 60, distance: 1 }))),
      },
    });
  });
  await page.goto('/');
  for (const name of ['Denver', 'Moab']) {
    await page.getByRole('combobox', { name: 'Add a stop by name' }).fill(name);
    await page.getByRole('option', { name }).click();
  }

  const panel = page.getByRole('region', { name: 'Vehicle and range' });
  await panel.getByRole('button', { name: 'Add vehicle' }).click();
  await panel.getByRole('combobox', { name: 'Vehicle type' }).selectOption('electric');
  await panel.getByRole('textbox', { name: 'Vehicle name' }).fill('Ioniq');
  await panel.getByRole('spinbutton', { name: 'Range on a full battery (miles)' }).fill('80');
  await panel.getByRole('spinbutton', { name: 'Usable battery (kWh)' }).fill('30');
  await panel.getByRole('spinbutton', { name: 'Peak charging power (kW)' }).fill('100');
  await panel.getByRole('button', { name: 'Save vehicle' }).click();
  await expect(panel).toContainText('Tick at least one connector.');
  await expect(panel.getByRole('checkbox', { name: 'CCS' })).toBeFocused();
  await expectNoAxeViolations(page);
  await panel.getByRole('checkbox', { name: 'CCS' }).check();
  await panel.getByRole('button', { name: 'Save vehicle' }).click();

  // The stubbed drive is 100 miles; this car goes 80.
  await expect(panel).toContainText('1 charging stop suggested.');
  await expect(panel).toContainText('min to charge to 80% (estimated)');
  await expect(panel.getByRole('link', { name: /A Better Route Planner/ })).toHaveAttribute(
    'href',
    /^https:\/\/abetterrouteplanner\.com\/\?destinations=/,
  );
  await expect(page.getByRole('region', { name: 'Costs' })).toContainText('Total without charging');

  const along = page.getByRole('region', { name: 'Along the way' });
  await along.getByRole('checkbox', { name: 'EV chargers' }).check();
  await expect(along.getByRole('checkbox', { name: 'CCS' })).toBeChecked();
  await along.getByRole('button', { name: 'Search along route' }).click();
  await expect(along).toContainText('CCS · up to 150 kW listed');
  await expect(along).toContainText('Chargers hidden by the charger type filter: 1.');
  await expect(along).not.toContainText('Old Post');
  await expectNoAxeViolations(page);
  const overflow = await page.evaluate(() => document.body.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);

  await along.getByRole('button', { name: 'Add Summit Chargers as a stop' }).click();
  await panel.locator('summary').click();
  await expect(panel.getByRole('checkbox', { name: 'Charge at Summit Chargers' })).toBeChecked();
});
