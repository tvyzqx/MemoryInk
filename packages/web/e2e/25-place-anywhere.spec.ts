import { test, expect, type Locator, type Page } from '@playwright/test';
import * as fs from 'node:fs';
import * as os from 'node:os';
import path from 'node:path';
import { chooseLayout, goToEditStep, isolateTemplateLibrary, openSidebarTab } from './helpers.js';

/** Take the photo out of the first image slot of the shown page → it waits in the tray */
async function takeOut(page: Page): Promise<Locator> {
  const slot = page.getByTestId('page-preview').locator('.slot-container', { has: page.getByTestId('slot-image') }).first();
  // a corner of the slot: a title may lie on top of the photo
  await slot.click({ position: { x: 6, y: 6 } });
  await page.keyboard.press('Delete');
  await openSidebarTab(page, 'photos');
  await expect(page.getByTestId('image-tray')).toContainText('Zum Einsetzen (1)');
  return page.getByTestId('image-tray').locator('.image-thumbnail').first();
}

async function writeText(page: Page, slotId: string, text: string) {
  await page.getByTestId('page-preview').locator(`[data-slot-id="${slotId}"]`).dblclick();
  await page.keyboard.type(text);
  // leaving the text saves it
  await page.getByTestId('editor-page-title').click();
  await expect(page.getByTestId('page-preview').locator(`[data-slot-id="${slotId}"]`)).toContainText(text);
}

test.describe('Fotos auf Umschlag und Kapitelseiten einsetzen', () => {
  let tmpDir: string;

  test.beforeAll(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'memoryink-place-'));
  });

  test.afterAll(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  test.beforeEach(async ({ page }) => {
    await isolateTemplateLibrary(page);
  });

  test('Umschlag als eine Fläche: Foto auf den Titel gezogen landet im Bild, der Titel bleibt', async ({ page }) => {
    await goToEditStep(page, tmpDir, 6);
    await page.locator('.sidebar [data-page="cover"]').click();
    await openSidebarTab(page, 'layout');
    await page.getByTestId('cover-spread-toggle').getByRole('checkbox').check();
    const preview = page.getByTestId('page-preview');
    await expect(preview.getByTestId('slot-image')).toHaveCount(1);
    // the photo of the former back cover has no room on the surface
    await openSidebarTab(page, 'photos');
    await page.getByTestId('image-tray-clear').click();
    await writeText(page, 'title', 'Quinns 1. Jahr');
    const photo = await takeOut(page);
    await photo.dragTo(preview.locator('[data-slot-id="title"]'));
    await expect(preview.locator('[data-slot-id="image"]').getByTestId('slot-image')).toHaveCount(1);
    await expect(preview.locator('[data-slot-id="title"]')).toContainText('Quinns 1. Jahr');
    await expect(page.getByTestId('image-tray')).toHaveCount(0);
  });

  test('Cover und Kapitellayout: Foto auf ein Textfeld ziehen oder antippen', async ({ page }) => {
    await goToEditStep(page, tmpDir, 6);
    const preview = page.getByTestId('page-preview');
    for (const [target, layout] of [
      ['cover', 'title-page'],
      ['2', 'image-with-caption'],
    ] as const) {
      await page.locator(`.sidebar [data-page="${target}"]`).click();
      await chooseLayout(page, layout);
      await openSidebarTab(page, 'photos');
      await page.getByTestId('image-tray-clear').click({ timeout: 500 }).catch(() => {});
      await writeText(page, 'title', 'Mein Titel');
      let photo = await takeOut(page);
      await photo.dragTo(preview.locator('[data-slot-id="title"]'));
      await expect(preview.getByTestId('slot-image')).toHaveCount(1);
      await expect(preview.locator('[data-slot-id="title"]')).toContainText('Mein Titel');

      // tap the photo, then the title
      photo = await takeOut(page);
      await photo.click();
      await expect(page.getByTestId('placing-banner')).toBeVisible();
      await preview.locator('[data-slot-id="title"]').click();
      await expect(preview.getByTestId('slot-image')).toHaveCount(1);
      await expect(page.getByTestId('placing-banner')).toHaveCount(0);
    }
  });

  test('Rückseite, die noch nicht gestaltet ist, nimmt ein Foto an', async ({ page }) => {
    await goToEditStep(page, tmpDir, 6);
    await page.locator('.sidebar [data-page="2"]').click();
    const photo = await takeOut(page);
    await page.locator('.sidebar [data-page="back"]').click();
    const remove = page.getByTestId('remove-back-cover');
    if (await remove.isVisible()) await remove.click();
    // only the photo from page 2 (removing the back cover can add its photo)
    await expect(page.locator('.sidebar .page-thumbnail-empty')).toBeVisible();
    await page.locator('.sidebar [data-page="cover"]').click();
    await page.getByRole('button', { name: 'Doppelseite' }).click();
    await photo.dragTo(page.locator('.page-spread-add-back'));
    const back = page.locator('[data-selection="-1"]');
    await expect(back.getByTestId('slot-image')).toHaveCount(1);
  });
});
