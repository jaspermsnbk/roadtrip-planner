import type { Page } from '@playwright/test';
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
  await page.getByRole('spinbutton', { name: 'Hours', exact: true }).fill('2');
  await page.getByRole('spinbutton', { name: 'Minutes', exact: true }).fill('15');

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
  await expect(page.getByRole('spinbutton', { name: 'Hours', exact: true })).toHaveValue('2');
  await expect(page.getByRole('spinbutton', { name: 'Minutes', exact: true })).toHaveValue('15');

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

async function openDetails(page: Page) {
  await page.getByRole('button', { name: 'Details for Moab' }).click();
  return {
    note: page.getByRole('textbox', { name: 'Note' }),
    hours: page.getByRole('spinbutton', { name: 'Hours', exact: true }),
    minutes: page.getByRole('spinbutton', { name: 'Minutes', exact: true }),
    summary: page.locator('app-stop-details .summary'),
  };
}

async function addMoab(page: Page) {
  await stubServices(page);
  await page.goto('/');
  await page.getByRole('combobox', { name: 'Add a stop by name' }).fill('Moab');
  await page.getByRole('option', { name: 'Moab' }).click();
  return openDetails(page);
}

test('keeps what was typed just before a reload', async ({ page }) => {
  const { note, minutes } = await addMoab(page);
  await note.pressSequentially('typed, then reloaded');
  await expect(note).toBeFocused();
  await page.reload();
  const reopened = await openDetails(page);
  await expect(reopened.note).toHaveValue('typed, then reloaded');

  await reopened.minutes.pressSequentially('45');
  await page.reload();
  await openDetails(page);
  await expect(minutes).toHaveValue('45');
});

test('takes the visit duration as typed from the keyboard', async ({ page }) => {
  const { note, hours, minutes, summary } = await addMoab(page);
  // Longer than the pause after which typing is saved.
  const pause = () => page.waitForTimeout(700);
  const retype = async (field: typeof hours, keys: string) => {
    await field.focus();
    await field.press('ControlOrMeta+a');
    await field.press('Delete');
    await field.pressSequentially(keys);
  };

  await hours.pressSequentially('1.5');
  await page.keyboard.press('Tab');
  await expect(minutes).toBeFocused();
  await pause();
  await page.keyboard.type('10');
  await note.focus();
  await expect(summary).toHaveText('Visit 1 h 40 min');
  await expect(hours).toHaveValue('1');
  await expect(minutes).toHaveValue('40');

  // Text that is not a number keeps the stored duration, and says so.
  for (const typo of ['2-', '1e']) {
    await retype(hours, '3');
    await pause();
    await retype(hours, typo);
    await note.focus();
    await pause();
    await expect(summary).toHaveText('Visit 3 h 40 min');
    await expect(hours).toHaveAttribute('aria-invalid', 'true');
    await expect(hours).toHaveAccessibleDescription(/Enter a duration/);
  }
  await expectNoAxeViolations(page);

  // From empty, where the typo changes no value.
  await retype(hours, '');
  await retype(minutes, '');
  await note.focus();
  await expect(summary).toHaveText('');
  for (const typo of ['-', 'e']) {
    await retype(minutes, typo);
    await note.focus();
    await expect(minutes).toHaveAttribute('aria-invalid', 'true');
    await expect(summary).toHaveText('');
  }
  await retype(minutes, '5');
  await note.focus();
  await expect(minutes).not.toHaveAttribute('aria-invalid');
  await expect(summary).toHaveText('Visit 5 min');
});

test('keeps the duration as typed when its other label is clicked', async ({ page }) => {
  const { note, hours, minutes, summary } = await addMoab(page);
  await hours.pressSequentially('1.5');
  await page.locator('app-stop-notes label', { hasText: 'Minutes' }).click();
  await expect(minutes).toBeFocused();
  await page.keyboard.type('10');
  await note.focus();
  await expect(summary).toHaveText('Visit 1 h 40 min');
  await expect(hours).toHaveValue('1');
  await expect(minutes).toHaveValue('40');
});
