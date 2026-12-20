import { expect, expectNoAxeViolations, test } from './fixtures';
import { stubServices } from './stubs';

test('keeps a note, visit duration and reference links for a stop', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => message.type() === 'error' && errors.push(message.text()));
  await stubServices(page);
  await page.goto('/');
  const search = page.getByRole('combobox', { name: 'Add a stop by name' });
  await search.fill('Moab');
  await page.getByRole('option', { name: 'Moab' }).click();

  const details = page.getByRole('button', { name: 'Details for Moab' });
  await details.click();
  await page.getByRole('textbox', { name: 'Note' }).fill('Sunset at the arch.\nBring water.');
  await page.getByRole('spinbutton', { name: 'Hours' }).fill('2');
  await page.getByRole('spinbutton', { name: 'Minutes' }).fill('15');

  // The keyboard alone adds a link; focus follows the form.
  const add = page.getByRole('button', { name: 'Add a link' });
  await add.focus();
  await page.keyboard.press('Enter');
  const address = page.getByRole('textbox', { name: 'Link address' });
  await expect(address).toBeFocused();
  await address.fill('javascript:alert(1)');
  await address.press('Enter');
  await expect(page.getByRole('alert')).toContainText('http://');
  await expectNoAxeViolations(page);
  await address.fill(`https://www.nps.gov/arch/${'very-long-path-'.repeat(10)}`);
  await address.press('Enter');
  await expect(add).toBeFocused();
  await expect(page.locator('app-stop-links .domain')).toHaveText('nps.gov');
  await expectNoAxeViolations(page);
  const overflow = await page.evaluate(() => document.body.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  const panelOverflow = await page
    .locator('app-stop-details')
    .evaluate((element) => element.scrollWidth - element.clientWidth);
  expect(panelOverflow).toBeLessThanOrEqual(0);

  // Closing saves whatever is still waiting.
  await details.click();
  await expect(page.locator('app-stop-details')).toContainText('Visit 2 h 15 min · 1 link · Note');
  await page.reload();
  await details.click();
  await expect(page.getByRole('textbox', { name: 'Note' })).toHaveValue(
    'Sunset at the arch.\nBring water.',
  );
  await expect(page.getByRole('spinbutton', { name: 'Hours' })).toHaveValue('2');
  await expect(page.getByRole('spinbutton', { name: 'Minutes' })).toHaveValue('15');

  await page.getByRole('button', { name: 'Edit link nps.gov' }).click();
  await page.getByRole('textbox', { name: 'Title (optional)' }).fill('Arches');
  await page.getByRole('button', { name: 'Save link' }).click();
  await expect(page.getByRole('link', { name: 'Arches' })).toBeVisible();
  await page.getByRole('button', { name: 'Remove link Arches' }).click();
  await expect(page.getByRole('link', { name: 'Arches' })).toHaveCount(0);
  await expect(add).toBeFocused();

  // Removing the stop with text still unsaved must not fail.
  await page.getByRole('textbox', { name: 'Note' }).fill('about to go');
  await page.getByRole('button', { name: 'Remove Moab' }).click();
  await expect(page.locator('app-stop-details')).toHaveCount(0);
  expect(errors).toEqual([]);
});
