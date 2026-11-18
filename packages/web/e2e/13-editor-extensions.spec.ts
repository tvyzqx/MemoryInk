import { test, expect, type Page } from '@playwright/test';
import * as fs from 'node:fs';
import * as os from 'node:os';
import path from 'node:path';
import { goToEditStep } from './helpers.js';

/** Content page 1 with the "Zwei Querformat" template and an image in both slots */
async function pageWithTwoImages(page: Page, dir: string) {
  await goToEditStep(page, dir, 2);
  await page.locator('[data-page="1"]').click();
  await page.locator('.sidebar-right .template-card[title="Zwei Querformat"]').click();
  const preview = page.getByTestId('page-preview');
  const slots = preview.locator('.slot-container');
  await expect(slots).toHaveCount(2);
  const thumbs = page.locator('.image-grid .image-thumbnail');
  for (const i of [0, 1]) {
    await thumbs.nth(i).scrollIntoViewIfNeeded();
    await thumbs.nth(i).dragTo(slots.nth(i));
    await expect(slots.nth(i).getByTestId('slot-image')).toHaveCount(1);
  }
  return { preview, slots };
}

const src = (slot: ReturnType<Page['locator']>) => slot.getByTestId('slot-image').getAttribute('src');

test.describe('Editor-Ausbau', () => {
  let tmpDir: string;

  test.beforeAll(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'memoryink-editor-'));
  });

  test.afterAll(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  test('Bilder zwischen Bildplätzen tauschen und rückgängig machen', async ({ page }) => {
    const { slots } = await pageWithTwoImages(page, tmpDir);
    const [a, b] = [await src(slots.nth(0)), await src(slots.nth(1))];
    expect(a).not.toBe(b);

    await slots.nth(0).dragTo(slots.nth(1));
    await expect.poll(() => src(slots.nth(0))).toBe(b);
    await expect.poll(() => src(slots.nth(1))).toBe(a);

    await page.keyboard.press('Control+z');
    await expect.poll(() => src(slots.nth(0))).toBe(a);
  });

  test('Seite duplizieren fügt die Kopie dahinter ein', async ({ page }) => {
    const { slots } = await pageWithTwoImages(page, tmpDir);
    const first = await src(slots.nth(0));
    const count = await page.locator('.page-thumbnail[data-page]').count();

    await page.getByTestId('duplicate-page').click();
    await expect(page.getByText(/Seite 2 von/)).toBeVisible();
    await expect(page.locator('.page-thumbnail[data-page]')).toHaveCount(count + 1);
    await expect.poll(() => src(page.getByTestId('page-preview').locator('.slot-container').nth(0))).toBe(first);
  });

  test('Seitenfarbe setzen und auf die Vorlage zurücksetzen', async ({ page }) => {
    await goToEditStep(page, tmpDir, 1);
    await page.locator('[data-page="1"]').click();
    const preview = page.getByTestId('page-preview');
    const before = await preview.evaluate((el) => getComputedStyle(el).backgroundColor);

    await page.getByTestId('page-color').fill('#336699');
    await expect(preview).toHaveCSS('background-color', 'rgb(51, 102, 153)');
    // the miniature in the page list shows the colour as well
    await expect(page.locator('.page-thumbnail[data-page="1"] .page-miniature')).toHaveCSS('background-color', 'rgb(51, 102, 153)');

    await page.getByTestId('page-color-reset').click();
    await expect(preview).toHaveCSS('background-color', before);
    await expect(page.getByTestId('page-color-reset')).toHaveCount(0);
  });

  test('Bild drehen, spiegeln und Sepia — bleibt nach dem Neuladen', async ({ page }) => {
    const { slots } = await pageWithTwoImages(page, tmpDir);
    await slots.nth(0).click();
    const toolbar = page.getByTestId('image-toolbar');
    await expect(toolbar).toBeVisible();

    await toolbar.getByTestId('image-rotate-right').click();
    await toolbar.getByTestId('image-flip').click();
    await toolbar.getByTestId('image-filter').selectOption('sepia');

    const img = slots.nth(0).getByTestId('slot-image');
    await expect(img).toHaveAttribute('style', /scaleX\(-1\) rotate\(90deg\)/);
    await expect(img.locator('..')).toHaveAttribute('style', /filter: sepia\(1\)/);
    // the rotated image still covers the whole slot
    const slotBox = (await slots.nth(0).boundingBox())!;
    const imgBox = (await img.boundingBox())!;
    expect(imgBox.width).toBeGreaterThanOrEqual(slotBox.width - 1);
    expect(imgBox.height).toBeGreaterThanOrEqual(slotBox.height - 1);

    // auto-save, then reopen the project from the start screen
    await page.waitForTimeout(800);
    await page.reload();
    await page.getByTestId('saved-projects').getByRole('button', { name: 'Öffnen' }).first().click();
    await page.locator('[data-page="1"]').click();
    const reopened = page.getByTestId('page-preview').locator('.slot-container').nth(0).getByTestId('slot-image');
    await expect(reopened).toHaveAttribute('style', /scaleX\(-1\) rotate\(90deg\)/);
    await expect(reopened.locator('..')).toHaveAttribute('style', /filter: sepia\(1\)/);

    await page.getByTestId('page-preview').locator('.slot-container').nth(0).click();
    await page.getByTestId('image-edits-reset').click();
    await expect(reopened).not.toHaveAttribute('style', /rotate/);
  });
});
