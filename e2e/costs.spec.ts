import { expect, expectNoAxeViolations, test } from './fixtures';
import { stubServices } from './stubs';

test('estimates trip costs, splits them and keeps entered costs', async ({ page }) => {
  await stubServices(page);
  // As the stub, but the whole 100 mile drive is tolled.
  await page.route('http://localhost:8002/route', (route) =>
    route.fulfill({
      json: {
        trip: {
          legs: [
            {
              summary: { length: 160.9344, time: 3600, has_toll: true },
              maneuvers: [{ toll: true, length: 160.9344 }],
              shape: '??',
            },
          ],
        },
      },
    }),
  );
  await page.goto('/');
  for (const name of ['Denver', 'Moab']) {
    await page.getByRole('combobox', { name: 'Add a stop by name' }).fill(name);
    await page.getByRole('option', { name }).click();
  }

  const costs = page.getByRole('region', { name: 'Costs' });
  await costs.getByRole('spinbutton', { name: 'Your fuel price per gallon (optional)' }).fill('5');
  // 100 miles at 25 mpg and $5, plus 100 tolled miles at 10.6 cents.
  await expect(costs).toContainText('Tolls (rough estimate)$10.60');
  await expect(costs).toContainText('Total$30.60');
  await expect(costs).toContainText('Ohio Turnpike 2026');
  await expect(costs.getByRole('list', { name: 'Cost breakdown' })).toContainText(
    'Leg 1: Denver to Moab',
  );

  await costs.getByRole('spinbutton', { name: 'Travelers splitting the cost' }).fill('2');
  await costs.getByRole('combobox', { name: 'At stop' }).selectOption({ label: '2. Moab' });
  await costs.getByRole('spinbutton', { name: 'Amount' }).fill('100');
  await costs.getByRole('textbox', { name: 'Description (optional)' }).fill('Motel');
  await costs.getByRole('textbox', { name: 'Description (optional)' }).press('Enter');
  await expect(costs).toContainText('Total$130.60');
  await expect(costs).toContainText('Each of 2 travelers$65.30');

  await expectNoAxeViolations(page);
  const overflow = await page.evaluate(() => document.body.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);

  await page.reload();
  await expect(costs).toContainText('Lodging $100.00, Moab, Motel');
  await expect(costs).toContainText('Total$130.60');
});
