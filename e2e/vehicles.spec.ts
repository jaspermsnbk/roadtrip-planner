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
