import type { Page } from '@playwright/test';
import { expect, expectNoAxeViolations, test } from './fixtures';

test.use({ tutorialSeen: false });

const dialog = (page: Page) => page.getByRole('dialog', { name: 'How to plan a trip' });
const help = (page: Page) => page.getByRole('button', { name: 'Help' });

/** The dialog, its buttons and the page behind it stay within the screen. */
async function expectToFit(page: Page): Promise<void> {
  const box = (await dialog(page).boundingBox())!;
  const { width, height } = page.viewportSize()!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(width);
  expect(box.y + box.height).toBeLessThanOrEqual(height);
  const overflow = await dialog(page).evaluate((el) => el.scrollWidth - el.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
}

/**
 * A dialog's `close` event comes with the next frame, later than it disappears. A person cannot
 * press anything sooner, but a test can, on a machine busy drawing the map.
 */
const nextFrames = (page: Page) =>
  page.evaluate(
    () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
  );

test('walks a first-time visitor through by keyboard, once', async ({ page }, { outputDir }) => {
  await page.goto('/');
  await expect(dialog(page)).toBeVisible();
  const next = dialog(page).getByRole('button', { name: 'Next' });
  await expect(next).toBeFocused();
  await expect(next).toHaveAccessibleDescription(/Step 1 of 7.*Add stops/);
  await expectToFit(page);
  await expectNoAxeViolations(page);
  await page.screenshot({ path: `${outputDir}/first-step.png` });

  for (let step = 2; step <= 7; step++) {
    await page.keyboard.press('Enter');
    await expect(dialog(page).getByText(`Step ${step} of 7`)).toBeVisible();
    await expectToFit(page);
  }
  await expectNoAxeViolations(page);
  await page.screenshot({ path: `${outputDir}/last-step.png` });
  await dialog(page).getByRole('button', { name: 'Done' }).click();
  await expect(dialog(page)).toBeHidden();

  await page.reload();
  await expect(help(page)).toBeVisible();
  await expect(page.locator('app-trip-map')).toHaveAttribute('data-map-state', 'ready');
  await expect(dialog(page)).toBeHidden();
  await page.screenshot({ path: `${outputDir}/header.png` });
  // The Help button leaves the header on one line.
  expect((await page.locator('header').boundingBox())!.height).toBeLessThan(60);
});

test('closes with Escape or Skip, and Help replays it', async ({ page }) => {
  await page.goto('/');
  await expect(dialog(page)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog(page)).toBeHidden();
  await nextFrames(page);

  await help(page).focus();
  await page.keyboard.press('Enter');
  await expect(dialog(page).getByText('Step 1 of 7')).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(dialog(page).getByText('Step 2 of 7')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(help(page)).toBeFocused();
  await nextFrames(page);

  await help(page).click();
  await expect(dialog(page).getByText('Step 1 of 7')).toBeVisible();
  await dialog(page).getByRole('button', { name: 'Skip' }).click();
  await expect(dialog(page)).toBeHidden();
  await expect(help(page)).toBeFocused();
});

test('stays off the share view and the print page', async ({ page }) => {
  for (const path of ['/share', '/print']) {
    await page.goto(path);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await expect(help(page)).toHaveCount(0);
    await expect(dialog(page)).toBeHidden();
  }
  // Neither counted as the first visit.
  await page.goto('/trips');
  await expect(dialog(page)).toBeVisible();
});
