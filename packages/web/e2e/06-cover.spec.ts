import { test, expect } from '@playwright/test';
import * as fs from 'node:fs';
import * as os from 'node:os';
import path from 'node:path';
import { goToEditStep, importImages, writeTestImages } from './helpers.js';

test.describe('Umschlag (Cover & Rückseite)', () => {
  let tmpDir: string;

  test.beforeAll(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'memoryink-cover-'));
  });

  test.afterAll(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  test('Cover-Template wechseln und Bild per Drag & Drop setzen', async ({ page }) => {
    await goToEditStep(page, tmpDir, 2);
    await page.locator('[data-page="cover"]').click();
    await expect(page.getByText('Cover', { exact: true }).last()).toBeVisible();

    // switch the cover to the "Titelseite" template (image + title + subtitle)
    await page.locator('.sidebar-right .template-card[data-template-id="title-page"]').click();
    const preview = page.getByTestId('page-preview');
    await expect(preview.locator('.slot-container')).toHaveCount(3);

    const thumb = page.locator('.image-grid .image-thumbnail').first();
    await thumb.scrollIntoViewIfNeeded();
    await thumb.dragTo(preview.locator('.slot-container').first());
    await expect(preview.locator('.slot-container').first().locator('img')).toHaveCount(1);
  });

  test('Rückseite entfernen und neu gestalten', async ({ page }) => {
    await goToEditStep(page, tmpDir, 2);
    // built-in book templates come with a back cover; its photo is filled in automatically
    await page.locator('[data-page="back"]').click();
    const preview = page.getByTestId('page-preview');
    await expect(preview.locator('.slot-container').first().locator('img')).toHaveCount(1);
    await page.getByTestId('remove-back-cover').click();
    await expect(page.locator('[data-page="cover"]')).toHaveClass(/selected/);
    await page.getByRole('button', { name: '+ Rückseite gestalten' }).click();
    await expect(page.getByText('Rückseite', { exact: true }).last()).toBeVisible();
    await expect(preview.locator('.slot-container').first().locator('img')).toHaveCount(0);
    // undo takes the new back cover away again
    await page.keyboard.press('Control+z');
    await expect(page.getByRole('button', { name: '+ Rückseite gestalten' })).toBeVisible();
  });

  test('Rückseite gestalten und mit Umschlag exportieren', async ({ page }) => {
    await goToEditStep(page, tmpDir, 2);
    await page.locator('[data-page="back"]').click();
    await expect(page.getByText('Rückseite', { exact: true }).last()).toBeVisible();

    const preview = page.getByTestId('page-preview');
    const textSlot = preview.locator('.slot-container').nth(1);
    await textSlot.dblclick();
    await page.keyboard.type('Ein Sommer, den wir nie vergessen.');
    await preview.click({ position: { x: 3, y: 3 } });
    await expect(preview.getByText('Ein Sommer, den wir nie vergessen.')).toBeVisible();

    // keyboard navigation: back cover → page 1
    await page.keyboard.press('ArrowRight');
    await expect(page.getByText(/Seite 1 von/)).toBeVisible();

    test.skip(!process.env.E2E_API, 'Export benötigt laufende API (E2E_API=1)');
    await page.getByRole('button', { name: 'Exportieren →' }).click();
    await page.getByRole('button', { name: 'Nur Umschlag' }).click();
    await page.getByRole('button', { name: 'Auf dem Server' }).click();
    await page.getByRole('button', { name: 'PDF exportieren' }).click();
    const result = page.getByTestId('export-result');
    await expect(result).toBeVisible({ timeout: 120_000 });
    await expect(result).not.toContainText('Seitenvorlage');
    await expect(result.getByRole('link', { name: /Umschlag/ })).toBeVisible();
  });

  test('Klappentext vorschlagen (Projektname, Zeitraum, Umfang)', async ({ page }) => {
    // test JPEGs have no EXIF: the file date stands in for the capture date
    const dir = fs.mkdtempSync(path.join(tmpDir, 'blurb-'));
    const files = writeTestImages(dir, 2);
    fs.utimesSync(files[0], new Date(2026, 6, 3, 12), new Date(2026, 6, 3, 12));
    fs.utimesSync(files[1], new Date(2026, 6, 17, 12), new Date(2026, 6, 17, 12));
    await importImages(page, files, 'Sommer in Ligurien');
    await page.getByRole('button', { name: /Layout generieren/i }).click();
    await page.locator('[data-page="back"]').click();

    const preview = page.getByTestId('page-preview');
    const textSlot = preview.locator('.slot-container').nth(1);
    await textSlot.click();
    await page.getByTestId('suggest-text').click();
    const menu = page.getByTestId('suggest-text-menu');
    await expect(menu.getByRole('menuitem')).toHaveCount(4);
    await expect(menu.getByRole('menuitem').first()).toContainText('3.–17. Juli 2026');
    await menu.getByRole('menuitem', { name: /Erzählend/ }).click();
    await expect(menu).toHaveCount(0);
    await expect(textSlot).toContainText('Erinnerungen an „Sommer in Ligurien“ – festgehalten vom 3. bis 17. Juli 2026.');

    // replaced text comes back with undo
    await page.keyboard.press('Control+z');
    await expect(textSlot).toContainText('Doppelklick zum Bearbeiten');

    // only offered on the back cover
    await page.locator('[data-page="cover"]').click();
    await page.locator('.sidebar-right .template-card[data-template-id="title-page"]').click();
    await preview.locator('.slot-container').nth(1).click();
    await expect(page.locator('.text-toolbar')).toBeVisible();
    await expect(page.getByTestId('suggest-text')).toHaveCount(0);
  });
});
